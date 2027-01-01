"""数据管理：数据库导出/导入、备份列表与附件管理。"""
from __future__ import annotations

import io
import json
import os
import shutil
import sqlite3
import tempfile
import uuid
import zipfile
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, File, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response

from . import config, files as files_service, settings_store
from .db import SCHEMA, db, init_db, now_ms

data_router = APIRouter(prefix="/api/data", tags=["data"])
attach_router = APIRouter(prefix="/api/admin/attachments", tags=["attachments"])

MAX_IMPORT_BYTES = 500 * 1024 * 1024
MAX_BACKUPS = 10


def _error(message: str, status: int = 400) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": {"type": "api_error", "message": message}})


def _stamp() -> str:
    return datetime.now().strftime("%Y%m%d-%H%M%S")


def _new_id() -> str:
    return uuid.uuid4().hex


def _binary_response(data: bytes, filename: str, media_type: str) -> Response:
    return Response(
        content=data,
        media_type=media_type,
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}",
            "Content-Length": str(len(data)),
        },
    )


# ---------------- 数据库快照与备份 ----------------


def _snapshot_current_db() -> bytes:
    """用 SQLite 在线备份 API 生成一致快照，返回数据库字节。"""
    fd, tmp_name = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    try:
        source = sqlite3.connect(str(config.DB_PATH), timeout=15)
        destination = sqlite3.connect(tmp_name)
        try:
            source.backup(destination)
        finally:
            destination.close()
            source.close()
        return Path(tmp_name).read_bytes()
    finally:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass


def _tag_kind(raw: bytes, kind: str) -> bytes:
    fd, tmp_name = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    try:
        Path(tmp_name).write_bytes(raw)
        conn = sqlite3.connect(tmp_name)
        try:
            conn.execute("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            conn.execute(
                "INSERT INTO meta(key, value) VALUES('export_kind', ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (kind,),
            )
            conn.commit()
        finally:
            conn.close()
        return Path(tmp_name).read_bytes()
    finally:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass


def _prune_backups(limit: int = MAX_BACKUPS) -> None:
    config.ensure_dirs()
    items = sorted(config.BACKUPS_DIR.glob("*.db"), key=lambda p: p.stat().st_mtime, reverse=True)
    for old in items[limit:]:
        try:
            old.unlink()
        except OSError:
            pass


def _auto_backup() -> str:
    """把当前数据库备份到 data/backups/ 并返回文件名。"""
    config.ensure_dirs()
    stamp = _stamp()
    target = config.BACKUPS_DIR / f"alongAIChat-{stamp}.db"
    index = 1
    while target.exists():
        target = config.BACKUPS_DIR / f"alongAIChat-{stamp}-{index}.db"
        index += 1
    source = sqlite3.connect(str(config.DB_PATH), timeout=15)
    destination = sqlite3.connect(str(target))
    try:
        source.backup(destination)
    finally:
        destination.close()
        source.close()
    _prune_backups()
    return target.name


def _backup_path(name: str) -> Path | None:
    if not name or "/" in name or "\\" in name or ".." in name or not name.endswith(".db"):
        return None
    path = (config.BACKUPS_DIR / name).resolve()
    try:
        path.relative_to(config.BACKUPS_DIR.resolve())
    except ValueError:
        return None
    return path if path.is_file() else None


def _validate_sqlite_bytes(raw: bytes) -> None:
    if len(raw) < 16 or raw[:15] != b"SQLite format 3":
        raise ValueError("文件不是有效的 SQLite 数据库")


@contextmanager
def _temp_db(raw: bytes):
    _validate_sqlite_bytes(raw)
    fd, name = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    try:
        Path(name).write_bytes(raw)
        conn = sqlite3.connect(name)
        conn.row_factory = sqlite3.Row
        try:
            yield conn
        finally:
            conn.close()
    finally:
        try:
            os.unlink(name)
        except OSError:
            pass


def _restore_full_db(raw: bytes) -> None:
    """用数据库快照覆盖当前库（调用方负责先备份当前库）。"""
    _validate_sqlite_bytes(raw)
    fd, tmp_name = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    try:
        Path(tmp_name).write_bytes(raw)
        source = sqlite3.connect(tmp_name)
        try:
            destination = sqlite3.connect(str(config.DB_PATH), timeout=15)
            try:
                destination.execute("PRAGMA busy_timeout = 8000")
                source.backup(destination)
                destination.commit()
            finally:
                destination.close()
        finally:
            source.close()
    finally:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
    init_db()


