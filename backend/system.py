"""后端管理：服务状态、运行配置（只读）、日志与数据库备份。"""
from __future__ import annotations

import logging
import os
import re
import sqlite3
import time
from datetime import datetime
from typing import Any

import httpx
from fastapi import APIRouter, Query
from fastapi.responses import FileResponse, JSONResponse

from . import config, files, settings_store
from .db import db

router = APIRouter(prefix="/api/system", tags=["system"])

START_TIME = time.time()
LOG_PATTERN = re.compile(r"^(\d{4}-\d{2}-\d{2} (\d{2}:\d{2}:\d{2}))(?:,\d+)? (\w+) (.*)$")
MAX_BACKUPS = 10


def _db_size() -> int:
    total = 0
    for suffix in ("", "-wal", "-shm"):
        path = config.DB_PATH.with_name(config.DB_PATH.name + suffix)
        if path.exists():
            total += path.stat().st_size
    return total


def list_backups() -> list[dict[str, Any]]:
    config.ensure_dirs()
    items: list[dict[str, Any]] = []
    for path in sorted(config.BACKUPS_DIR.glob("*.db"), key=lambda p: p.stat().st_mtime, reverse=True):
        stat = path.stat()
        items.append(
            {
                "name": path.name,
                "size": stat.st_size,
                "createdAt": int(stat.st_mtime * 1000),
            }
        )
    return items


@router.get("/status")
async def status() -> dict[str, Any]:
    ollama_conf = settings_store.get_ollama_config()
    ollama_online = False
    running_models = 0
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=2.0, read=4.0, write=3.0, pool=2.0)) as client:
            response = await client.get(f"{ollama_conf['baseUrl']}/api/tags")
            if response.status_code < 400:
                ollama_online = True
            try:
                ps_response = await client.get(f"{ollama_conf['baseUrl']}/api/ps")
                if ps_response.status_code < 400:
                    running_models = len(ps_response.json().get("models") or [])
            except (httpx.HTTPError, ValueError):
                pass
    except httpx.HTTPError:
        ollama_online = False

    with db() as conn:
        conn.execute("SELECT 1").fetchone()
        session_count = conn.execute("SELECT COUNT(*) AS c FROM sessions").fetchone()["c"]
    backups = list_backups()
    attachments = {"count": 0, "bytes": 0}
    with db() as conn:
        row = conn.execute(
            "SELECT COUNT(*) AS count, COALESCE(SUM(size), 0) AS bytes FROM files WHERE storage_path IS NOT NULL"
        ).fetchone()
        attachments = {"count": row["count"], "bytes": row["bytes"]}
    deepseek = settings_store.get_deepseek_public()
    return {
        "version": config.APP_VERSION,
        "uptimeSeconds": int(time.time() - START_TIME),
        "backend": {"ok": True, "host": os.environ.get("CHAT_DEMO_HOST", "127.0.0.1"), "port": int(os.environ.get("CHAT_DEMO_PORT", "8000"))},
        "database": {"ok": True, "size": _db_size(), "path": "data/local_ai.db", "sessions": session_count},
        "attachments": attachments,
        "ollama": {"online": ollama_online, "baseUrl": ollama_conf["baseUrl"], "runningModels": running_models},
        "deepseek": {"configured": deepseek["configured"], "keyMasked": deepseek["keyMasked"], "baseUrl": deepseek["baseUrl"]},
        "backup": {"latest": backups[0] if backups else None, "count": len(backups)},
    }


@router.get("/config")
async def get_config() -> dict[str, Any]:
    deepseek = settings_store.get_deepseek_public()
    ollama = settings_store.get_ollama_config()
    return {
        "listenAddress": f"{os.environ.get('CHAT_DEMO_HOST', '127.0.0.1')}:{os.environ.get('CHAT_DEMO_PORT', '8000')}",
        "dataDir": "data/",
        "filesDir": "data/files/",
        "logFile": "logs/app.log",
        "deepseekKey": deepseek["keyMasked"] or "未配置",
        "deepseekBaseUrl": deepseek["baseUrl"],
        "ollamaBaseUrl": ollama["baseUrl"],
        "version": config.APP_VERSION,
    }


@router.get("/logs")
async def get_logs(limit: int = Query(80, ge=1, le=500)) -> dict[str, Any]:
    if not config.LOG_PATH.exists():
        return {"lines": []}
    try:
        with config.LOG_PATH.open("r", encoding="utf-8", errors="replace") as handle:
            raw_lines = handle.readlines()[-limit:]
    except OSError:
        return {"lines": []}
    lines: list[dict[str, str]] = []
    for raw in raw_lines:
        text = raw.rstrip("\n")
        match = LOG_PATTERN.match(text)
        if match:
            lines.append({"time": match.group(2), "level": match.group(3).upper(), "message": match.group(4)})
        elif text:
            lines.append({"time": "", "level": "INFO", "message": text})
    lines.reverse()
    return {"lines": lines}


@router.post("/backup")
async def create_backup() -> Any:
    config.ensure_dirs()
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    target = config.BACKUPS_DIR / f"local_ai-{stamp}.db"
    try:
        source = sqlite3.connect(str(config.DB_PATH))
        destination = sqlite3.connect(str(target))
        try:
            source.backup(destination)
        finally:
            destination.close()
            source.close()
    except sqlite3.Error as error:
        return JSONResponse(status_code=500, content={"error": {"message": f"备份失败：{error}"}})
    backups = list_backups()
    for old in backups[MAX_BACKUPS:]:
        try:
            (config.BACKUPS_DIR / old["name"]).unlink(missing_ok=True)
        except OSError:
            pass
    logging.getLogger("chat_demo").info("数据库备份完成 %s", f"data/backups/{target.name}")
    return {
        "name": target.name,
        "size": target.stat().st_size,
        "createdAt": int(target.stat().st_mtime * 1000),
    }


@router.get("/backup/latest")
async def download_latest_backup() -> Any:
    backups = list_backups()
    if not backups:
        return JSONResponse(status_code=404, content={"error": {"message": "还没有备份文件"}})
    path = config.BACKUPS_DIR / backups[0]["name"]
    return FileResponse(path, media_type="application/octet-stream", filename=path.name)
