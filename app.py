"""閉じた恋の瞳 (MediaShelf) — local web app entry point.

Default (双击启动脚本):
  1. 启动（或复用已在运行的）本地服务，固定端口 17321；
  2. 往 Chrome 的收藏夹栏写入「閉じた恋の瞳」书签（固定网址，便于随时点开）；
  3. 用普通 Chrome 标签页打开页面（不再另开独立的 --app / WebView 窗口）。

本地服务会留在后台运行，所以收藏夹里的书签可以随时打开；同时会在当前用户
的「启动」文件夹放一个最小快捷方式，开机后自动拉起后台服务。书签地址始终是
http://127.0.0.1:17321/ ，不会每次启动换端口。

可选参数:
  --server-only      只运行后台服务（开机自启用的就是它），不打开页面
  --no-open          启动服务并维护书签，但不打开 Chrome
  --port N           改用其他端口（默认 17321；改端口后书签地址也会跟着变）
  --no-bookmark      不修改 Chrome 书签
  --no-autostart     不创建开机启动快捷方式
  --data-dir 目录    指定数据目录（默认 data）
  --debug            输出调试日志
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import logging
import os
from logging.handlers import RotatingFileHandler
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import time
import urllib.request
import uuid
import webbrowser

BASE_DIR = Path(__file__).resolve().parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from backend.db import close_all  # noqa: E402
from backend.library import Library  # noqa: E402
from backend.server import create_app  # noqa: E402
from werkzeug.serving import make_server  # noqa: E402

APP_NAME = "閉じた恋の瞳"
DEFAULT_PORT = 17321
BOOKMARK_NAME = "閉じた恋の瞳"
LEGACY_APP_NAMES = {"次元柜"}
ICON_PATH = BASE_DIR / "assets" / "icon.ico"
STATIC_DIR = BASE_DIR / "static"
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
log = logging.getLogger("media_shelf.app")


def setup_logging(data_dir: Path, debug: bool) -> None:
    data_dir.mkdir(parents=True, exist_ok=True)
    root = logging.getLogger()
    root.setLevel(logging.DEBUG if debug else logging.INFO)
    fmt = logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s")
    file_handler = RotatingFileHandler(
        data_dir / "app.log", maxBytes=1_000_000, backupCount=2, encoding="utf-8"
    )
    file_handler.setFormatter(fmt)
    file_handler.setLevel(logging.DEBUG if debug else logging.INFO)
    root.addHandler(file_handler)
    if debug and sys.stderr is not None:
        stream = logging.StreamHandler(sys.stderr)
        stream.setFormatter(fmt)
        root.addHandler(stream)
    logging.getLogger("werkzeug").setLevel(logging.WARNING)


# --------------------------------------------------------------------- Chrome
def find_chrome() -> str | None:
    if os.name != "nt":
        for name in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser"):
            found = shutil.which(name)
            if found:
                return found
        return None
    env = os.environ
    candidates = [
        Path(env.get("LOCALAPPDATA", "")) / "Google/Chrome/Application/chrome.exe",
        Path(env.get("PROGRAMFILES", r"C:\Program Files")) / "Google/Chrome/Application/chrome.exe",
        Path(env.get("PROGRAMFILES(X86)", r"C:\Program Files (x86)")) / "Google/Chrome/Application/chrome.exe",
    ]
    for path in candidates:
        try:
            if path.is_file():
                return str(path)
        except OSError:
            continue
    return None


def chrome_user_data_dir() -> Path | None:
    override = os.environ.get("MEDIA_SHELF_CHROME_USER_DATA")
    if override:
        path = Path(override).expanduser()
        return path if path.is_dir() else None
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA", "")) / "Google/Chrome/User Data"
    elif sys.platform == "darwin":
        base = Path.home() / "Library/Application Support/Google/Chrome"
    else:
        base = Path.home() / ".config/google-chrome"
    return base if base.is_dir() else None


def chrome_bookmark_file() -> Path | None:
    """Pick the Bookmarks file of the Chrome profile that was used last."""
    base = chrome_user_data_dir()
    if base is None:
        return None
    names: list[str] = []
    try:
        local_state = json.loads((base / "Local State").read_text(encoding="utf-8"))
        last_used = (local_state.get("profile") or {}).get("last_used")
        if last_used:
            names.append(str(last_used))
    except Exception:
        pass
    names.append("Default")
    try:
        for child in base.iterdir():
            if child.is_dir() and child.name not in names and (child / "Bookmarks").is_file():
                names.append(child.name)
    except OSError:
        pass
    for name in names:
        candidate = base / name / "Bookmarks"
        if candidate.is_file():
            return candidate
    return None


def _bookmark_checksum(roots: dict, algorithm: str = "md5") -> str:
    """Chromium BookmarkCodec checksum (MD5; also SHA-256 when that field exists)."""
    digest = hashlib.new(algorithm)

    def visit(node: dict) -> None:
        digest.update(str(node.get("id", "")).encode("ascii"))
        digest.update(str(node.get("name", "")).encode("utf-16-le"))
        if node.get("type") == "folder":
            digest.update(b"folder")
            for child in node.get("children") or []:
                if isinstance(child, dict):
                    visit(child)
        else:
            digest.update(b"url")
            digest.update(str(node.get("url", "")).encode("ascii"))

    for key in ("bookmark_bar", "other", "synced"):
        node = roots.get(key)
        if isinstance(node, dict):
            visit(node)
    return digest.hexdigest()


def _chrome_timestamp() -> str:
    # Chrome/WebKit time: microseconds since 1601-01-01 UTC.
    return str(int((time.time() + 11644473600) * 1_000_000))


def _url_key(url: str) -> str:
    return str(url or "").strip().rstrip("/").lower()


def ensure_chrome_bookmark_file(url: str) -> str:
    """Add 「閉じた恋の瞳」 to Chrome's bookmarks bar file if missing.

    If the same URL is already bookmarked under an older name, rename it in
    place. Returns: added | renamed | exists | unsupported | error
    """
    bfile = chrome_bookmark_file()
    if bfile is None:
        return "unsupported"
    try:
        data = json.loads(bfile.read_text(encoding="utf-8"))
        roots = data.get("roots")
        if not isinstance(roots, dict):
            return "unsupported"
        bar = roots.get("bookmark_bar")
        if not isinstance(bar, dict):
            return "unsupported"
        children = bar.get("children")
        if not isinstance(children, list):
            children = []
            bar["children"] = children
        target = _url_key(url)
        existing = None
        for child in children:
            if isinstance(child, dict) and child.get("type") == "url" and _url_key(child.get("url")) == target:
                existing = child
                break
        renamed = False
        if existing is not None:
            if existing.get("name") == BOOKMARK_NAME:
                return "exists"
            existing["name"] = BOOKMARK_NAME
            renamed = True
        else:
            def max_id(node: dict) -> int:
                try:
                    best = int(node.get("id", "0"))
                except (TypeError, ValueError):
                    best = 0
                for child in node.get("children") or []:
                    if isinstance(child, dict):
                        best = max(best, max_id(child))
                return best

            top_id = max((max_id(v) for v in roots.values() if isinstance(v, dict)), default=0)
            children.append({
                "date_added": _chrome_timestamp(),
                "date_last_used": "0",
                "guid": str(uuid.uuid4()),
                "id": str(top_id + 1),
                "name": BOOKMARK_NAME,
                "type": "url",
                "url": url,
            })

        backup = bfile.with_name("Bookmarks.mediashelf.bak")
        if not backup.exists():
            shutil.copy2(bfile, backup)

        bar["date_modified"] = _chrome_timestamp()
        data["checksum"] = _bookmark_checksum(roots, "md5")
        if "checksum_sha256" in data:
            data["checksum_sha256"] = _bookmark_checksum(roots, "sha256")
        tmp = bfile.with_name(bfile.name + ".mediashelf.tmp")
        with open(tmp, "w", encoding="utf-8") as fp:
            json.dump(data, fp, ensure_ascii=False, separators=(",", ":"))
        os.replace(tmp, bfile)
        if renamed:
            log.info("Renamed Chrome bookmark for %s to %r (%s)", url, BOOKMARK_NAME, bfile)
            return "renamed"
        log.info("Added Chrome bookmark %r -> %s (%s)", BOOKMARK_NAME, url, bfile)
        return "added"
    except Exception:
        log.warning("Could not update Chrome bookmarks file", exc_info=True)
        return "error"


def is_chrome_running() -> bool:
    if os.name != "nt":
        return False
    try:
        out = subprocess.check_output(
            ["tasklist", "/FI", "IMAGENAME eq chrome.exe", "/NH"],
            stderr=subprocess.DEVNULL, creationflags=NO_WINDOW, timeout=6,
        )
        return b"chrome.exe" in out.lower()
    except Exception:
        return False


_watcher_lock = threading.Lock()
_watcher_started = False


def _bookmark_watcher(url: str) -> None:
    """Keep the bookmark in Chrome's file while Chrome is running.

    Chrome only reads Bookmarks at startup and rewrites it from memory when
    bookmarks change, so while Chrome is open the new bookmark only becomes
    visible after Chrome restarts. This thread re-applies the bookmark if Chrome
    overwrote the file, and makes one final write after Chrome has exited.
    """
    global _watcher_started
    try:
        while True:
            time.sleep(2.5)
            if is_chrome_running():
                ensure_chrome_bookmark_file(url)
                continue
            # Chrome is gone: wait a moment to make sure it is not just
            # restarting or still flushing its own bookmarks to disk.
            time.sleep(0.8)
            if is_chrome_running():
                continue
            result = ensure_chrome_bookmark_file(url)
            log.info("Bookmark watcher finished after Chrome closed (%s)", result)
            break
    except Exception:
        log.warning("Bookmark watcher stopped unexpectedly", exc_info=True)
    finally:
        with _watcher_lock:
            _watcher_started = False


def sync_chrome_bookmark(url: str) -> str:
    """Ensure the bookmark exists; return status for the page notice.

    added    - written and Chrome is not running (visible right away)
    pending  - written while Chrome is running; visible after Chrome restarts
    exists   - already bookmarked
    unsupported / error
    """
    global _watcher_started
    result = ensure_chrome_bookmark_file(url)
    if result in ("added", "renamed") and is_chrome_running():
        with _watcher_lock:
            if not _watcher_started:
                _watcher_started = True
                threading.Thread(
                    target=_bookmark_watcher, args=(url,), name="shelf-bookmark-watcher", daemon=True,
                ).start()
        return "pending"
    return result


def open_in_chrome(url: str, bookmark_status: str = "") -> None:
    """Open the page in a normal tab of the user's regular Chrome."""
    open_url = url
    if bookmark_status in ("added", "pending", "renamed"):
        sep = "&" if "?" in url else "?"
        open_url = f"{url}{sep}bookmark={bookmark_status}"
    chrome = find_chrome()
    if chrome:
        try:
            subprocess.Popen([chrome, open_url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            log.info("Opened a normal Chrome tab: %s", open_url)
            return
        except OSError:
            log.warning("Could not start Chrome at %s, falling back to default browser", chrome, exc_info=True)
    webbrowser.open(open_url)


# ------------------------------------------------------------------- autostart
def _startup_shortcut_path() -> Path | None:
    override = os.environ.get("MEDIA_SHELF_STARTUP_DIR")
    file_name = f"{APP_NAME}本地服务.lnk"
    if override:
        return Path(override).expanduser() / file_name
    if os.name != "nt":
        return None
    appdata = os.environ.get("APPDATA")
    if not appdata:
        return None
    return Path(appdata) / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Startup" / file_name


def _ps_quote(value: str) -> str:
    return "'" + str(value).replace("'", "''") + "'"


def ensure_startup_shortcut(data_dir: Path) -> None:
    """Put a tiny shortcut in the Startup folder so the bookmark works after reboot."""
    if os.name != "nt":
        return
    lnk = _startup_shortcut_path()
    if lnk is None:
        return
    python_exe = None
    for candidate in (
        BASE_DIR / ".venv" / "Scripts" / "pythonw.exe",
        Path(sys.executable).with_name("pythonw.exe"),
        Path(sys.executable),
    ):
        if candidate.is_file():
            python_exe = candidate
            break
    if python_exe is None:
        return
    script = BASE_DIR / "app.py"
    marker = data_dir / ".startup_shortcut"
    signature = f"{python_exe}|{script}|{lnk}"
    try:
        if marker.is_file() and lnk.is_file() and marker.read_text(encoding="utf-8").strip() == signature:
            return
        lnk.parent.mkdir(parents=True, exist_ok=True)
        icon = f"{ICON_PATH},0" if ICON_PATH.is_file() else f"{python_exe},0"
        args_text = f'"{script}" --server-only'
        ps = (
            "$ws = New-Object -ComObject WScript.Shell\n"
            f"$lnk = $ws.CreateShortcut({_ps_quote(str(lnk))})\n"
            f"$lnk.TargetPath = {_ps_quote(str(python_exe))}\n"
            f"$lnk.Arguments = {_ps_quote(args_text)}\n"
            f"$lnk.WorkingDirectory = {_ps_quote(str(BASE_DIR))}\n"
            "$lnk.WindowStyle = 1\n"
            f"$lnk.Description = '{APP_NAME}本地服务：登录后在后台运行，供 Chrome 收藏夹栏书签打开'\n"
            f"$lnk.IconLocation = {_ps_quote(icon)}\n"
            "$lnk.Save()\n"
        )
        encoded = base64.b64encode(ps.encode("utf-16-le")).decode("ascii")
        subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=NO_WINDOW, timeout=25,
        )
        if lnk.is_file():
            # Remove the legacy shortcut created by older versions.
            legacy = lnk.with_name("次元柜本地服务.lnk")
            if legacy != lnk and legacy.is_file():
                try:
                    legacy.unlink()
                except OSError:
                    pass
            marker.write_text(signature, encoding="utf-8")
            log.info("Startup shortcut ready: %s", lnk)
    except Exception:
        log.warning("Could not create startup shortcut", exc_info=True)


# --------------------------------------------------------------------- server
def is_shelf_server(url: str) -> bool:
    try:
        req = urllib.request.Request(url.rstrip("/") + "/api/health", headers={"Cache-Control": "no-cache"})
        with urllib.request.urlopen(req, timeout=1.5) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return bool(data.get("ok")) and data.get("name") in ({APP_NAME} | LEGACY_APP_NAMES)
    except Exception:
        return False


def _show_error(message: str) -> None:
    log.error(message)
    if os.name == "nt" and sys.stderr is None:
        try:
            import ctypes

            ctypes.windll.user32.MessageBoxW(0, message, APP_NAME, 0x10)
        except Exception:
            pass


def _report_fatal(exc: BaseException) -> None:
    _show_error(f"{APP_NAME}启动失败：{exc}\n\n请查看数据目录下的 app.log 了解详情。")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=f"{APP_NAME} · 视频 / 本子 / 黄油收藏柜")
    parser.add_argument("--data-dir", default=None, help="数据目录（默认：软件目录下的 data）")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="本地端口（默认固定 17321）")
    parser.add_argument("--server-only", action="store_true", help="只运行本地服务，不打开页面（开机启动用）")
    parser.add_argument("--no-open", action="store_true", help="不打开 Chrome，仅运行服务并维护书签")
    parser.add_argument("--no-bookmark", action="store_true", help="不修改 Chrome 收藏夹栏")
    parser.add_argument("--no-autostart", action="store_true", help="不创建开机启动快捷方式")
    parser.add_argument("--debug", action="store_true", help="输出调试日志")
    args = parser.parse_args(argv)

    data_dir = Path(args.data_dir).expanduser().resolve() if args.data_dir else BASE_DIR / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    setup_logging(data_dir, args.debug)
    log.info("Starting %s (data=%s)", APP_NAME, data_dir)

    port = args.port if args.port and args.port > 0 else DEFAULT_PORT
    url = f"http://127.0.0.1:{port}/"

    # Double-clicking the launcher again while the background service is alive
    # should only open a new Chrome tab (and keep the bookmark in place).
    if is_shelf_server(url):
        log.info("Local server already running at %s; reusing it", url)
        status = "exists" if args.no_bookmark else sync_chrome_bookmark(url)
        if not args.no_open and not args.server_only:
            open_in_chrome(url, status)
        return 0

    library = Library(str(data_dir))
    flask_app = create_app(library, str(STATIC_DIR))
    try:
        server = make_server("127.0.0.1", port, flask_app, threaded=True)
    except OSError as exc:
        log.error("Could not bind local port %s: %s", port, exc)
        _show_error(
            f"无法启动{APP_NAME}本地服务：端口 {port} 被其他程序占用。\n\n"
            "可以关闭占用该端口的程序，或重启电脑后再试。"
        )
        return 1
    threading.Thread(
        target=server.serve_forever, kwargs={"poll_interval": 0.25},
        name="shelf-http", daemon=True,
    ).start()
    log.info("Local server listening at %s", url)

    try:
        if args.server_only:
            if not args.no_bookmark:
                status = sync_chrome_bookmark(url)
                log.info("Chrome bookmark status: %s", status)
            if sys.stdout is not None:
                print(f"MEDIA_SHELF_URL={url}", flush=True)
            try:
                while True:
                    time.sleep(3600)
            except KeyboardInterrupt:
                pass
            return 0

        if not args.no_autostart:
            ensure_startup_shortcut(data_dir)
        status = "unsupported" if args.no_bookmark else sync_chrome_bookmark(url)
        log.info("Chrome bookmark status: %s", status)
        if not args.no_open:
            open_in_chrome(url, status)
        # Keep serving in the background so the bookmark can be opened anytime.
        try:
            while True:
                time.sleep(3600)
        except KeyboardInterrupt:
            pass
        return 0
    finally:
        try:
            server.shutdown()
        except Exception:
            pass
        try:
            close_all()
        except Exception:
            pass


if __name__ == "__main__":
    try:
        code = main()
    except SystemExit:
        raise
    except BaseException as exc:  # pragma: no cover - last-resort dialog
        _report_fatal(exc)
        code = 1
    raise SystemExit(code)
