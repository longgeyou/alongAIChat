"""DeepSeek 云端接口代理：密钥只保存、只使用于后端，前端拿到的是掩码。"""
from __future__ import annotations

import json
from typing import Any

import httpx
from fastapi import APIRouter, File, Form, Request, UploadFile
from fastapi.responses import JSONResponse, Response, StreamingResponse

from . import config, settings_store

router = APIRouter(prefix="/api/deepseek", tags=["deepseek"])

BETA_HEADER = "files-api-2025-04-14"
TIMEOUT = httpx.Timeout(connect=15.0, read=None, write=60.0, pool=15.0)


def _error(message: str, status: int = 502) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": {"type": "api_error", "message": message}})


def _disabled_error() -> JSONResponse:
    return _error("DeepSeek 云端模型已禁用，请先在「DeepSeek 模型」页面启用。", 403)


def _auth_headers(api_key: str, beta: bool = False) -> dict[str, str]:
    headers = {"x-api-key": api_key, "Authorization": f"Bearer {api_key}"}
    if beta:
        headers["anthropic-beta"] = BETA_HEADER
    return headers


async def _upstream_error(response: httpx.Response) -> JSONResponse:
    body = await response.aread()
    try:
        payload = json.loads(body)
    except (TypeError, ValueError):
        payload = {"error": {"type": "api_error", "message": body.decode("utf-8", "replace") or response.reason_phrase}}
    return JSONResponse(status_code=response.status_code, content=payload)


@router.get("/config")
async def get_config() -> dict[str, Any]:
    return settings_store.get_deepseek_public()


@router.put("/config")
async def put_config(request: Request) -> Any:
    body = await request.json()
    if not isinstance(body, dict):
        return _error("请求体格式错误", 400)
    disabled_value = body.get("disabled") if isinstance(body.get("disabled"), bool) else None
    current = settings_store.get_deepseek_secret()
    if current["disabled"]:
        # 禁用时只允许重新启用，其余配置操作一律拒绝
        if disabled_value is False:
            return settings_store.set_deepseek_config(disabled=False)
        if disabled_value is True:
            return settings_store.get_deepseek_public()
        return _disabled_error()
    api_key = body.get("apiKey") if "apiKey" in body else None
    if api_key is not None and not isinstance(api_key, str):
        return _error("API Key 格式错误", 400)
    base_url = body.get("baseUrl") if isinstance(body.get("baseUrl"), str) else None
    return settings_store.set_deepseek_config(
        api_key=api_key, base_url=base_url, disabled=disabled_value
    )


@router.post("/verify")
async def verify_key(request: Request) -> Any:
    body = await request.json() if await request.body() else {}
    candidate = body.get("apiKey") if isinstance(body, dict) else None
    secret = settings_store.get_deepseek_secret()
    if secret["disabled"]:
        return _disabled_error()
    api_key = candidate.strip() if isinstance(candidate, str) and candidate.strip() else secret["apiKey"]
    if not api_key:
        return _error("尚未配置 DeepSeek API Key", 400)
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(20.0)) as client:
            response = await client.get(
                f"{secret['baseUrl']}/models", headers={"Authorization": f"Bearer {api_key}"}
            )
    except httpx.HTTPError as error:
        return _error(f"无法连接 DeepSeek：{error}", 502)
    if response.status_code >= 400:
        return await _upstream_error(response)
    return {"ok": True}


