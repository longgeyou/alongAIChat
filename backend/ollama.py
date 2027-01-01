"""Ollama 本地模型接口：独立于 DeepSeek 的配置、参数与调用方式。"""
from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import signal
import subprocess
import time
import uuid
from typing import Any
from urllib.parse import urlparse

import httpx
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, StreamingResponse

from . import file_reader, files, settings_store, web_search

router = APIRouter(prefix="/api/ollama", tags=["ollama"])

SHORT_TIMEOUT = httpx.Timeout(connect=2.5, read=6.0, write=5.0, pool=3.0)
STREAM_TIMEOUT = httpx.Timeout(connect=5.0, read=None, write=30.0, pool=5.0)
CHAT_TIMEOUT = httpx.Timeout(connect=5.0, read=120.0, write=30.0, pool=5.0)
LOAD_TIMEOUT = httpx.Timeout(connect=5.0, read=900.0, write=20.0, pool=5.0)

# 由后端启动的 `ollama serve` 进程（用于停止服务）
_serve_process: subprocess.Popen | None = None

CONTEXT_MIN = 1024
CONTEXT_MAX = 262144
CONTEXT_ERROR = "上下文大小需为 1k～256k（例如 4k 或 5000）"
KEEP_ALIVE_ERROR = "保持连接时间格式不正确：可填 1h、30m、90s，纯数字按分钟，或填「永久」"

_FOREVER_WORDS = {"永久", "永远", "永久保持", "forever", "-1"}
_KEEP_ALIVE_UNITS: dict[str, int] = {
    "": 60,
    "s": 1,
    "sec": 1,
    "secs": 1,
    "秒": 1,
    "秒钟": 1,
    "m": 60,
    "min": 60,
    "mins": 60,
    "分": 60,
    "分钟": 60,
    "h": 3600,
    "hr": 3600,
    "hrs": 3600,
    "hour": 3600,
    "hours": 3600,
    "小时": 3600,
    "时": 3600,
    "d": 86400,
    "day": 86400,
    "days": 86400,
    "天": 86400,
}
_KEEP_ALIVE_PATTERN = re.compile(
    r"(\d+(?:\.\d+)?)(秒钟|秒|分钟|分|小时|时|天|hours|hour|hrs|hr|mins|min|secs|sec|days|day|h|m|s|d)?"
)
_CONTEXT_PATTERN = re.compile(r"(\d+(?:\.\d+)?)(k?)")


def parse_context_length(value: Any) -> int:
    """解析上下文大小：纯数字按 tokens，k 后缀按 ×1024；范围 1k～256k。"""
    if isinstance(value, bool) or value is None:
        raise ValueError(CONTEXT_ERROR)
    if isinstance(value, (int, float)):
        tokens = round(float(value))
    elif isinstance(value, str):
        text = re.sub(r"\s+", "", value.strip().lower())
        match = _CONTEXT_PATTERN.fullmatch(text)
        if not match:
            raise ValueError(CONTEXT_ERROR)
        number = float(match.group(1))
        tokens = round(number * (1024 if match.group(2) == "k" else 1))
    else:
        raise ValueError(CONTEXT_ERROR)
    if tokens < CONTEXT_MIN or tokens > CONTEXT_MAX:
        raise ValueError(CONTEXT_ERROR)
    return int(tokens)


def parse_keep_alive_setting(value: Any) -> int:
    """解析保持连接时间：返回秒数；-1 表示永久。纯数字按分钟，也接受「永久」/forever。"""
    if isinstance(value, bool) or value is None:
        raise ValueError(KEEP_ALIVE_ERROR)
    if isinstance(value, (int, float)):
        text = str(value).strip().lower()
    elif isinstance(value, str):
        text = re.sub(r"\s+", "", value.strip().lower())
    else:
        raise ValueError(KEEP_ALIVE_ERROR)
    if not text:
        raise ValueError(KEEP_ALIVE_ERROR)
    if text in _FOREVER_WORDS:
        return -1
    match = _KEEP_ALIVE_PATTERN.fullmatch(text)
    if not match:
        raise ValueError(KEEP_ALIVE_ERROR)
    number = float(match.group(1))
    multiplier = _KEEP_ALIVE_UNITS.get(match.group(2) or "", 60)
    seconds = round(number * multiplier)
    if seconds < 1:
        raise ValueError(KEEP_ALIVE_ERROR)
    return int(seconds)


def processor_label(size: int, size_vram: int) -> str:
    """按 ps 的 size 与 size_vram 估算 CPU/GPU 占比，与 `ollama ps` 的 PROCESSOR 列一致。"""
    if size <= 0:
        return ""
    gpu = max(0, min(100, round(size_vram / size * 100)))
    if gpu >= 100:
        return "100% GPU"
    if gpu <= 0:
        return "100% CPU"
    return f"{100 - gpu}%/{gpu}% CPU/GPU"


def _upstream_error_text(response: httpx.Response) -> str:
    text = response.text[:500]
    try:
        parsed = response.json()
        if isinstance(parsed, dict) and isinstance(parsed.get("error"), str):
            return parsed["error"]
    except ValueError:
        pass
    return text


async def _probe(base: str) -> bool:
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=1.5, read=1.5, write=1.5, pool=1.0)) as client:
            response = await client.get(f"{base}/api/version")
        return response.status_code < 400
    except httpx.HTTPError:
        return False


async def _running_names(base: str) -> set[str]:
    try:
        async with httpx.AsyncClient(timeout=SHORT_TIMEOUT) as client:
            response = await client.get(f"{base}/api/ps")
        if response.status_code >= 400:
            return set()
        data = response.json()
    except (httpx.HTTPError, ValueError):
        return set()
    names: set[str] = set()
    for item in (data.get("models") if isinstance(data, dict) else []) or []:
        if isinstance(item, dict):
            name = item.get("name") or item.get("model")
            if isinstance(name, str) and name:
                names.add(name)
            model = item.get("model")
            if isinstance(model, str) and model:
                names.add(model)
    return names


