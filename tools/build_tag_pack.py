"""Build the bundled full nhentai tag library from open metadata (no filtering).

Source: https://github.com/l2studio/nhentai-tags (Apache-2.0, snapshot 2022-08-04)
  - assets/generated.artists.ts    -> 作者 author
  - assets/generated.characters.ts -> 角色 character
  - assets/generated.tags.ts       -> 行为 act
  - assets/generated.parodies.ts   -> 原作 parody
  - assets/generated.groups.ts     -> 社团 group
  - assets/nhentai-tags.json       -> 中文译名（按 id 对应；没有译名时使用原名）
Output: backend/data/nhentai_tag_pack.json

Every entry from the five generated lists is kept as-is (no popularity cut,
no content filtering, no truncation). Duplicate names are kept in the file;
the import step skips only exact (name, group) duplicates because of the
database uniqueness rule.

Refresh when you want a newer snapshot:
    python tools/build_tag_pack.py
"""
from __future__ import annotations

import json
import os
import re
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "backend", "data", "nhentai_tag_pack.json")
CACHE = os.environ.get("TEMP") or os.environ.get("TMP") or "."

SOURCES = [
    ("author", "artists"),
    ("character", "characters"),
    ("act", "tags"),
    ("parody", "parodies"),
    ("group", "groups"),
]

BASE = "https://cdn.jsdelivr.net/gh/l2studio/nhentai-tags@main/assets"
URLS = {key: f"{BASE}/generated.{key}.ts" for _, key in SOURCES}
URLS["zh"] = f"{BASE}/nhentai-tags.json"

ENTRY_RE = re.compile(
    r"(?:'((?:[^'\\]|\\.)*)'|([A-Za-z0-9_$.\-]+))\s*:\s*\{\s*id:\s*(\d+),\s*text:\s*'((?:[^'\\]|\\.)*)',\s*count:\s*(\d+)\s*\}"
)


def fetch_text(key: str) -> str:
    local_name = "nh_all.json" if key == "zh" else f"nh_{key}.ts"
    local = os.path.join(CACHE, local_name)
    if os.path.exists(local) and os.path.getsize(local) > 1000:
        with open(local, encoding="utf-8") as fp:
            return fp.read()
    req = urllib.request.Request(URLS[key], headers={"User-Agent": "MediaShelf-tag-pack/2.0"})
    with urllib.request.urlopen(req, timeout=180) as resp:
        return resp.read().decode("utf-8")


def parse_ts(text: str) -> list[dict]:
    rows = []
    for line in text.splitlines():
        m = ENTRY_RE.search(line)
        if not m:
            continue
        key = m.group(1) if m.group(1) is not None else m.group(2)
        raw = m.group(4)
        try:
            text_val = json.loads('"' + raw.replace('"', '\\"') + '"')
        except Exception:
            text_val = raw.replace("\\'", "'")
        rows.append({
            "id": int(m.group(3)),
            "key": key.replace("\\'", "'"),
            "text": text_val,
            "count": int(m.group(5)),
        })
    return rows


def clean_display(name: str) -> str:
    return re.sub(r"\s+", " ", str(name or "")).strip().lstrip("#").strip()


def main() -> None:
    zh = json.loads(fetch_text("zh"))
    groups: dict[str, list[dict]] = {}
    for group, source_key in SOURCES:
        rows = parse_ts(fetch_text(source_key))
        picked: list[dict] = []
        for row in rows:
            translated = zh.get(str(row["id"]))
            name = clean_display(translated or row["text"])
            if not name:
                name = clean_display(row["key"])
            if not name:
                continue
            if len(name) > 120:
                print(f"WARNING: name > 120 chars in {group}: {name!r}")
                name = name[:120]
            picked.append({"name": name, "count": int(row["count"])})
        groups[group] = picked
        print(f"{group}: {len(picked)} entries")

    pack = {
        "source": "nhentai.net 全量标签快照（l2studio/nhentai-tags，Apache-2.0，2022-08-04；中文译名 CC BY-SA 3.0）",
        "updated": "2022-08-04",
        "note": "全量未过滤：作者 / 角色 / 行为 / 原作 / 社团；启动时自动导入本地标签库。",
        "counts": {g: len(v) for g, v in groups.items()},
        "groups": groups,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as fp:
        json.dump(pack, fp, ensure_ascii=False, separators=(",", ":"))
    total = sum(len(v) for v in groups.values())
    print("total", total, "wrote", OUT, os.path.getsize(OUT), "bytes")


if __name__ == "__main__":
    main()