# ---------------- 子数据库（按用户 / 选中会话） ----------------


def _copy_table_rows(
    src: sqlite3.Connection,
    dst: sqlite3.Connection,
    table: str,
    where_sql: str,
    params: tuple[Any, ...],
    columns: tuple[str, ...] | None = None,
) -> int:
    selected = ",".join(columns) if columns else "*"
    cursor = src.execute(f"SELECT {selected} FROM {table} WHERE {where_sql}", params)
    rows = cursor.fetchall()
    if not rows:
        return 0
    field_names = [item[0] for item in cursor.description]
    placeholders = ",".join("?" for _ in field_names)
    dst.executemany(
        f"INSERT OR IGNORE INTO {table}({','.join(field_names)}) VALUES({placeholders})",
        [tuple(row[index] for index in range(len(field_names))) for row in rows],
    )
    return len(rows)


PUBLIC_USER_COLUMNS = ("id", "name", "role", "sort_order", "created_at", "updated_at")


def _build_sub_db(populate) -> bytes:
    fd, name = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    try:
        sub = sqlite3.connect(name)
        try:
            sub.executescript(SCHEMA)
            populate(sub)
            sub.commit()
        finally:
            sub.close()
        return Path(name).read_bytes()
    finally:
        try:
            os.unlink(name)
        except OSError:
            pass


def _all_files_entries() -> list[tuple[str, str]]:
    with db() as conn:
        rows = conn.execute(
            "SELECT storage_path FROM files WHERE storage_path IS NOT NULL AND storage_path != ''"
        ).fetchall()
    return [(row["storage_path"], f"files/{row['storage_path']}") for row in rows]


def _make_zip(
    db_bytes: bytes, entries: list[tuple[str, str]], manifest: dict[str, Any] | None = None
) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("database.sqlite", db_bytes)
        payload = {
            "app": "alongAIChat",
            "version": config.APP_VERSION,
            "exportedAt": now_ms(),
            **(manifest or {}),
        }
        archive.writestr("manifest.json", json.dumps(payload, ensure_ascii=False, indent=2))
        root = config.FILES_DIR.resolve()
        for storage_path, arcname in entries:
            source = (config.FILES_DIR / storage_path).resolve()
            try:
                source.relative_to(root)
            except ValueError:
                continue
            if source.is_file():
                archive.write(source, arcname)
    return buffer.getvalue()


def _build_user_subdb(user_id: str) -> tuple[bytes, list[tuple[str, str]]]:
    with db() as src:
        user = src.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        if not user:
            raise ValueError("用户不存在")
        file_rows = src.execute(
            "SELECT storage_path FROM files WHERE user_id = ? AND storage_path IS NOT NULL AND storage_path != ''",
            (user_id,),
        ).fetchall()

        def populate(dst: sqlite3.Connection) -> None:
            _copy_table_rows(src, dst, "users", "id = ?", (user_id,), PUBLIC_USER_COLUMNS)
            _copy_table_rows(src, dst, "user_settings", "user_id = ?", (user_id,))
            _copy_table_rows(src, dst, "chat_groups", "user_id = ?", (user_id,))
            _copy_table_rows(src, dst, "sessions", "user_id = ?", (user_id,))
            _copy_table_rows(
                src,
                dst,
                "messages",
                "session_id IN (SELECT id FROM sessions WHERE user_id = ?)",
                (user_id,),
            )
            _copy_table_rows(
                src,
                dst,
                "message_blocks",
                "message_id IN (SELECT m.id FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.user_id = ?)",
                (user_id,),
            )
            _copy_table_rows(src, dst, "files", "user_id = ?", (user_id,))
            _copy_table_rows(
                src,
                dst,
                "message_files",
                "message_id IN (SELECT m.id FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.user_id = ?)",
                (user_id,),
            )
            _copy_table_rows(src, dst, "usage_logs", "user_id = ?", (user_id,))
            dst.execute(
                "INSERT OR REPLACE INTO meta(key, value) VALUES('export_kind', 'user')"
            )
            dst.execute(
                "INSERT OR REPLACE INTO meta(key, value) VALUES('export_user_name', ?)",
                (user["name"],),
            )

        data = _build_sub_db(populate)
        entries = [(row["storage_path"], f"files/{row['storage_path']}") for row in file_rows]
    return data, entries