async def _load_model(base: str, model: str, num_ctx: int, keep_alive: int) -> None:
    """用指定上下文与保持时间加载模型（空 prompt 调 /api/generate）。"""
    payload = {
        "model": model,
        "prompt": "",
        "stream": False,
        "keep_alive": keep_alive,
        "options": {"num_ctx": num_ctx},
    }
    async with httpx.AsyncClient(timeout=LOAD_TIMEOUT) as client:
        response = await client.post(f"{base}/api/generate", json=payload)
    if response.status_code >= 400:
        raise RuntimeError(_upstream_error_text(response))
    try:
        data = response.json()
    except ValueError:
        data = {}
    if isinstance(data, dict) and isinstance(data.get("error"), str) and data["error"]:
        raise RuntimeError(data["error"])


def _find_ollama_executable() -> str | None:
    found = shutil.which("ollama")
    if found:
        return found
    candidates: list[str] = []
    if os.name == "nt":
        local_app_data = os.environ.get("LOCALAPPDATA")
        if local_app_data:
            candidates.append(os.path.join(local_app_data, "Programs", "Ollama", "ollama.exe"))
        for env_key in ("ProgramFiles", "ProgramFiles(x86)"):
            base = os.environ.get(env_key)
            if base:
                candidates.append(os.path.join(base, "Ollama", "ollama.exe"))
    else:
        candidates.extend(["/usr/local/bin/ollama", "/usr/bin/ollama", "/opt/homebrew/bin/ollama"])
    for candidate in candidates:
        if os.path.isfile(candidate):
            return candidate
    return None


def _error(message: str, status: int = 502) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": {"type": "api_error", "message": message}})


def _disabled_error() -> JSONResponse:
    return _error("Ollama 本地模型功能已禁用，请先在「Ollama 本地」页面启用。", 403)


def _sse(event: str, payload: dict[str, Any]) -> bytes:
    return f"event: {event}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n".encode("utf-8")


@router.get("/config")
async def get_config() -> dict[str, Any]:
    return settings_store.get_ollama_config()


@router.put("/config")
async def put_config(request: Request) -> Any:
    body = await request.json()
    if not isinstance(body, dict):
        return _error("请求体格式错误", 400)
    disabled = body.get("disabled") if isinstance(body.get("disabled"), bool) else None
    current = settings_store.get_ollama_config()
    if current["disabled"]:
        if disabled is False:
            return settings_store.set_ollama_config(disabled=False)
        if disabled is True:
            return current
        return _disabled_error()
    base_url = body.get("baseUrl") if isinstance(body.get("baseUrl"), str) else None
    if base_url is not None:
        cleaned = base_url.strip().rstrip("/")
        if cleaned and not (cleaned.startswith("http://") or cleaned.startswith("https://")):
            return _error("地址需要以 http:// 或 https:// 开头", 400)
        base_url = cleaned or None
    keep_alive = body.get("keepAlive") if isinstance(body.get("keepAlive"), str) else None
    file_tool_enabled = (
        body.get("fileToolEnabled") if isinstance(body.get("fileToolEnabled"), bool) else None
    )
    web_search_enabled = (
        body.get("webSearchEnabled") if isinstance(body.get("webSearchEnabled"), bool) else None
    )
    web_search_limit: int | None = None
    raw_limit = body.get("webSearchLimit")
    if raw_limit is not None:
        if isinstance(raw_limit, bool) or not isinstance(raw_limit, int):
            return _error("联网搜索次数限制需为整数（0 表示不限制）", 400)
        if raw_limit < 0 or raw_limit > settings_store.MAX_OLLAMA_WEB_SEARCH_LIMIT:
            return _error(
                f"联网搜索次数限制需在 0-{settings_store.MAX_OLLAMA_WEB_SEARCH_LIMIT} 之间（0 表示不限制）",
                400,
            )
        web_search_limit = raw_limit
    return settings_store.set_ollama_config(
        base_url=base_url,
        keep_alive=keep_alive,
        disabled=disabled,
        file_tool_enabled=file_tool_enabled,
        web_search_enabled=web_search_enabled,
        web_search_limit=web_search_limit,
    )


@router.get("/overview")
async def overview() -> dict[str, Any]:
    conf = settings_store.get_ollama_config()
    base = conf["baseUrl"]
    result: dict[str, Any] = {
        "online": False,
        "disabled": bool(conf.get("disabled")),
        "baseUrl": base,
        "version": None,
        "models": [],
        "running": [],
        "keepAlive": conf["keepAlive"],
        "fileToolEnabled": bool(conf.get("fileToolEnabled", True)),
        "webSearchEnabled": bool(conf.get("webSearchEnabled", False)),
        "webSearchLimit": int(conf.get("webSearchLimit", settings_store.DEFAULT_OLLAMA_WEB_SEARCH_LIMIT)),
        "defaults": dict(settings_store.OLLAMA_DEFAULT_MODEL_SETTINGS),
        "error": None,
    }
    if result["disabled"]:
        return result
    try:
        async with httpx.AsyncClient(timeout=SHORT_TIMEOUT) as client:
            tags_resp = await client.get(f"{base}/api/tags")
            if tags_resp.status_code >= 400:
                result["error"] = f"Ollama 返回 {tags_resp.status_code}"
                return result
            tags = tags_resp.json()
            version = None
            running_payload: dict[str, Any] = {}
            try:
                version_resp = await client.get(f"{base}/api/version")
                if version_resp.status_code < 400:
                    version = version_resp.json().get("version")
            except httpx.HTTPError:
                pass
            try:
                ps_resp = await client.get(f"{base}/api/ps")
                if ps_resp.status_code < 400:
                    running_payload = ps_resp.json()
            except httpx.HTTPError:
                pass
    except (httpx.HTTPError, ValueError) as error:
        result["error"] = str(error)
        return result

    running_raw = running_payload.get("models") if isinstance(running_payload, dict) else []
    running_list: list[dict[str, Any]] = []
    running_names: set[str] = set()
    for item in running_raw or []:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or item.get("model") or "")
        if not name:
            continue
        running_names.add(name)
        size = int(item.get("size") or 0)
        size_vram = int(item.get("size_vram") or 0)
        running_list.append(
            {
                "name": name,
                "model": item.get("model") or name,
                "size": size,
                "sizeVram": size_vram,
                "expiresAt": item.get("expires_at"),
                "processor": processor_label(size, size_vram),
                "settings": settings_store.get_ollama_model_settings(name),
            }
        )

    models: list[dict[str, Any]] = []
    total_size = 0
    for item in (tags.get("models") if isinstance(tags, dict) else []) or []:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or item.get("model") or "")
        if not name:
            continue
        details = item.get("details") if isinstance(item.get("details"), dict) else {}
        size = int(item.get("size") or 0)
        total_size += size
        models.append(
            {
                "name": name,
                "model": item.get("model") or name,
                "size": size,
                "modifiedAt": item.get("modified_at"),
                "running": name in running_names,
                "settings": settings_store.get_ollama_model_settings(name),
                "details": {
                    "family": details.get("family") or "",
                    "parameterSize": details.get("parameter_size") or "",
                    "quantizationLevel": details.get("quantization_level") or "",
                    "format": details.get("format") or "",
                },
            }
        )
    result.update(
        {
            "online": True,
            "version": version,
            "models": models,
            "running": running_list,
            "totalSize": total_size,
            "defaults": dict(settings_store.OLLAMA_DEFAULT_MODEL_SETTINGS),
        }
    )
    return result


