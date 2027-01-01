"""FastAPI 应用：统一挂载业务接口、DeepSeek/Ollama 代理，并托管构建后的前端静态文件。"""
from __future__ import annotations

import json
import logging
import os
import socket
import subprocess
import sys
import threading
import time
import logging.handlers
import uuid
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, File, Form, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import auth, chat, config, data_manage, db, deepseek, files, ollama, settings_store, stats, system, users
from .users import UserError


def setup_logging() -> logging.Logger:
    config.ensure_dirs()
    logger = logging.getLogger("chat_demo")
    if logger.handlers:
        return logger
    logger.setLevel(logging.INFO)
    formatter = logging.Formatter("%(asctime)s %(levelname)s %(message)s", datefmt="%Y-%m-%d %H:%M:%S")
    file_handler = logging.handlers.RotatingFileHandler(
        config.LOG_PATH, maxBytes=2 * 1024 * 1024, backupCount=3, encoding="utf-8"
    )
    file_handler.setFormatter(formatter)
    logger.addHandler(file_handler)
    stream_handler = logging.StreamHandler()
    stream_handler.setFormatter(formatter)
    logger.addHandler(stream_handler)
    return logger


logger = setup_logging()


def error(message: str, status: int = 400) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": {"message": message}})


async def read_json(request: Request) -> dict[str, Any] | None:
    try:
        payload = await request.json()
    except (json.JSONDecodeError, UnicodeDecodeError):
        return None
    return payload if isinstance(payload, dict) else None


@asynccontextmanager
async def lifespan(_app: FastAPI):
    config.ensure_dirs()
    db.init_db()
    users.ensure_default_user()
    port = os.environ.get("CHAT_DEMO_PORT", "8000")
    host = os.environ.get("CHAT_DEMO_HOST", "127.0.0.1")
    logger.info("服务启动 · http://%s:%s", host, port)
    if host in ("0.0.0.0", "::"):
        logger.info("局域网服务器已开启：局域网设备需使用用户名和密码登录，本机 127.0.0.1 免登录")
    yield


app = FastAPI(title="alongAIChat local backend", version=config.APP_VERSION, lifespan=lifespan)


@app.middleware("http")
async def auth_middleware(request: Request, call_next):
    """本机免登录；局域网请求必须登录，并按角色限制管理功能。"""
    if not request.url.path.startswith("/api/"):
        return await call_next(request)
    identity, error_response = auth.authenticate(request)
    if error_response is not None:
        return error_response
    request.state.auth = identity
    token_cv = None
    if identity is not None and not identity["local"]:
        token_cv = settings_store.set_scoped_user(identity["userId"])
    try:
        return await call_next(request)
    finally:
        if token_cv is not None:
            settings_store.reset_scoped_user(token_cv)


app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"https?://(localhost|127\.0\.0\.1)(:\d+)?",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(UserError)
async def handle_user_error(_request: Request, exc: UserError):
    return error(str(exc), 400)


@app.exception_handler(ValueError)
async def handle_value_error(_request: Request, exc: ValueError):
    return error(str(exc), 400)


# ---------------- 基础与启动数据 ----------------

@app.get("/api/health")
async def health() -> dict[str, Any]:
    return {"ok": True, "version": config.APP_VERSION}


@app.get("/api/bootstrap")
async def bootstrap(request: Request) -> dict[str, Any]:
    user_id = settings_store.get_active_user_id()
    auth_info = getattr(request.state, "auth", None) or {
        "local": False,
        "role": "member",
        "userId": user_id,
        "name": "",
    }
    is_admin = bool(auth_info.get("local") or auth_info.get("role") == "admin")
    user_list = users.list_users()
    if not is_admin:
        user_list = [item for item in user_list if item["id"] == user_id]
    active = next((item for item in user_list if item["id"] == user_id), None)
    with db.db() as conn:
        row = conn.execute("SELECT value FROM meta WHERE key = 'local_migrated'").fetchone()
        needs_migration = (row["value"] if row else None) != "1"
    return {
        "version": config.APP_VERSION,
        "auth": {
            "local": bool(auth_info.get("local")),
            "role": auth_info.get("role", "member"),
            "userId": auth_info.get("userId", user_id),
            "name": auth_info.get("name", ""),
        },
        "activeUserId": user_id,
        "activeUser": active,
        "users": user_list,
        "settings": settings_store.get_app_settings(),
        "billing": settings_store.get_billing(),
        "groups": chat.list_groups(user_id),
        "sidebar": chat.get_sidebar_layout(user_id),
        "deepseek": settings_store.get_deepseek_public(),
        "ollama": settings_store.get_ollama_config(),
        "needsMigration": needs_migration,
    }