def _build_sessions_subdb(user_id: str, session_ids: list[str]) -> tuple[bytes, list[tuple[str, str]], list[str]]:
    unique_ids = list(dict.fromkeys(session_ids))[:500]
    if not unique_ids:
        raise ValueError("没有可导出的会话")
    with db() as src:
        placeholders = ",".join("?" for _ in unique_ids)
        session_rows = src.execute(
            f"SELECT id, group_id FROM sessions WHERE user_id = ? AND id IN ({placeholders})",
            (user_id, *unique_ids),
        ).fetchall()
        actual_ids = [row["id"] for row in session_rows]
        if not actual_ids:
            raise ValueError("没有可导出的会话")
        # 分组链（含父级）
        group_ids: list[str] = []
        visited: set[str] = set()
        queue = [row["group_id"] for row in session_rows if row["group_id"]]
        while queue:
            gid = queue.pop()
            if gid in visited:
                continue
            visited.add(gid)
            group = src.execute(
                "SELECT id, parent_id FROM chat_groups WHERE id = ? AND user_id = ?", (gid, user_id)
            ).fetchone()
            if not group:
                continue
            group_ids.append(group["id"])
            if group["parent_id"]:
                queue.append(group["parent_id"])
        session_placeholders = ",".join("?" for _ in actual_ids)
        file_rows = src.execute(
            "SELECT DISTINCT f.storage_path FROM files f "
            "JOIN message_files mf ON mf.file_id = f.id "
            "JOIN messages m ON m.id = mf.message_id "
            f"WHERE m.session_id IN ({session_placeholders}) AND f.storage_path IS NOT NULL AND f.storage_path != ''",
            actual_ids,
        ).fetchall()

        def populate(dst: sqlite3.Connection) -> None:
            _copy_table_rows(src, dst, "users", "id = ?", (user_id,), PUBLIC_USER_COLUMNS)
            if group_ids:
                group_ph = ",".join("?" for _ in group_ids)
                _copy_table_rows(src, dst, "chat_groups", f"id IN ({group_ph})", tuple(group_ids))
            _copy_table_rows(src, dst, "sessions", f"id IN ({session_placeholders})", tuple(actual_ids))
            _copy_table_rows(
                src, dst, "messages", f"session_id IN ({session_placeholders})", tuple(actual_ids)
            )
            _copy_table_rows(
                src,
                dst,
                "message_blocks",
                f"message_id IN (SELECT id FROM messages WHERE session_id IN ({session_placeholders}))",
                tuple(actual_ids),
            )
            _copy_table_rows(
                src,
                dst,
                "files",
                f"id IN (SELECT DISTINCT mf.file_id FROM message_files mf JOIN messages m ON m.id = mf.message_id WHERE m.session_id IN ({session_placeholders}))",
                tuple(actual_ids),
            )
            _copy_table_rows(
                src,
                dst,
                "message_files",
                f"message_id IN (SELECT id FROM messages WHERE session_id IN ({session_placeholders}))",
                tuple(actual_ids),
            )
            _copy_table_rows(
                src, dst, "usage_logs", f"session_id IN ({session_placeholders})", tuple(actual_ids)
            )
            dst.execute("INSERT OR REPLACE INTO meta(key, value) VALUES('export_kind', 'sessions')")
            dst.execute(
                "INSERT OR REPLACE INTO meta(key, value) VALUES('export_user_id', ?)", (user_id,)
            )

        data = _build_sub_db(populate)
        entries = [(row["storage_path"], f"files/{row['storage_path']}") for row in file_rows]
    return data, entries, actual_ids


# ---------------- 导入 ----------------


def _extract_import_payload(raw: bytes) -> tuple[bytes, dict[str, bytes], bool]:
    """返回 (sqlite 字节, {相对路径: 附件字节}, 是否 zip 数据包)。"""
    if raw[:2] == b"PK":
        files_blob: dict[str, bytes] = {}
        db_bytes = b""
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            for info in archive.infolist():
                if info.is_dir():
                    continue
                name = info.filename
                if name in ("database.sqlite", "data.sqlite", "local_ai.db"):
                    db_bytes = archive.read(info)
                elif name.startswith("files/"):
                    relative = name[len("files/") :]
                    if not relative or ".." in relative or relative.startswith("/") or "\\" in relative:
                        continue
                    files_blob[relative] = archive.read(info)
        if not db_bytes:
            raise ValueError("导入包中缺少 database.sqlite")
        return db_bytes, files_blob, True
    return raw, {}, False