@router.post("/unload")
async def unload(request: Request) -> Any:
    body = await request.json()
    model = body.get("model") if isinstance(body, dict) else None
    if not isinstance(model, str) or not model.strip():
        return _error("缺少模型名称", 400)
    conf = settings_store.get_ollama_config()
    if conf.get("disabled"):
        return _disabled_error()
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(20.0)) as client:
            response = await client.post(
                f"{conf['baseUrl']}/api/generate",
                json={"model": model.strip(), "keep_alive": 0},
            )
    except httpx.HTTPError as error:
        return _error(f"无法连接 Ollama：{error}", 502)
    if response.status_code >= 400:
        return _error(f"卸载失败：{response.text[:300]}", response.status_code)
    return {"ok": True, "model": model.strip()}


def _listener_pids(port: int) -> set[int]:
    """找出本机正在监听指定端口的进程号。"""
    pids: set[int] = set()
    if os.name == "nt":
        try:
            result = subprocess.run(
                ["netstat", "-ano"],
                capture_output=True,
                text=True,
                errors="replace",
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
        except OSError:
            return pids
        for line in result.stdout.splitlines():
            parts = line.split()
            if len(parts) >= 5 and parts[0].upper().startswith("TCP") and parts[3].upper() == "LISTENING":
                if parts[1].rsplit(":", 1)[-1] == str(port):
                    try:
                        pids.add(int(parts[4]))
                    except ValueError:
                        pass
    else:
        try:
            result = subprocess.run(
                ["lsof", "-ti", f"tcp:{port}", "-sTCP:LISTEN"],
                capture_output=True,
                text=True,
                errors="replace",
            )
        except OSError:
            return pids
        for token in result.stdout.split():
            if token.isdigit():
                pids.add(int(token))
    return pids


def _terminate_pid_tree(pid: int) -> None:
    if os.name == "nt":
        try:
            subprocess.run(
                ["taskkill", "/PID", str(pid), "/T", "/F"],
                capture_output=True,
                text=True,
                errors="replace",
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
        except OSError:
            pass
        return
    try:
        os.kill(pid, signal.SIGTERM)
    except (ProcessLookupError, PermissionError):
        pass


@router.post("/shutdown")
async def shutdown() -> Any:
    """关闭本机 Ollama 服务（仅支持本机地址）。"""
    global _serve_process
    conf = settings_store.get_ollama_config()
    if conf.get("disabled"):
        return _disabled_error()
    base = conf["baseUrl"]
    host = (urlparse(base).hostname or "").lower()
    if host not in ("127.0.0.1", "localhost", "::1"):
        return _error("当前 Ollama 地址不是本机地址，无法从后端关闭。", 400)
    if not await _probe(base):
        _serve_process = None
        return {"ok": True, "alreadyStopped": True, "baseUrl": base}
    parsed = urlparse(base)
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    pids: set[int] = set()
    if _serve_process is not None:
        if _serve_process.poll() is None:
            pids.add(_serve_process.pid)
        _serve_process = None
    pids |= _listener_pids(port)
    if not pids:
        return _error("未找到正在运行的 Ollama 服务进程。", 502)
    for pid in pids:
        _terminate_pid_tree(pid)
    for _ in range(25):
        await asyncio.sleep(0.25)
        if not await _probe(base):
            return {"ok": True, "stopped": True, "baseUrl": base}
    return _error("已尝试结束 Ollama 进程，但服务仍在运行（可能被 Ollama 桌面托盘自动拉起），请在系统托盘退出 Ollama。", 502)


@router.post("/launch")
async def launch() -> Any:
    """在后端所在机器启动 `ollama serve`（仅本机地址可用）。"""
    conf = settings_store.get_ollama_config()
    if conf.get("disabled"):
        return _disabled_error()
    base = conf["baseUrl"]
    if await _probe(base):
        return {"ok": True, "alreadyRunning": True, "baseUrl": base}
    host = (urlparse(base).hostname or "").lower()
    if host not in ("127.0.0.1", "localhost", "::1"):
        return _error("当前 Ollama 地址不是本机地址，无法由后端启动；请先在对应机器运行 ollama serve，或修改连接设置。", 400)
    executable = _find_ollama_executable()
    if not executable:
        return _error("未找到 ollama 命令，请确认已安装 Ollama 并加入 PATH。", 400)
    popen_kwargs: dict[str, Any] = {
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
    }
    if os.name == "nt":
        popen_kwargs["creationflags"] = (
            subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.DETACHED_PROCESS | subprocess.CREATE_NO_WINDOW
        )
    global _serve_process
    try:
        _serve_process = subprocess.Popen([executable, "serve"], **popen_kwargs)
    except OSError as error:
        return _error(f"启动 ollama serve 失败：{error}", 500)
    for _ in range(25):
        await asyncio.sleep(0.4)
        if await _probe(base):
            return {"ok": True, "started": True, "baseUrl": base}
    return _error("已尝试执行 ollama serve，但服务在 10 秒内未就绪，请检查端口是否被占用或查看 Ollama 日志。", 502)


@router.post("/start")
async def start_model(request: Request) -> Any:
    """按该模型已保存的设定（上下文 + 保持时间）加载模型。"""
    body = await request.json()
    model = body.get("model") if isinstance(body, dict) else None
    if not isinstance(model, str) or not model.strip():
        return _error("缺少模型名称", 400)
    name = model.strip()
    conf = settings_store.get_ollama_config()
    if conf.get("disabled"):
        return _disabled_error()
    settings = settings_store.get_ollama_model_settings(name)
    try:
        await _load_model(conf["baseUrl"], name, settings["numCtx"], settings["keepAlive"])
    except httpx.HTTPError as error:
        return _error(f"无法连接 Ollama：{error}", 502)
    except RuntimeError as error:
        return _error(f"加载模型失败：{error}", 502)
    return {"ok": True, "model": name, "settings": settings}


@router.put("/models/settings")
async def put_model_settings(request: Request) -> Any:
    """保存某个模型的设定；若该模型正在运行，立即按新参数重新加载生效。"""
    body = await request.json()
    if not isinstance(body, dict):
        return _error("请求体格式错误", 400)
    model = body.get("model")
    if not isinstance(model, str) or not model.strip():
        return _error("缺少模型名称", 400)
    name = model.strip()
    if settings_store.get_ollama_config().get("disabled"):
        return _disabled_error()
    num_ctx = parse_context_length(body.get("context"))
    keep_alive = parse_keep_alive_setting(body.get("keepAlive"))

    raw_apply = body.get("apply", True)
    should_apply = raw_apply if isinstance(raw_apply, bool) else True

    stored_map = settings_store.get_ollama_model_settings_map()
    previous = stored_map.get(name)
    settings_store.set_ollama_model_settings(name, num_ctx, keep_alive)

    conf = settings_store.get_ollama_config()
    base = conf["baseUrl"]
    applied = False
    if should_apply and name in await _running_names(base):
        try:
            await _load_model(base, name, num_ctx, keep_alive)
            applied = True
        except (httpx.HTTPError, RuntimeError) as error:
            if previous is None:
                settings_store.delete_ollama_model_settings(name)
            else:
                settings_store.set_ollama_model_settings(
                    name,
                    previous.get("numCtx", settings_store.DEFAULT_OLLAMA_NUM_CTX),
                    previous.get("keepAlive", settings_store.DEFAULT_OLLAMA_KEEP_ALIVE),
                )
            return _error(f"重新加载模型失败，已恢复原设定：{error}", 502)
    return {
        "ok": True,
        "model": name,
        "applied": applied,
        "settings": {"numCtx": num_ctx, "keepAlive": keep_alive},
    }


MAX_TOOL_ROUNDS = 12
DEFAULT_READ_CHARS = 4000
MAX_READ_CHARS = 12000
_CAPABILITY_TTL = 60.0
_capability_cache: dict[str, tuple[float, set[str] | None]] = {}


def _parse_upstream_error(text: str) -> str:
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict) and isinstance(parsed.get("error"), str):
            return parsed["error"]
    except ValueError:
        pass
    return text or "未知错误"


async def _get_model_capabilities(
    client: httpx.AsyncClient, base: str, model: str
) -> set[str] | None:
    now = time.monotonic()
    cached = _capability_cache.get(model)
    if cached is not None and now - cached[0] < _CAPABILITY_TTL:
        return cached[1]
    caps: set[str] | None = None
    try:
        response = await client.post(
            f"{base}/api/show",
            json={"model": model},
            timeout=httpx.Timeout(connect=3.0, read=8.0, write=5.0, pool=3.0),
        )
        if response.status_code < 400:
            payload = response.json()
            raw = payload.get("capabilities") if isinstance(payload, dict) else None
            if isinstance(raw, list):
                caps = {str(item).lower() for item in raw if isinstance(item, str)}
    except (httpx.HTTPError, ValueError):
        caps = None
    _capability_cache[model] = (now, caps)
    return caps


def _prepare_chat_messages(
    raw_messages: list[Any], user_id: str
) -> tuple[list[dict[str, Any]], dict[str, dict[str, Any]], list[dict[str, Any]]]:
    """清洗前端消息并从本地附件库解析可读文件（只允许当前用户已保存的文件）。"""
    cleaned: list[dict[str, Any]] = []
    file_map: dict[str, dict[str, Any]] = {}
    all_files: list[dict[str, Any]] = []
    for raw in raw_messages:
        if not isinstance(raw, dict):
            continue
        role = raw.get("role")
        if role not in ("user", "assistant", "system"):
            continue
        content = raw.get("content")
        content = content if isinstance(content, str) else ""
        refs: list[dict[str, Any]] = []
        if role == "user" and isinstance(raw.get("files"), list):
            seen_in_message: set[str] = set()
            for item in raw.get("files") or []:
                if not isinstance(item, dict):
                    continue
                file_id = item.get("id")
                if not isinstance(file_id, str) or not file_id or file_id in seen_in_message:
                    continue
                found = files.file_path(user_id, file_id) if user_id else None
                if not found:
                    continue
                path, stored_mime = found
                name = str(item.get("name") or path.name or file_id)
                mime = str(item.get("mimeType") or stored_mime or "")
                info = file_map.get(file_id)
                if info is None:
                    info = {"id": file_id, "name": name, "mime": mime, "path": path}
                    file_map[file_id] = info
                    all_files.append(info)
                refs.append(info)
                seen_in_message.add(file_id)
        cleaned.append({"role": role, "content": content, "files": refs})
    return cleaned, file_map, all_files


WEB_SEARCH_INSTRUCTION = (
    "当问题涉及最新信息、实时数据、历史出处、人物作品或你不确定的事实时，请调用 web_search 搜索互联网。"
    "搜索结果通常只有标题与摘要，需要核实原文、出处或细节时，请继续调用 web_fetch 打开最相关的链接阅读正文；"
    "若摘要与问题不相关或信息不足，请更换更精确的关键词重新搜索，不要根据不相关结果猜测。回答中请附上参考链接。"
)


def _build_upstream_messages(
    cleaned: list[dict[str, Any]],
    all_files: list[dict[str, Any]],
    supports_vision: bool,
    use_tools: bool,
    num_ctx: int,
    web_search_enabled: bool = False,
) -> list[dict[str, Any]]:
    messages: list[dict[str, Any]] = []
    for item in cleaned:
        message: dict[str, Any] = {"role": item["role"], "content": item["content"]}
        refs = item.get("files") or []
        if item["role"] == "user" and refs:
            if not message["content"].strip():
                message["content"] = "请阅读我上传的文件并回答。"
            if supports_vision:
                images: list[str] = []
                for info in refs:
                    try:
                        kind = file_reader.classify_file(info["name"], info["mime"])
                    except file_reader.FileReadError:
                        continue
                    if kind != "image":
                        continue
                    try:
                        images.append(file_reader.image_to_base64(info["path"]))
                    except file_reader.FileReadError:
                        continue
                if images:
                    message["images"] = images
        messages.append(message)

    if not all_files:
        if use_tools and web_search_enabled:
            messages.insert(0, {"role": "system", "content": WEB_SEARCH_INSTRUCTION})
        return messages

    if use_tools:
        instructions = [
            "当用户的问题涉及上传的文件时，请先调用 read_file 工具读取对应文件内容，再根据读取到的内容回答，不要凭空猜测文件内容。"
        ]
        if web_search_enabled:
            instructions.append(WEB_SEARCH_INSTRUCTION)
        if supports_vision and any(
            _safe_kind(info) == "image" for info in all_files
        ):
            instructions.append("用户上传的图片已作为图像随消息附带，可直接查看图片内容。")
            # 图片已原生附带时，仅在问题涉及图片文字/细节时也可调用 read_file 获取说明
        messages.insert(0, {"role": "system", "content": "".join(instructions)})
        return messages

    parts: list[str] = []
    budget = max(1500, int(num_ctx * 1.2))
    remaining = budget
    for info in all_files:
        try:
            kind, text = file_reader.extract_text(info["path"], info["name"], info["mime"])
        except file_reader.FileReadError as error:
            parts.append(f"【文件 {info['name']}】读取失败：{error}")
            continue
        if kind == "image":
            if supports_vision:
                continue
            parts.append(
                f"【图片附件 {info['name']}】当前模型不支持视觉识别，无法读取图片内容。"
            )
            continue
        if not text.strip():
            parts.append(f"【文件 {info['name']}】未提取到文本内容。")
            continue
        if remaining <= 0:
            parts.append(f"【文件 {info['name']}】因上下文长度限制未展开。")
            continue
        snippet = text[:remaining]
        remaining -= len(snippet)
        truncated = len(snippet) < len(text)
        block = f"【文件 {info['name']}】\n{snippet}"
        if truncated:
            block += "\n…（内容已按上下文大小截断）"
        parts.append(block)
    if parts:
        messages.insert(
            0,
            {
                "role": "system",
                "content": "以下是用户上传的文件内容，请结合这些内容回答用户问题：\n\n"
                + "\n\n".join(parts),
            },
        )
    return messages


def _safe_kind(info: dict[str, Any]) -> str | None:
    try:
        return file_reader.classify_file(info["name"], info["mime"])
    except file_reader.FileReadError:
        return None


def _file_tool_definition(all_files: list[dict[str, Any]]) -> dict[str, Any]:
    listed = "\n".join(f"- {info['id']}: {info['name']}" for info in all_files[:40])
    return {
        "type": "function",
        "function": {
            "name": "read_file",
            "description": (
                "读取用户上传的文件内容，支持 txt、pdf、docx 与图片。"
                "当前可读取的文件列表：\n" + listed
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "file_id": {
                        "type": "string",
                        "description": "要读取的文件 id（使用当前可读取文件列表中的 id）",
                    },
                    "start": {
                        "type": "integer",
                        "description": "可选，从第几个字符开始读取，默认 0",
                    },
                    "max_chars": {
                        "type": "integer",
                        "description": "可选，本次最多读取的字符数，默认 4000，最大 12000",
                    },
                },
                "required": ["file_id"],
            },
        },
    }