@app.get("/api/settings")
async def get_settings() -> dict[str, Any]:
    return {"settings": settings_store.get_app_settings(), "billing": settings_store.get_billing()}


@app.patch("/api/settings")
async def patch_settings(request: Request) -> Any:
    body = await read_json(request)
    if body is None:
        return error("请求体格式错误")
    billing = body.pop("billing", None)
    if body:
        settings_store.patch_app_settings(body)
    if isinstance(billing, dict):
        settings_store.save_billing(billing)
    return {"settings": settings_store.get_app_settings(), "billing": settings_store.get_billing()}


@app.get("/api/billing")
async def get_billing() -> dict[str, Any]:
    return settings_store.get_billing()


@app.put("/api/billing")
async def put_billing(request: Request) -> Any:
    body = await read_json(request)
    if body is None:
        return error("请求体格式错误")
    return settings_store.save_billing(body)


# ---------------- 用户 ----------------

@app.get("/api/users")
async def get_users() -> dict[str, Any]:
    return {"users": users.list_users(), "activeUserId": settings_store.get_active_user_id()}


@app.post("/api/users")
async def post_user(request: Request) -> Any:
    body = await read_json(request)
    if body is None:
        return error("请求体格式错误")
    role = str(body.get("role") or "member")
    password = body.get("password")
    return users.create_user(
        str(body.get("name") or ""),
        role=role,
        password=str(password) if isinstance(password, str) and password else None,
    )


@app.post("/api/users/{user_id}/password")
async def post_user_password(user_id: str, request: Request) -> Any:
    body = await read_json(request)
    if body is None:
        return error("请求体格式错误")
    users.set_user_password(user_id, str(body.get("password") or ""))
    return {"ok": True}


@app.patch("/api/users/{user_id}")
async def patch_user(user_id: str, request: Request) -> Any:
    body = await read_json(request)
    if body is None:
        return error("请求体格式错误")
    return users.rename_user(user_id, str(body.get("name") or ""))


@app.delete("/api/users/{user_id}")
async def delete_user(user_id: str) -> Any:
    users.delete_user(user_id)
    return {"ok": True, "activeUserId": settings_store.get_active_user_id()}


@app.post("/api/users/{user_id}/activate")
async def activate_user(user_id: str) -> Any:
    active = users.activate_user(user_id)
    return {"ok": True, "activeUser": active, "activeUserId": user_id}


# ---------------- 局域网访问设置 ----------------


def _ipv4_interfaces() -> list[dict[str, str]]:
    addresses: set[str] = set()
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            address = info[4][0]
            if isinstance(address, str):
                addresses.add(address)
    except OSError:
        pass
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            sock.connect(("8.8.8.8", 80))
            addresses.add(sock.getsockname()[0])
        finally:
            sock.close()
    except OSError:
        pass
    return [
        {"address": ip, "label": ip}
        for ip in sorted(addresses)
        if not ip.startswith("127.") and ip != "0.0.0.0"
    ]


def _local_port() -> int:
    raw = os.environ.get("CHAT_DEMO_LOCAL_PORT") or os.environ.get("CHAT_DEMO_PORT") or "8000"
    try:
        return int(raw)
    except ValueError:
        return 8000