def _import_kind(conn: sqlite3.Connection) -> tuple[str, dict[str, str]]:
    tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "users" not in tables or "sessions" not in tables:
        raise ValueError("数据库结构不完整")
    meta: dict[str, str] = {}
    if "meta" in tables:
        try:
            meta = {row["key"]: row["value"] for row in conn.execute("SELECT key, value FROM meta")}
        except sqlite3.Error:
            meta = {}
    return (meta.get("export_kind") or "full"), meta


def _replace_files_dir(files_blob: dict[str, bytes]) -> None:
    config.ensure_dirs()
    root = config.FILES_DIR.resolve()
    for child in list(root.iterdir()):
        try:
            if child.is_dir():
                shutil.rmtree(child)
            else:
                child.unlink()
        except OSError:
            pass
    for relative, data in files_blob.items():
        destination = (root / relative).resolve()
        try:
            destination.relative_to(root)
        except ValueError:
            continue
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(data)


def _insert_messages(
    src: sqlite3.Connection,
    dst: sqlite3.Connection,
    session_map: dict[str, str],
    message_map: dict[str, str],
) -> int:
    rows = src.execute("SELECT * FROM messages ORDER BY rowid").fetchall()
    if not rows:
        return 0
    columns = [item[0] for item in src.execute("SELECT * FROM messages LIMIT 0").description]
    count = 0
    for row in rows:
        session_id = session_map.get(row["session_id"])
        if not session_id:
            continue
        values: list[Any] = []
        for column in columns:
            value = row[column]
            if column == "id":
                value = message_map[row["id"]]
            elif column == "session_id":
                value = session_id
            elif column == "parent_id":
                value = message_map.get(value) if value else None
            elif column == "selected_child_id":
                value = message_map.get(value) if value else None
            values.append(value)
        placeholders = ",".join("?" for _ in columns)
        dst.execute(f"INSERT INTO messages({','.join(columns)}) VALUES({placeholders})", values)
        count += 1
    return count


def _copy_blocks(src: sqlite3.Connection, dst: sqlite3.Connection, message_map: dict[str, str]) -> None:
    for row in src.execute("SELECT message_id, position, type, data FROM message_blocks ORDER BY id"):
        new_message_id = message_map.get(row["message_id"])
        if not new_message_id:
            continue
        dst.execute(
            "INSERT INTO message_blocks(message_id, position, type, data) VALUES(?, ?, ?, ?)",
            (new_message_id, row["position"], row["type"], row["data"]),
        )


def _copy_files(
    src: sqlite3.Connection,
    dst: sqlite3.Connection,
    target_user_id: str,
    files_blob: dict[str, bytes],
) -> dict[str, str]:
    file_map: dict[str, str] = {}
    rows = src.execute("SELECT * FROM files ORDER BY rowid").fetchall()
    target_dir = config.FILES_DIR / target_user_id
    for row in rows:
        new_file_id = _new_id()
        file_map[row["id"]] = new_file_id
        old_path = row["storage_path"] or f"{row['user_id']}/{row['id']}"
        blob = files_blob.get(old_path)
        storage_path: str | None = None
        if blob is not None:
            target_dir.mkdir(parents=True, exist_ok=True)
            target_dir.joinpath(new_file_id).write_bytes(blob)
            storage_path = f"{target_user_id}/{new_file_id}"
        dst.execute(
            "INSERT INTO files(id, user_id, name, size, mime_type, is_image, server_id, image_size_checked, storage_path, created_at) "
            "VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                new_file_id,
                target_user_id,
                row["name"],
                row["size"],
                row["mime_type"],
                row["is_image"],
                row["server_id"],
                row["image_size_checked"],
                storage_path,
                row["created_at"],
            ),
        )
    return file_map


def _copy_message_files(
    src: sqlite3.Connection,
    dst: sqlite3.Connection,
    message_map: dict[str, str],
    file_map: dict[str, str],
) -> None:
    for row in src.execute("SELECT message_id, file_id, position FROM message_files"):
        new_message_id = message_map.get(row["message_id"])
        new_file_id = file_map.get(row["file_id"])
        if not new_message_id or not new_file_id:
            continue
        dst.execute(
            "INSERT OR IGNORE INTO message_files(message_id, file_id, position) VALUES(?, ?, ?)",
            (new_message_id, new_file_id, row["position"]),
        )


