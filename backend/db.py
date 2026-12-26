"""SQLite helpers and schema for 次元柜 (MediaShelf)."""
from __future__ import annotations

import atexit
import os
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime
from typing import Iterator

SCHEMA = """
CREATE TABLE IF NOT EXISTS sources (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    path            TEXT NOT NULL,
    norm_path       TEXT NOT NULL,
    category        TEXT NOT NULL CHECK (category IN ('video', 'comic', 'game', 'novel')),
    added_at        TEXT NOT NULL,
    last_scanned_at TEXT,
    UNIQUE (norm_path, category)
);

CREATE TABLE IF NOT EXISTS items (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    source_id     INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    category      TEXT NOT NULL CHECK (category IN ('video', 'comic', 'game', 'novel')),
    title         TEXT NOT NULL,
    custom_title  TEXT,
    path          TEXT NOT NULL,
    rel_path      TEXT NOT NULL,
    folder_path   TEXT NOT NULL,
    kind          TEXT NOT NULL,
    size_bytes    INTEGER NOT NULL DEFAULT 0,
    source_mtime  REAL NOT NULL DEFAULT 0,
    source_size   INTEGER NOT NULL DEFAULT 0,
    duration_sec  REAL,
    page_count    INTEGER,
    width         INTEGER,
    height        INTEGER,
    thumb_file    TEXT,
    custom_cover  TEXT,
    cover_version INTEGER NOT NULL DEFAULT 1,
    meta_json     TEXT NOT NULL DEFAULT '{}',
    added_at      TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    UNIQUE (source_id, category, rel_path)
);

CREATE INDEX IF NOT EXISTS idx_items_source   ON items(source_id);
CREATE INDEX IF NOT EXISTS idx_items_category ON items(category);

CREATE TABLE IF NOT EXISTS tags (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL COLLATE NOCASE,
    color      TEXT NOT NULL DEFAULT '#ff8a65',
    group_key  TEXT NOT NULL DEFAULT 'act',
    created_at TEXT NOT NULL,
    UNIQUE (name, group_key)
);

CREATE TABLE IF NOT EXISTS item_tags (
    item_id    INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    tag_id     INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (item_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_item_tags_tag ON item_tags(tag_id);

CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""


def now_iso() -> str:
    """Local time with timezone offset, e.g. 2026-12-22T22:10:00+08:00."""
    return datetime.now().astimezone().isoformat(timespec="seconds")


class _Holder:
    """One long-lived connection per database file, guarded by a re-entrant lock.

    Keeping a single connection open for the lifetime of the process avoids the
    races that show up on Windows/WAL as ``attempt to write a readonly
    database``: several short-lived connections opening and closing at once,
    and the last connection removing the ``-wal`` / ``-shm`` files while
    another thread is still starting a write.
    """

    def __init__(self, db_path: str) -> None:
        self.db_path = db_path
        self.lock = threading.RLock()
        self.conn: sqlite3.Connection | None = None

    def ensure(self) -> sqlite3.Connection:
        if self.conn is None:
            self.conn = _open(self.db_path)
        return self.conn

    def close(self) -> None:
        with self.lock:
            conn, self.conn = self.conn, None
            if conn is not None:
                try:
                    conn.close()
                except sqlite3.Error:
                    pass


_holders: dict[str, _Holder] = {}
_holders_guard = threading.Lock()


def _holder_for(db_path: str) -> _Holder:
    key = os.path.normcase(os.path.abspath(db_path))
    with _holders_guard:
        holder = _holders.get(key)
        if holder is None:
            holder = _Holder(db_path)
            _holders[key] = holder
        return holder


def _open(db_path: str) -> sqlite3.Connection:
    conn = sqlite3.connect(db_path, timeout=20, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 15000")
    return conn


def connect(db_path: str) -> sqlite3.Connection:
    """Return the shared, lock-protected connection for ``db_path``.

    Prefer :func:`get_conn`, which also holds the lock while the caller uses
    the connection. This low-level helper is only useful for read-only setup.
    """
    holder = _holder_for(db_path)
    with holder.lock:
        return holder.ensure()


@contextmanager
def get_conn(db_path: str) -> Iterator[sqlite3.Connection]:
    """Yield the shared connection while holding its lock.

    Writes are committed by the callers themselves. If a block ends while a
    transaction is still open (either because it raised, or because a caller
    forgot to commit), it is rolled back so the shared connection is never left
    in a dirty state for the next user.
    """
    holder = _holder_for(db_path)
    with holder.lock:
        conn = holder.ensure()
        try:
            yield conn
        finally:
            if conn.in_transaction:
                try:
                    conn.rollback()
                except sqlite3.Error:
                    pass


def close_database(db_path: str) -> None:
    key = os.path.normcase(os.path.abspath(db_path))
    with _holders_guard:
        holder = _holders.pop(key, None)
    if holder is not None:
        holder.close()


def close_all() -> None:
    """Close every cached connection (checkpoints the WAL on the last one)."""
    with _holders_guard:
        holders = list(_holders.values())
        _holders.clear()
    for holder in holders:
        holder.close()


atexit.register(close_all)


_SOURCES_DDL = """
CREATE TABLE {name} (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    path            TEXT NOT NULL,
    norm_path       TEXT NOT NULL,
    category        TEXT NOT NULL CHECK (category IN ('video', 'comic', 'game', 'novel')),
    added_at        TEXT NOT NULL,
    last_scanned_at TEXT,
    UNIQUE (norm_path, category)
)
"""

_ITEMS_DDL = """
CREATE TABLE {name} (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    source_id     INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    category      TEXT NOT NULL CHECK (category IN ('video', 'comic', 'game', 'novel')),
    title         TEXT NOT NULL,
    custom_title  TEXT,
    path          TEXT NOT NULL,
    rel_path      TEXT NOT NULL,
    folder_path   TEXT NOT NULL,
    kind          TEXT NOT NULL,
    size_bytes    INTEGER NOT NULL DEFAULT 0,
    source_mtime  REAL NOT NULL DEFAULT 0,
    source_size   INTEGER NOT NULL DEFAULT 0,
    duration_sec  REAL,
    page_count    INTEGER,
    width         INTEGER,
    height        INTEGER,
    thumb_file    TEXT,
    custom_cover  TEXT,
    cover_version INTEGER NOT NULL DEFAULT 1,
    meta_json     TEXT NOT NULL DEFAULT '{{}}',
    added_at      TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    UNIQUE (source_id, category, rel_path)
)
"""

_SOURCE_COLUMNS = "id, path, norm_path, category, added_at, last_scanned_at"
_ITEM_COLUMNS = (
    "id, source_id, category, title, custom_title, path, rel_path, folder_path, kind, "
    "size_bytes, source_mtime, source_size, duration_sec, page_count, width, height, "
    "thumb_file, custom_cover, cover_version, meta_json, added_at, updated_at"
)


def _table_sql(conn: sqlite3.Connection, name: str) -> str:
    row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", (name,)
    ).fetchone()
    return (row["sql"] or "") if row else ""


def _migrate_category_check(conn: sqlite3.Connection) -> None:
    """Rebuild sources/items when the old CHECK only allows video/comic/game.

    SQLite cannot alter a CHECK constraint in place, so the two tables are
    copied into new ones (foreign keys off, single transaction).  Existing
    ids, tags, covers and folder paths are preserved untouched.
    """
    need_sources = "'novel'" not in _table_sql(conn, "sources")
    need_items = "'novel'" not in _table_sql(conn, "items")
    if not (need_sources or need_items):
        return
    conn.commit()
    conn.execute("PRAGMA foreign_keys = OFF")
    try:
        conn.execute("BEGIN IMMEDIATE")
        if need_sources:
            conn.execute(_SOURCES_DDL.format(name="sources__new"))
            conn.execute(
                f"INSERT INTO sources__new ({_SOURCE_COLUMNS}) SELECT {_SOURCE_COLUMNS} FROM sources"
            )
            conn.execute("DROP TABLE sources")
            conn.execute("ALTER TABLE sources__new RENAME TO sources")
        if need_items:
            conn.execute(_ITEMS_DDL.format(name="items__new"))
            conn.execute(
                f"INSERT INTO items__new ({_ITEM_COLUMNS}) SELECT {_ITEM_COLUMNS} FROM items"
            )
            conn.execute("DROP TABLE items")
            conn.execute("ALTER TABLE items__new RENAME TO items")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_items_source ON items(source_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_items_category ON items(category)")
        violations = conn.execute("PRAGMA foreign_key_check").fetchall()
        if violations:
            raise sqlite3.IntegrityError(f"foreign key check failed after migration: {len(violations)} row(s)")
        conn.execute("COMMIT")
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.execute("PRAGMA foreign_keys = ON")


def init_database(db_path: str) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(db_path)), exist_ok=True)
    with get_conn(db_path) as conn:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA synchronous = NORMAL")
        conn.executescript(SCHEMA)
        # Migration: older databases predate the 作者 / 角色 / 行为 tag levels.
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(tags)").fetchall()}
        if "group_key" not in columns:
            conn.execute("ALTER TABLE tags ADD COLUMN group_key TEXT NOT NULL DEFAULT 'act'")
        conn.commit()

        # Migration: the same name may now exist in different levels (e.g. an
        # artist and a character both called "yuri"). Rebuild tags with a
        # composite UNIQUE(name, group_key) when the old global UNIQUE(name)
        # index is still present. item_tags keeps referencing tags(id).
        unique_sets = []
        for idx in conn.execute("PRAGMA index_list(tags)").fetchall():
            if idx["unique"]:
                cols = [r["name"] for r in conn.execute(f"PRAGMA index_info('{idx['name']}')").fetchall()]
                unique_sets.append(cols)
        if ["name"] in unique_sets:
            conn.execute("PRAGMA foreign_keys = OFF")
            try:
                conn.execute("BEGIN IMMEDIATE")
                conn.execute(
                    """CREATE TABLE tags_new (
                        id         INTEGER PRIMARY KEY AUTOINCREMENT,
                        name       TEXT NOT NULL COLLATE NOCASE,
                        color      TEXT NOT NULL DEFAULT '#ff8a65',
                        group_key  TEXT NOT NULL DEFAULT 'act',
                        created_at TEXT NOT NULL,
                        UNIQUE (name, group_key)
                    )"""
                )
                conn.execute(
                    "INSERT INTO tags_new (id, name, color, group_key, created_at) "
                    "SELECT id, name, color, group_key, created_at FROM tags"
                )
                conn.execute("DROP TABLE tags")
                conn.execute("ALTER TABLE tags_new RENAME TO tags")
                conn.execute("COMMIT")
            except Exception:
                conn.rollback()
                raise
            finally:
                conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_tags_group ON tags(group_key)")
        conn.commit()
        # Migration: add the 小说 (novel) category to the category CHECK constraints.
        _migrate_category_check(conn)
