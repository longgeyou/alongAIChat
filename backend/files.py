"""附件原件：二进制存储在 data/files/，数据库只保存元数据与相对路径。"""
from __future__ import annotations

import re
import shutil
import uuid
from pathlib import Path
from typing import Any

from . import config
from .db import db, now_ms

SAFE_ID = re.compile(r"^[A-Za-z0-9_-]{1,100}$")
MAX_FILE_SIZE = 100 * 1024 * 1024


class FileError(ValueError):
    pass


def safe_file_id(file_id: str) -> str:
    if SAFE_ID.match(file_id or ""):
        return file_id
    return uuid.uuid4().hex


def _target_path(user_id: str, file_id: str) -> Path:
    directory = config.FILES_DIR / user_id
    directory.mkdir(parents=True, exist_ok=True)
    return directory / file_id


def remove_stored(relative_path: str) -> None:
    if not relative_path:
        return
    target = (config.FILES_DIR / relative_path).resolve()
    try:
        target.relative_to(config.FILES_DIR.resolve())
    except ValueError:
        return
    try:
        target.unlink(missing_ok=True)
        target.parent.rmdir()
    except OSError:
        pass


def save_file_bytes(
    user_id: str,
    file_id: str,
    stream,
    name: str = "",
    mime_type: str = "",
    is_image: bool = False,
) -> dict[str, Any]:
    config.ensure_dirs()
    file_id = safe_file_id(file_id)
    with db() as conn:
        existing = conn.execute("SELECT user_id, name, mime_type, is_image FROM files WHERE id = ?", (file_id,)).fetchone()
        if existing and existing["user_id"] != user_id:
            raise FileError("文件标识冲突")
    target = _target_path(user_id, file_id)
    with target.open("wb") as out:
        shutil.copyfileobj(stream, out, length=1024 * 1024)
    size = target.stat().st_size
    if size > MAX_FILE_SIZE:
        target.unlink(missing_ok=True)
        raise FileError("文件大小超过限制")
    relative = f"{user_id}/{file_id}"
    display_name = name or (existing["name"] if existing else "") or file_id
    mime = mime_type or (existing["mime_type"] if existing else "") or "application/octet-stream"
    image_flag = is_image or bool(existing and existing["is_image"])
    with db() as conn:
        conn.execute(
            """
            INSERT INTO files(id, user_id, name, size, mime_type, is_image, storage_path, created_at)
            VALUES(?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              name = CASE WHEN excluded.name != '' THEN excluded.name ELSE files.name END,
              size = excluded.size,
              mime_type = CASE WHEN excluded.mime_type != 'application/octet-stream' THEN excluded.mime_type ELSE files.mime_type END,
              is_image = MAX(files.is_image, excluded.is_image),
              storage_path = excluded.storage_path
            """,
            (file_id, user_id, display_name, size, mime, 1 if image_flag else 0, relative, now_ms()),
        )
    return {"id": file_id, "name": display_name, "size": size}


def file_path(user_id: str, file_id: str) -> tuple[Path, str] | None:
    with db() as conn:
        row = conn.execute(
            "SELECT storage_path, mime_type FROM files WHERE id = ? AND user_id = ?", (file_id, user_id)
        ).fetchone()
    if not row or not row["storage_path"]:
        return None
    target = (config.FILES_DIR / row["storage_path"]).resolve()
    try:
        target.relative_to(config.FILES_DIR.resolve())
    except ValueError:
        return None
    if not target.exists():
        return None
    return target, row["mime_type"] or "application/octet-stream"


def file_stats(user_id: str) -> dict[str, Any]:
    with db() as conn:
        row = conn.execute(
            "SELECT COUNT(*) AS count, COALESCE(SUM(size), 0) AS bytes FROM files WHERE user_id = ? AND storage_path IS NOT NULL",
            (user_id,),
        ).fetchone()
    return {"count": row["count"], "bytes": row["bytes"]}