def _copy_usage(
    src: sqlite3.Connection,
    dst: sqlite3.Connection,
    target_user_id: str,
    session_map: dict[str, str],
    message_map: dict[str, str],
) -> None:
    tables = {row[0] for row in src.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "usage_logs" not in tables:
        return
    for row in src.execute("SELECT * FROM usage_logs ORDER BY id"):
        new_session_id = session_map.get(row["session_id"])
        new_message_id = message_map.get(row["message_id"])
        if not new_session_id or not new_message_id:
            continue
        dst.execute(
            "INSERT OR IGNORE INTO usage_logs(user_id, session_id, message_id, provider, model, "
            "input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, cost, created_at) "
            "VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                target_user_id,
                new_session_id,
                new_message_id,
                row["provider"],
                row["model"],
                row["input_tokens"],
                row["cache_read_tokens"],
                row["cache_write_tokens"],
                row["output_tokens"],
                row["cost"],
                row["created_at"],
            ),
        )


def _import_user_package(
    src: sqlite3.Connection, files_blob: dict[str, bytes]
) -> dict[str, Any]:
    user_row = src.execute("SELECT * FROM users ORDER BY sort_order, created_at LIMIT 1").fetchone()
    if user_row is None:
        raise ValueError("导入包中没有用户数据")
    old_name = (user_row["name"] or "用户").strip() or "用户"
    new_user_id = _new_id()
    session_rows = src.execute("SELECT * FROM sessions ORDER BY rowid").fetchall()
    group_rows = src.execute("SELECT * FROM chat_groups ORDER BY rowid").fetchall()
    message_rows = src.execute("SELECT id FROM messages").fetchall()
    group_map = {row["id"]: _new_id() for row in group_rows}
    message_map = {row["id"]: _new_id() for row in message_rows}
    session_map = {row["id"]: _new_id() for row in session_rows}
    with db() as dst:
        existing_names = {row["name"] for row in dst.execute("SELECT name FROM users")}
        name = old_name
        if name in existing_names:
            name = f"{old_name} (导入)"
            index = 2
            while name in existing_names:
                name = f"{old_name} (导入 {index})"
                index += 1
        now = now_ms()
        sort_order = int(
            dst.execute("SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM users").fetchone()["n"]
        )
        dst.execute(
            "INSERT INTO users(id, name, sort_order, created_at, updated_at) VALUES(?, ?, ?, ?, ?)",
            (new_user_id, name, sort_order, now, now),
        )
        for row in group_rows:
            dst.execute(
                "INSERT INTO chat_groups(id, user_id, parent_id, name, sort_order, created_at) VALUES(?, ?, ?, ?, ?, ?)",
                (group_map[row["id"]], new_user_id, None, row["name"], row["sort_order"], row["created_at"]),
            )
        for row in group_rows:
            if row["parent_id"] and row["parent_id"] in group_map:
                dst.execute(
                    "UPDATE chat_groups SET parent_id = ? WHERE id = ?",
                    (group_map[row["parent_id"]], group_map[row["id"]]),
                )
        for row in session_rows:
            dst.execute(
                "INSERT INTO sessions(id, user_id, group_id, title, archived, root_message_id, sort_order, created_at, updated_at) "
                "VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    session_map[row["id"]],
                    new_user_id,
                    group_map.get(row["group_id"]) if row["group_id"] else None,
                    row["title"],
                    row["archived"],
                    message_map.get(row["root_message_id"]) if row["root_message_id"] else None,
                    row["sort_order"],
                    row["created_at"],
                    row["updated_at"],
                ),
            )
        _insert_messages(src, dst, session_map, message_map)
        _copy_blocks(src, dst, message_map)
        file_map = _copy_files(src, dst, new_user_id, files_blob)
        _copy_message_files(src, dst, message_map, file_map)
        _copy_usage(src, dst, new_user_id, session_map, message_map)
        for row in src.execute("SELECT key, value, updated_at FROM user_settings"):
            dst.execute(
                "INSERT OR REPLACE INTO user_settings(user_id, key, value, updated_at) VALUES(?, ?, ?, ?)",
                (new_user_id, row["key"], row["value"], row["updated_at"]),
            )
    return {"ok": True, "kind": "user", "userId": new_user_id, "name": name, "sessions": len(session_rows)}