def _make_file_tool_executor(file_map: dict[str, dict[str, Any]], num_ctx: int):
    cache: dict[str, tuple[str, str]] = {}
    max_chars_limit = max(1500, min(MAX_READ_CHARS, int(max(1, num_ctx) * 0.9)))

    def get_extracted(info: dict[str, Any]) -> tuple[str, str]:
        file_id = info["id"]
        if file_id not in cache:
            cache[file_id] = file_reader.extract_text(
                info["path"], info["name"], info["mime"]
            )
        return cache[file_id]

    def execute(arguments: Any) -> str:
        if not isinstance(arguments, dict):
            return "read_file 参数格式错误，需要提供 file_id。"
        file_id = arguments.get("file_id") or arguments.get("fileId") or arguments.get("id")
        if not isinstance(file_id, str) or not file_id.strip():
            return "缺少 file_id 参数。"
        file_id = file_id.strip()
        info = file_map.get(file_id)
        if info is None:
            matched = next((item for item in file_map.values() if item["name"] == file_id), None)
            if matched is None:
                available = "、".join(f"{item['id']}({item['name']})" for item in file_map.values())
                return f"未找到文件 {file_id}。当前可读取的文件：{available or '无'}"
            info = matched
        try:
            kind, text = get_extracted(info)
        except file_reader.FileReadError as error:
            return f"读取文件《{info['name']}》失败：{error}"
        if kind == "image":
            return (
                f"图片文件《{info['name']}》已作为图像随消息附带，请直接查看图片内容；"
                "如果当前模型无法识别图片，请直接说明这一点。"
            )
        if not text.strip():
            return f"文件《{info['name']}》中没有可提取的文本内容。"
        try:
            start_value = int(arguments.get("start", 0))
        except (TypeError, ValueError):
            start_value = 0
        try:
            max_value = int(arguments.get("max_chars", DEFAULT_READ_CHARS))
        except (TypeError, ValueError):
            max_value = DEFAULT_READ_CHARS
        start = max(0, min(start_value, max(0, len(text) - 1)))
        max_chars = max(500, min(max_chars_limit, max_value))
        end = min(len(text), start + max_chars)
        chunk = text[start:end]
        header = (
            f"文件《{info['name']}》内容（共 {len(text)} 字符，"
            f"本次返回第 {start + 1}-{end} 字符）：\n"
        )
        footer = (
            f"\n（还有 {len(text) - end} 字符未读取，如需继续读取请把 start 设为 {end}）"
            if end < len(text)
            else ""
        )
        return header + chunk + footer

    return execute


