"""按视频文件名自动补全「角色 + 所属作品」标签（仅视频分类，不看视频内容）。

用法（在 D:\\MediaShelf 目录下）：
    .venv\\Scripts\\python.exe tools\\auto_tag_videos.py            # 预览会补哪些标签，不写入
    .venv\\Scripts\\python.exe tools\\auto_tag_videos.py --apply    # 正式写入数据库
    .venv\\Scripts\\python.exe tools\\auto_tag_videos.py --apply --source-id 3

规则：
  - 只读取视频条目的文件名（path 的文件名，不含扩展名），匹配角色名
    （中文 / 日文 / 罗马音 / 英文别名，别名表见 backend/data/character_works.json；
     `backend/chartags.py` 负责匹配逻辑与上下文消歧）。
  - 没有识别到角色名的视频直接跳过。
  - 为命中的每个角色添加「角色」标签，并添加该角色所属作品的「原作」标签；
    初音未来及其衍生角色、其他虚拟歌手统一归入 VOCALOID。
  - 只追加标签，不删除任何已有标签（手动打的标签保持不变）。
  - 扫描视频来源时后端也会自动执行同样的补标签逻辑。
"""
from __future__ import annotations

import argparse
import json
import logging
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from backend.db import close_all  # noqa: E402
from backend.library import Library  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="按视频文件名自动添加角色 / 作品标签")
    parser.add_argument("--data-dir", default=os.path.join(ROOT, "data"), help="数据目录（默认：软件目录下的 data）")
    parser.add_argument("--apply", action="store_true", help="正式写入数据库；不加时只预览")
    parser.add_argument("--source-id", type=int, default=None, help="只处理某个视频来源（可选）")
    parser.add_argument("--item-id", type=int, action="append", default=None, help="只处理指定视频条目，可重复传入")
    parser.add_argument("--preview", type=int, default=30, help="预览时最多列出多少条命中视频（默认 30）")
    parser.add_argument("--json", action="store_true", help="输出完整 JSON 报告")
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(message)s")
    lib = Library(args.data_dir)
    try:
        report = lib.auto_tag_videos(
            item_ids=args.item_id,
            source_id=args.source_id,
            dry_run=not args.apply,
        )
    finally:
        close_all()

    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0

    mode = "正式写入" if args.apply else "预览（未写入，加 --apply 才会写入）"
    print(f"[{mode}] 视频 {report['total']} 个，文件名命中角色 {report['matched']} 个，未命中已跳过 {report['skipped']} 个")
    works = report.get("works") or {}
    if works:
        print("作品分布：" + "、".join(f"{w} {n}" for w, n in list(works.items())[:18]))
    chars = report.get("characters") or {}
    if chars:
        print("角色命中 Top 30：" + "、".join(f"{c} {n}" for c, n in list(chars.items())[:30]))
    if args.apply:
        print(f"新增标签 {report['tags_created']} 个，写入标签关联 {report['links_added']} 条，涉及视频 {report['items_changed']} 个")
        new_tags = report.get("new_tags") or []
        if new_tags:
            print("本次新建标签：" + "、".join(f"{t['name']}({'角色' if t['group'] == 'character' else '原作'})" for t in new_tags[:40]))
        changed = [it for it in report.get("items") or [] if it.get("added")]
        if changed:
            print(f"\n已补标签的视频（{len(changed)} 个，最多显示 60 个）：")
            for it in changed[:60]:
                print(f"  [{it['id']}] {it['title'][:58]}  =>  {' / '.join(it['characters'])}  →  {' / '.join(it['works'])}")
            if len(changed) > 60:
                print(f"  … 其余 {len(changed) - 60} 个已写入，可加 --json 查看完整报告")
    else:
        items = report.get("items") or []
        if items:
            print(f"\n将会补标签的视频（{len(items)} 个，最多显示 {args.preview} 个）：")
            for it in items[: max(0, args.preview)]:
                print(f"  [{it['id']}] {it['title'][:58]}  =>  {' / '.join(it['characters'])}  →  {' / '.join(it['works'])}")
            if len(items) > args.preview:
                print(f"  … 其余 {len(items) - args.preview} 个可用 --preview 或 --json 查看")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