def _import_sessions_package(
    src: sqlite3.Connection, files_blob: dict[str, bytes], target_user_id: str
) -> dict[str, Any]:
    session_rows = src.execute("SELECT * FROM sessions ORDER BY rowid").fetchall()
    group_rows = {row["id"]: row for row in src.execute("SELECT * FROM chat_groups")}
    message_map = {row["id"]: _new_id() for row in src.execute("SELECT id FROM messages")}
    session_map = {row["id"]: _new_id() for row in session_rows}
    imported_sessions = len(session_rows)
    with db() as dst:
        if not dst.execute("SELECT 1 FROM users WHERE id = ?", (target_user_id,)).fetchone():
            raise ValueError("当前用户不存在")
        existing_groups = dst.execute(
            "SELECT id, parent_id, name FROM chat_groups WHERE user_id = ?", (target_user_id,)
        ).fetchall()
        group_lookup: dict[tuple[str | None, str], str] = {
            (row["parent_id"], row["name"]): row["id"] for row in existing_groups
        }

        def resolve_group(old_group_id: str | None) -> str | None:
            if not old_group_id:
                return None
            chain: list[sqlite3.Row] = []
            cursor: str | None = old_group_id
            seen: set[str] = set()
            while cursor and cursor not in seen:
                seen.add(cursor)
                row = group_rows.get(cursor)
                if row is None:
                    break
                chain.append(row)
                cursor = row["parent_id"]
            chain.reverse()
            parent_new: str | None = None
            for row in chain:
                key = (parent_new, row["name"])
                existing = group_lookup.get(key)
                if existing:
                    parent_new = existing
                    continue
                new_group_id = _new_id()
                dst.execute(
                    "INSERT INTO chat_groups(id, user_id, parent_id, name, sort_order, created_at) VALUES(?, ?, ?, ?, ?, ?)",
                    (new_group_id, target_user_id, parent_new, row["name"], row["sort_order"], row["created_at"]),
                )
                group_lookup[key] = new_group_id
                parent_new = new_group_id
            return parent_new

        existing_titles = {
            row["title"] for row in dst.execute("SELECT title FROM sessions WHERE user_id = ?", (target_user_id,))
        }
        max_order = float(
            dst.execute(
                "SELECT COALESCE(MAX(sort_order), 0) AS m FROM sessions WHERE user_id = ?", (target_user_id,)
            ).fetchone()["m"]
            or 0
        )
        for row in session_rows:
            title = row["title"] or "导入的会话"
            if title in existing_titles:
                base = title
                index = 1
                while title in existing_titles:
                    title = f"{base} ({index})"
                    index += 1
            existing_titles.add(title)
            max_order += 1
            now = now_ms()
            dst.execute(
                "INSERT INTO sessions(id, user_id, group_id, title, archived, root_message_id, sort_order, created_at, updated_at) "
                "VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    session_map[row["id"]],
                    target_user_id,
                    resolve_group(row["group_id"]) if row["group_id"] else None,
                    title,
                    row["archived"],
                    message_map.get(row["root_message_id"]) if row["root_message_id"] else None,
                    max_order,
                    row["created_at"],
                    now,
                ),
            )
        _insert_messages(src, dst, session_map, message_map)
        _copy_blocks(src, dst, message_map)
        file_map = _copy_files(src, dst, target_user_id, files_blob)
        _copy_message_files(src, dst, message_map, file_map)
        _copy_usage(src, dst, target_user_id, session_map, message_map)
    return {
        "ok": True,
        "kind": "sessions",
        "imported": imported_sessions,
        "sessionIds": list(session_map.values()),
    }


# ---------------- 数据管理路由 ----------------