def _web_search_tool_definitions() -> list[dict[str, Any]]:
    return [
        {
            "type": "function",
            "function": {
                "name": "web_search",
                "description": (
                    "搜索互联网（支持中文与英文搜索引擎），返回若干条搜索结果的标题、链接与摘要。"
                    "适合查询最新信息、历史出处、人物作品或核实不确定的事实；"
                    "摘要不足时可再用 web_fetch 阅读具体网页。"
                ),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": {"type": "string", "description": "搜索关键词"},
                        "limit": {
                            "type": "integer",
                            "description": "可选，返回结果条数，默认 5，最大 8",
                        },
                    },
                    "required": ["query"],
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "web_fetch",
                "description": "打开一个网页链接并提取正文文本，用于阅读搜索结果中的具体页面。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "url": {"type": "string", "description": "要读取的网页地址（http 或 https）"},
                        "max_chars": {
                            "type": "integer",
                            "description": "可选，最多读取的字符数，默认 4000，最大 8000",
                        },
                    },
                    "required": ["url"],
                },
            },
        },
    ]


async def _execute_web_tool(tool_name: str, arguments: Any, num_ctx: int) -> str:
    """执行联网搜索 / 网页抓取工具，返回给模型阅读的文本结果。"""
    if not isinstance(arguments, dict):
        arguments = {}
    page_limit = max(1000, min(web_search.MAX_FETCH_CHARS, int(max(1, num_ctx) * 0.6)))
    if tool_name == "web_search":
        query = arguments.get("query") or arguments.get("q")
        if not isinstance(query, str) or not query.strip():
            return "web_search 缺少 query 参数。"
        try:
            limit = int(arguments.get("limit", web_search.DEFAULT_RESULTS))
        except (TypeError, ValueError):
            limit = web_search.DEFAULT_RESULTS
        try:
            results = await web_search.search_web(query.strip(), limit)
        except Exception as error:  # 网络与服务异常都以文本反馈给模型
            return f"联网搜索失败：{error}"
        if not results:
            return "没有找到相关搜索结果。"
        lines = [f"以下是「{query.strip()}」的搜索结果（共 {len(results)} 条，摘要可能不完整，可对相关链接调用 web_fetch 阅读正文）："]
        for index, item in enumerate(results, 1):
            lines.append(
                f"{index}. {item.get('title', '')}\n   链接：{item.get('url', '')}\n   摘要：{item.get('snippet', '')}"
            )
        return "\n".join(lines)
    if tool_name == "web_fetch":
        url = arguments.get("url")
        if not isinstance(url, str) or not url.strip():
            return "web_fetch 缺少 url 参数。"
        try:
            requested = int(arguments.get("max_chars", 4000))
        except (TypeError, ValueError):
            requested = 4000
        limit = max(500, min(page_limit, requested))
        try:
            title, text = await web_search.fetch_page(url.strip(), limit)
        except Exception as error:
            return f"打开网页失败：{error}"
        if not text.strip():
            return f"网页《{url.strip()}》没有可提取的正文内容。"
        return f"网页标题：{title or url.strip()}\n网页地址：{url.strip()}\n正文内容：\n{text}"
    return f"未知或不可用的工具：{tool_name}"


