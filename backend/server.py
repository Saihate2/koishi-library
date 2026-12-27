"""Flask API layer for 次元柜 (MediaShelf)."""
from __future__ import annotations

import logging
import os
import time
from typing import Any

from flask import Flask, jsonify, make_response, request, send_file, send_from_directory
from werkzeug.exceptions import HTTPException

from .library import Library, LibraryError

log = logging.getLogger("media_shelf.server")


def _pick_folder_with_tk() -> str:
    """Native-ish folder picker used when the app runs in a normal browser."""
    import tkinter as tk
    from tkinter import filedialog

    root = tk.Tk()
    try:
        root.withdraw()
        root.attributes("-topmost", True)
        root.update()
        selected = filedialog.askdirectory(parent=root, title="选择文件夹", mustexist=True)
        return selected or ""
    finally:
        try:
            root.destroy()
        except Exception:
            pass


def create_app(library: Library, static_dir: str) -> Flask:
    app = Flask(__name__, static_folder=static_dir, static_url_path="/static")
    app.json.ensure_ascii = False
    app.config["MAX_CONTENT_LENGTH"] = 16 * 1024 * 1024
    app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0
    app.config["LAST_HEARTBEAT"] = time.time()
    app.config["ALLOW_FALLBACK_PICKER"] = True
    app.config["PAGE_READY_EVENT"] = None
    app.config["SHELF_LIBRARY"] = library

    # ------------------------------------------------------------------ hooks
    @app.after_request
    def _headers(response):
        if request.path.startswith("/api/"):
            if "/cover" in request.path:
                response.headers.setdefault("Cache-Control", "public, max-age=31536000, immutable")
            elif "/thumb/" in request.path:
                response.headers["Cache-Control"] = "private, max-age=3600"
            else:
                response.headers["Cache-Control"] = "no-store"
        elif request.path == "/" or request.path.startswith("/static/") or request.path.startswith(("/reader/", "/novel/")):
            response.headers["Cache-Control"] = "no-cache"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @app.errorhandler(LibraryError)
    def _handle_library_error(exc: LibraryError):
        return jsonify({"error": exc.message}), exc.status

    @app.errorhandler(413)
    def _handle_too_large(_exc):
        return jsonify({"error": "图片太大了，请选择 16MB 以内的图片"}), 413

    @app.errorhandler(Exception)
    def _handle_unexpected(exc):
        if isinstance(exc, HTTPException):
            if request.path.startswith("/api/"):
                return jsonify({"error": exc.description or exc.name}), exc.code or 500
            return exc
        log.exception("Unhandled error on %s %s", request.method, request.path)
        return jsonify({"error": f"服务器开小差了：{exc}"}), 500

    def body() -> dict[str, Any]:
        data = request.get_json(silent=True)
        return data if isinstance(data, dict) else {}

    # ------------------------------------------------------------------ pages
    @app.get("/")
    def index():
        return send_from_directory(static_dir, "index.html")

    @app.get("/reader/<int:item_id>")
    def comic_reader(item_id: int):
        return send_from_directory(static_dir, "reader.html")

    @app.get("/novel/<int:item_id>")
    def novel_reader(item_id: int):
        return send_from_directory(static_dir, "novel.html")

    @app.get("/api/health")
    def health():
        return jsonify({"ok": True, "name": "閉じた恋の瞳"})

    @app.post("/api/heartbeat")
    def heartbeat():
        app.config["LAST_HEARTBEAT"] = time.time()
        ready = app.config.get("PAGE_READY_EVENT")
        if ready is not None:
            ready.set()
        return jsonify({"ok": True})

    # ---------------------------------------------------------------- library
    @app.get("/api/library")
    def get_library():
        return jsonify(library.get_library_snapshot())

    @app.get("/api/scan/status")
    def scan_status():
        scan = library.get_scan_state()
        return jsonify({"scan": scan, "revision": scan["revision"]})

    @app.post("/api/pick-folder")
    def pick_folder():
        if not app.config.get("ALLOW_FALLBACK_PICKER", True):
            return jsonify({"error": "当前环境不支持系统文件夹选择框，请直接粘贴路径"}), 400
        try:
            path = _pick_folder_with_tk()
        except Exception as exc:  # pragma: no cover - GUI fallback
            log.warning("Folder picker failed: %s", exc)
            return jsonify({"error": "无法弹出系统文件夹选择框，请直接粘贴路径"}), 500
        return jsonify({"path": path})

    # ---------------------------------------------------------------- sources
    @app.post("/api/sources")
    def add_source():
        data = body()
        source = library.add_source(str(data.get("path", "")), str(data.get("category", "")))
        return jsonify({"source": source, "scan": library.get_scan_state()}), 201

    @app.post("/api/sources/<int:source_id>/rescan")
    def rescan_source(source_id: int):
        data = body()
        scan = library.rescan_source(source_id, force_thumbs=bool(data.get("force_thumbs")))
        return jsonify({"scan": scan})

    @app.post("/api/scan/all")
    def rescan_all():
        data = body()
        scan = library.rescan_all(force_thumbs=bool(data.get("force_thumbs")))
        return jsonify({"scan": scan})

    @app.post("/api/videos/auto-tag")
    def auto_tag_videos():
        data = body()
        result = library.auto_tag_videos(dry_run=bool(data.get("dry_run")))
        return jsonify(result)

    @app.delete("/api/sources/<int:source_id>")
    def delete_source(source_id: int):
        result = library.delete_source(source_id)
        return jsonify({"result": result, "scan": library.get_scan_state()})

    # ------------------------------------------------------------------- tags
    @app.post("/api/tags")
    def create_tag():
        data = body()
        tag = library.create_tag(str(data.get("name", "")), data.get("color"), data.get("group"))
        return jsonify({"tag": tag}), 201

    @app.patch("/api/tags/<int:tag_id>")
    def update_tag(tag_id: int):
        data = body()
        tag = library.update_tag(tag_id, data.get("name"), data.get("color"), data.get("group"))
        return jsonify({"tag": tag})

    @app.delete("/api/tags/<int:tag_id>")
    def delete_tag(tag_id: int):
        result = library.delete_tag(tag_id)
        return jsonify(result)

    @app.post("/api/tags/import")
    def import_tags():
        data = body()
        return jsonify(library.import_tags(data.get("tags")))

    @app.get("/api/tag-library")
    def tag_library():
        return jsonify(library.get_tag_library())

    # ------------------------------------------------------------------ items
    @app.put("/api/items/<int:item_id>/tags")
    def set_item_tags(item_id: int):
        data = body()
        tag_ids = data.get("tag_ids", [])
        if not isinstance(tag_ids, list):
            raise LibraryError("标签参数不正确")
        item = library.set_item_tags(item_id, tag_ids)
        return jsonify({"item": item})

    @app.post("/api/items/tags/bulk")
    def bulk_add_item_tags():
        data = body()
        result = library.bulk_add_tags(data.get("item_ids"), data.get("tag_ids"))
        return jsonify(result)

    @app.post("/api/items/tags/bulk-remove")
    def bulk_remove_item_tags():
        data = body()
        result = library.bulk_remove_tags(data.get("item_ids"), data.get("tag_ids"))
        return jsonify(result)

    @app.patch("/api/items/<int:item_id>")
    def update_item(item_id: int):
        data = body()
        item = library.update_item_title(item_id, data.get("title"))
        return jsonify({"item": item})

    @app.post("/api/items/<int:item_id>/cover")
    def upload_cover(item_id: int):
        upload = request.files.get("file")
        if upload is None:
            raise LibraryError("请选择一张图片作为封面")
        raw = upload.read()
        item = library.set_item_cover(item_id, raw)
        return jsonify({"item": item})

    @app.delete("/api/items/<int:item_id>/cover")
    def reset_cover(item_id: int):
        item = library.reset_item_cover(item_id)
        return jsonify({"item": item})

    @app.post("/api/items/<int:item_id>/cover/regenerate")
    def regenerate_cover(item_id: int):
        item = library.regenerate_item_cover(item_id)
        return jsonify({"item": item})

    @app.get("/api/items/<int:item_id>/novel")
    def item_novel(item_id: int):
        return jsonify(library.get_novel_content(item_id))

    @app.get("/api/items/<int:item_id>/pages")
    def item_pages(item_id: int):
        return jsonify(library.get_comic_pages(item_id))

    @app.get("/api/items/<int:item_id>/page/<int:index>")
    def item_page(item_id: int, index: int):
        source, mime, _name = library.get_comic_page_source(item_id, index)
        return send_file(source, mimetype=mime, conditional=True, max_age=0)

    @app.get("/api/items/<int:item_id>/thumb/<int:index>")
    def item_thumb(item_id: int, index: int):
        size = request.args.get("s", default=160, type=int)
        data, mime = library.get_comic_thumbnail(item_id, index, size)
        resp = make_response(data)
        resp.headers["Content-Type"] = mime
        return resp

    @app.get("/api/items/<int:item_id>/cover")
    def item_cover(item_id: int):
        path = library.cover_file_for(item_id)
        if not path:
            return jsonify({"error": "暂无封面"}), 404
        return send_file(path, mimetype="image/jpeg", conditional=True, max_age=31536000)

    @app.post("/api/items/<int:item_id>/open")
    def open_item(item_id: int):
        return jsonify(library.open_item(item_id))

    @app.post("/api/items/<int:item_id>/reveal")
    def reveal_item(item_id: int):
        return jsonify(library.reveal_item(item_id))

    return app