@app.get("/api/lan")
async def get_lan() -> dict[str, Any]:
    return {
        "config": settings_store.get_lan_config(),
        "interfaces": _ipv4_interfaces(),
        "current": {
            "host": os.environ.get("CHAT_DEMO_HOST", "127.0.0.1"),
            "port": int(os.environ.get("CHAT_DEMO_PORT", "8000")),
        },
        "localPort": _local_port(),
    }


@app.put("/api/lan")
async def put_lan(request: Request) -> Any:
    body = await read_json(request)
    if body is None:
        return error("请求体格式错误")
    enabled = body.get("enabled") if isinstance(body.get("enabled"), bool) else None
    host = body.get("host") if isinstance(body.get("host"), str) else None
    port_raw = body.get("port")
    port: int | None = None
    if port_raw is not None:
        try:
            port = int(port_raw)
        except (TypeError, ValueError):
            return error("端口格式错误")
    try:
        saved = settings_store.set_lan_config(enabled=enabled, host=host, port=port)
    except ValueError as exc:
        return error(str(exc))
    return {
        "config": saved,
        "interfaces": _ipv4_interfaces(),
        "restartRequired": True,
    }


_restart_lock = threading.Lock()


def _start_new_server_process(target_port: int | None = None) -> None:
    """以相同启动参数派生新的后端进程（网页端切换局域网访问后使用）。"""
    env = os.environ.copy()
    env["ALONG_RESTART_DELAY"] = "1.0"
    if target_port is not None:
        env["ALONG_RESTART_PORT"] = str(target_port)
    else:
        env.pop("ALONG_RESTART_PORT", None)
    # 避免上次启动写入的监听地址/端口覆盖本次根据数据库配置重新计算的监听地址
    env.pop("CHAT_DEMO_HOST", None)
    env.pop("CHAT_DEMO_PORT", None)
    # PyInstaller onefile 会通过环境变量告知子进程复用旧的解包目录，派生新进程前需清理
    env["PYINSTALLER_RESET_ENVIRONMENT"] = "1"
    for key in list(env):
        if key.startswith("_PYI_") or key.startswith("_MEIPASS"):
            env.pop(key, None)
    args = sys.argv[1:]
    if getattr(sys, "frozen", False):
        command = [sys.executable, *args]
        cwd = os.path.dirname(os.path.abspath(sys.executable))
    else:
        command = [sys.executable, os.path.abspath(sys.argv[0]), *args]
        cwd = os.getcwd()
    logger.info("重启服务器：启动新进程 %s（cwd=%s）", command, cwd)
    try:
        child_log_path = config.DATA_DIR / "server-restart.log"
        child_log_path.parent.mkdir(parents=True, exist_ok=True)
        child_out = open(child_log_path, "ab")
    except OSError:
        child_log_path = None
        child_out = subprocess.DEVNULL
    try:
        if os.name == "nt":
            flags = getattr(subprocess, "DETACHED_PROCESS", 8) | getattr(
                subprocess, "CREATE_NEW_PROCESS_GROUP", 0x200
            )
            child = subprocess.Popen(
                command,
                cwd=cwd,
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=child_out,
                stderr=subprocess.STDOUT,
                close_fds=True,
                creationflags=flags,
            )
        else:
            child = subprocess.Popen(
                command,
                cwd=cwd,
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=child_out,
                stderr=subprocess.STDOUT,
                close_fds=True,
                start_new_session=True,
            )
        logger.info("新进程已启动：pid=%s", child.pid)
    finally:
        if child_log_path is not None:
            child_out.close()


@app.post("/api/lan/restart")
async def post_lan_restart() -> Any:
    """保存局域网配置后重启后端进程使其监听新地址/端口。"""
    if not _restart_lock.acquire(blocking=False):
        return error("服务器正在重启中，请稍候", 409)
    lan = settings_store.get_lan_config()
    next_port = int(lan["port"]) if lan.get("enabled") else _local_port()

    def worker() -> None:
        time.sleep(0.45)
        try:
            _start_new_server_process(next_port)
        except Exception as exc:  # pragma: no cover - 环境异常时恢复服务
            logger.exception("重启服务器失败：%s", exc)
            _restart_lock.release()
            return
        time.sleep(0.15)
        os._exit(0)

    threading.Thread(target=worker, daemon=True).start()
    return {"ok": True, "restarting": True, "port": next_port}


