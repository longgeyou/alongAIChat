"""本机免登录 + 局域网登录会话、密码哈希与权限判定。"""
from __future__ import annotations

import hashlib
import hmac
import secrets
import time
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from . import settings_store
from .db import db, now_ms

COOKIE_NAME = "chat_auth"
SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000
LOCAL_HOSTS = {"127.0.0.1", "::1", "::ffff:127.0.0.1", "localhost"}
PUBLIC_PATHS = {"/api/health", "/api/auth/login", "/api/auth/logout", "/api/auth/me"}
RATE_LIMIT_MAX = 5
RATE_LIMIT_WINDOW_SECONDS = 120.0

router = APIRouter(prefix="/api/auth", tags=["auth"])
_attempts: dict[str, tuple[int, float]] = {}


def hash_password(password: str) -> tuple[str, str]:
    """返回 (salt_hex, hash_hex)，使用标准库 scrypt。"""
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return salt.hex(), digest.hex()


def verify_password(password: str, salt_hex: str | None, hash_hex: str | None) -> bool:
    if not salt_hex or not hash_hex:
        return False
    try:
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(hash_hex)
    except ValueError:
        return False
    if not salt or not expected:
        return False
    try:
        derived = hashlib.scrypt(
            password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=len(expected)
        )
    except ValueError:
        return False
    return hmac.compare_digest(derived, expected)


def is_local_request(request: Request) -> bool:
    host = request.client.host if request.client else ""
    return host in LOCAL_HOSTS or host.startswith("127.")


def _error(message: str, status: int, kind: str = "auth_error") -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": {"type": kind, "message": message}})


def create_session(user_id: str) -> str:
    token = secrets.token_urlsafe(32)
    now = now_ms()
    with db() as conn:
        conn.execute("DELETE FROM auth_sessions WHERE expires_at <= ?", (now,))
        conn.execute(
            "INSERT INTO auth_sessions(token, user_id, created_at, expires_at) VALUES(?, ?, ?, ?)",
            (token, user_id, now, now + SESSION_TTL_MS),
        )
    return token


def get_session_user(token: str | None) -> dict[str, Any] | None:
    if not token:
        return None
    with db() as conn:
        row = conn.execute(
            "SELECT u.id, u.name, u.role FROM auth_sessions s JOIN users u ON u.id = s.user_id "
            "WHERE s.token = ? AND s.expires_at > ?",
            (token, now_ms()),
        ).fetchone()
    if not row:
        return None
    return {"id": row["id"], "name": row["name"], "role": row["role"] or "member"}


def delete_session(token: str | None) -> None:
    if not token:
        return
    with db() as conn:
        conn.execute("DELETE FROM auth_sessions WHERE token = ?", (token,))


_MEMBER_GET_EXACT = {"/api/ollama/overview", "/api/ollama/config", "/api/deepseek/config"}


def member_allowed(request: Request) -> bool:
    """普通成员只能使用聊天相关接口与外观/模型偏好，其余功能一律禁止。"""
    path = request.url.path
    method = request.method.upper()
    for prefix in ("/api/sessions", "/api/groups", "/api/sidebar", "/api/files"):
        if path == prefix or path.startswith(prefix + "/"):
            return True
    if path == "/api/bootstrap" and method == "GET":
        return True
    if path == "/api/settings" and method in ("GET", "PATCH"):
        return True
    if path == "/api/billing" and method == "GET":
        return True
    if path == "/api/ollama/chat" and method == "POST":
        return True
    if path in _MEMBER_GET_EXACT and method == "GET":
        return True
    if path == "/api/deepseek/anthropic/v1/messages" and method == "POST":
        return True
    if path == "/api/deepseek/anthropic/v1/files" and method == "POST":
        return True
    if path.startswith("/api/deepseek/anthropic/v1/files/") and method == "DELETE":
        return True
    if path in ("/api/deepseek/v1/tools/asr", "/api/deepseek/v1/tools/tts") and method == "POST":
        return True
    if path == "/api/auth/password" and method == "POST":
        return True
    return False


