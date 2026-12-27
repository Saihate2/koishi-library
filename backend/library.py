"""Core library engine for 次元柜 (MediaShelf).

Handles folder sources, scanning, thumbnail generation, tags and system actions.
Everything is local-first: SQLite for metadata, plain files for thumbnails.
"""
from __future__ import annotations

import codecs
import hashlib
import io
import json
import logging
import mimetypes
import os
import queue
import re
import shutil
import sqlite3
import subprocess
import threading
import time
import uuid
import zipfile
from collections import OrderedDict
from datetime import datetime
from typing import Any, Iterable

from PIL import Image, ImageOps, ImageStat, UnidentifiedImageError

from .chartags import match_video_filename
from .db import get_conn, init_database, now_iso
from .shellthumbs import shell_thumbnail_jpeg

log = logging.getLogger("media_shelf.library")

CATEGORIES = ("video", "comic", "game", "novel")
CATEGORY_LABEL = {"video": "视频", "comic": "本子", "game": "黄油", "novel": "小说"}

VIDEO_EXTS = {
    ".mp4", ".mkv", ".avi", ".mov", ".wmv", ".flv", ".webm", ".m4v",
    ".mpg", ".mpeg", ".ts", ".m2ts", ".mts", ".rmvb", ".rm", ".3gp",
    ".ogv", ".vob", ".asf", ".f4v",
}
IMAGE_EXTS = {
    ".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif", ".tif", ".tiff",
    ".jfif", ".avif",
}
COMIC_ARCHIVE_EXTS = {".cbz", ".zip"}
NOVEL_EXTS = {".txt"}
NOVEL_MAX_BYTES = 32 * 1024 * 1024

PRUNE_DIRS = {"$recycle.bin", "system volume information", "__macosx", ".git", ".svn", ".hg"}
JUNK_GAME_DIRS = {
    "_commonredist", "commonredist", "redist", "__macosx", "steamworks shared",
    "directx", "dotnet", "vcredist", "dxsetup", "support",
}

TAG_PALETTE = [
    "#f02d5f", "#ff7a9c", "#f5b04c", "#8fd694", "#5fd6a8",
    "#79a9ff", "#b98cff", "#ff9f6b", "#e6e6ee", "#98a2b5",
]
# nhentai-style tag levels: ① 作者 → ② 角色 → ③ 行为，另含 nhentai 的 原作 / 社团 分类
TAG_GROUPS = ("author", "character", "act", "parody", "group")
TAG_GROUP_LABELS = {
    "author": "作者", "character": "角色", "act": "行为",
    "parody": "原作", "group": "社团",
}
TAG_GROUP_DEFAULT = "act"
TAG_GROUP_PALETTES = {
    "author": ["#f5b04c", "#ff9f6b", "#e8c170", "#f2a65a"],
    "character": ["#79a9ff", "#b98cff", "#5fd6a8", "#8fd694", "#6fd0e8", "#a5b4fc"],
    "act": ["#f02d5f", "#ff7a9c", "#ff6588", "#e6e6ee", "#c9a7ff", "#ff8a65"],
    "parody": ["#5fd6a8", "#8fd694", "#6fd0e8", "#a7e3c6"],
    "group": ["#b98cff", "#c9a7ff", "#9d9bff", "#a5b4fc"],
}
TAG_PACK_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "nhentai_tag_pack.json")
HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")

_FFMPEG: str | None = None
_FFMPEG_RESOLVED = False
_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def _ffmpeg_exe() -> str | None:
    global _FFMPEG, _FFMPEG_RESOLVED
    if _FFMPEG and os.path.exists(_FFMPEG):
        return _FFMPEG
    candidates: list[str] = []
    try:
        import imageio_ffmpeg

        try:
            exe = imageio_ffmpeg.get_ffmpeg_exe()
            if exe:
                candidates.append(exe)
        except Exception:  # pragma: no cover - optional dependency
            log.warning("imageio-ffmpeg get_ffmpeg_exe failed, trying bundled binary", exc_info=True)
        try:
            import imageio_ffmpeg.binaries as _bins

            bin_dir = os.path.dirname(os.path.abspath(_bins.__file__))
            for name in sorted(os.listdir(bin_dir)):
                low = name.lower()
                if low.startswith("ffmpeg") and (low.endswith(".exe") or "." not in low):
                    candidates.append(os.path.join(bin_dir, name))
        except Exception:
            log.warning("Bundled ffmpeg binary scan failed", exc_info=True)
    except Exception:  # pragma: no cover - optional dependency
        log.warning("imageio-ffmpeg unavailable, falling back to PATH lookup", exc_info=True)
    found = shutil.which("ffmpeg")
    if found:
        candidates.append(found)
    for exe in candidates:
        try:
            if exe and os.path.isfile(exe):
                _FFMPEG = exe
                _FFMPEG_RESOLVED = True
                return _FFMPEG
        except OSError:
            continue
    # Never permanently cache a failed lookup: a transient error (for example
    # an antivirus lock on the first spawn) must not disable capture forever.
    log.warning("No usable ffmpeg executable found (candidates=%r)", candidates)
    _FFMPEG = None
    _FFMPEG_RESOLVED = False
    return None


def natural_key(text: str) -> list:
    """Sort '第2话' before '第10话'."""
    return [int(part) if part.isdigit() else part.lower() for part in re.split(r"(\d+)", text)]


def _is_hidden_name(name: str) -> bool:
    return not name or name.startswith(".") or name.startswith("$")


def _skip_dir(name: str) -> bool:
    return _is_hidden_name(name) or name.lower() in PRUNE_DIRS


def _display_title_for_path(path: str) -> str:
    trimmed = path.rstrip("\\/")
    base = os.path.basename(trimmed)
    return base or path


CHAPTER_LIKE_RE = re.compile(
    r"^(第\s*[0-9零一二三四五六七八九十百千两]+\s*[卷话話集部季册回]"
    r"|(?:vol|volume|ch|chapter)\.?\s*\d+|0?\d{1,3})$",
    re.IGNORECASE,
)


def _comic_folder_title(dirpath: str, root: str) -> str:
    """Name chapter folders like '海贼王 · 第1卷' instead of a bare '第1卷'."""
    base = _display_title_for_path(dirpath)
    if not CHAPTER_LIKE_RE.match(base):
        return base
    parent = os.path.dirname(os.path.normpath(dirpath))
    parent_name = _display_title_for_path(parent)
    if parent_name and os.path.dirname(os.path.normpath(parent)) != os.path.normpath(parent):
        return f"{parent_name} · {base}"
    return base


def _norm_for_compare(path: str) -> str:
    return os.path.normcase(os.path.normpath(os.path.abspath(path)))


def _is_within(child: str, parent: str) -> bool:
    try:
        return os.path.commonpath([child, parent]) == parent
    except ValueError:
        return False


_READER_THUMB_CACHE: "OrderedDict[tuple[int, int, int], bytes]" = OrderedDict()
_READER_THUMB_LOCK = threading.Lock()
_READER_THUMB_MAX_ENTRIES = 2400
_READER_THUMB_MAX_BYTES = 48 * 1024 * 1024
_READER_THUMB_BYTES = 0


def _reader_thumb_cache_get(key):
    with _READER_THUMB_LOCK:
        data = _READER_THUMB_CACHE.get(key)
        if data is not None:
            _READER_THUMB_CACHE.move_to_end(key)
        return data


def _reader_thumb_cache_put(key, data: bytes):
    global _READER_THUMB_BYTES
    with _READER_THUMB_LOCK:
        old = _READER_THUMB_CACHE.pop(key, None)
        if old is not None:
            _READER_THUMB_BYTES -= len(old)
        _READER_THUMB_CACHE[key] = data
        _READER_THUMB_BYTES += len(data)
        while len(_READER_THUMB_CACHE) > _READER_THUMB_MAX_ENTRIES or _READER_THUMB_BYTES > _READER_THUMB_MAX_BYTES:
            _k, _v = _READER_THUMB_CACHE.popitem(last=False)
            _READER_THUMB_BYTES -= len(_v)


def _pil_jpeg_thumb(src, size: int) -> bytes:
    """Decode + downscale one image in memory and return JPEG bytes."""
    with Image.open(src) as im:
        try:
            im.draft("RGB", (size * 2, size * 2))
        except Exception:
            pass
        try:
            im = ImageOps.exif_transpose(im)
        except Exception:
            pass
        if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
            rgba = im.convert("RGBA")
            bg = Image.new("RGB", rgba.size, (30, 33, 37))
            bg.paste(rgba.convert("RGB"), mask=rgba.getchannel("A"))
            rgb = bg
        else:
            rgb = im.convert("RGB")
        rgb.thumbnail((size, size), Image.Resampling.LANCZOS)
        out = io.BytesIO()
        rgb.save(out, "JPEG", quality=80, optimize=True, progressive=True)
        return out.getvalue()


