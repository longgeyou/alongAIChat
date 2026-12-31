"""本地用户空间：无密码、无登录，只负责隔离会话与分组。"""
from __future__ import annotations

import uuid
from typing import Any

from . import config
from .db import db, now_ms
from .settings_store import get_active_user_id, set_active_user_id

MAX_NAME_LENGTH = 24


class UserError(ValueError):
    pass


def _clean_name(name: str) -> str:
    value = (name or "").strip()[:MAX_NAME_LENGTH]
    if not value:
        raise UserError("用户名不能为空")
    return value


def _name_taken(conn, name: str, exclude_id: str | None = None) -> bool:
    row = conn.execute(
        "SELECT id FROM users WHERE lower(name) = lower(?) AND id != ?",
        (name, exclude_id or ""),
    ).fetchone()
    return row is not None


def ensure_default_user() -> str:
    with db() as conn:
        row = conn.execute("SELECT id FROM users ORDER BY sort_order, created_at LIMIT 1").fetchone()
        if row:
            return row["id"]
        now = now_ms()
        user_id = uuid.uuid4().hex
        conn.execute(
            "INSERT INTO users(id, name, sort_order, created_at, updated_at) VALUES(?, ?, 0, ?, ?)",
            (user_id, config.DEFAULT_USER_NAME, now, now),
        )
    set_active_user_id(user_id)
    return user_id


def list_users() -> list[dict[str, Any]]:
    active_id = get_active_user_id()
    with db() as conn:
        rows = conn.execute(
            """
            SELECT u.id, u.name, u.created_at, u.updated_at,
                   (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id) AS session_count,
                   (SELECT COUNT(*) FROM chat_groups g WHERE g.user_id = u.id) AS group_count
            FROM users u
            ORDER BY u.sort_order, u.created_at
            """
        ).fetchall()
    return [
        {
            "id": row["id"],
            "name": row["name"],
            "createdAt": row["created_at"],
            "updatedAt": row["updated_at"],
            "sessionCount": row["session_count"],
            "groupCount": row["group_count"],
            "active": row["id"] == active_id,
        }
        for row in rows
    ]


def get_user(user_id: str) -> dict[str, Any] | None:
    with db() as conn:
        row = conn.execute("SELECT id, name, created_at, updated_at FROM users WHERE id = ?", (user_id,)).fetchone()
    if not row:
        return None
    return {
        "id": row["id"],
        "name": row["name"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def create_user(name: str) -> dict[str, Any]:
    value = _clean_name(name)
    now = now_ms()
    user_id = uuid.uuid4().hex
    with db() as conn:
        if _name_taken(conn, value):
            raise UserError("已存在同名用户")
        order_row = conn.execute("SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM users").fetchone()
        conn.execute(
            "INSERT INTO users(id, name, sort_order, created_at, updated_at) VALUES(?, ?, ?, ?, ?)",
            (user_id, value, order_row["next"], now, now),
        )
    return {"id": user_id, "name": value, "createdAt": now, "updatedAt": now, "sessionCount": 0, "groupCount": 0, "active": False}


def rename_user(user_id: str, name: str) -> dict[str, Any]:
    value = _clean_name(name)
    with db() as conn:
        if not conn.execute("SELECT 1 FROM users WHERE id = ?", (user_id,)).fetchone():
            raise UserError("用户不存在")
        if _name_taken(conn, value, exclude_id=user_id):
            raise UserError("已存在同名用户")
        conn.execute("UPDATE users SET name = ?, updated_at = ? WHERE id = ?", (value, now_ms(), user_id))
    return get_user(user_id) or {}


def delete_user(user_id: str) -> None:
    with db() as conn:
        users = conn.execute("SELECT id FROM users ORDER BY sort_order, created_at").fetchall()
        if not any(row["id"] == user_id for row in users):
            raise UserError("用户不存在")
        if len(users) <= 1:
            raise UserError("至少保留一个用户")
        active_id = get_active_user_id()
        # 清理该用户附件原件
        files = conn.execute("SELECT id, storage_path FROM files WHERE user_id = ?", (user_id,)).fetchall()
        conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
        remaining = conn.execute(
            "SELECT id FROM users ORDER BY sort_order, created_at LIMIT 1"
        ).fetchone()
    for row in files:
        path = row["storage_path"]
        if path:
            try:
                (config.DATA_DIR / "files" / path).unlink(missing_ok=True)
            except OSError:
                pass
    if active_id == user_id and remaining:
        set_active_user_id(remaining["id"])


def activate_user(user_id: str) -> dict[str, Any]:
    if not get_user(user_id):
        raise UserError("用户不存在")
    set_active_user_id(user_id)
    users = list_users()
    return next(user for user in users if user["id"] == user_id)