# ---------------- 分组与侧栏布局 ----------------

@app.get("/api/groups")
async def get_groups() -> dict[str, Any]:
    return {"groups": chat.list_groups(settings_store.get_active_user_id())}


@app.post("/api/groups")
async def post_group(request: Request) -> Any:
    body = await read_json(request)
    if body is None:
        return error("请求体格式错误")
    user_id = settings_store.get_active_user_id()
    parent_id = body.get("parentId")
    group_id = body.get("id") if isinstance(body.get("id"), str) else None
    return chat.create_group(
        user_id,
        str(body.get("name") or ""),
        parent_id if isinstance(parent_id, str) else None,
        group_id,
    )


@app.patch("/api/groups/{group_id}")
async def patch_group(group_id: str, request: Request) -> Any:
    body = await read_json(request)
    if body is None:
        return error("请求体格式错误")
    user_id = settings_store.get_active_user_id()
    name = body.get("name") if isinstance(body.get("name"), str) else None
    parent = body["parentId"] if "parentId" in body else ...
    return chat.update_group(user_id, group_id, name=name, parent_id=parent)


@app.delete("/api/groups/{group_id}")
async def delete_group(group_id: str) -> Any:
    chat.delete_group(settings_store.get_active_user_id(), group_id)
    return {"ok": True}


@app.get("/api/sidebar")
async def get_sidebar() -> dict[str, Any]:
    return chat.get_sidebar_layout(settings_store.get_active_user_id())


@app.put("/api/sidebar")
async def put_sidebar(request: Request) -> Any:
    body = await read_json(request)
    if body is None:
        return error("请求体格式错误")
    return chat.save_sidebar_layout(settings_store.get_active_user_id(), body)


# ---------------- 会话与消息 ----------------

@app.get("/api/sessions")
async def get_sessions() -> dict[str, Any]:
    return {"sessions": chat.list_sessions(settings_store.get_active_user_id())}


@app.put("/api/sessions/{session_id}")
async def put_session(session_id: str, request: Request) -> Any:
    body = await read_json(request)
    if body is None:
        return error("请求体格式错误")
    session = {**body, "id": session_id}
    chat.save_session(settings_store.get_active_user_id(), session)
    return {"ok": True}


@app.post("/api/sessions/replace")
async def post_replace_sessions(request: Request) -> Any:
    body = await read_json(request)
    if body is None:
        return error("请求体格式错误")
    sessions = body.get("sessions")
    if not isinstance(sessions, list):
        return error("缺少会话列表")
    count = chat.replace_sessions(settings_store.get_active_user_id(), sessions)
    return {"ok": True, "imported": count}


@app.get("/api/sessions/{session_id}")
async def get_session(session_id: str) -> Any:
    session = chat.load_session(settings_store.get_active_user_id(), session_id)
    if session is None:
        return error("会话不存在", 404)
    return session


@app.patch("/api/sessions/{session_id}")
async def patch_session(session_id: str, request: Request) -> Any:
    body = await read_json(request)
    if body is None:
        return error("请求体格式错误")
    user_id = settings_store.get_active_user_id()
    if isinstance(body.get("title"), str):
        chat.rename_session(user_id, session_id, body["title"])
    group = body["groupId"] if "groupId" in body else ...
    archived = body["archived"] if "archived" in body else ...
    if group is not ... or archived is not ...:
        chat.update_session_fields(user_id, session_id, group_id=group, archived=archived)
    return {"ok": True}


@app.delete("/api/sessions/{session_id}")
async def delete_session(session_id: str) -> Any:
    chat.delete_session(settings_store.get_active_user_id(), session_id)
    return {"ok": True}


# ---------------- 附件 ----------------