@data_router.post("/export")
async def export_data(request: Request) -> Any:
    try:
        body = await request.json() if await request.body() else {}
    except ValueError:
        return _error("请求体格式错误")
    if not isinstance(body, dict):
        return _error("请求体格式错误")
    scope = str(body.get("scope") or "all")
    fmt = str(body.get("format") or "zip")
    if fmt not in ("zip", "db"):
        return _error("不支持的导出格式")
    stamp = _stamp()
    try:
        if scope == "all":
            db_bytes = _tag_kind(_snapshot_current_db(), "full")
            if fmt == "db":
                return _binary_response(
                    db_bytes, f"alongAIChat-all-{stamp}.db", "application/vnd.sqlite3"
                )
            data = _make_zip(db_bytes, _all_files_entries(), {"kind": "full"})
            return _binary_response(data, f"alongAIChat-all-{stamp}.zip", "application/zip")
        if scope == "user":
            user_id = str(body.get("userId") or "").strip()
            if not user_id:
                return _error("缺少用户")
            db_bytes, entries = _build_user_subdb(user_id)
            if fmt == "db":
                return _binary_response(
                    db_bytes, f"alongAIChat-user-{stamp}.db", "application/vnd.sqlite3"
                )
            data = _make_zip(db_bytes, entries, {"kind": "user"})
            return _binary_response(data, f"alongAIChat-user-{stamp}.zip", "application/zip")
        if scope == "sessions":
            ids = body.get("sessionIds")
            if not isinstance(ids, list) or not ids:
                return _error("缺少会话")
            user_id = (
                str(body.get("userId") or "").strip()
                or settings_store.get_active_user_id()
            )
            db_bytes, entries, actual = _build_sessions_subdb(
                user_id, [str(item) for item in ids if isinstance(item, (str, int))]
            )
            if fmt == "db":
                return _binary_response(
                    db_bytes, f"alongAIChat-sessions-{stamp}.db", "application/vnd.sqlite3"
                )
            data = _make_zip(db_bytes, entries, {"kind": "sessions", "sessions": len(actual)})
            return _binary_response(data, f"alongAIChat-sessions-{stamp}.zip", "application/zip")
        return _error("不支持的导出范围")
    except (ValueError, sqlite3.Error) as error:
        return _error(f"导出失败：{error}", 400)


@data_router.post("/import")
async def import_data(file: UploadFile = File(...)) -> Any:
    raw = await file.read()
    if not raw:
        return _error("导入文件为空")
    if len(raw) > MAX_IMPORT_BYTES:
        return _error("导入文件过大（超过 500MB）")
    try:
        db_bytes, files_blob, is_zip = _extract_import_payload(raw)
        with _temp_db(db_bytes) as conn:
            kind, _meta = _import_kind(conn)
            if kind == "full":
                backup_name = _auto_backup()
                _restore_full_db(db_bytes)
                if is_zip:
                    _replace_files_dir(files_blob)
                return {"ok": True, "kind": "full", "backup": backup_name, "reload": True}
            if kind == "user":
                result = _import_user_package(conn, files_blob)
                return {**result, "reload": False}
            if kind == "sessions":
                target = settings_store.get_active_user_id()
                result = _import_sessions_package(conn, files_blob, target)
                return {**result, "reload": False}
            return _error(f"未知的导出类型：{kind}")
    except (ValueError, zipfile.BadZipFile, sqlite3.Error) as error:
        return _error(f"导入失败：{error}", 400)


@data_router.get("/backups")
async def list_data_backups() -> dict[str, Any]:
    config.ensure_dirs()
    items: list[dict[str, Any]] = []
    for path in sorted(config.BACKUPS_DIR.glob("*.db"), key=lambda p: p.stat().st_mtime, reverse=True):
        stat = path.stat()
        items.append({"name": path.name, "size": stat.st_size, "createdAt": int(stat.st_mtime * 1000)})
    return {"backups": items}


@data_router.post("/backups")
async def create_data_backup() -> Any:
    try:
        name = _auto_backup()
    except sqlite3.Error as error:
        return _error(f"备份失败：{error}", 500)
    path = config.BACKUPS_DIR / name
    return {"name": name, "size": path.stat().st_size, "createdAt": int(path.stat().st_mtime * 1000)}


@data_router.get("/backups/{name}/download")
async def download_data_backup(name: str) -> Any:
    path = _backup_path(name)
    if not path:
        return _error("备份文件不存在", 404)
    return FileResponse(path, media_type="application/octet-stream", filename=path.name)


@data_router.delete("/backups/{name}")
async def delete_data_backup(name: str) -> Any:
    path = _backup_path(name)
    if not path:
        return _error("备份文件不存在", 404)
    try:
        path.unlink()
    except OSError as error:
        return _error(f"删除失败：{error}", 500)
    return {"ok": True}


@data_router.post("/backups/{name}/restore")
async def restore_data_backup(name: str) -> Any:
    path = _backup_path(name)
    if not path:
        return _error("备份文件不存在", 404)
    try:
        raw = path.read_bytes()
        _validate_sqlite_bytes(raw)
        safety = _auto_backup()
        _restore_full_db(raw)
    except (ValueError, sqlite3.Error) as error:
        return _error(f"恢复失败：{error}", 500)
    return {"ok": True, "restored": name, "backup": safety, "reload": True}