def _parse_tool_call(raw_call: dict[str, Any]) -> tuple[str, dict[str, Any]] | None:
    function = raw_call.get("function")
    if not isinstance(function, dict):
        return None
    name = function.get("name")
    if not isinstance(name, str) or not name:
        return None
    arguments = function.get("arguments")
    if isinstance(arguments, str):
        try:
            arguments = json.loads(arguments)
        except ValueError:
            arguments = {}
    if not isinstance(arguments, dict):
        arguments = {}
    return name, arguments


def _tool_call_detail(tool_name: str, arguments: dict[str, Any], file_map: dict[str, dict[str, Any]]) -> str:
    """提取用于前端展示的工具调用摘要（文件名 / 搜索词 / 网页地址）。"""
    if tool_name == "read_file":
        file_id = arguments.get("file_id") or arguments.get("fileId") or arguments.get("id")
        if isinstance(file_id, str) and file_id:
            info = file_map.get(file_id) or next(
                (item for item in file_map.values() if item["name"] == file_id), None
            )
            return str(info["name"]) if info else file_id[:80]
        return ""
    if tool_name == "web_search":
        query = arguments.get("query") or arguments.get("q")
        return str(query).strip()[:120] if isinstance(query, str) else ""
    if tool_name == "web_fetch":
        url = arguments.get("url")
        return str(url).strip()[:200] if isinstance(url, str) else ""
    return ""


def _tool_result_failed(result: str) -> bool:
    return result.startswith(
        ("未知", "缺少", "读取文件失败", "联网搜索失败", "打开网页失败", "web_search 缺少", "web_fetch 缺少")
    )