@app.post("/api/files/{file_id}")
async def upload_file(
    file_id: str,
    file: UploadFile = File(...),
    name: str | None = Form(default=None),
    mime_type: str | None = Form(default=None),
    is_image: bool = Form(default=False),
) -> Any:
    user_id = settings_store.get_active_user_id()
    try:
        saved = files.save_file_bytes(
            user_id,
            file_id,
            file.file,
            name=name or file.filename or "",
            mime_type=mime_type or file.content_type or "",
            is_image=is_image,
        )
    except files.FileError as exc:
        return error(str(exc), 400)
    return {"ok": True, **saved}


@app.get("/api/files/{file_id}")
async def download_file(file_id: str) -> Any:
    found = files.file_path(settings_store.get_active_user_id(), file_id)
    if not found:
        return error("文件不存在", 404)
    path, mime = found
    return FileResponse(path, media_type=mime or "application/octet-stream")


# ---------------- 本地数据迁移 ----------------

@app.post("/api/migrate/local")
async def migrate_local(request: Request) -> Any:
    if db.get_meta("local_migrated") == "1":
        return {"ok": True, "imported": 0, "skipped": True}
    body = await read_json(request)
    if body is None:
        return error("请求体格式错误")
    user_id = settings_store.get_active_user_id()
    if isinstance(body.get("settings"), dict):
        settings_store.patch_app_settings(body["settings"])
    if isinstance(body.get("billing"), dict):
        settings_store.save_billing(body["billing"])
    legacy_key = body.get("apiKey")
    if isinstance(legacy_key, str) and legacy_key.strip():
        settings_store.set_deepseek_config(api_key=legacy_key.strip())
    groups = body.get("groups")
    if isinstance(groups, list):
        with db.db() as conn:
            for item in groups:
                if not isinstance(item, dict) or not item.get("id") or not item.get("name"):
                    continue
                conn.execute(
                    "INSERT OR IGNORE INTO chat_groups(id, user_id, parent_id, name, sort_order, created_at) VALUES(?, ?, NULL, ?, ?, ?)",
                    (
                        str(item["id"]),
                        user_id,
                        str(item["name"])[:40],
                        int(item.get("createdAt") or db.now_ms()),
                        0,
                    ),
                )
            for item in groups:
                if isinstance(item, dict) and item.get("id") and item.get("parentId"):
                    conn.execute(
                        "UPDATE chat_groups SET parent_id = ? WHERE id = ? AND user_id = ? AND EXISTS "
                        "(SELECT 1 FROM chat_groups p WHERE p.id = ? AND p.user_id = ?)",
                        (str(item["parentId"]), str(item["id"]), user_id, str(item["parentId"]), user_id),
                    )
    if isinstance(body.get("sidebar"), dict):
        chat.save_sidebar_layout(user_id, body["sidebar"])
    imported = 0
    sessions = body.get("sessions")
    if isinstance(sessions, list):
        billing = settings_store.get_billing()
        with db.db() as conn:
            for session in sessions:
                if not isinstance(session, dict) or not session.get("id"):
                    continue
                chat._save_session(conn, user_id, session, billing)
                imported += 1
    logger.info("本地数据迁移完成 · 导入 %s 个会话", imported)
    return {"ok": True, "imported": imported}


@app.post("/api/migrate/complete")
async def migrate_complete() -> dict[str, Any]:
    db.set_meta("local_migrated", "1")
    return {"ok": True}


# ---------------- 统计、系统、厂商 ----------------

@app.get("/api/stats")
async def get_stats(days: int = 30) -> dict[str, Any]:
    return stats.get_stats(days)

app.include_router(deepseek.router)
app.include_router(ollama.router)
app.include_router(system.router)
app.include_router(auth.router)
app.include_router(data_manage.data_router)
app.include_router(data_manage.attach_router)


# ---------------- 前端静态文件 ----------------

if (config.DIST_DIR / "index.html").exists():
    app.mount("/", StaticFiles(directory=str(config.DIST_DIR), html=True), name="frontend")
else:
    @app.get("/")
    async def missing_frontend() -> Any:
        return JSONResponse(
            status_code=200,
            content={"message": "前端尚未构建，请先在 chat-demo-main 目录执行 pnpm run build"},
        )
