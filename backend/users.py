"""本地用户空间：本机免登录切换；局域网启用后通过用户名 + 密码登录并按角色限权。"""
from __future__ import annotations

import uuid
from typing import Any

from . import auth, config
from .db import db, now_ms
from .settings_store import get_active_user_id, set_active_user_id

MAX_NAME_LENGTH = 24
DEFAULT_ADMIN_NAME = "admin"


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
    """确保存在默认管理员 admin：没有用户时创建；已有用户时把最早的用户提升为管理员并改名为 admin。"""
    with db() as conn:
        admin_row = conn.execute(
            "SELECT id FROM users WHERE role = 'admin' ORDER BY sort_order, created_at LIMIT 1"
        ).fetchone()
        if admin_row:
            admin_id = admin_row["id"]
        else:
            first = conn.execute(
                "SELECT id FROM users ORDER BY sort_order, created_at LIMIT 1"
            ).fetchone()
            if first:
                admin_id = first["id"]
                conn.execute(
                    "UPDATE users SET role = 'admin', name = ?, updated_at = ? WHERE id = ?",
                    (DEFAULT_ADMIN_NAME, now_ms(), admin_id),
                )
            else:
                admin_id = uuid.uuid4().hex
                now = now_ms()
                conn.execute(
                    "INSERT INTO users(id, name, sort_order, role, created_at, updated_at) "
                    "VALUES(?, ?, 0, 'admin', ?, ?)",
                    (admin_id, DEFAULT_ADMIN_NAME, now, now),
                )
        conn.execute("UPDATE users SET role = 'member' WHERE role IS NULL OR role = ''")
    try:
        active_id = get_active_user_id()
    except RuntimeError:
        active_id = ""
    if not active_id:
        set_active_user_id(admin_id)
    return admin_id


def list_users() -> list[dict[str, Any]]:
    active_id = get_active_user_id()
    with db() as conn:
        rows = conn.execute(
            """
            SELECT u.id, u.name, u.role, u.password_hash, u.created_at, u.updated_at,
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
            "role": row["role"] or "member",
            "hasPassword": bool(row["password_hash"]),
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
        row = conn.execute(
            "SELECT id, name, role, password_hash, created_at, updated_at FROM users WHERE id = ?",
            (user_id,),
        ).fetchone()
    if not row:
        return None
    return {
        "id": row["id"],
        "name": row["name"],
        "role": row["role"] or "member",
        "hasPassword": bool(row["password_hash"]),
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def create_user(name: str, role: str = "member", password: str | None = None) -> dict[str, Any]:
    value = _clean_name(name)
    role_value = "admin" if role == "admin" else "member"
    now = now_ms()
    user_id = uuid.uuid4().hex
    salt, digest = ("", "")
    if password:
        _validate_password(password)
        salt, digest = auth.hash_password(password)
    with db() as conn:
        if _name_taken(conn, value):
            raise UserError("已存在同名用户")
        order_row = conn.execute(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM users"
        ).fetchone()
        conn.execute(
            "INSERT INTO users(id, name, sort_order, role, password_salt, password_hash, created_at, updated_at) "
            "VALUES(?, ?, ?, ?, ?, ?, ?, ?)",
            (user_id, value, order_row["next"], role_value, salt or None, digest or None, now, now),
        )
    return {
        "id": user_id,
        "name": value,
        "role": role_value,
        "hasPassword": bool(digest),
        "createdAt": now,
        "updatedAt": now,
        "sessionCount": 0,
        "groupCount": 0,
        "active": False,
    }


def rename_user(user_id: str, name: str) -> dict[str, Any]:
    value = _clean_name(name)
    with db() as conn:
        row = conn.execute("SELECT role FROM users WHERE id = ?", (user_id,)).fetchone()
        if not row:
            raise UserError("用户不存在")
        if (row["role"] or "member") == "admin":
            raise UserError("默认管理员账号不可改名")
        if _name_taken(conn, value, exclude_id=user_id):
            raise UserError("已存在同名用户")
        conn.execute(
            "UPDATE users SET name = ?, updated_at = ? WHERE id = ?", (value, now_ms(), user_id)
        )
    return get_user(user_id) or {}


def _validate_password(password: str) -> None:
    if len(password) < 4 or len(password) > 128:
        raise UserError("密码长度需为 4-128 位")


def set_user_password(user_id: str, password: str) -> None:
    """设置或重置用户密码（仅管理员通过用户管理页面操作；本机免登录）。"""
    if not isinstance(password, str):
        raise UserError("密码格式错误")
    _validate_password(password)
    salt, digest = auth.hash_password(password)
    with db() as conn:
        row = conn.execute("SELECT id FROM users WHERE id = ?", (user_id,)).fetchone()
        if not row:
            raise UserError("用户不存在")
        conn.execute(
            "UPDATE users SET password_salt = ?, password_hash = ?, updated_at = ? WHERE id = ?",
            (salt, digest, now_ms(), user_id),
        )


def delete_user(user_id: str) -> None:
    with db() as conn:
        target = conn.execute("SELECT role FROM users WHERE id = ?", (user_id,)).fetchone()
        if not target:
            raise UserError("用户不存在")
        if (target["role"] or "member") == "admin":
            raise UserError("默认管理员账号不可删除")
        users = conn.execute("SELECT id FROM users ORDER BY sort_order, created_at").fetchall()
        if len(users) <= 1:
            raise UserError("至少保留一个用户")
        active_id = get_active_user_id()
        # 清理该用户附件原件
        files = conn.execute(
            "SELECT id, storage_path FROM files WHERE user_id = ?", (user_id,)
        ).fetchall()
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