@router.post("/chat")
async def chat(request: Request) -> Any:
    body = await request.json()
    if not isinstance(body, dict):
        return _error("请求体格式错误", 400)
    model = body.get("model")
    messages = body.get("messages")
    if not isinstance(model, str) or not model.strip() or not isinstance(messages, list) or not messages:
        return _error("缺少模型或消息内容", 400)

    conf = settings_store.get_ollama_config()
    if conf.get("disabled"):
        return _disabled_error()
    model_name = model.strip()
    model_settings = settings_store.get_ollama_model_settings(model_name)
    file_tool_enabled = bool(conf.get("fileToolEnabled", True))
    web_search_enabled = bool(conf.get("webSearchEnabled", False))
    web_search_limit = int(conf.get("webSearchLimit", settings_store.DEFAULT_OLLAMA_WEB_SEARCH_LIMIT))
    raw_web_search = body.get("webSearch")
    # 请求里显式带 webSearch 时按本轮开关决定是否提供联网工具；未带时沿用全局开关
    web_search_requested = raw_web_search if isinstance(raw_web_search, bool) else True
    web_search_on = bool(web_search_enabled and web_search_requested)

    try:
        user_id = settings_store.get_active_user_id()
    except Exception:
        user_id = ""

    cleaned, file_map, all_files = _prepare_chat_messages(messages, user_id)
    last_user = next((item for item in reversed(cleaned) if item["role"] == "user"), None)
    if not file_tool_enabled and last_user is not None and last_user["files"]:
        return _error("Ollama 文件读取工具未启用，请先在「Ollama 本地」页面启用。", 403)
    if not file_tool_enabled:
        for item in cleaned:
            item["files"] = []
        file_map = {}
        all_files = []

    cleaned_options: dict[str, Any] = {}
    options = body.get("options")
    if isinstance(options, dict):
        cleaned_options = {
            key: value
            for key, value in options.items()
            if key
            in (
                "temperature",
                "top_p",
                "top_k",
                "num_ctx",
                "num_predict",
                "seed",
                "repeat_penalty",
                "presence_penalty",
                "frequency_penalty",
            )
            and isinstance(value, (int, float))
        }
    cleaned_options["num_ctx"] = model_settings["numCtx"]
    think = body.get("think")

    client = httpx.AsyncClient(timeout=CHAT_TIMEOUT)
    capabilities: set[str] | None = set()
    if all_files or web_search_on:
        capabilities = await _get_model_capabilities(client, conf["baseUrl"], model_name)
    supports_tools = (
        bool(all_files or web_search_on)
        and capabilities is not None
        and "tools" in capabilities
    )
    supports_vision = capabilities is not None and "vision" in capabilities
    web_tools_on = bool(web_search_on and supports_tools)
    num_ctx = model_settings["numCtx"]

    def build_upstream(use_tools: bool) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        chat_messages = _build_upstream_messages(
            cleaned, all_files, supports_vision, use_tools, num_ctx, web_tools_on
        )
        tool_defs: list[dict[str, Any]] = []
        if use_tools:
            if all_files:
                tool_defs.append(_file_tool_definition(all_files))
            if web_tools_on:
                tool_defs.extend(_web_search_tool_definitions())
        return chat_messages, tool_defs

    chat_messages, tool_defs = build_upstream(supports_tools)

    def make_payload(msgs: list[dict[str, Any]], tools: list[dict[str, Any]]) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "model": model_name,
            "messages": msgs,
            "stream": True,
            "keep_alive": model_settings["keepAlive"],
            "options": cleaned_options,
        }
        if think is not None:
            payload["think"] = think
        if tools:
            payload["tools"] = tools
        return payload

    async def open_upstream(msgs: list[dict[str, Any]], tools: list[dict[str, Any]]) -> httpx.Response:
        upstream_request = client.build_request(
            "POST", f"{conf['baseUrl']}/api/chat", json=make_payload(msgs, tools)
        )
        return await client.send(upstream_request, stream=True)

    try:
        upstream = await open_upstream(chat_messages, tool_defs)
    except httpx.HTTPError as error:
        await client.aclose()
        return _error(f"无法连接 Ollama：{error}", 502)

    if upstream.status_code >= 400:
        error_text = (await upstream.aread()).decode("utf-8", "replace")
        await upstream.aclose()
        error_message = _parse_upstream_error(error_text)
        # 模型声明支持工具但实际拒绝 tools 时，自动退回「预注入文件内容」的方式
        if supports_tools and "tool" in error_message.lower():
            supports_tools = False
            chat_messages, tool_defs = build_upstream(False)
            try:
                upstream = await open_upstream(chat_messages, tool_defs)
            except httpx.HTTPError as error:
                await client.aclose()
                return _error(f"无法连接 Ollama：{error}", 502)
            if upstream.status_code >= 400:
                error_text = (await upstream.aread()).decode("utf-8", "replace")
                await upstream.aclose()
                await client.aclose()
                return _error(f"Ollama 返回错误：{_parse_upstream_error(error_text)[:300]}", 502)
        else:
            await client.aclose()
            return _error(f"Ollama 返回错误：{error_message[:300]}", 502)

    execute_tool = _make_file_tool_executor(file_map, num_ctx) if all_files else None

    async def stream_body():
        message_id = f"msg_{uuid.uuid4().hex[:24]}"
        block_index = -1
        open_type: str | None = None
        total_output_tokens = 0
        final_input_tokens = 0
        total_generation_ms = 0.0
        done_reason = "stop"
        stopped = False
        finalized = False
        web_search_used = 0
        current_upstream: httpx.Response | None = upstream
        current_messages = list(chat_messages)
        tools_on = bool(tool_defs)

        def start_block(kind: str) -> list[bytes]:
            nonlocal block_index, open_type
            events: list[bytes] = []
            if open_type is not None:
                events.append(
                    _sse(
                        "content_block_stop",
                        {"type": "content_block_stop", "index": block_index},
                    )
                )
            block_index += 1
            open_type = kind
            block = (
                {"type": "thinking", "thinking": ""}
                if kind == "thinking"
                else {"type": "text", "text": ""}
            )
            events.append(
                _sse(
                    "content_block_start",
                    {"type": "content_block_start", "index": block_index, "content_block": block},
                )
            )
            return events

        try:
            yield _sse(
                "message_start",
                {
                    "type": "message_start",
                    "message": {
                        "id": message_id,
                        "type": "message",
                        "role": "assistant",
                        "model": model_name,
                        "content": [],
                        "usage": {
                            "input_tokens": 0,
                            "cache_creation_input_tokens": 0,
                            "cache_read_input_tokens": 0,
                            "output_tokens": 0,
                        },
                    },
                },
            )
            for round_index in range(MAX_TOOL_ROUNDS + 1):
                if current_upstream is None:
                    try:
                        current_upstream = await open_upstream(
                            current_messages, tool_defs if tools_on else []
                        )
                    except httpx.HTTPError as error:
                        yield _sse(
                            "error",
                            {
                                "type": "error",
                                "error": {"type": "api_error", "message": f"无法连接 Ollama：{error}"},
                            },
                        )
                        stopped = True
                        break
                    if current_upstream.status_code >= 400:
                        error_text = (await current_upstream.aread()).decode("utf-8", "replace")
                        await current_upstream.aclose()
                        current_upstream = None
                        yield _sse(
                            "error",
                            {
                                "type": "error",
                                "error": {
                                    "type": "api_error",
                                    "message": f"Ollama 返回错误：{_parse_upstream_error(error_text)[:300]}",
                                },
                            },
                        )
                        stopped = True
                        break

                round_content: list[str] = []
                round_thinking: list[str] = []
                round_tool_calls: list[dict[str, Any]] = []
                round_output_tokens = 0
                round_generation_ms = 0.0
                round_input_tokens: int | None = None
                round_done_reason = "stop"

                stream_error: str | None = None
                try:
                    async for line in current_upstream.aiter_lines():
                        if not line.strip():
                            continue
                        try:
                            chunk = json.loads(line)
                        except ValueError:
                            continue
                        if not isinstance(chunk, dict):
                            continue
                        if isinstance(chunk.get("error"), str):
                            yield _sse(
                                "error",
                                {"type": "error", "error": {"type": "api_error", "message": chunk["error"]}},
                            )
                            stopped = True
                            break
                        message = chunk.get("message") if isinstance(chunk.get("message"), dict) else {}
                        thinking = message.get("thinking")
                        if isinstance(thinking, str) and thinking:
                            round_thinking.append(thinking)
                            if open_type != "thinking":
                                for event in start_block("thinking"):
                                    yield event
                            yield _sse(
                                "content_block_delta",
                                {
                                    "type": "content_block_delta",
                                    "index": block_index,
                                    "delta": {"type": "thinking_delta", "thinking": thinking},
                                },
                            )
                        content = message.get("content")
                        if isinstance(content, str) and content:
                            round_content.append(content)
                            if open_type != "text":
                                for event in start_block("text"):
                                    yield event
                            yield _sse(
                                "content_block_delta",
                                {
                                    "type": "content_block_delta",
                                    "index": block_index,
                                    "delta": {"type": "text_delta", "text": content},
                                },
                            )
                        raw_tool_calls = message.get("tool_calls")
                        if isinstance(raw_tool_calls, list):
                            for item in raw_tool_calls:
                                if isinstance(item, dict):
                                    round_tool_calls.append(item)
                        if chunk.get("done"):
                            if isinstance(chunk.get("prompt_eval_count"), int):
                                round_input_tokens = chunk["prompt_eval_count"]
                            if isinstance(chunk.get("eval_count"), int):
                                round_output_tokens = chunk["eval_count"]
                            eval_duration = chunk.get("eval_duration")
                            if isinstance(eval_duration, (int, float)) and eval_duration > 0:
                                round_generation_ms = round(eval_duration / 1_000_000, 3)
                            if chunk.get("done_reason") == "length":
                                round_done_reason = "length"

                except httpx.TimeoutException:
                    stream_error = "模型响应超时（长时间没有新输出），已终止本次回答。"
                except httpx.HTTPError as error:
                    stream_error = f"与 Ollama 的连接中断：{error}"
                if stream_error:
                    yield _sse(
                        "error",
                        {"type": "error", "error": {"type": "api_error", "message": stream_error}},
                    )
                    stopped = True
                await current_upstream.aclose()
                current_upstream = None
                if stopped:
                    break

                total_output_tokens += round_output_tokens
                total_generation_ms += round_generation_ms
                if round_input_tokens is not None:
                    final_input_tokens = round_input_tokens
                done_reason = round_done_reason

                if round_tool_calls and tools_on:
                    if round_index >= MAX_TOOL_ROUNDS:
                        yield _sse(
                            "error",
                            {
                                "type": "error",
                                "error": {
                                    "type": "api_error",
                                    "message": "工具调用次数过多，已停止本轮回答。",
                                },
                            },
                        )
                        stopped = True
                        break
                    if open_type is not None:
                        yield _sse(
                            "content_block_stop",
                            {"type": "content_block_stop", "index": block_index},
                        )
                        open_type = None
                    assistant_message: dict[str, Any] = {
                        "role": "assistant",
                        "content": "".join(round_content),
                    }
                    if round_thinking:
                        assistant_message["thinking"] = "".join(round_thinking)
                    assistant_message["tool_calls"] = round_tool_calls
                    current_messages.append(assistant_message)
                    for raw_call in round_tool_calls:
                        parsed_call = _parse_tool_call(raw_call)
                        if parsed_call is None:
                            continue
                        tool_name, tool_args = parsed_call
                        call_id = f"tool_{uuid.uuid4().hex[:16]}"
                        detail = _tool_call_detail(tool_name, tool_args, file_map)
                        yield _sse(
                            "local_tool_use",
                            {
                                "type": "local_tool_use",
                                "id": call_id,
                                "name": tool_name,
                                "detail": detail,
                            },
                        )
                        if tool_name == "read_file" and execute_tool is not None:
                            result = execute_tool(tool_args)
                        elif tool_name == "web_search" and web_tools_on:
                            if web_search_limit > 0 and web_search_used >= web_search_limit:
                                result = (
                                    f"联网搜索次数已达上限（{web_search_limit} 次），"
                                    "请基于已有搜索结果与知识回答，不要再调用 web_search。"
                                )
                            else:
                                web_search_used += 1
                                result = await _execute_web_tool(tool_name, tool_args, num_ctx)
                        elif tool_name == "web_fetch" and web_tools_on:
                            result = await _execute_web_tool(tool_name, tool_args, num_ctx)
                        else:
                            result = f"未知或不可用的工具：{tool_name}"
                        yield _sse(
                            "local_tool_result",
                            {
                                "type": "local_tool_result",
                                "id": call_id,
                                "ok": not _tool_result_failed(result),
                            },
                        )
                        current_messages.append(
                            {
                                "role": "tool",
                                "content": result,
                                "tool_name": tool_name,
                            }
                        )
                    continue

                if open_type is not None:
                    yield _sse(
                        "content_block_stop", {"type": "content_block_stop", "index": block_index}
                    )
                    open_type = None
                delta_payload: dict[str, Any] = {
                    "type": "message_delta",
                    "delta": {
                        "stop_reason": "max_tokens" if done_reason == "length" else "end_turn",
                        "stop_sequence": None,
                    },
                    "usage": {
                        "input_tokens": final_input_tokens,
                        "cache_creation_input_tokens": 0,
                        "cache_read_input_tokens": 0,
                        "output_tokens": total_output_tokens,
                    },
                }
                if total_generation_ms > 0:
                    delta_payload["generation_ms"] = round(total_generation_ms, 3)
                yield _sse("message_delta", delta_payload)
                yield _sse("message_stop", {"type": "message_stop"})
                finalized = True
                break

            if not stopped and not finalized:
                yield _sse(
                    "error",
                    {
                        "type": "error",
                        "error": {"type": "api_error", "message": "模型未返回有效回复。"},
                    },
                )
        finally:
            if current_upstream is not None:
                await current_upstream.aclose()
            await client.aclose()

    return StreamingResponse(
        stream_body(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