def authenticate(request: Request) -> tuple[dict[str, Any] | None, JSONResponse | None]:
    """返回 (identity, error_response)。本机免登录并视为管理员；远程必须登录并按角色限权。"""
    path = request.url.path
    if is_local_request(request):
        try:
            user_id = settings_store.get_active_user_id()
        except Exception:
            user_id = ""
        name = "admin"
        if user_id:
            with db() as conn:
                row = conn.execute("SELECT name FROM users WHERE id = ?", (user_id,)).fetchone()
            if row:
                name = row["name"]
        return {"local": True, "role": "admin", "userId": user_id, "name": name}, None
    if path in PUBLIC_PATHS:
        return None, None
    user = get_session_user(request.cookies.get(COOKIE_NAME))
    if not user:
        return None, _error("请先登录", 401)
    if user["role"] != "admin" and not member_allowed(request):
        return None, _error("当前账号没有访问该功能的权限", 403)
    return {"local": False, "role": user["role"], "userId": user["id"], "name": user["name"]}, None


def _rate_check(ip: str) -> bool:
    now = time.time()
    count, start = _attempts.get(ip, (0, now))
    if now - start > RATE_LIMIT_WINDOW_SECONDS:
        _attempts.pop(ip, None)
        return True
    return count < RATE_LIMIT_MAX


def _rate_fail(ip: str) -> None:
    now = time.time()
    count, start = _attempts.get(ip, (0, now))
    if now - start > RATE_LIMIT_WINDOW_SECONDS:
        count, start = 0, now
    _attempts[ip] = (count + 1, start)


@router.post("/login")
async def login(request: Request) -> Any:
    try:
        body = await request.json() if await request.body() else {}
    except ValueError:
        body = {}
    if not isinstance(body, dict):
        body = {}
    username = str(body.get("username") or "").strip()
    password = str(body.get("password") or "")
    ip = request.client.host if request.client else "unknown"
    if not _rate_check(ip):
        return _error("登录尝试过于频繁，请稍后再试", 429)
    if not username or not password:
        return _error("请输入用户名和密码", 400)
    with db() as conn:
        row = conn.execute(
            "SELECT id, name, role, password_salt, password_hash FROM users "
            "WHERE lower(name) = lower(?) LIMIT 1",
            (username,),
        ).fetchone()
    if not row or not row["password_hash"]:
        _rate_fail(ip)
        return _error("用户名或密码不正确", 401)
    if not verify_password(password, row["password_salt"], row["password_hash"]):
        _rate_fail(ip)
        return _error("用户名或密码不正确", 401)
    _attempts.pop(ip, None)
    token = create_session(row["id"])
    response = JSONResponse(
        {"ok": True, "user": {"id": row["id"], "name": row["name"], "role": row["role"] or "member"}}
    )
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=SESSION_TTL_MS // 1000,
        httponly=True,
        samesite="lax",
        path="/",
    )
    return response


@router.post("/logout")
async def logout(request: Request) -> Any:
    delete_session(request.cookies.get(COOKIE_NAME))
    response = JSONResponse({"ok": True})
    response.delete_cookie(COOKIE_NAME, path="/")
    return response


@router.get("/me")
async def me(request: Request) -> Any:
    lan = settings_store.get_lan_config()
    if is_local_request(request):
        info = getattr(request.state, "auth", None) or {}
        return {
            "authenticated": True,
            "local": True,
            "role": "admin",
            "user": (
                {"id": info.get("userId", ""), "name": info.get("name", "")} if info else None
            ),
            "lan": lan,
        }
    user = get_session_user(request.cookies.get(COOKIE_NAME))
    return {
        "authenticated": bool(user),
        "local": False,
        "role": user["role"] if user else None,
        "user": {"id": user["id"], "name": user["name"]} if user else None,
        "lan": lan,
    }


@router.post("/password")
async def change_password(request: Request) -> Any:
    try:
        body = await request.json() if await request.body() else {}
    except ValueError:
        body = {}
    if not isinstance(body, dict):
        return _error("请求体格式错误", 400)
    new_password = str(body.get("newPassword") or "")
    old_password = str(body.get("oldPassword") or "")
    if len(new_password) < 3 or len(new_password) > 128:
        return _error("密码长度需为 3-128 位", 400)
    if is_local_request(request):
        target_id = settings_store.get_active_user_id()
    else:
        user = get_session_user(request.cookies.get(COOKIE_NAME))
        if not user:
            return _error("请先登录", 401)
        target_id = user["id"]
        with db() as conn:
            row = conn.execute(
                "SELECT password_salt, password_hash FROM users WHERE id = ?", (target_id,)
            ).fetchone()
        if row and row["password_hash"] and not verify_password(
            old_password, row["password_salt"], row["password_hash"]
        ):
            return _error("原密码不正确", 400)
    from . import users as users_module

    users_module.set_user_password(target_id, new_password)
    return {"ok": True}
