"""Fetch cover art for 黄油 (game) entries by searching store pages.

Sources (in order):
  1. RJ code inside the folder/title -> DLsite product page (og:image)
  2. DLsite keyword search  (https://www.dlsite.com/maniax/fsr/...)
  3. Steam store search     (store.steampowered.com/api/storesearch)
  4. VNDB search API        (api.vndb.org/kana/vn)

Only high-confidence title matches are accepted; anything uncertain is left
blank on purpose. Titles whose names clearly point to school-age / minor
themes are skipped entirely.

Usage:
  python tools/fetch_covers.py --search-only --limit 20
  python tools/fetch_covers.py --apply                 # downloads + uploads
  python tools/fetch_covers.py --apply --ids 5,6,7     # only specific ids

Covers are uploaded through the running local service
(http://127.0.0.1:17321/api/items/<id>/cover), so the desktop page picks them
up immediately. A DB backup is written before uploading.
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import difflib
import gzip
import html as htmllib
import io
import json
import os
import re
import sqlite3
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DB_PATH = ROOT / "data" / "library.db"
CACHE_DIR = ROOT / "_cover_cache"
REPORT_PATH = ROOT / "_cover_cache" / "report.json"
BASE = "http://127.0.0.1:17321"
UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

# Clear school-age / minor-coded markers: do not fetch covers for these.
UNSAFE_RE = re.compile(
    r"(JK|女子高生|女子中生|小学生|中学生|高校生|学園|校园|校園|従妹|ロリ|ショタ|"
    r"幼女|幼児|メスガキ|少年|男の子|孩子|儿童|兒童|正太|魔法少女|風紀委員|風紀委员会|"
    r"生徒|授業|教室|学級|担任|給食|ランドセル|HIGHSCHOOL|HIGH\s*SCHOOL|"
    r"loli|shota|school\s*girl)",
    re.I,
)

# Version / release tags that are not part of the title.
VERSION_RE = re.compile(
    r"(?:ver\.?|v)\s*\d+(?:[._]\d+)*[a-z]?(?:\s*[-_ ]?(?:prc|rc|beta|alpha)\d*)?", re.I
)
NOISE_RE = re.compile(
    r"(官方中文版|正體中文版|繁体中文版|簡體中文版|简体中文版|官方中文|中文版|汉化版|漢化版|"
    r"漢化|汉化|精翻|机翻|機翻|含攻略|製品版|制品版|DL版|体验版|体験版|BOKIBOKI中文版|"
    r"官方繁中|繁中版|中文|汉化|步兵版|无修版|無修版)",
    re.I,
)


def clean_text(s: str) -> str:
    s = unicodedata.normalize("NFKC", str(s or ""))
    # drop bracketed tags like [150828] [RJ161756] [クロックサンド] 【GORPG】
    s = re.sub(r"\[[^\]]*\]", " ", s)
    s = re.sub(r"【[^】]*】", " ", s)
    # remove version strings and localisation tags
    s = VERSION_RE.sub(" ", s)
    s = NOISE_RE.sub(" ", s)
    # drop dangling separators / parentheses left empty
    s = re.sub(r"[\(（]\s*[\)）]", " ", s)
    s = s.replace("_", " ").replace("\u3000", " ")
    s = re.sub(r"\s+", " ", s).strip(" -_~～・:：/|")
    return s.strip()


def variants(raw: str) -> list[str]:
    """Ordered list of search queries, from most to least literal."""
    base = clean_text(raw)
    out: list[str] = []

    def add(x: str):
        x = re.sub(r"\s+", " ", x).strip(" -_~～・:：/|")
        if x and x not in out:
            out.append(x)

    add(base)
    # drop leading "0.0" style numbering
    m = re.match(r"^[\d.]+(?=[^\d.\s])", base)
    if m and len(base) - len(m.group(0)) >= 3:
        add(base[m.end():])
    # split title and subtitle at wave dash / long dash
    for sep in ("～", "~", "〜"):
        if sep in base:
            head, _, tail = base.partition(sep)
            add(head)
            add(tail)
            break
    # latin prefix of a mixed CJK title (e.g. "Meltys Quest 梅露缇丝的冒险")
    m = re.match(r"^([A-Za-z0-9][A-Za-z0-9 '\-:!&.,]*?)\s*[\u3040-\u30ff\u4e00-\u9fff]", base)
    if m and len(m.group(1).strip()) >= 3:
        add(m.group(1))
    # CJK part of a mixed title
    m = re.search(r"[\u3040-\u30ff\u4e00-\u9fff][^\u0000-\u007f]*$", base)
    if m and len(m.group(0)) >= 3 and m.group(0) != base:
        add(m.group(0))
    # "A - B - C": try the first and the longest segment
    if " - " in base:
        segs = [x.strip() for x in base.split(" - ") if x.strip()]
        if len(segs) > 1:
            add(max(segs, key=len))
            add(segs[0])
    return out[:5]


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKC", s or "").lower()
    s = re.sub(r"[\s\[\]【】()（）「」『』〈〉《》~～〜\-_/\\|:：;；,，.。!?！？'\"“”’・★☆♥♡&+]", "", s)
    return s


def sim(a: str, b: str) -> float:
    na, nb = norm(a), norm(b)
    if not na or not nb:
        return 0.0
    if na == nb:
        return 1.0
    r = difflib.SequenceMatcher(None, na, nb).ratio()
    short, long_ = (na, nb) if len(na) <= len(nb) else (nb, na)
    suffix = long_[len(short):] if long_.startswith(short) else None
    # "X" must not be matched to its sequel / DLC ("X2", "X II", "X DLC ...").
    if suffix is not None and re.match(
        r"^(?:dlc|ii(?![a-z])|iii|iv|外伝|外传|続編|続编|アペンド|append|fanbook|after|ex(?![a-z])|(?!3d)\d)",
        suffix,
    ):
        return r * 0.5
    # Store titles are usually the short title plus a long subtitle
    # ("～...～" / "-...-"): an exact long prefix is the same work.
    if suffix is not None and len(short) >= 5:
        return max(r, 0.93)
    ratio = len(short) / len(long_)
    if len(short) >= 4 and ratio >= 0.55 and short in long_:
        r = max(r, 0.9 + 0.09 * ratio)
    return r


def http_get(url: str, timeout: int = 25, retries: int = 2) -> bytes | None:
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(
                url,
                headers={
                    "User-Agent": UA,
                    "Accept": "*/*",
                    "Accept-Language": "ja,en;q=0.8,zh-CN;q=0.6",
                    "Accept-Encoding": "gzip",
                },
            )
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = resp.read()
                if resp.headers.get("Content-Encoding") == "gzip":
                    data = gzip.decompress(data)
                return data
        except Exception as exc:  # noqa: BLE001
            if attempt >= retries:
                log(f"GET fail {url[:110]} :: {type(exc).__name__} {exc}")
                return None
            time.sleep(1.5 * (attempt + 1))
    return None


def http_post_json(url: str, payload: dict, timeout: int = 25, retries: int = 2):
    data = json.dumps(payload).encode("utf-8")
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(
                url,
                data=data,
                method="POST",
                headers={
                    "User-Agent": UA,
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                    "Accept-Encoding": "gzip",
                },
            )
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read()
                if resp.headers.get("Content-Encoding") == "gzip":
                    raw = gzip.decompress(raw)
                return json.loads(raw.decode("utf-8"))
        except Exception as exc:  # noqa: BLE001
            if attempt >= retries:
                log(f"POST fail {url[:80]} :: {type(exc).__name__} {exc}")
                return None
            time.sleep(1.5 * (attempt + 1))
    return None


def log(msg: str):
    print(msg, flush=True)


# --------------------------------------------------------------------------- DLsite
def dl_product_by_rj(rj: str) -> dict | None:
    url = f"https://www.dlsite.com/maniax/work/=/product_id/{rj}.html"
    raw = http_get(url)
    if not raw:
        return None
    page = raw.decode("utf-8", "ignore")
    og = re.search(r'<meta[^>]+property="og:image"[^>]+content="([^"]+)"', page)
    title_m = re.search(r"<title>(.*?)</title>", page, re.S)
    if not og or "img_main" not in og.group(1):
        return None
    title = htmllib.unescape(title_m.group(1)) if title_m else ""
    title = re.sub(r"^【[^】]*】", "", title)
    title = re.sub(r"\s*[|｜]\s*DLsite.*$", "", title).strip()
    return {"source": "dlsite-rj", "rj": rj, "title": title, "img": og.group(1)}


def dl_search(query: str) -> list[dict]:
    url = (
        "https://www.dlsite.com/maniax/fsr/=/language/jp/keyword/"
        + urllib.parse.quote_plus(query)
    )
    raw = http_get(url)
    if not raw:
        return []
    page = raw.decode("utf-8", "ignore")
    out = []
    chunks = page.split('data-list_item_product_id="')[1:]
    for ch in chunks[:40]:
        rj = ch.split('"', 1)[0]
        if not re.fullmatch(r"RJ\d{6,8}", rj):
            continue
        blk = ch[:4200]
        tm = re.search(r'data-component="search-result-title-link"[^>]*>([^<]+)</a>', blk)
        im = re.search(r"//img\.dlsite\.jp/modpub/images2/work/doujin/[^\"'\s]+?_img_main\.jpg", blk)
        if not tm or not im:
            continue
        out.append(
            {
                "source": "dlsite",
                "rj": rj,
                "title": htmllib.unescape(tm.group(1)).strip(),
                "img": "https:" + im.group(0),
            }
        )
    return out


# --------------------------------------------------------------------------- Steam
def steam_cover(appid: int) -> str:
    return f"https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/{appid}/header.jpg"


def steam_search(query: str) -> list[dict]:
    out: list[dict] = []
    seen: set[int] = set()
    for lang, cc in (("english", "US"), ("schinese", "CN")):
        qs = urllib.parse.urlencode({"term": query, "l": lang, "cc": cc})
        raw = http_get("https://store.steampowered.com/api/storesearch/?" + qs, timeout=20)
        if not raw:
            continue
        try:
            data = json.loads(raw.decode("utf-8", "ignore"))
        except Exception:  # noqa: BLE001
            continue
        for it in (data.get("items") or [])[:10]:
            try:
                appid = int(it.get("id"))
            except (TypeError, ValueError):
                continue
            if appid in seen:
                continue
            seen.add(appid)
            out.append(
                {
                    "source": "steam",
                    "id": appid,
                    "title": str(it.get("name") or "").strip(),
                    "img": steam_cover(appid),
                }
            )
    return out


# --------------------------------------------------------------------------- VNDB
def vndb_search(query: str) -> list[dict]:
    payload = {
        "filters": ["search", "=", query],
        "fields": "title,alttitle,aliases,image.url",
        "results": 6,
    }
    data = http_post_json("https://api.vndb.org/kana/vn", payload, timeout=20)
    if not data:
        return []
    out = []
    for it in data.get("results") or []:
        img = (it.get("image") or {}).get("url")
        if not img:
            continue
        names = [it.get("title") or "", it.get("alttitle") or ""]
        aliases = it.get("aliases") or []
        if isinstance(aliases, str):
            aliases = [aliases]
        out.append(
            {
                "source": "vndb",
                "id": it.get("id"),
                "title": it.get("title") or "",
                "alt": it.get("alttitle") or "",
                "aliases": names + [a for a in aliases if isinstance(a, str)],
                "img": img.replace("http://", "https://"),
            }
        )
    return out


def best_match(query: str, targets: list[str], cands: list[dict], threshold: float) -> dict | None:
    """Pick the best candidate, scoring against the ORIGINAL title forms only.

    `query` is just the search term used to find candidates; a short generic
    query variant must never be enough on its own to accept a candidate.
    """
    best = None
    for c in cands:
        names = [c.get("title", "")] + [x for x in (c.get("aliases") or [])]
        if c.get("alt"):
            names.append(c["alt"])
        score = 0.0
        for nm in names:
            if not nm:
                continue
            for t in targets:
                if not t:
                    continue
                score = max(score, sim(t, nm))
                score = max(score, sim(t, clean_text(nm)))
        if best is None or score > best[0]:
            best = [score, c]
    if best and best[0] >= threshold:
        return {**best[1], "score": round(best[0], 3), "query": query}
    return None


def resolve_one(row: dict) -> dict:
    """Return match dict or {'id':..,'skip':reason} / {'id':..,'none':True}."""
    title = row["title"]
    folder = os.path.basename(str(row["folder_path"] or "").rstrip("\\/"))
    raw = title or folder
    if UNSAFE_RE.search(raw) or UNSAFE_RE.search(folder):
        return {"id": row["id"], "skip": "unsafe-name"}
    queries = variants(raw)
    if folder and clean_text(folder) not in queries:
        queries.append(clean_text(folder))
    queries = [q for q in queries if len(norm(q)) >= 2]
    if not queries:
        return {"id": row["id"], "skip": "no-query"}
    # Full title forms only (not the shortened query variants) are used to
    # judge whether a candidate is really the same work.
    targets = []
    for t in (raw, clean_text(raw), folder, clean_text(folder)):
        if t and norm(t) not in {norm(x) for x in targets}:
            targets.append(t)
    targets = [t for t in targets if len(norm(t)) >= 2]

    # 1) explicit RJ code in title / folder
    m = re.search(r"RJ\d{6,8}", f"{title} {folder} {row['path']}", re.I)
    if m:
        rj = m.group(0).upper()
        prod = dl_product_by_rj(rj)
        if prod:
            # trust the RJ code; sanity-check title only loosely
            sc = max([sim(t, prod["title"]) for t in targets] + [sim(raw, prod["title"])])
            if sc >= 0.35 or rj.upper() in raw.upper():
                prod["score"] = round(max(sc, 0.99 if rj.upper() in raw.upper() else sc), 3)
                prod["query"] = f"RJ:{rj}"
                return {**prod, "id": row["id"]}

    # 2) DLsite keyword search
    for q in queries[:3]:
        cands = dl_search(q)
        hit = best_match(q, targets, cands, 0.80)
        if hit:
            return {**hit, "id": row["id"], "cand_id": hit.get("id")}
        time.sleep(0.15)

    # 3) Steam search
    for q in queries[:3]:
        cands = steam_search(q)
        hit = best_match(q, targets, cands, 0.86)
        if hit:
            return {**hit, "id": row["id"], "cand_id": hit.get("id")}
        time.sleep(0.1)

    # 4) VNDB
    for q in queries[:2]:
        cands = vndb_search(q)
        hit = best_match(q, targets, cands, 0.90)
        if hit:
            return {**hit, "id": row["id"], "cand_id": hit.get("id")}
        time.sleep(0.4)

    return {"id": row["id"], "none": True, "queries": queries[:3]}


def load_games(ids: set[int] | None = None) -> list[dict]:
    conn = sqlite3.connect(f"file:{DB_PATH}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    rows = conn.execute(
        "SELECT id, title, custom_title, path, folder_path, thumb_file, custom_cover "
        "FROM items WHERE category = 'game' ORDER BY id"
    ).fetchall()
    conn.close()
    out = []
    for r in rows:
        if r["custom_cover"] or r["thumb_file"]:
            continue
        if ids is not None and r["id"] not in ids:
            continue
        out.append(dict(r))
    return out


def upload_cover(item_id: int, img_bytes: bytes, filename: str) -> bool:
    boundary = "----ms" + uuid.uuid4().hex
    body = io.BytesIO()
    body.write(f"--{boundary}\r\n".encode())
    body.write(
        f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'.encode()
    )
    body.write(b"Content-Type: image/jpeg\r\n\r\n")
    body.write(img_bytes)
    body.write(f"\r\n--{boundary}--\r\n".encode())
    req = urllib.request.Request(
        f"{BASE}/api/items/{item_id}/cover",
        data=body.getvalue(),
        method="POST",
        headers={
            "Content-Type": f"multipart/form-data; boundary={boundary}",
            "Content-Length": str(len(body.getvalue())),
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=40) as resp:
            txt = resp.read().decode("utf-8", "ignore")
            ok = resp.status in (200, 201)
            if ok:
                log(f"  uploaded {item_id} ({len(img_bytes)//1024} KB)")
            return ok
    except Exception as exc:  # noqa: BLE001
        log(f"  upload failed {item_id}: {type(exc).__name__} {exc}")
        return False


def ensure_backup():
    import datetime
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    dst = ROOT / "data" / f"library.db.bak-before-covers-{stamp}"
    if not dst.exists():
        src = sqlite3.connect(str(DB_PATH))
        out = sqlite3.connect(str(dst))
        with out:
            src.backup(out)
        out.close()
        src.close()
        log(f"DB backup -> {dst}")
    return dst


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--search-only", action="store_true")
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--ids", default="")
    ap.add_argument("--workers", type=int, default=4)
    args = ap.parse_args()

    ids = {int(x) for x in args.ids.split(",") if x.strip()} if args.ids else None
    CACHE_DIR.mkdir(exist_ok=True)
    games = load_games(ids)
    if args.limit:
        games = games[: args.limit]
    log(f"to resolve: {len(games)} games without covers")

    results: dict[str, dict] = {}
    if REPORT_PATH.exists():
        try:
            results = json.loads(REPORT_PATH.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            results = {}

    todo = [g for g in games if str(g["id"]) not in results or args.ids]
    t0 = time.time()
    with cf.ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(resolve_one, g): g for g in todo}
        done = 0
        for fut in cf.as_completed(futs):
            g = futs[fut]
            try:
                res = fut.result()
            except Exception as exc:  # noqa: BLE001
                res = {"id": g["id"], "error": f"{type(exc).__name__}: {exc}"}
            res["orig_title"] = g["title"]
            if "title" not in res:
                res["title"] = ""
            results[str(g["id"])] = res
            done += 1
            tag = res.get("source") or ("skip" if res.get("skip") else "none")
            if res.get("source"):
                log(f"[{done}/{len(todo)}] {g['id']} {tag} {res.get('score')} :: {g['title'][:34]} => {res.get('title','')[:44]}")
            elif done % 10 == 0 or res.get("error"):
                log(f"[{done}/{len(todo)}] {g['id']} {tag} :: {g['title'][:36]} {res.get('error','')}")
    REPORT_PATH.write_text(json.dumps(results, ensure_ascii=False, indent=1), encoding="utf-8")
    matched = [r for r in results.values() if r.get("source") and str(r["id"]) in {str(g["id"]) for g in games}]
    skipped = [r for r in results.values() if r.get("skip") and str(r["id"]) in {str(g["id"]) for g in games}]
    log(f"done in {time.time()-t0:.1f}s | matched {len(matched)} | skipped {len(skipped)}")

    if not args.apply:
        return

    ensure_backup()
    for r in matched:
        iid = int(r["id"])
        ext = ".jpg"
        fname = CACHE_DIR / f"cover_{iid}{ext}"
        if not fname.exists():
            raw = http_get(r["img"], timeout=40)
            if (not raw or len(raw) < 2000) and r.get("source") == "steam":
                # Newer Steam apps need the hashed asset URL from appdetails.
                appid = r.get("cand_id") or r.get("id")
                meta = http_get(
                    f"https://store.steampowered.com/api/appdetails?appids={appid}&cc=US&l=english",
                    timeout=20,
                )
                try:
                    hdr = ((json.loads(meta.decode("utf-8", "ignore")).get(str(appid)) or {}).get("data") or {}).get("header_image")
                except Exception:  # noqa: BLE001
                    hdr = None
                if hdr:
                    r["img"] = hdr
                    raw = http_get(hdr, timeout=40)
            if not raw or len(raw) < 2000:
                log(f"  download failed {iid} {r['img'][:90]}")
                continue
            try:
                from PIL import Image
                with Image.open(io.BytesIO(raw)) as probe:
                    probe.verify()
                with Image.open(io.BytesIO(raw)) as probe:
                    if probe.width < 120 or probe.height < 90:
                        log(f"  too small {iid} {probe.size}")
                        continue
                    raw = probe.convert("RGB").tobytes() if False else raw
            except Exception as exc:  # noqa: BLE001
                log(f"  not an image {iid}: {type(exc).__name__}")
                continue
            fname.write_bytes(raw)
        else:
            raw = fname.read_bytes()
        upload_cover(iid, raw, f"cover_{iid}.jpg")


if __name__ == "__main__":
    main()