@router.post("/anthropic/v1/messages")
async def proxy_messages(request: Request) -> Response:
    secret = settings_store.get_deepseek_secret()
    if secret["disabled"]:
        return _disabled_error()
    if not secret["apiKey"]:
        return _error("尚未配置 DeepSeek API Key", 400)
    body = await request.body()
    headers = {
        **_auth_headers(secret["apiKey"], beta=True),
        "Content-Type": request.headers.get("content-type", "application/json"),
        "Accept": request.headers.get("accept", "text/event-stream"),
        # 上游若按 gzip 压缩，转发时会保留压缩内容但没有 Content-Encoding，前端无法解析
        "Accept-Encoding": "identity",
    }

    client = httpx.AsyncClient(timeout=TIMEOUT)
    upstream_request = client.build_request(
        "POST", f"{secret['baseUrl']}/anthropic/v1/messages", headers=headers, content=body
    )
    try:
        upstream = await client.send(upstream_request, stream=True)
    except httpx.HTTPError as error:
        await client.aclose()
        return _error(f"无法连接 DeepSeek：{error}", 502)

    if upstream.status_code >= 400:
        result = await _upstream_error(upstream)
        await upstream.aclose()
        await client.aclose()
        return result

    async def stream_body():
        try:
            # 使用解码后的字节流，兼容上游压缩响应
            async for chunk in upstream.aiter_bytes():
                if chunk:
                    yield chunk
        finally:
            await upstream.aclose()
            await client.aclose()

    return StreamingResponse(
        stream_body(),
        status_code=upstream.status_code,
        media_type=upstream.headers.get("content-type", "text/event-stream"),
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/anthropic/v1/files")
async def proxy_upload_file(
    file: UploadFile = File(...), purpose: str | None = Form(default=None)
) -> Any:
    secret = settings_store.get_deepseek_secret()
    if secret["disabled"]:
        return _disabled_error()
    if not secret["apiKey"]:
        return _error("尚未配置 DeepSeek API Key", 400)
    content = await file.read()
    data = {"purpose": purpose} if purpose else {}
    files = {"file": (file.filename or "file", content, file.content_type or "application/octet-stream")}
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=15.0, read=120.0, write=120.0, pool=15.0)) as client:
            response = await client.post(
                f"{secret['baseUrl']}/anthropic/v1/files",
                headers=_auth_headers(secret["apiKey"], beta=True),
                data=data,
                files=files,
            )
    except httpx.HTTPError as error:
        return _error(f"上传到 DeepSeek 失败：{error}", 502)
    if response.status_code >= 400:
        return await _upstream_error(response)
    return JSONResponse(status_code=response.status_code, content=response.json())


@router.delete("/anthropic/v1/files/{file_id}")
async def proxy_delete_file(file_id: str) -> Any:
    secret = settings_store.get_deepseek_secret()
    if secret["disabled"]:
        return _disabled_error()
    if not secret["apiKey"]:
        return _error("尚未配置 DeepSeek API Key", 400)
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(20.0)) as client:
            response = await client.delete(
                f"{secret['baseUrl']}/anthropic/v1/files/{file_id}",
                headers=_auth_headers(secret["apiKey"], beta=True),
            )
    except httpx.HTTPError as error:
        return _error(f"无法连接 DeepSeek：{error}", 502)
    if response.status_code >= 400:
        return await _upstream_error(response)
    return Response(status_code=response.status_code, content=response.content, media_type="application/json")


@router.post("/v1/tools/asr")
async def proxy_asr(file: UploadFile = File(...)) -> Any:
    secret = settings_store.get_deepseek_secret()
    if secret["disabled"]:
        return _disabled_error()
    if not secret["apiKey"]:
        return _error("尚未配置 DeepSeek API Key", 400)
    content = await file.read()
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=15.0, read=120.0, write=120.0, pool=15.0)) as client:
            response = await client.post(
                f"{secret['baseUrl']}/v1/tools/asr",
                headers={"Authorization": f"Bearer {secret['apiKey']}"},
                files={"file": (file.filename or "recording.wav", content, file.content_type or "audio/wav")},
            )
    except httpx.HTTPError as error:
        return _error(f"语音识别服务不可用：{error}", 502)
    if response.status_code >= 400:
        return await _upstream_error(response)
    return Response(status_code=response.status_code, content=response.content, media_type="application/json")


@router.post("/v1/tools/tts")
async def proxy_tts(request: Request) -> Response:
    secret = settings_store.get_deepseek_secret()
    if secret["disabled"]:
        return _disabled_error()
    if not secret["apiKey"]:
        return _error("尚未配置 DeepSeek API Key", 400)
    body = await request.body()
    client = httpx.AsyncClient(timeout=TIMEOUT)
    try:
        upstream_request = client.build_request(
            "POST",
            f"{secret['baseUrl']}/v1/tools/tts",
            headers={
                "Authorization": f"Bearer {secret['apiKey']}",
                "Content-Type": "application/json",
            },
            content=body,
        )
        upstream = await client.send(upstream_request, stream=True)
    except httpx.HTTPError as error:
        await client.aclose()
        return _error(f"语音合成服务不可用：{error}", 502)
    if upstream.status_code >= 400:
        result = await _upstream_error(upstream)
        await upstream.aclose()
        await client.aclose()
        return result

    async def stream_body():
        try:
            async for chunk in upstream.aiter_raw():
                if chunk:
                    yield chunk
        finally:
            await upstream.aclose()
            await client.aclose()

    return StreamingResponse(
        stream_body(),
        status_code=upstream.status_code,
        media_type=upstream.headers.get("content-type", "application/octet-stream"),
    )