def decode_novel_text(raw: bytes) -> tuple[str, str]:
    """Decode a .txt novel into Unicode and return (text, encoding name).

    Chinese novel files are commonly UTF-8, UTF-16 (with BOM) or GBK/GB18030.
    We try strict decoding in a sensible order and fall back gracefully, so a
    few corrupt bytes never stop the reader from opening the book.
    """
    if not raw:
        return "", "utf-8"
    encoding = ""
    text = ""
    if raw.startswith((codecs.BOM_UTF32_LE, codecs.BOM_UTF32_BE)):
        text, encoding = raw.decode("utf-32", "replace"), "utf-32"
    elif raw.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        text, encoding = raw.decode("utf-16", "replace"), "utf-16"
    elif raw.startswith(codecs.BOM_UTF8):
        text, encoding = raw.decode("utf-8-sig", "replace"), "utf-8-sig"
    else:
        sample = raw[:8192]
        even_nul = sample[0::2].count(0)
        odd_nul = sample[1::2].count(0)
        half = max(1, len(sample) // 2)
        candidates: list[tuple[str, str]] = []
        if odd_nul > half * 0.15 and even_nul < half * 0.03:
            candidates.append(("utf-16-le", "utf-16-le"))
        elif even_nul > half * 0.15 and odd_nul < half * 0.03:
            candidates.append(("utf-16-be", "utf-16-be"))
        candidates.extend([
            ("utf-8", "utf-8"),
            ("gb18030", "gb18030"),
            ("big5", "big5"),
            ("shift_jis", "shift_jis"),
        ])
        for codec, label in candidates:
            try:
                text = raw.decode(codec)
                encoding = label
                break
            except (UnicodeDecodeError, LookupError):
                continue
        if not encoding:
            text, encoding = raw.decode("utf-8", "replace"), "utf-8"
    text = text.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n").replace("\x00", "")
    return text, encoding


class LibraryError(Exception):
    """A user-facing failure with an HTTP-ish status code."""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status


class _Cancelled(Exception):
    pass


class Library:
    def __init__(self, data_dir: str):
        self.data_dir = os.path.abspath(data_dir)
        self.thumbs_dir = os.path.join(self.data_dir, "thumbs")
        self.db_path = os.path.join(self.data_dir, "library.db")
        os.makedirs(self.thumbs_dir, exist_ok=True)
        init_database(self.db_path)

        self._state_lock = threading.RLock()
        self._write_lock = threading.RLock()
        self._revision = 0
        self._job_seq = 0
        self._pending_jobs = 0
        self._cancelled: set[int] = set()
        self._scan: dict[str, Any] = {
            "running": False,
            "phase": "idle",
            "category": "",
            "source_id": None,
            "source_name": "",
            "label": "",
            "current": "",
            "done": 0,
            "total": 0,
            "started_at": None,
        }
        self._last_result: dict[str, Any] | None = None
        self._queue: "queue.Queue[tuple[int, bool]]" = queue.Queue()
        self._ensure_bundled_tag_library()
        self._worker = threading.Thread(target=self._worker_loop, name="shelf-scan-worker", daemon=True)
        self._worker.start()

    # ------------------------------------------------------------------ state
    def _bump_revision(self) -> None:
        with self._state_lock:
            self._revision += 1

    def _update_scan(self, **kwargs: Any) -> None:
        with self._state_lock:
            self._scan.update(kwargs)

    def get_scan_state(self) -> dict[str, Any]:
        with self._state_lock:
            state = dict(self._scan)
            state["queue"] = self._pending_jobs
            state["revision"] = self._revision
            state["last_result"] = dict(self._last_result) if self._last_result else None
            return state

    def _check_cancelled(self, source_id: int) -> None:
        if source_id in self._cancelled:
            raise _Cancelled()

    # ---------------------------------------------------------------- sources
    def _source_dict(self, row: sqlite3.Row, item_count: int | None = None) -> dict[str, Any]:
        return {
            "id": row["id"],
            "path": row["path"],
            "category": row["category"],
            "name": _display_title_for_path(row["path"]),
            "added_at": row["added_at"],
            "last_scanned_at": row["last_scanned_at"],
            "item_count": item_count if item_count is not None else 0,
        }

    def _get_source(self, source_id: int) -> sqlite3.Row | None:
        with get_conn(self.db_path) as conn:
            return conn.execute("SELECT * FROM sources WHERE id = ?", (source_id,)).fetchone()

    def add_source(self, path: str, category: str) -> dict[str, Any]:
        if category not in CATEGORIES:
            raise LibraryError("未知的分类")
        raw = (path or "").strip().strip('"').strip("'")
        if not raw:
            raise LibraryError("请填写或选择文件夹路径")
        expanded = os.path.expandvars(os.path.expanduser(raw))
        abs_path = os.path.normpath(os.path.abspath(expanded))
        if not os.path.exists(abs_path):
            raise LibraryError("文件夹不存在，请检查路径是否正确")
        if not os.path.isdir(abs_path):
            raise LibraryError("请选择文件夹，而不是单个文件")
        norm = _norm_for_compare(abs_path)

        with self._write_lock, get_conn(self.db_path) as conn:
            existing_rows = conn.execute(
                "SELECT * FROM sources WHERE category = ? ORDER BY id", (category,)
            ).fetchall()
            for ex in existing_rows:
                ex_norm = _norm_for_compare(ex["path"])
                if norm == ex_norm:
                    raise LibraryError("这个文件夹已经添加过了", 409)
                if _is_within(norm, ex_norm):
                    raise LibraryError(f"这个文件夹已包含在已添加的来源「{_display_title_for_path(ex['path'])}」中", 409)
                if _is_within(ex_norm, norm):
                    raise LibraryError(
                        f"新文件夹包含了已添加的来源「{_display_title_for_path(ex['path'])}」，请先移除原来源再添加",
                        409,
                    )
            cur = conn.execute(
                "INSERT INTO sources (path, norm_path, category, added_at) VALUES (?, ?, ?, ?)",
                (abs_path, norm, category, now_iso()),
            )
            conn.commit()
            source_id = cur.lastrowid
            row = conn.execute("SELECT * FROM sources WHERE id = ?", (source_id,)).fetchone()

        self._bump_revision()
        self.enqueue_scan(source_id)
        return self._source_dict(row, 0)

    def enqueue_scan(self, source_id: int, force_thumbs: bool = False) -> None:
        source = self._get_source(source_id)
        if not source:
            raise LibraryError("来源不存在", 404)
        with self._state_lock:
            self._pending_jobs += 1
            if not self._scan["running"]:
                self._scan.update(
                    running=True,
                    phase="queued",
                    category=source["category"],
                    source_id=source_id,
                    source_name=_display_title_for_path(source["path"]),
                    label=f"{CATEGORY_LABEL[source['category']]} · {_display_title_for_path(source['path'])}",
                    current="准备扫描…",
                    done=0,
                    total=0,
                    started_at=now_iso(),
                )
            self._queue.put((source_id, force_thumbs))

    def rescan_source(self, source_id: int, force_thumbs: bool = False) -> dict[str, Any]:
        self.enqueue_scan(source_id, force_thumbs=force_thumbs)
        return self.get_scan_state()

    def rescan_all(self, force_thumbs: bool = False) -> dict[str, Any]:
        with get_conn(self.db_path) as conn:
            ids = [row["id"] for row in conn.execute("SELECT id FROM sources ORDER BY id").fetchall()]
        if not ids:
            raise LibraryError("还没有添加任何文件夹")
        for source_id in ids:
            self.enqueue_scan(source_id, force_thumbs=force_thumbs)
        return self.get_scan_state()

    def delete_source(self, source_id: int) -> dict[str, Any]:
        with self._write_lock, get_conn(self.db_path) as conn:
            source = conn.execute("SELECT * FROM sources WHERE id = ?", (source_id,)).fetchone()
            if not source:
                raise LibraryError("来源不存在", 404)
            self._cancelled.add(source_id)
            rows = conn.execute(
                "SELECT thumb_file, custom_cover FROM items WHERE source_id = ?", (source_id,)
            ).fetchall()
            conn.execute("DELETE FROM sources WHERE id = ?", (source_id,))
            conn.commit()
        for row in rows:
            self._remove_thumb(row["thumb_file"])
            self._remove_thumb(row["custom_cover"])
        self._bump_revision()
        return {"deleted_items": len(rows), "source_id": source_id}

    # ---------------------------------------------------------------- snapshot
    def _serialize_item(
        self,
        row: sqlite3.Row,
        tag_ids: list[int],
        tag_lookup: dict[int, dict[str, Any]],
    ) -> dict[str, Any]:
        try:
            meta = json.loads(row["meta_json"] or "{}")
        except (TypeError, ValueError):
            meta = {}
        return {
            "id": row["id"],
            "source_id": row["source_id"],
            "category": row["category"],
            "title": row["custom_title"] or row["title"],
            "base_title": row["title"],
            "custom_title": row["custom_title"],
            "path": row["path"],
            "folder_path": row["folder_path"],
            "kind": row["kind"],
            "size_bytes": row["size_bytes"],
            "duration_sec": row["duration_sec"],
            "page_count": row["page_count"],
            "width": row["width"],
            "height": row["height"],
            "has_cover": bool(row["thumb_file"] or row["custom_cover"]),
            "has_custom_cover": bool(row["custom_cover"]),
            "cover_version": row["cover_version"],
            "meta": meta,
            "added_at": row["added_at"],
            "updated_at": row["updated_at"],
            "tag_ids": tag_ids,
            "tags": [tag_lookup[tid] for tid in tag_ids if tid in tag_lookup],
        }

    def get_library_snapshot(self) -> dict[str, Any]:
        with get_conn(self.db_path) as conn:
            item_rows = conn.execute("SELECT * FROM items ORDER BY id DESC").fetchall()
            tag_rows = conn.execute(
                """
                SELECT t.id, t.name, t.color, t.group_key, t.created_at, COUNT(it.item_id) AS item_count
                FROM tags t LEFT JOIN item_tags it ON it.tag_id = t.id
                GROUP BY t.id ORDER BY t.id
                """
            ).fetchall()
            link_rows = conn.execute("SELECT item_id, tag_id FROM item_tags").fetchall()
            source_rows = conn.execute(
                """
                SELECT s.*, (SELECT COUNT(*) FROM items i WHERE i.source_id = s.id) AS item_count
                FROM sources s ORDER BY s.id
                """
            ).fetchall()
            title_counts = {
                row["category"]: row["cnt"]
                for row in conn.execute("SELECT category, COUNT(*) AS cnt FROM items GROUP BY category").fetchall()
            }

        tag_lookup: dict[int, dict[str, Any]] = {}
        tags: list[dict[str, Any]] = []
        for row in tag_rows:
            group_key = row["group_key"] if row["group_key"] in TAG_GROUPS else TAG_GROUP_DEFAULT
            tag = {
                "id": row["id"],
                "name": row["name"],
                "color": row["color"],
                "group": group_key,
                "created_at": row["created_at"],
                "item_count": row["item_count"],
            }
            tag_lookup[row["id"]] = tag
            tags.append(tag)

        links: dict[int, list[int]] = {}
        for row in link_rows:
            links.setdefault(row["item_id"], []).append(row["tag_id"])

        items = [
            self._serialize_item(row, links.get(row["id"], []), tag_lookup)
            for row in item_rows
        ]
        sources = [self._source_dict(row, row["item_count"]) for row in source_rows]
        with self._state_lock:
            revision = self._revision
        return {
            "items": items,
            "tags": tags,
            "sources": sources,
            "counts": {
                "all": len(items),
                "video": title_counts.get("video", 0),
                "comic": title_counts.get("comic", 0),
                "game": title_counts.get("game", 0),
                "novel": title_counts.get("novel", 0),
            },
            "scan": self.get_scan_state(),
            "revision": revision,
        }

    def _get_item_row(self, item_id: int) -> sqlite3.Row:
        with get_conn(self.db_path) as conn:
            row = conn.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone()
        if not row:
            raise LibraryError("藏品不存在", 404)
        return row

    def _serialize_single_item(self, item_id: int) -> dict[str, Any]:
        with get_conn(self.db_path) as conn:
            row = conn.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone()
            if not row:
                raise LibraryError("藏品不存在", 404)
            link_rows = conn.execute(
                "SELECT tag_id FROM item_tags WHERE item_id = ? ORDER BY tag_id", (item_id,)
            ).fetchall()
            tag_rows = conn.execute("SELECT id, name, color, group_key, created_at FROM tags").fetchall()
        tag_lookup = {
            r["id"]: {
                "id": r["id"],
                "name": r["name"],
                "color": r["color"],
                "group": r["group_key"] if r["group_key"] in TAG_GROUPS else TAG_GROUP_DEFAULT,
                "created_at": r["created_at"],
            }
            for r in tag_rows
        }
        return self._serialize_item(row, [r["tag_id"] for r in link_rows], tag_lookup)

    # -------------------------------------------------------------------- tags
    @staticmethod
    def _clean_tag_name(name: str) -> str:
        clean = re.sub(r"\s+", " ", (name or "").strip())
        if clean.startswith("#"):
            clean = clean.lstrip("#").strip()
        if not clean:
            raise LibraryError("标签名称不能为空")
        if len(clean) > 120:
            raise LibraryError("标签名称请控制在 120 个字符以内")
        return clean

    @staticmethod
    def _clean_tag_group(group: str | None, default: str = TAG_GROUP_DEFAULT) -> str:
        if group is None or group == "":
            return default
        raw = str(group).strip().lower()
        aliases = {
            "author": "author", "artist": "author", "authors": "author", "artists": "author", "作者": "author",
            "character": "character", "characters": "character", "角色": "character",
            "act": "act", "acts": "act", "tag": "act", "tags": "act", "behavior": "act", "behaviour": "act", "行为": "act",
            "parody": "parody", "parodies": "parody", "原作": "parody", "系列": "parody",
            "group": "group", "groups": "group", "社团": "group", "circle": "group", "circles": "group",
        }
        key = aliases.get(raw)
        if key is None:
            raise LibraryError("标签层级不正确")
        return key

    @staticmethod
    def _tag_color_for_group(group: str, index: int) -> str:
        palette = TAG_GROUP_PALETTES.get(group) or TAG_PALETTE
        return palette[index % len(palette)]

    @staticmethod
    def _tag_dict(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "name": row["name"],
            "color": row["color"],
            "group": row["group_key"] if row["group_key"] in TAG_GROUPS else TAG_GROUP_DEFAULT,
            "created_at": row["created_at"],
        }

    @staticmethod
    def _clean_color(color: str | None, fallback: str | None = None) -> str:
        if color is None or color == "":
            return fallback or TAG_PALETTE[0]
        if not HEX_COLOR_RE.match(color):
            raise LibraryError("标签颜色格式不正确")
        return color.lower()

    def _create_tag_locked(
        self,
        conn: sqlite3.Connection,
        clean: str,
        color: str | None,
        group_key: str = TAG_GROUP_DEFAULT,
    ) -> sqlite3.Row:
        count = conn.execute("SELECT COUNT(*) AS c FROM tags").fetchone()["c"]
        final_color = self._clean_color(color, self._tag_color_for_group(group_key, count))
        try:
            cur = conn.execute(
                "INSERT INTO tags (name, color, group_key, created_at) VALUES (?, ?, ?, ?)",
                (clean, final_color, group_key, now_iso()),
            )
        except sqlite3.IntegrityError:
            raise LibraryError(f"标签「{clean}」已经存在", 409)
        conn.commit()
        return conn.execute("SELECT * FROM tags WHERE id = ?", (cur.lastrowid,)).fetchone()

    def create_tag(self, name: str, color: str | None = None, group: str | None = None) -> dict[str, Any]:
        clean = self._clean_tag_name(name)
        group_key = self._clean_tag_group(group)
        with self._write_lock, get_conn(self.db_path) as conn:
            row = self._create_tag_locked(conn, clean, color, group_key)
        self._bump_revision()
        return {**self._tag_dict(row), "item_count": 0}

    def update_tag(
        self,
        tag_id: int,
        name: str | None = None,
        color: str | None = None,
        group: str | None = None,
    ) -> dict[str, Any]:
        with self._write_lock, get_conn(self.db_path) as conn:
            row = conn.execute("SELECT * FROM tags WHERE id = ?", (tag_id,)).fetchone()
            if not row:
                raise LibraryError("标签不存在", 404)
            new_name = row["name"]
            new_color = row["color"]
            new_group = row["group_key"] if row["group_key"] in TAG_GROUPS else TAG_GROUP_DEFAULT
            if name is not None:
                new_name = self._clean_tag_name(name)
            if color is not None:
                new_color = self._clean_color(color, row["color"])
            if group is not None:
                new_group = self._clean_tag_group(group)
            try:
                conn.execute(
                    "UPDATE tags SET name = ?, color = ?, group_key = ? WHERE id = ?",
                    (new_name, new_color, new_group, tag_id),
                )
                conn.commit()
            except sqlite3.IntegrityError:
                raise LibraryError(f"标签「{new_name}」已经存在", 409)
        self._bump_revision()
        return {"id": tag_id, "name": new_name, "color": new_color, "group": new_group}

    def delete_tag(self, tag_id: int) -> dict[str, Any]:
        with self._write_lock, get_conn(self.db_path) as conn:
            row = conn.execute("SELECT * FROM tags WHERE id = ?", (tag_id,)).fetchone()
            if not row:
                raise LibraryError("标签不存在", 404)
            conn.execute("DELETE FROM tags WHERE id = ?", (tag_id,))
            conn.commit()
        self._bump_revision()
        return {"deleted": tag_id}

    def import_tags(self, tags: Any) -> dict[str, Any]:
        """Bulk-create tags, skipping (name, group) pairs that already exist (case-insensitive)."""
        if not isinstance(tags, list):
            raise LibraryError("标签列表格式不正确")
        if len(tags) > 100000:
            raise LibraryError("一次最多导入 100000 个标签")
        now = now_iso()
        created_count = 0
        created_preview: list[dict[str, Any]] = []
        skipped = 0
        with self._write_lock, get_conn(self.db_path) as conn:
            existing = {
                (r["name"].lower(), r["group_key"] if r["group_key"] in TAG_GROUPS else TAG_GROUP_DEFAULT)
                for r in conn.execute("SELECT name, group_key FROM tags").fetchall()
            }
            group_counts = {
                g: conn.execute("SELECT COUNT(*) AS c FROM tags WHERE group_key = ?", (g,)).fetchone()["c"]
                for g in TAG_GROUPS
            }
            for entry in tags:
                if not isinstance(entry, dict):
                    skipped += 1
                    continue
                try:
                    name = self._clean_tag_name(str(entry.get("name", "")))
                    group = self._clean_tag_group(entry.get("group"))
                    color = self._clean_color(
                        entry.get("color"),
                        self._tag_color_for_group(group, group_counts[group]),
                    )
                except LibraryError:
                    skipped += 1
                    continue
                key = (name.lower(), group)
                if key in existing:
                    skipped += 1
                    continue
                cur = conn.execute(
                    "INSERT OR IGNORE INTO tags (name, color, group_key, created_at) VALUES (?, ?, ?, ?)",
                    (name, color, group, now),
                )
                if cur.rowcount and cur.rowcount > 0:
                    existing.add(key)
                    group_counts[group] += 1
                    created_count += 1
                    if len(created_preview) < 100:
                        created_preview.append({
                            "id": cur.lastrowid, "name": name, "color": color, "group": group, "item_count": 0,
                        })
                else:
                    skipped += 1
            conn.commit()
        if created_count:
            self._bump_revision()
        return {"created": created_preview, "created_count": created_count, "skipped": skipped}

    def _ensure_bundled_tag_library(self) -> None:
        """Import every entry in the bundled nhentai snapshot once per data version."""
        try:
            with open(TAG_PACK_PATH, "rb") as fp:
                raw = fp.read()
            version = hashlib.sha1(raw).hexdigest()
            with get_conn(self.db_path) as conn:
                row = conn.execute(
                    "SELECT value FROM meta WHERE key = 'nhentai_tag_pack_version'"
                ).fetchone()
                if row and row["value"] == version:
                    return
            data = json.loads(raw.decode("utf-8"))
            raw_groups = data.get("groups") if isinstance(data, dict) else {}
            entries: list[dict[str, str]] = []
            if isinstance(raw_groups, dict):
                for g, items in raw_groups.items():
                    if g not in TAG_GROUPS or not isinstance(items, list):
                        continue
                    for item in items:
                        if isinstance(item, dict) and item.get("name"):
                            entries.append({"name": str(item["name"]), "group": g})
            if entries:
                result = self.import_tags(entries)
                log.info("Bundled nhentai tag library seeded: %s created, %s skipped", result["created_count"], result["skipped"])
            with get_conn(self.db_path) as conn:
                conn.execute(
                    "INSERT INTO meta (key, value) VALUES ('nhentai_tag_pack_version', ?) "
                    "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (version,),
                )
                conn.commit()
        except Exception:
            log.warning("Could not seed bundled tag library", exc_info=True)

    def get_tag_library(self) -> dict[str, Any]:
        try:
            with open(TAG_PACK_PATH, "r", encoding="utf-8") as fp:
                data = json.load(fp)
        except (OSError, ValueError):
            return {"source": "", "updated": "", "note": "", "groups": {g: [] for g in TAG_GROUPS}}
        raw_groups = data.get("groups") if isinstance(data, dict) else {}
        groups: dict[str, list[dict[str, Any]]] = {}
        for g in TAG_GROUPS:
            entries = raw_groups.get(g) if isinstance(raw_groups, dict) else []
            clean: list[dict[str, Any]] = []
            if isinstance(entries, list):
                for entry in entries:
                    if isinstance(entry, dict) and entry.get("name"):
                        clean.append({"name": str(entry["name"])[:120], "count": int(entry.get("count") or 0)})
            groups[g] = clean
        return {
            "source": str(data.get("source", "")) if isinstance(data, dict) else "",
            "updated": str(data.get("updated", "")) if isinstance(data, dict) else "",
            "note": str(data.get("note", "")) if isinstance(data, dict) else "",
            "groups": groups,
        }

    def set_item_tags(self, item_id: int, tag_ids: Iterable[int]) -> dict[str, Any]:
        try:
            clean_ids = sorted({int(t) for t in tag_ids})
        except (TypeError, ValueError):
            raise LibraryError("标签参数不正确")
        with self._write_lock, get_conn(self.db_path) as conn:
            item = conn.execute("SELECT id FROM items WHERE id = ?", (item_id,)).fetchone()
            if not item:
                raise LibraryError("藏品不存在", 404)
            if clean_ids:
                placeholders = ",".join("?" for _ in clean_ids)
                found = conn.execute(
                    f"SELECT id FROM tags WHERE id IN ({placeholders})", clean_ids
                ).fetchall()
                found_ids = {r["id"] for r in found}
                clean_ids = [tid for tid in clean_ids if tid in found_ids]
            now = now_iso()
            conn.execute("DELETE FROM item_tags WHERE item_id = ?", (item_id,))
            conn.executemany(
                "INSERT INTO item_tags (item_id, tag_id, created_at) VALUES (?, ?, ?)",
                [(item_id, tid, now) for tid in clean_ids],
            )
            conn.execute("UPDATE items SET updated_at = ? WHERE id = ?", (now, item_id))
            conn.commit()
        self._bump_revision()
        return self._serialize_single_item(item_id)

    def bulk_add_tags(self, item_ids: Any, tag_ids: Any) -> dict[str, Any]:
        """Add one or more tags to many items in a single transaction."""
        if not isinstance(item_ids, list) or not isinstance(tag_ids, list):
            raise LibraryError("参数格式不正确")
        try:
            clean_items = sorted({int(i) for i in item_ids})
            clean_tags = sorted({int(t) for t in tag_ids})
        except (TypeError, ValueError):
            raise LibraryError("参数格式不正确")
        if not clean_items:
            raise LibraryError("请先选择要添加标签的藏品")
        if not clean_tags:
            raise LibraryError("请至少选择一个标签")
        if len(clean_items) > 5000:
            raise LibraryError("一次最多为 5000 件藏品批量添加标签")
        now = now_iso()
        item_ph = ",".join("?" for _ in clean_items)
        tag_ph = ",".join("?" for _ in clean_tags)
        with self._write_lock, get_conn(self.db_path) as conn:
            found_items = {
                r["id"] for r in conn.execute(f"SELECT id FROM items WHERE id IN ({item_ph})", clean_items).fetchall()
            }
            if len(found_items) != len(clean_items):
                raise LibraryError("部分藏品已不存在，请刷新页面后重试", 404)
            valid_tags = sorted({
                r["id"] for r in conn.execute(f"SELECT id FROM tags WHERE id IN ({tag_ph})", clean_tags).fetchall()
            })
            if not valid_tags:
                raise LibraryError("所选标签已不存在，请刷新后重试", 404)
            added = 0
            for item_id in clean_items:
                conn.execute("UPDATE items SET updated_at = ? WHERE id = ?", (now, item_id))
                for tag_id in valid_tags:
                    cur = conn.execute(
                        "INSERT OR IGNORE INTO item_tags (item_id, tag_id, created_at) VALUES (?, ?, ?)",
                        (item_id, tag_id, now),
                    )
                    if cur.rowcount and cur.rowcount > 0:
                        added += 1
            conn.commit()
            item_rows = conn.execute(
                f"SELECT * FROM items WHERE id IN ({item_ph}) ORDER BY id", clean_items
            ).fetchall()
            link_rows = conn.execute(
                f"SELECT item_id, tag_id FROM item_tags WHERE item_id IN ({item_ph}) ORDER BY tag_id",
                clean_items,
            ).fetchall()
            all_tags = conn.execute("SELECT id, name, color, group_key, created_at FROM tags").fetchall()
        links: dict[int, list[int]] = {}
        for r in link_rows:
            links.setdefault(r["item_id"], []).append(r["tag_id"])
        tag_lookup = {
            r["id"]: {
                "id": r["id"], "name": r["name"], "color": r["color"],
                "group": r["group_key"] if r["group_key"] in TAG_GROUPS else TAG_GROUP_DEFAULT,
                "created_at": r["created_at"],
            }
            for r in all_tags
        }
        items = [self._serialize_item(r, links.get(r["id"], []), tag_lookup) for r in item_rows]
        self._bump_revision()
        return {
            "items": items,
            "item_count": len(clean_items),
            "tag_count": len(valid_tags),
            "added": added,
        }

    def bulk_remove_tags(self, item_ids: Any, tag_ids: Any) -> dict[str, Any]:
        """Remove one or more tags from many items in a single transaction."""
        if not isinstance(item_ids, list) or not isinstance(tag_ids, list):
            raise LibraryError("参数格式不正确")
        try:
            clean_items = sorted({int(i) for i in item_ids})
            clean_tags = sorted({int(t) for t in tag_ids})
        except (TypeError, ValueError):
            raise LibraryError("参数格式不正确")
        if not clean_items:
            raise LibraryError("请先选择要取消标签的藏品")
        if not clean_tags:
            raise LibraryError("请至少选择一个要移除的标签")
        if len(clean_items) > 5000:
            raise LibraryError("一次最多为 5000 件藏品批量移除标签")
        now = now_iso()
        item_ph = ",".join("?" for _ in clean_items)
        tag_ph = ",".join("?" for _ in clean_tags)
        with self._write_lock, get_conn(self.db_path) as conn:
            found_items = {
                r["id"] for r in conn.execute(f"SELECT id FROM items WHERE id IN ({item_ph})", clean_items).fetchall()
            }
            if len(found_items) != len(clean_items):
                raise LibraryError("部分藏品已不存在，请刷新页面后重试", 404)
            valid_tags = sorted({
                r["id"] for r in conn.execute(f"SELECT id FROM tags WHERE id IN ({tag_ph})", clean_tags).fetchall()
            })
            if not valid_tags:
                raise LibraryError("所选标签已不存在，请刷新后重试", 404)
            removed = 0
            for item_id in clean_items:
                cur = conn.execute(
                    f"DELETE FROM item_tags WHERE item_id = ? AND tag_id IN ({tag_ph})",
                    [item_id, *valid_tags],
                )
                if cur.rowcount and cur.rowcount > 0:
                    removed += cur.rowcount
                    conn.execute("UPDATE items SET updated_at = ? WHERE id = ?", (now, item_id))
            conn.commit()
            item_rows = conn.execute(
                f"SELECT * FROM items WHERE id IN ({item_ph}) ORDER BY id", clean_items
            ).fetchall()
            link_rows = conn.execute(
                f"SELECT item_id, tag_id FROM item_tags WHERE item_id IN ({item_ph}) ORDER BY tag_id",
                clean_items,
            ).fetchall()
            all_tags = conn.execute("SELECT id, name, color, group_key, created_at FROM tags").fetchall()
        links: dict[int, list[int]] = {}
        for r in link_rows:
            links.setdefault(r["item_id"], []).append(r["tag_id"])
        tag_lookup = {
            r["id"]: {
                "id": r["id"], "name": r["name"], "color": r["color"],
                "group": r["group_key"] if r["group_key"] in TAG_GROUPS else TAG_GROUP_DEFAULT,
                "created_at": r["created_at"],
            }
            for r in all_tags
        }
        items = [self._serialize_item(r, links.get(r["id"], []), tag_lookup) for r in item_rows]
        self._bump_revision()
        return {
            "items": items,
            "item_count": len(clean_items),
            "tag_count": len(valid_tags),
            "removed": removed,
        }

    # ---------------------------------------------------------- item editing
    def update_item_title(self, item_id: int, title: str | None) -> dict[str, Any]:
        clean = re.sub(r"\s+", " ", (title or "").strip())
        if len(clean) > 150:
            raise LibraryError("标题请控制在 150 个字符以内")
        with self._write_lock, get_conn(self.db_path) as conn:
            row = conn.execute("SELECT id FROM items WHERE id = ?", (item_id,)).fetchone()
            if not row:
                raise LibraryError("藏品不存在", 404)
            conn.execute(
                "UPDATE items SET custom_title = ?, updated_at = ? WHERE id = ?",
                (clean or None, now_iso(), item_id),
            )
            conn.commit()
        self._bump_revision()
        return self._serialize_single_item(item_id)

    @staticmethod
    def _image_to_rgb(img: Image.Image) -> Image.Image:
        """Flatten transparency on dark background and normalise modes."""
        img = ImageOps.exif_transpose(img)
        if getattr(img, "is_animated", False):
            try:
                img.seek(0)
            except Exception:
                pass
        if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
            rgba = img.convert("RGBA")
            background = Image.new("RGB", rgba.size, (20, 23, 31))
            background.paste(rgba, mask=rgba.getchannel("A"))
            return background
        return img.convert("RGB")

    def set_item_cover(self, item_id: int, raw_bytes: bytes) -> dict[str, Any]:
        if not raw_bytes:
            raise LibraryError("没有收到图片文件")
        try:
            with Image.open(io.BytesIO(raw_bytes)) as img:
                rgb = self._image_to_rgb(img)
                rgb.thumbnail((1400, 1400), Image.Resampling.LANCZOS)
                new_name = f"custom_{item_id}_{uuid.uuid4().hex[:10]}.jpg"
                out_path = os.path.join(self.thumbs_dir, new_name)
                tmp_path = out_path + ".part"
                rgb.save(tmp_path, "JPEG", quality=88, optimize=True, progressive=True)
                os.replace(tmp_path, out_path)
        except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError) as exc:
            log.info("Rejected cover upload for item %s: %s", item_id, exc)
            raise LibraryError("无法识别这张图片，请换一张 JPG / PNG / WebP 图片")

        old_cover = None
        try:
            with self._write_lock, get_conn(self.db_path) as conn:
                row = conn.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone()
                if not row:
                    raise LibraryError("藏品不存在", 404)
                old_cover = row["custom_cover"]
                conn.execute(
                    """
                    UPDATE items
                    SET custom_cover = ?, cover_version = cover_version + 1, updated_at = ?
                    WHERE id = ?
                    """,
                    (new_name, now_iso(), item_id),
                )
                conn.commit()
        except Exception:
            self._remove_thumb(new_name)
            raise
        if old_cover and old_cover != new_name:
            self._remove_thumb(old_cover)
        self._bump_revision()
        return self._serialize_single_item(item_id)

    def reset_item_cover(self, item_id: int) -> dict[str, Any]:
        old_cover = None
        with self._write_lock, get_conn(self.db_path) as conn:
            row = conn.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone()
            if not row:
                raise LibraryError("藏品不存在", 404)
            old_cover = row["custom_cover"]
            if old_cover:
                conn.execute(
                    """
                    UPDATE items
                    SET custom_cover = NULL, cover_version = cover_version + 1, updated_at = ?
                    WHERE id = ?
                    """,
                    (now_iso(), item_id),
                )
                conn.commit()
        if old_cover:
            self._remove_thumb(old_cover)
            self._bump_revision()
        return self._serialize_single_item(item_id)

    def regenerate_item_cover(self, item_id: int) -> dict[str, Any]:
        """Capture a fresh, non-black frame from a video file as its cover."""
        with get_conn(self.db_path) as conn:
            row = conn.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone()
        if not row:
            raise LibraryError("藏品不存在", 404)
        if row["category"] != "video":
            raise LibraryError("只有视频支持重新生成封面")
        path = row["path"] or ""
        if not path or not os.path.isfile(path):
            raise LibraryError("视频文件不存在或已被移动，无法重新生成封面", 404)
        info = self._probe_video(path)
        duration = info.get("duration")
        if duration is None:
            duration = row["duration_sec"]
        target_name = self._thumb_key("v", int(row["source_id"]), row["rel_path"])
        os.makedirs(self.thumbs_dir, exist_ok=True)
        out_path = os.path.join(self.thumbs_dir, target_name)
        tmp_out = os.path.join(self.thumbs_dir, f".regen_{item_id}_{uuid.uuid4().hex[:8]}.jpg")
        try:
            if not self._extract_video_frame(path, duration, tmp_out):
                raise LibraryError("没能从视频里截到画面，请确认文件可以正常播放", 422)
            mean, std = self._frame_quality(tmp_out)
            if mean < 6.0 and std < 3.0:
                raise LibraryError("视频画面几乎全黑，没有截到可用的封面", 422)
            os.replace(tmp_out, out_path)
        finally:
            if os.path.exists(tmp_out):
                try:
                    os.remove(tmp_out)
                except OSError:
                    pass
        old_thumb = row["thumb_file"]
        width = info.get("width") or row["width"]
        height = info.get("height") or row["height"]
        try:
            with self._write_lock, get_conn(self.db_path) as conn:
                conn.execute(
                    """
                    UPDATE items
                    SET thumb_file = ?, width = ?, height = ?, duration_sec = ?,
                        cover_version = cover_version + 1, updated_at = ?
                    WHERE id = ?
                    """,
                    (target_name, width, height, duration, now_iso(), item_id),
                )
                conn.commit()
        except Exception:
            raise
        if old_thumb and old_thumb != target_name:
            self._remove_thumb(old_thumb)
        self._bump_revision()
        return self._serialize_single_item(item_id)

    # ---------------------------------------------------- video auto tagging
    @staticmethod
    def _video_filename_stem(row: sqlite3.Row) -> str:
        """The real video filename on disk (never the video content)."""
        raw = row["path"] or row["rel_path"] or row["title"] or ""
        base = os.path.basename(str(raw).replace("/", os.sep))
        stem = os.path.splitext(base)[0]
        return stem or base or str(row["title"] or "")

    def auto_tag_videos(
        self,
        item_ids: list[int] | None = None,
        source_id: int | None = None,
        dry_run: bool = False,
    ) -> dict[str, Any]:
        """Tag video items from their filenames only.

        For every video whose filename mentions a known character, add the
        character tag and its work tag.  Videos without a recognised
        character are left untouched; existing manual tags are never removed.
        Only ``category = 'video'`` rows are considered.

        :param item_ids: optional list of specific video item ids
        :param source_id: optional filter by source folder
        :param dry_run: when True, only report what would be added
        """
        sql = "SELECT id, title, path, rel_path, source_id FROM items WHERE category = 'video'"
        params: list[Any] = []
        if source_id is not None:
            sql += " AND source_id = ?"
            params.append(int(source_id))
        if item_ids is not None:
            ids = sorted({int(i) for i in item_ids})
            if not ids:
                return {
                    "ok": True, "dry_run": bool(dry_run), "total": 0, "matched": 0,
                    "skipped": 0, "items_changed": 0, "links_added": 0, "tags_created": 0,
                    "new_tags": [], "characters": {}, "works": {}, "items": [],
                }
            marks = ",".join("?" for _ in ids)
            sql += f" AND id IN ({marks})"
            params.extend(ids)
        sql += " ORDER BY id"
        with get_conn(self.db_path) as conn:
            rows = conn.execute(sql, params).fetchall()

        total = len(rows)
        matched = 0
        skipped = 0
        char_counts: dict[str, int] = {}
        work_counts: dict[str, int] = {}
        plans: list[tuple[sqlite3.Row, str, list[str], list[str], list[tuple[str, str]]]] = []
        for row in rows:
            fname = self._video_filename_stem(row)
            result = match_video_filename(fname)
            chars = list(result.get("characters") or [])
            works = list(result.get("works") or [])
            if not chars:
                skipped += 1
                continue
            matched += 1
            for c in chars:
                char_counts[c] = char_counts.get(c, 0) + 1
            for w in works:
                work_counts[w] = work_counts.get(w, 0) + 1
            wanted = [(c, "character") for c in chars] + [(w, "parody") for w in works]
            plans.append((row, fname, chars, works, wanted))

        base_report: dict[str, Any] = {
            "ok": True,
            "dry_run": bool(dry_run),
            "total": total,
            "matched": matched,
            "skipped": skipped,
            "items_changed": 0,
            "links_added": 0,
            "tags_created": 0,
            "new_tags": [],
            "characters": dict(sorted(char_counts.items(), key=lambda kv: (-kv[1], kv[0]))),
            "works": dict(sorted(work_counts.items(), key=lambda kv: (-kv[1], kv[0]))),
            "items": [],
        }
        if dry_run:
            base_report["items"] = [
                {
                    "id": row["id"], "title": row["title"] or "", "filename": fname,
                    "characters": chars, "works": works, "added": 0,
                }
                for row, fname, chars, works, _wanted in plans
            ]
            return base_report

        new_tags: list[dict[str, str]] = []
        items_out: list[dict[str, Any]] = []
        changed_items = 0
        links_added = 0
        with self._write_lock, get_conn(self.db_path) as conn:
            tag_rows = conn.execute(
                "SELECT id, name, group_key FROM tags WHERE group_key IN ('character', 'parody')"
            ).fetchall()
            tag_ids: dict[tuple[str, str], int] = {
                (str(r["name"]).casefold(), str(r["group_key"])): int(r["id"]) for r in tag_rows
            }
            group_counts = {
                g: int(conn.execute("SELECT COUNT(*) AS c FROM tags WHERE group_key = ?", (g,)).fetchone()["c"])
                for g in ("character", "parody")
            }

            def ensure_tag(name: str, group: str) -> int:
                key = (name.casefold(), group)
                tid = tag_ids.get(key)
                if tid is not None:
                    return tid
                color = self._tag_color_for_group(group, group_counts[group])
                group_counts[group] += 1
                try:
                    cur = conn.execute(
                        "INSERT INTO tags (name, color, group_key, created_at) VALUES (?, ?, ?, ?)",
                        (name, color, group, now_iso()),
                    )
                    tid = int(cur.lastrowid)
                    new_tags.append({"name": name, "group": group, "color": color})
                except sqlite3.IntegrityError:
                    found = conn.execute(
                        "SELECT id FROM tags WHERE name = ? COLLATE NOCASE AND group_key = ?",
                        (name, group),
                    ).fetchone()
                    if not found:
                        raise
                    tid = int(found["id"])
                tag_ids[key] = tid
                return tid

            wanted_resolved: list[tuple[sqlite3.Row, str, list[str], list[str], list[int]]] = []
            all_item_ids: list[int] = []
            for row, fname, chars, works, wanted in plans:
                tids: list[int] = []
                for name, group in wanted:
                    tid = ensure_tag(name, group)
                    if tid not in tids:
                        tids.append(tid)
                wanted_resolved.append((row, fname, chars, works, tids))
                all_item_ids.append(int(row["id"]))

            existing_links: set[tuple[int, int]] = set()
            for start in range(0, len(all_item_ids), 400):
                chunk = all_item_ids[start:start + 400]
                marks = ",".join("?" for _ in chunk)
                for r in conn.execute(
                    f"SELECT item_id, tag_id FROM item_tags WHERE item_id IN ({marks})", chunk
                ).fetchall():
                    existing_links.add((int(r["item_id"]), int(r["tag_id"])))

            now = now_iso()
            for row, fname, chars, works, tids in wanted_resolved:
                item_id = int(row["id"])
                added_here = 0
                for tid in tids:
                    if (item_id, tid) in existing_links:
                        continue
                    cur = conn.execute(
                        "INSERT OR IGNORE INTO item_tags (item_id, tag_id, created_at) VALUES (?, ?, ?)",
                        (item_id, tid, now),
                    )
                    if cur.rowcount and cur.rowcount > 0:
                        added_here += cur.rowcount
                        existing_links.add((item_id, tid))
                if added_here:
                    conn.execute("UPDATE items SET updated_at = ? WHERE id = ?", (now, item_id))
                    changed_items += 1
                    links_added += added_here
                items_out.append({
                    "id": item_id, "title": row["title"] or "", "filename": fname,
                    "characters": chars, "works": works, "added": added_here,
                })
            conn.commit()

        if links_added:
            self._bump_revision()
        base_report.update({
            "items_changed": changed_items,
            "links_added": links_added,
            "tags_created": len(new_tags),
            "new_tags": new_tags,
            "items": items_out,
        })
        return base_report

    # ----------------------------------------------------------- open actions
    def cover_file_for(self, item_id: int) -> str | None:
        with get_conn(self.db_path) as conn:
            row = conn.execute(
                "SELECT thumb_file, custom_cover FROM items WHERE id = ?", (item_id,)
            ).fetchone()
        if not row:
            return None
        for name in (row["custom_cover"], row["thumb_file"]):
            if name:
                path = os.path.join(self.thumbs_dir, os.path.basename(name))
                if os.path.isfile(path):
                    return path
        return None

    def _resolve_open_target(self, row: sqlite3.Row) -> str:
        category = row["category"]
        path = row["path"]
        if category == "video":
            target = path
        elif category == "comic":
            if row["kind"] == "comic_folder":
                try:
                    meta = json.loads(row["meta_json"] or "{}")
                except ValueError:
                    meta = {}
                target = os.path.join(path, meta.get("first_page", "")) if meta.get("first_page") else ""
                if not target or not os.path.isfile(target):
                    # The folder may have been edited since the last scan: pick the first image now.
                    try:
                        names = [
                            n for n in os.listdir(path)
                            if not _is_hidden_name(n) and os.path.splitext(n)[1].lower() in IMAGE_EXTS
                        ]
                        names.sort(key=natural_key)
                        target = os.path.join(path, names[0]) if names else ""
                    except OSError:
                        target = ""
            else:
                target = path
        else:
            target = path
        if not target or not os.path.exists(target):
            raise LibraryError("文件或文件夹不存在，可能已被移动或删除，请重新扫描来源", 404)
        return target

    def open_item(self, item_id: int) -> dict[str, Any]:
        row = self._get_item_row(item_id)
        target = self._resolve_open_target(row)
        try:
            self._system_open(target)
        except Exception as exc:
            log.exception("Failed to open %s", target)
            raise LibraryError(f"无法调用系统程序打开：{exc}", 500)
        return {"ok": True, "target": target, "category": row["category"], "kind": row["kind"]}

    def reveal_item(self, item_id: int) -> dict[str, Any]:
        row = self._get_item_row(item_id)
        path = row["path"]
        if not os.path.exists(path):
            raise LibraryError("文件或文件夹不存在，可能已被移动或删除，请重新扫描来源", 404)
        try:
            if os.name == "nt":
                if os.path.isdir(path):
                    os.startfile(path)  # type: ignore[attr-defined]
                else:
                    subprocess.Popen(f'explorer.exe /select,"{path}"')
            elif sys_platform() == "darwin":
                subprocess.Popen(["open", "-R" if os.path.isfile(path) else path, path] if os.path.isfile(path) else ["open", path])
            else:
                target = path if os.path.isdir(path) else os.path.dirname(path)
                subprocess.Popen(["xdg-open", target])
        except Exception as exc:
            log.exception("Failed to reveal %s", path)
            raise LibraryError(f"无法打开所在文件夹：{exc}", 500)
        return {"ok": True, "path": path}

    @staticmethod
    def _system_open(target: str) -> None:
        if os.name == "nt":
            os.startfile(target)  # type: ignore[attr-defined]
        elif sys_platform() == "darwin":
            subprocess.Popen(["open", target])
        else:
            subprocess.Popen(["xdg-open", target])

    # --------------------------------------------------------------- scanning
    def _worker_loop(self) -> None:
        while True:
            source_id, force_thumbs = self._queue.get()
            try:
                with self._state_lock:
                    self._pending_jobs = max(0, self._pending_jobs - 1)
                    self._scan.update(
                        running=True,
                        phase="starting",
                        current="准备扫描…",
                        done=0,
                        total=0,
                        started_at=now_iso(),
                    )
                self._scan_source(source_id, force_thumbs=force_thumbs)
            except Exception as exc:  # pragma: no cover - defensive
                log.exception("Unexpected scan failure for source %s", source_id)
                with self._state_lock:
                    self._last_result = {
                        "job_id": self._job_seq,
                        "ok": False,
                        "skipped": False,
                        "error": str(exc),
                        "added": 0,
                        "updated": 0,
                        "removed": 0,
                        "unchanged": 0,
                        "errors": 0,
                        "finished_at": now_iso(),
                    }
                self._bump_revision()
            finally:
                self._queue.task_done()
                with self._state_lock:
                    if self._pending_jobs == 0 and self._queue.unfinished_tasks == 0:
                        self._scan.update(
                            running=False,
                            phase="idle",
                            current="",
                            label="",
                            category="",
                            source_id=None,
                            source_name="",
                            done=0,
                            total=0,
                        )

    def _scan_source(self, source_id: int, force_thumbs: bool = False) -> None:
        started = time.time()
        source = self._get_source(source_id)
        if not source:
            return
        category = source["category"]
        root = source["path"]
        source_name = _display_title_for_path(root)
        label = f"{CATEGORY_LABEL[category]} · {source_name}"
        with self._state_lock:
            self._job_seq += 1
            job_id = self._job_seq
            self._scan.update(
                running=True, phase="discovering", category=category, source_id=source_id,
                source_name=source_name, label=label, current="正在查找文件…", done=0, total=0,
            )

        result: dict[str, Any] = {
            "job_id": job_id, "ok": True, "skipped": False, "category": category,
            "source_id": source_id, "source_name": source_name, "source_path": root,
            "added": 0, "updated": 0, "removed": 0, "unchanged": 0, "errors": 0,
        }
        try:
            self._check_cancelled(source_id)
            if not os.path.isdir(root):
                raise LibraryError("来源文件夹不存在或已被移动，请移除后重新添加")
            if category == "video":
                result.update(self._scan_videos(source, force_thumbs))
            elif category == "comic":
                result.update(self._scan_comics(source, force_thumbs))
            elif category == "game":
                result.update(self._scan_games(source))
            elif category == "novel":
                result.update(self._scan_novels(source))
            self._check_cancelled(source_id)
            with self._write_lock, get_conn(self.db_path) as conn:
                conn.execute(
                    "UPDATE sources SET last_scanned_at = ? WHERE id = ?", (now_iso(), source_id)
                )
                conn.commit()
        except _Cancelled:
            result.update(ok=True, skipped=True)
        except LibraryError as exc:
            result.update(ok=False, error=exc.message)
        except Exception as exc:
            log.exception("Scan failed for source %s", source_id)
            result.update(ok=False, error=str(exc))
        finally:
            with self._state_lock:
                self._cancelled.discard(source_id)
                result["duration_sec"] = round(time.time() - started, 2)
                result["finished_at"] = now_iso()
                self._last_result = result
            self._bump_revision()

    def _existing_items(self, source_id: int) -> dict[str, sqlite3.Row]:
        with get_conn(self.db_path) as conn:
            rows = conn.execute("SELECT * FROM items WHERE source_id = ?", (source_id,)).fetchall()
        return {row["rel_path"]: row for row in rows}

    @staticmethod
    def _folder_rel_key(folder_path: str, root: str) -> str | None:
        """Normalised, case-insensitive relative folder key; '.' is the source root."""
        if not folder_path:
            return None
        try:
            rel = os.path.relpath(os.path.normpath(folder_path), os.path.normpath(root))
        except ValueError:
            return None
        rel = rel.replace("/", "\\").strip("\\")
        if not rel or rel == ".":
            return "."
        if rel == ".." or rel.startswith("..\\"):
            return None
        return rel.lower()

    @staticmethod
    def _folder_ancestor_keys(key: str) -> list[str]:
        if key == ".":
            return ["."]
        parts = key.split("\\")
        keys = ["\\".join(parts[:i]) for i in range(len(parts), 0, -1)]
        keys.append(".")
        return keys

    def _build_folder_tag_inheritance(
        self, source: sqlite3.Row, existing: dict[str, sqlite3.Row]
    ) -> dict[str, set[int]]:
        """Tags shared by every existing item in a folder subtree.

        When folder tagging is used, every item under that folder shares the
        same tags. Recording the intersection per folder lets newly added files
        inherit those tags on the next scan without a separate rule table.
        """
        if not existing:
            return {}
        root = source["path"]
        item_keys: dict[int, str] = {}
        for row in existing.values():
            key = self._folder_rel_key(row["folder_path"] or "", root)
            if key is not None:
                item_keys[row["id"]] = key
        if not item_keys:
            return {}
        with get_conn(self.db_path) as conn:
            link_rows = conn.execute(
                """
                SELECT it.item_id AS item_id, it.tag_id AS tag_id
                FROM item_tags it JOIN items i ON i.id = it.item_id
                WHERE i.source_id = ?
                """,
                (source["id"],),
            ).fetchall()
        tags_by_item: dict[int, set[int]] = {}
        for row in link_rows:
            if row["item_id"] in item_keys:
                tags_by_item.setdefault(row["item_id"], set()).add(row["tag_id"])
        totals: dict[str, int] = {}
        counts: dict[str, dict[int, int]] = {}
        for item_id, key in item_keys.items():
            tags = tags_by_item.get(item_id) or ()
            for anc in self._folder_ancestor_keys(key):
                totals[anc] = totals.get(anc, 0) + 1
                if tags:
                    bucket = counts.setdefault(anc, {})
                    for tid in tags:
                        bucket[tid] = bucket.get(tid, 0) + 1
        shared_by_folder: dict[str, set[int]] = {}
        for anc, total in totals.items():
            bucket = counts.get(anc)
            if not bucket:
                continue
            shared = {tid for tid, count in bucket.items() if count == total}
            if shared:
                shared_by_folder[anc] = shared
        return shared_by_folder

    def _inherit_folder_tags(
        self,
        source: sqlite3.Row,
        item_id: int,
        folder_path: str,
        shared_by_folder: dict[str, set[int]],
    ) -> int:
        if not shared_by_folder:
            return 0
        key = self._folder_rel_key(folder_path or "", source["path"])
        if key is None:
            return 0
        inherited: set[int] = set()
        for anc in self._folder_ancestor_keys(key):
            shared = shared_by_folder.get(anc)
            if shared:
                inherited |= shared
        if not inherited:
            return 0
        now = now_iso()
        added = 0
        with self._write_lock, get_conn(self.db_path) as conn:
            if not conn.execute("SELECT 1 FROM items WHERE id = ?", (item_id,)).fetchone():
                return 0
            for tid in sorted(inherited):
                cur = conn.execute(
                    "INSERT OR IGNORE INTO item_tags (item_id, tag_id, created_at) VALUES (?, ?, ?)",
                    (item_id, tid, now),
                )
                if cur.rowcount and cur.rowcount > 0:
                    added += cur.rowcount
            if added:
                conn.execute("UPDATE items SET updated_at = ? WHERE id = ?", (now, item_id))
            conn.commit()
        return added

    def _thumb_key(self, prefix: str, source_id: int, rel_path: str) -> str:
        digest = hashlib.sha1(rel_path.encode("utf-8", "replace")).hexdigest()[:16]
        return f"{prefix}_{source_id}_{digest}.jpg"

    def _remove_thumb(self, name: str | None) -> None:
        if not name:
            return
        try:
            os.remove(os.path.join(self.thumbs_dir, os.path.basename(name)))
        except OSError:
            pass

    def _upsert_item(
        self,
        source: sqlite3.Row,
        existing: sqlite3.Row | None,
        rel_path: str,
        fields: dict[str, Any],
        *,
        cover_changed: bool = False,
    ) -> tuple[int, bool]:
        """Insert or update one item. Returns (item_id, was_created)."""
        now = now_iso()
        source_id = source["id"]
        category = source["category"]
        if cover_changed and existing is not None:
            cover_version = int(existing["cover_version"] or 1) + 1
        elif existing is not None:
            cover_version = int(existing["cover_version"] or 1)
        else:
            cover_version = 1

        with self._write_lock, get_conn(self.db_path) as conn:
            exists = conn.execute("SELECT 1 FROM sources WHERE id = ?", (source_id,)).fetchone()
            if not exists:
                raise _Cancelled()
            if existing is None:
                cur = conn.execute(
                    """
                    INSERT INTO items (
                        source_id, category, title, custom_title, path, rel_path, folder_path, kind,
                        size_bytes, source_mtime, source_size, duration_sec, page_count, width, height,
                        thumb_file, custom_cover, cover_version, meta_json, added_at, updated_at
                    ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)
                    """,
                    (
                        source_id, category, fields["title"], fields["path"], rel_path,
                        fields["folder_path"], fields["kind"], fields.get("size_bytes", 0),
                        fields.get("source_mtime", 0), fields.get("source_size", fields.get("size_bytes", 0)),
                        fields.get("duration_sec"), fields.get("page_count"), fields.get("width"),
                        fields.get("height"), fields.get("thumb_file"), cover_version,
                        json.dumps(fields.get("meta", {}), ensure_ascii=False), now, now,
                    ),
                )
                item_id = cur.lastrowid
            else:
                item_id = existing["id"]
                conn.execute(
                    """
                    UPDATE items SET
                        title = ?, path = ?, folder_path = ?, kind = ?, size_bytes = ?,
                        source_mtime = ?, source_size = ?, duration_sec = ?, page_count = ?,
                        width = ?, height = ?, thumb_file = ?, cover_version = ?, meta_json = ?,
                        updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        fields["title"], fields["path"], fields["folder_path"], fields["kind"],
                        fields.get("size_bytes", 0), fields.get("source_mtime", 0),
                        fields.get("source_size", fields.get("size_bytes", 0)), fields.get("duration_sec"),
                        fields.get("page_count"), fields.get("width"), fields.get("height"),
                        fields.get("thumb_file"), cover_version,
                        json.dumps(fields.get("meta", {}), ensure_ascii=False), now, item_id,
                    ),
                )
            conn.commit()
        return item_id, existing is None

    def _delete_item_row(self, item_id: int) -> None:
        with self._write_lock, get_conn(self.db_path) as conn:
            row = conn.execute("SELECT thumb_file, custom_cover FROM items WHERE id = ?", (item_id,)).fetchone()
            if not row:
                return
            conn.execute("DELETE FROM items WHERE id = ?", (item_id,))
            conn.commit()
        self._remove_thumb(row["thumb_file"])
        self._remove_thumb(row["custom_cover"])

    # ----------------------------------------------------------- comic reader
    def _comic_page_names(self, item: sqlite3.Row) -> list[str]:
        kind = item["kind"]
        if kind == "comic_folder":
            folder = item["path"]
            if not os.path.isdir(folder):
                raise LibraryError("本子文件夹不存在或已被移动", 404)
            try:
                entries = os.listdir(folder)
            except OSError:
                raise LibraryError("无法读取本子文件夹", 400)
            names = [
                n for n in entries
                if not _is_hidden_name(n) and os.path.splitext(n)[1].lower() in IMAGE_EXTS
                and os.path.isfile(os.path.join(folder, n))
            ]
            names.sort(key=natural_key)
            return names
        if kind == "comic_archive":
            path = item["path"]
            if not os.path.isfile(path):
                raise LibraryError("本子压缩包不存在或已被移动", 404)
            try:
                with zipfile.ZipFile(path) as zf:
                    infos = [info for info in zf.infolist() if not info.is_dir()]
            except (zipfile.BadZipFile, OSError):
                raise LibraryError("本子压缩包无法读取", 400)
            names: list[str] = []
            for info in infos:
                norm = info.filename.replace("\\", "/")
                parts = [p for p in norm.split("/") if p]
                if not parts or any(p == "__MACOSX" or p.startswith(".") for p in parts):
                    continue
                if os.path.splitext(parts[-1])[1].lower() in IMAGE_EXTS:
                    names.append(info.filename)
            names.sort(key=natural_key)
            return names
        raise LibraryError("这个条目没有可阅读的图片页", 400)

    def get_comic_pages(self, item_id: int) -> dict[str, Any]:
        with get_conn(self.db_path) as conn:
            item = conn.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone()
        if not item:
            raise LibraryError("藏品不存在", 404)
        if item["category"] != "comic":
            raise LibraryError("只有本子支持在线阅读", 400)
        names = self._comic_page_names(item)
        if not names:
            raise LibraryError("这部本子里没有找到可显示的图片", 404)
        return {
            "item_id": item_id,
            "title": item["custom_title"] or item["title"] or "本子",
            "kind": item["kind"],
            "count": len(names),
            "pages": [{"index": idx, "name": name} for idx, name in enumerate(names)],
        }

    def get_comic_page_source(self, item_id: int, index: int) -> tuple[Any, str, str]:
        with get_conn(self.db_path) as conn:
            item = conn.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone()
        if not item:
            raise LibraryError("藏品不存在", 404)
        if item["category"] != "comic":
            raise LibraryError("只有本子支持在线阅读", 400)
        names = self._comic_page_names(item)
        if index < 0 or index >= len(names):
            raise LibraryError("页码超出范围", 404)
        name = names[index]
        mime = mimetypes.guess_type(name)[0]
        if not mime or not mime.startswith("image/"):
            ext = os.path.splitext(name)[1].lower()
            mime = {
                ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".jfif": "image/jpeg",
                ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif",
                ".bmp": "image/bmp", ".avif": "image/avif",
                ".tif": "image/tiff", ".tiff": "image/tiff",
            }.get(ext, "application/octet-stream")
        if item["kind"] == "comic_folder":
            full = os.path.join(item["path"], name)
            if not os.path.isfile(full):
                raise LibraryError("这一页图片已不存在", 404)
            return full, mime, name
        try:
            with zipfile.ZipFile(item["path"]) as zf:
                data = zf.read(name)
        except KeyError:
            raise LibraryError("这一页图片已不存在", 404)
        except (zipfile.BadZipFile, OSError):
            raise LibraryError("本子压缩包无法读取", 400)
        return io.BytesIO(data), mime, name

    def get_comic_thumbnail(self, item_id: int, index: int, size: int = 160) -> tuple[bytes, str]:
        """Small JPEG thumbnail for the page picker.

        Folder pages go through the Windows shell thumbnail cache (no extra
        files written).  Archive pages are decoded in memory.  Never touches
        data/thumbs.
        """
        size = max(96, min(320, int(size or 160)))
        key = (item_id, index, size)
        cached = _reader_thumb_cache_get(key)
        if cached is not None:
            return cached, "image/jpeg"
        with get_conn(self.db_path) as conn:
            item = conn.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone()
        if not item:
            raise LibraryError("藏品不存在", 404)
        if item["category"] != "comic":
            raise LibraryError("只有本子支持在线阅读", 400)
        names = self._comic_page_names(item)
        if index < 0 or index >= len(names):
            raise LibraryError("页码超出范围", 404)
        if item["kind"] == "comic_folder":
            full = os.path.join(item["path"], names[index])
            if not os.path.isfile(full):
                raise LibraryError("这一页图片已不存在", 404)
            data = shell_thumbnail_jpeg(full, size=size, quality=80)
            if data is None:
                try:
                    data = _pil_jpeg_thumb(full, size)
                except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
                    raise LibraryError("这一页图片无法生成缩略图", 400)
        else:
            try:
                with zipfile.ZipFile(item["path"]) as zf:
                    raw = zf.read(names[index])
            except KeyError:
                raise LibraryError("这一页图片已不存在", 404)
            except (zipfile.BadZipFile, OSError):
                raise LibraryError("本子压缩包无法读取", 400)
            try:
                data = _pil_jpeg_thumb(io.BytesIO(raw), size)
            except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
                raise LibraryError("这一页图片无法生成缩略图", 400)
        _reader_thumb_cache_put(key, data)
        return data, "image/jpeg"

    # ------------------------------------------------------------------ novel
    def get_novel_content(self, item_id: int) -> dict[str, Any]:
        with get_conn(self.db_path) as conn:
            item = conn.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone()
        if not item:
            raise LibraryError("藏品不存在", 404)
        if item["category"] != "novel":
            raise LibraryError("只有小说支持在线阅读", 400)
        path = item["path"]
        if not os.path.isfile(path):
            raise LibraryError("小说文件不存在，可能已被移动或删除，请重新扫描来源", 404)
        try:
            size = os.path.getsize(path)
        except OSError as exc:
            raise LibraryError(f"无法读取小说文件：{exc}", 400)
        if size > NOVEL_MAX_BYTES:
            raise LibraryError("这本小说超过 32MB，暂时不支持在线阅读", 413)
        try:
            with open(path, "rb") as fp:
                raw = fp.read()
        except OSError as exc:
            raise LibraryError(f"无法读取小说文件：{exc}", 400)
        text, encoding = decode_novel_text(raw)
        return {
            "item_id": item_id,
            "title": item["custom_title"] or item["title"] or "未命名小说",
            "kind": item["kind"],
            "size_bytes": size,
            "encoding": encoding,
            "char_count": len(text),
            "text": text,
        }

    # ------------------------------------------------------------------ video
    def _discover_videos(self, source: sqlite3.Row) -> list[dict[str, Any]]:
        root = source["path"]
        found: list[dict[str, Any]] = []
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if not _skip_dir(d)]
            for name in filenames:
                if name.startswith("."):
                    continue
                ext = os.path.splitext(name)[1].lower()
                if ext not in VIDEO_EXTS:
                    continue
                full = os.path.join(dirpath, name)
                try:
                    st = os.stat(full)
                except OSError:
                    continue
                rel = os.path.relpath(full, root)
                found.append({
                    "rel_path": rel,
                    "title": os.path.splitext(name)[0] or name,
                    "path": full,
                    "folder_path": dirpath,
                    "size": st.st_size,
                    "mtime": st.st_mtime,
                })
                if len(found) % 40 == 0:
                    self._update_scan(total=len(found), current=f"已发现 {len(found)} 个视频…")
            self._check_cancelled(source["id"])
        found.sort(key=lambda c: natural_key(c["rel_path"]))
        return found

    def _probe_video(self, path: str) -> dict[str, Any]:
        exe = _ffmpeg_exe()
        info: dict[str, Any] = {"duration": None, "width": None, "height": None}
        if not exe:
            return info
        try:
            proc = subprocess.run(
                [exe, "-hide_banner", "-nostdin", "-i", path],
                stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=25,
                creationflags=_NO_WINDOW,
            )
            text = proc.stderr.decode("utf-8", "replace")
        except (OSError, subprocess.SubprocessError):
            return info
        match = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", text)
        if match and "N/A" not in match.group(0):
            h, m, s = int(match.group(1)), int(match.group(2)), float(match.group(3))
            info["duration"] = h * 3600 + m * 60 + s
        res = re.search(r"Stream #\d+:\d+.*?Video:.*?,\s*(\d{2,5})x(\d{2,5})", text)
        if res:
            info["width"], info["height"] = int(res.group(1)), int(res.group(2))
        return info

    @staticmethod
    def _frame_quality(path: str) -> tuple[float, float]:
        """Return (mean luminance, contrast std) of a captured frame."""
        try:
            with Image.open(path) as im:
                gray = im.convert("L")
                gray.thumbnail((64, 64))
                stat = ImageStat.Stat(gray)
                return float(stat.mean[0]), float(stat.stddev[0])
        except Exception:
            return 0.0, 0.0

    @staticmethod
    def _is_usable_frame(mean: float, std: float) -> bool:
        """Reject black frames, fades-in, and flat single-colour title cards."""
        if mean < 22.0 or mean > 246.0:
            return False
        return std >= 9.0

    def _extract_video_frame(self, path: str, duration: float | None, out_path: str) -> bool:
        """Grab a representative frame, skipping black / flat frames.

        Most videos are fine with a single seek at ~12%; if that frame looks
        black (fade-ins, black title cards, encoder padding) we keep sampling
        later timestamps and pick the brightest/most detailed frame instead.
        """
        exe = _ffmpeg_exe()
        if not exe:
            return False
        seeks: list[float] = []
        if duration and duration > 0:
            if duration <= 1.2:
                seeks = [0.0]
            else:
                for frac in (0.12, 0.22, 0.35, 0.5, 0.65):
                    # Fast input seeking keeps later samples cheap even on
                    # long videos, so don't clamp them all to one timestamp.
                    t = min(max(duration * frac, 0.5), max(duration - 0.3, 0.0))
                    if not any(abs(t - existing) < 0.25 for existing in seeks):
                        seeks.append(t)
                if not any(abs(row_s) < 0.05 for row_s in seeks):
                    seeks.append(0.0)
        else:
            seeks = [1.0, 0.0]

        os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
        tmp_paths: list[str] = []
        best_path: str | None = None
        best_score = -1e9
        last_error = ""
        try:
            for idx, attempt in enumerate(seeks):
                tmp_path = f"{out_path}.part{idx}.jpg"
                tmp_paths.append(tmp_path)
                try:
                    if os.path.exists(tmp_path):
                        os.remove(tmp_path)
                except OSError:
                    pass
                cmd = [exe, "-hide_banner", "-loglevel", "error", "-nostdin", "-y"]
                if attempt > 0:
                    cmd += ["-ss", f"{attempt:.2f}"]
                cmd += [
                    "-i", path, "-frames:v", "1", "-vf", "scale=640:-2",
                    "-q:v", "4", tmp_path,
                ]
                try:
                    proc = subprocess.run(
                        cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=45,
                        creationflags=_NO_WINDOW,
                    )
                except (OSError, subprocess.SubprocessError) as exc:
                    last_error = f"spawn failed: {exc}"
                    continue
                if proc.returncode != 0 or not os.path.exists(tmp_path) or os.path.getsize(tmp_path) <= 256:
                    last_error = f"ffmpeg rc={proc.returncode} size={os.path.getsize(tmp_path) if os.path.exists(tmp_path) else 'missing'}"
                    continue
                mean, std = self._frame_quality(tmp_path)
                score = mean + 0.5 * std
                if mean > 246.0:
                    score -= 120.0
                if std < 6.0:
                    score -= 60.0
                if score > best_score:
                    best_score = score
                    best_path = tmp_path
                if self._is_usable_frame(mean, std):
                    best_path = tmp_path
                    break
            if not best_path:
                log.warning("Video frame extraction failed for %s: %s", path, last_error or "no frame")
                return False
            try:
                os.replace(best_path, out_path)
                return True
            except OSError:
                return False
        finally:
            for tmp_path in tmp_paths:
                if tmp_path != best_path and os.path.exists(tmp_path):
                    try:
                        os.remove(tmp_path)
                    except OSError:
                        pass

    def _scan_videos(self, source: sqlite3.Row, force_thumbs: bool) -> dict[str, int]:
        source_id = source["id"]
        existing = self._existing_items(source_id)
        shared_folder_tags = self._build_folder_tag_inheritance(source, existing)
        cands = self._discover_videos(source)
        self._update_scan(phase="scanning", total=len(cands), done=0, current="")
        stats = {"added": 0, "updated": 0, "removed": 0, "unchanged": 0, "errors": 0}
        seen: set[str] = set()

        for idx, cand in enumerate(cands, 1):
            self._check_cancelled(source_id)
            rel = cand["rel_path"]
            seen.add(rel)
            self._update_scan(done=idx - 1, current=os.path.basename(cand["path"]))
            old = existing.get(rel)
            unchanged = bool(
                old and old["source_mtime"] == cand["mtime"] and old["source_size"] == cand["size"]
            )
            thumb_file = old["thumb_file"] if old else None
            has_thumb = bool(thumb_file and os.path.isfile(os.path.join(self.thumbs_dir, thumb_file)))
            need_thumb = force_thumbs or not unchanged or not has_thumb

            if unchanged and not need_thumb:
                stats["unchanged"] += 1
                continue

            duration = old["duration_sec"] if old else None
            width = old["width"] if old else None
            height = old["height"] if old else None
            cover_changed = False
            new_thumb = thumb_file

            if need_thumb:
                info = self._probe_video(cand["path"])
                if info["duration"] is not None:
                    duration = info["duration"]
                if info["width"] and info["height"]:
                    width, height = info["width"], info["height"]
                target_name = self._thumb_key("v", source_id, rel)
                out_path = os.path.join(self.thumbs_dir, target_name)
                if self._extract_video_frame(cand["path"], duration, out_path):
                    # The frame was (re)written, so browsers must be told to fetch the new image.
                    new_thumb = target_name
                    cover_changed = True
                else:
                    stats["errors"] += 1
                    new_thumb = thumb_file if (thumb_file and os.path.isfile(os.path.join(self.thumbs_dir, thumb_file))) else None

            fields = {
                "title": cand["title"],
                "path": cand["path"],
                "folder_path": cand["folder_path"],
                "kind": "video",
                "size_bytes": cand["size"],
                "source_mtime": cand["mtime"],
                "source_size": cand["size"],
                "duration_sec": duration,
                "width": width,
                "height": height,
                "thumb_file": new_thumb,
                "meta": {},
            }
            item_id, created = self._upsert_item(
                source, old, rel, fields, cover_changed=cover_changed and new_thumb is not None
            )
            if created and shared_folder_tags:
                self._inherit_folder_tags(source, item_id, fields["folder_path"], shared_folder_tags)
            if old is not None and old["thumb_file"] and old["thumb_file"] != new_thumb:
                self._remove_thumb(old["thumb_file"])
            stats["added" if created else "updated"] += 1
            self._bump_revision()

        for rel, old in existing.items():
            if rel not in seen:
                self._delete_item_row(old["id"])
                stats["removed"] += 1
        self._update_scan(done=len(cands))
        try:
            auto = self.auto_tag_videos(source_id=source_id)
            stats["auto_tagged_items"] = int(auto.get("items_changed") or 0)
            stats["auto_tags_added"] = int(auto.get("links_added") or 0)
        except Exception:
            log.exception("Filename auto-tagging failed for video source %s", source_id)
        return stats

    # ------------------------------------------------------------------ comic
    def _archive_image_names(self, path: str) -> list[str]:
        names: list[str] = []
        try:
            with zipfile.ZipFile(path) as zf:
                for info in zf.infolist():
                    if info.is_dir():
                        continue
                    norm = info.filename.replace("\\", "/")
                    parts = [p for p in norm.split("/") if p]
                    if not parts or any(p == "__MACOSX" or p.startswith(".") for p in parts):
                        continue
                    if os.path.splitext(parts[-1])[1].lower() in IMAGE_EXTS:
                        names.append(info.filename)
        except (zipfile.BadZipFile, OSError, RuntimeError):
            return []
        names.sort(key=natural_key)
        return names

    def _discover_comics(self, source: sqlite3.Row) -> list[dict[str, Any]]:
        root = source["path"]
        found: list[dict[str, Any]] = []
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = sorted([d for d in dirnames if not _skip_dir(d)], key=natural_key)
            self._check_cancelled(source["id"])

            # 1) Archives sitting in this directory
            for name in sorted(filenames, key=natural_key):
                if name.startswith("."):
                    continue
                ext = os.path.splitext(name)[1].lower()
                if ext not in COMIC_ARCHIVE_EXTS:
                    continue
                full = os.path.join(dirpath, name)
                try:
                    st = os.stat(full)
                except OSError:
                    continue
                pages = self._archive_image_names(full)
                if ext == ".zip" and not pages:
                    continue  # ordinary zip, not a comic archive
                rel = os.path.relpath(full, root)
                found.append({
                    "rel_path": rel,
                    "title": os.path.splitext(name)[0] or name,
                    "path": full,
                    "folder_path": dirpath,
                    "kind": "comic_archive",
                    "page_count": len(pages) if pages else None,
                    "size": st.st_size,
                    "mtime": st.st_mtime,
                    "archive_images": pages,
                })

            # 2) This folder itself is a comic if it directly contains images
            images = [
                n for n in filenames
                if not n.startswith(".") and os.path.splitext(n)[1].lower() in IMAGE_EXTS
            ]
            if images:
                images.sort(key=natural_key)
                total_size = 0
                max_mtime = 0.0
                for n in images:
                    try:
                        st = os.stat(os.path.join(dirpath, n))
                        total_size += st.st_size
                        max_mtime = max(max_mtime, st.st_mtime)
                    except OSError:
                        pass
                rel = os.path.relpath(dirpath, root)
                found.append({
                    "rel_path": rel,
                    "title": _comic_folder_title(dirpath, root),
                    "path": dirpath,
                    "folder_path": dirpath,
                    "kind": "comic_folder",
                    "page_count": len(images),
                    "size": total_size,
                    "mtime": max_mtime,
                    "first_page": images[0],
                    "cover_candidates": [os.path.join(dirpath, n) for n in images[:3]],
                })
                dirnames[:] = []  # everything below belongs to this comic book

            if len(found) % 20 == 0 and found:
                self._update_scan(total=len(found), current=f"已发现 {len(found)} 部本子…")
        found.sort(key=lambda c: natural_key(c["rel_path"]))
        return found

    def _save_comic_cover(self, img: Image.Image, out_path: str) -> bool:
        try:
            rgb = self._image_to_rgb(img)
            rgb.thumbnail((640, 1100), Image.Resampling.LANCZOS)
            tmp_path = out_path + ".part"
            rgb.save(tmp_path, "JPEG", quality=84, optimize=True, progressive=True)
            os.replace(tmp_path, out_path)
            return True
        except Exception:
            log.info("Could not convert comic cover", exc_info=True)
            return False

    def _make_comic_cover(self, cand: dict[str, Any], out_path: str) -> bool:
        if cand["kind"] == "comic_folder":
            for src in cand.get("cover_candidates", []):
                try:
                    with Image.open(src) as img:
                        if self._save_comic_cover(img, out_path):
                            return True
                except Exception:
                    continue
            return False

        # Archive: try the first few readable images inside the zip
        pages = cand.get("archive_images") or []
        if not pages:
            return False
        try:
            with zipfile.ZipFile(cand["path"]) as zf:
                for name in pages[:4]:
                    try:
                        with zf.open(name) as fp:
                            data = fp.read()
                        with Image.open(io.BytesIO(data)) as img:
                            if self._save_comic_cover(img, out_path):
                                return True
                    except Exception:
                        continue
        except Exception:
            return False
        return False

    def _scan_comics(self, source: sqlite3.Row, force_thumbs: bool) -> dict[str, int]:
        source_id = source["id"]
        existing = self._existing_items(source_id)
        shared_folder_tags = self._build_folder_tag_inheritance(source, existing)
        cands = self._discover_comics(source)
        self._update_scan(phase="scanning", total=len(cands), done=0, current="")
        stats = {"added": 0, "updated": 0, "removed": 0, "unchanged": 0, "errors": 0}
        seen: set[str] = set()

        for idx, cand in enumerate(cands, 1):
            self._check_cancelled(source_id)
            rel = cand["rel_path"]
            seen.add(rel)
            self._update_scan(done=idx - 1, current=os.path.basename(cand["path"].rstrip("\\/")))
            old = existing.get(rel)
            unchanged = bool(
                old and old["source_mtime"] == cand["mtime"] and old["source_size"] == cand["size"]
                and old["page_count"] == cand["page_count"] and old["kind"] == cand["kind"]
            )
            thumb_file = old["thumb_file"] if old else None
            has_thumb = bool(thumb_file and os.path.isfile(os.path.join(self.thumbs_dir, thumb_file)))
            need_cover = force_thumbs or not unchanged or not has_thumb
            if unchanged and not need_cover:
                stats["unchanged"] += 1
                continue

            new_thumb = thumb_file
            cover_changed = False
            if need_cover:
                target_name = self._thumb_key("c", source_id, rel)
                out_path = os.path.join(self.thumbs_dir, target_name)
                if self._make_comic_cover(cand, out_path):
                    new_thumb = target_name
                    cover_changed = True
                else:
                    stats["errors"] += 1
                    if not (thumb_file and os.path.isfile(os.path.join(self.thumbs_dir, thumb_file))):
                        new_thumb = None

            meta: dict[str, Any] = {}
            if cand["kind"] == "comic_folder":
                meta["first_page"] = cand.get("first_page") or ""
            else:
                meta["archive"] = True
                meta["pages"] = cand.get("page_count")

            fields = {
                "title": cand["title"],
                "path": cand["path"],
                "folder_path": cand["folder_path"],
                "kind": cand["kind"],
                "size_bytes": cand.get("size", 0),
                "source_mtime": cand["mtime"],
                "source_size": cand["size"],
                "page_count": cand.get("page_count"),
                "thumb_file": new_thumb,
                "meta": meta,
            }
            item_id, created = self._upsert_item(
                source, old, rel, fields, cover_changed=cover_changed and new_thumb is not None
            )
            if created and shared_folder_tags:
                self._inherit_folder_tags(source, item_id, fields["folder_path"], shared_folder_tags)
            if old is not None and old["thumb_file"] and old["thumb_file"] != new_thumb:
                self._remove_thumb(old["thumb_file"])
            stats["added" if created else "updated"] += 1
            self._bump_revision()

        for rel, old in existing.items():
            if rel not in seen:
                self._delete_item_row(old["id"])
                stats["removed"] += 1
        self._update_scan(done=len(cands))
        return stats

    # ------------------------------------------------------------------- game
    @staticmethod
    def _inspect_game_dir(path: str) -> dict[str, Any]:
        total = 0
        files = 0
        exes: list[str] = []
        stack = [path]
        while stack:
            current = stack.pop()
            try:
                with os.scandir(current) as entries:
                    for entry in entries:
                        try:
                            if entry.is_dir(follow_symlinks=False):
                                if entry.name.startswith("."):
                                    continue
                                stack.append(entry.path)
                            elif entry.is_file(follow_symlinks=False):
                                st = entry.stat(follow_symlinks=False)
                                files += 1
                                total += st.st_size
                                if entry.name.lower().endswith(".exe"):
                                    exes.append(entry.name)
                        except OSError:
                            continue
            except OSError:
                continue
        return {"size": total, "files": files, "exes": exes}

    def _game_candidate(self, folder: str, rel_path: str) -> dict[str, Any]:
        info = self._inspect_game_dir(folder)
        exes = sorted(set(info["exes"]), key=lambda n: (len(n), n.lower()))
        folder_name = _display_title_for_path(folder).lower()
        hint = ""
        if exes:
            preferred = [n for n in exes if os.path.splitext(n)[0].lower() == folder_name]
            hint = preferred[0] if preferred else exes[0]
        try:
            mtime = os.stat(folder).st_mtime
        except OSError:
            mtime = 0.0
        return {
            "rel_path": rel_path,
            "title": _display_title_for_path(folder),
            "path": folder,
            "folder_path": folder,
            "kind": "game_folder",
            "size": info["size"],
            "files": info["files"],
            "exe_count": len(exes),
            "exe_hint": hint,
            "mtime": mtime,
        }

    def _discover_games(self, source: sqlite3.Row) -> list[dict[str, Any]]:
        root = source["path"]
        try:
            entries = list(os.scandir(root))
        except OSError as exc:
            raise LibraryError(f"无法读取文件夹：{exc}")
        dirs = []
        has_root_exe = False
        for e in entries:
            try:
                if e.is_dir(follow_symlinks=False) and not _skip_dir(e.name) and e.name.lower() not in JUNK_GAME_DIRS:
                    dirs.append(e.path)
                elif e.is_file(follow_symlinks=False) and e.name.lower().endswith(".exe"):
                    has_root_exe = True
            except OSError:
                continue
        dirs.sort(key=lambda p: natural_key(os.path.basename(p)))

        candidates: list[dict[str, Any]] = []
        if has_root_exe:
            root_cand = self._game_candidate(root, ".")
            if root_cand["files"] > 0:
                candidates.append(root_cand)
        else:
            for folder in dirs:
                self._update_scan(current=f"正在检查 {os.path.basename(folder)}…")
                cand = self._game_candidate(folder, os.path.basename(folder))
                if cand["files"] > 0:
                    candidates.append(cand)
                self._check_cancelled(source["id"])
            if not candidates:
                root_cand = self._game_candidate(root, ".")
                if root_cand["files"] > 0:
                    candidates.append(root_cand)
        return candidates

    def _scan_games(self, source: sqlite3.Row) -> dict[str, int]:
        source_id = source["id"]
        existing = self._existing_items(source_id)
        shared_folder_tags = self._build_folder_tag_inheritance(source, existing)
        cands = self._discover_games(source)
        self._update_scan(phase="scanning", total=len(cands), done=0, current="")
        stats = {"added": 0, "updated": 0, "removed": 0, "unchanged": 0, "errors": 0}
        seen: set[str] = set()
        for idx, cand in enumerate(cands, 1):
            self._check_cancelled(source_id)
            rel = cand["rel_path"]
            seen.add(rel)
            self._update_scan(done=idx - 1, current=cand["title"])
            old = existing.get(rel)
            unchanged = False
            if old is not None and old["source_mtime"] == cand["mtime"] and old["source_size"] == cand["size"]:
                try:
                    old_meta = json.loads(old["meta_json"] or "{}")
                except ValueError:
                    old_meta = {}
                unchanged = bool(
                    old_meta.get("files") == cand["files"] and old_meta.get("exe_count") == cand["exe_count"]
                )
            if unchanged:
                stats["unchanged"] += 1
                continue
            meta = {
                "files": cand["files"],
                "exe_count": cand["exe_count"],
                "exe_hint": cand["exe_hint"],
                "is_root": rel == ".",
            }
            fields = {
                "title": cand["title"],
                "path": cand["path"],
                "folder_path": cand["folder_path"],
                "kind": "game_folder",
                "size_bytes": cand["size"],
                "source_mtime": cand["mtime"],
                "source_size": cand["size"],
                "thumb_file": old["thumb_file"] if old else None,
                "meta": meta,
            }
            item_id, created = self._upsert_item(source, old, rel, fields, cover_changed=False)
            if created and shared_folder_tags:
                self._inherit_folder_tags(source, item_id, fields["folder_path"], shared_folder_tags)
            stats["added" if created else "updated"] += 1
            self._bump_revision()
        for rel, old in existing.items():
            if rel not in seen:
                self._delete_item_row(old["id"])
                stats["removed"] += 1
        self._update_scan(done=len(cands))
        return stats

    # ------------------------------------------------------------------ novel
    def _discover_novels(self, source: sqlite3.Row) -> list[dict[str, Any]]:
        root = source["path"]
        found: list[dict[str, Any]] = []
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = sorted([d for d in dirnames if not _skip_dir(d)], key=natural_key)
            for name in sorted(filenames, key=natural_key):
                if name.startswith(".") or os.path.splitext(name)[1].lower() not in NOVEL_EXTS:
                    continue
                full = os.path.join(dirpath, name)
                try:
                    st = os.stat(full)
                except OSError:
                    continue
                if not os.path.isfile(full):
                    continue
                found.append({
                    "rel_path": os.path.relpath(full, root),
                    "title": (os.path.splitext(name)[0].strip() or name),
                    "path": full,
                    "folder_path": dirpath,
                    "size": st.st_size,
                    "mtime": st.st_mtime,
                })
                if len(found) % 40 == 0:
                    self._update_scan(total=len(found), current=f"已发现 {len(found)} 本小说…")
            self._check_cancelled(source["id"])
        found.sort(key=lambda c: natural_key(c["rel_path"]))
        return found

    def _scan_novels(self, source: sqlite3.Row) -> dict[str, int]:
        source_id = source["id"]
        existing = self._existing_items(source_id)
        shared_folder_tags = self._build_folder_tag_inheritance(source, existing)
        cands = self._discover_novels(source)
        self._update_scan(phase="scanning", total=len(cands), done=0, current="")
        stats = {"added": 0, "updated": 0, "removed": 0, "unchanged": 0, "errors": 0}
        seen: set[str] = set()

        for idx, cand in enumerate(cands, 1):
            self._check_cancelled(source_id)
            rel = cand["rel_path"]
            seen.add(rel)
            self._update_scan(done=idx - 1, current=os.path.basename(cand["path"]))
            old = existing.get(rel)
            unchanged = bool(
                old and old["source_mtime"] == cand["mtime"] and old["source_size"] == cand["size"]
                and old["kind"] == "novel_txt"
            )
            if unchanged:
                stats["unchanged"] += 1
                continue
            fields = {
                "title": cand["title"],
                "path": cand["path"],
                "folder_path": cand["folder_path"],
                "kind": "novel_txt",
                "size_bytes": cand["size"],
                "source_mtime": cand["mtime"],
                "source_size": cand["size"],
                "thumb_file": None,
                "meta": {},
            }
            item_id, created = self._upsert_item(source, old, rel, fields, cover_changed=False)
            if created and shared_folder_tags:
                self._inherit_folder_tags(source, item_id, fields["folder_path"], shared_folder_tags)
            stats["added" if created else "updated"] += 1
            self._bump_revision()

        for rel, old in existing.items():
            if rel not in seen:
                self._delete_item_row(old["id"])
                stats["removed"] += 1
        self._update_scan(done=len(cands))
        return stats


def sys_platform() -> str:
    import sys

    return sys.platform