# ---------------- 附件管理路由 ----------------


@attach_router.get("")
async def attachments_overview() -> dict[str, Any]:
    with db() as conn:
        rows = conn.execute(
            """
            SELECT f.id, f.user_id, f.name, f.size, f.mime_type, f.is_image, f.created_at, f.storage_path,
                   u.name AS user_name,
                   (SELECT COUNT(*) FROM message_files mf WHERE mf.file_id = f.id) AS ref_count
            FROM files f JOIN users u ON u.id = f.user_id
            ORDER BY u.sort_order, u.created_at, f.created_at DESC
            """
        ).fetchall()
        session_rows = conn.execute(
            """
            SELECT mf.file_id AS file_id, s.title AS title
            FROM message_files mf
            JOIN messages m ON m.id = mf.message_id
            JOIN sessions s ON s.id = m.session_id
            GROUP BY mf.file_id, s.id
            """
        ).fetchall()
    titles: dict[str, list[str]] = {}
    for row in session_rows:
        titles.setdefault(row["file_id"], []).append(row["title"] or "")
    users_map: dict[str, dict[str, Any]] = {}
    for row in rows:
        entry = users_map.setdefault(
            row["user_id"],
            {
                "userId": row["user_id"],
                "userName": row["user_name"],
                "count": 0,
                "totalSize": 0,
                "files": [],
            },
        )
        entry["count"] += 1
        entry["totalSize"] += int(row["size"] or 0)
        storage_exists = bool(row["storage_path"]) and (config.FILES_DIR / row["storage_path"]).is_file()
        entry["files"].append(
            {
                "id": row["id"],
                "name": row["name"] or row["id"],
                "mimeType": row["mime_type"] or "",
                "size": int(row["size"] or 0),
                "isImage": bool(row["is_image"]),
                "createdAt": row["created_at"],
                "refCount": int(row["ref_count"] or 0),
                "sessionTitles": titles.get(row["id"], [])[:3],
                "missing": not storage_exists,
            }
        )
    return {"users": list(users_map.values())}


@attach_router.post("/delete")
async def delete_attachments(request: Request) -> Any:
    try:
        body = await request.json() if await request.body() else {}
    except ValueError:
        return _error("请求体格式错误")
    if not isinstance(body, dict):
        return _error("请求体格式错误")
    ids = body.get("ids") if isinstance(body.get("ids"), list) else []
    ids = [str(item) for item in ids if isinstance(item, (str, int)) and str(item)]
    user_id = body.get("userId") if isinstance(body.get("userId"), str) else None
    all_flag = bool(body.get("all"))
    with db() as conn:
        if all_flag and user_id:
            rows = conn.execute(
                "SELECT id, storage_path, size FROM files WHERE user_id = ?", (user_id,)
            ).fetchall()
        elif ids:
            placeholders = ",".join("?" for _ in ids)
            rows = conn.execute(
                f"SELECT id, storage_path, size FROM files WHERE id IN ({placeholders})", ids
            ).fetchall()
        else:
            return _error("请选择要删除的附件")
        target_ids = [row["id"] for row in rows]
        if target_ids:
            placeholders = ",".join("?" for _ in target_ids)
            conn.execute(f"DELETE FROM files WHERE id IN ({placeholders})", target_ids)
    for row in rows:
        if row["storage_path"]:
            files_service.remove_stored(row["storage_path"])
    return {
        "ok": True,
        "removed": len(rows),
        "freedBytes": sum(int(row["size"] or 0) for row in rows),
    }


@attach_router.post("/cleanup")
async def cleanup_attachments() -> Any:
    with db() as conn:
        rows = conn.execute(
            "SELECT id, storage_path, size FROM files WHERE id NOT IN (SELECT DISTINCT file_id FROM message_files)"
        ).fetchall()
        target_ids = [row["id"] for row in rows]
        if target_ids:
            placeholders = ",".join("?" for _ in target_ids)
            conn.execute(f"DELETE FROM files WHERE id IN ({placeholders})", target_ids)
    for row in rows:
        if row["storage_path"]:
            files_service.remove_stored(row["storage_path"])
    return {
        "ok": True,
        "removed": len(rows),
        "freedBytes": sum(int(row["size"] or 0) for row in rows),
    }
