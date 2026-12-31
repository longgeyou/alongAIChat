"""Ollama 本地模型接口：独立于 DeepSeek 的配置、参数与调用方式。"""
from __future__ import annotations

import json
import uuid
from typing import Any

import httpx
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, StreamingResponse

from . import settings_store

router = APIRouter(prefix="/api/ollama", tags=["ollama"])

SHORT_TIMEOUT = httpx.Timeout(connect=2.5, read=6.0, write=5.0, pool=3.0)
STREAM_TIMEOUT = httpx.Timeout(connect=5.0, read=None, write=30.0, pool=5.0)


def _error(message: str, status: int = 502) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": {"type": "api_error", "message": message}})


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
    base_url = body.get("baseUrl") if isinstance(body.get("baseUrl"), str) else None
    if base_url is not None:
        cleaned = base_url.strip().rstrip("/")
        if cleaned and not (cleaned.startswith("http://") or cleaned.startswith("https://")):
            return _error("地址需要以 http:// 或 https:// 开头", 400)
        base_url = cleaned or None
    keep_alive = body.get("keepAlive") if isinstance(body.get("keepAlive"), str) else None
    return settings_store.set_ollama_config(base_url=base_url, keep_alive=keep_alive)


@router.get("/overview")
async def overview() -> dict[str, Any]:
    conf = settings_store.get_ollama_config()
    base = conf["baseUrl"]
    result: dict[str, Any] = {
        "online": False,
        "baseUrl": base,
        "version": None,
        "models": [],
        "running": [],
        "keepAlive": conf["keepAlive"],
        "error": None,
    }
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
        running_list.append(
            {
                "name": name,
                "model": item.get("model") or name,
                "size": int(item.get("size") or 0),
                "sizeVram": int(item.get("size_vram") or 0),
                "expiresAt": item.get("expires_at"),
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
    keep_alive = settings_store.ollama_keep_alive_value(conf["keepAlive"])
    payload: dict[str, Any] = {
        "model": model.strip(),
        "messages": messages,
        "stream": True,
        "keep_alive": keep_alive,
    }
    think = body.get("think")
    if think is not None:
        payload["think"] = think
    options = body.get("options")
    if isinstance(options, dict):
        cleaned = {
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
        if cleaned:
            payload["options"] = cleaned

    client = httpx.AsyncClient(timeout=STREAM_TIMEOUT)
    try:
        upstream_request = client.build_request("POST", f"{conf['baseUrl']}/api/chat", json=payload)
        upstream = await client.send(upstream_request, stream=True)
    except httpx.HTTPError as error:
        await client.aclose()
        return _error(f"无法连接 Ollama：{error}", 502)

    if upstream.status_code >= 400:
        text = (await upstream.aread()).decode("utf-8", "replace")
        await upstream.aclose()
        await client.aclose()
        message = text
        try:
            parsed = json.loads(text)
            if isinstance(parsed, dict) and isinstance(parsed.get("error"), str):
                message = parsed["error"]
        except ValueError:
            pass
        return _error(f"Ollama 返回错误：{message[:300]}", 502)

    async def stream_body():
        message_id = f"msg_{uuid.uuid4().hex[:24]}"
        block_index = -1
        open_type: str | None = None
        input_tokens = 0
        output_tokens = 0
        done_reason = "stop"
        stopped = False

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
                        "model": model.strip(),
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
            async for line in upstream.aiter_lines():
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
                if chunk.get("done"):
                    if isinstance(chunk.get("prompt_eval_count"), int):
                        input_tokens = chunk["prompt_eval_count"]
                    if isinstance(chunk.get("eval_count"), int):
                        output_tokens = chunk["eval_count"]
                    if chunk.get("done_reason") == "length":
                        done_reason = "length"
            if not stopped:
                if open_type is not None:
                    yield _sse(
                        "content_block_stop", {"type": "content_block_stop", "index": block_index}
                    )
                yield _sse(
                    "message_delta",
                    {
                        "type": "message_delta",
                        "delta": {
                            "stop_reason": "max_tokens" if done_reason == "length" else "end_turn",
                            "stop_sequence": None,
                        },
                        "usage": {
                            "input_tokens": input_tokens,
                            "cache_creation_input_tokens": 0,
                            "cache_read_input_tokens": 0,
                            "output_tokens": output_tokens,
                        },
                    },
                )
                yield _sse("message_stop", {"type": "message_stop"})
        finally:
            await upstream.aclose()
            await client.aclose()

    return StreamingResponse(
        stream_body(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
