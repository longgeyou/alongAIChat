"""全局设置、用户级设置、厂商配置（Secret 加密存储）以及计费计算。"""
from __future__ import annotations

import ipaddress
from contextvars import ContextVar

import base64
import copy
import json
import os
from datetime import datetime, timedelta, timezone
from typing import Any

from cryptography.fernet import Fernet, InvalidToken

from . import config
from .db import db, now_ms

DEFAULT_APP_SETTINGS: dict[str, Any] = {
    "locale": "zh-CN",
    "themePreference": "pixel",
    "location": None,
    "ttsVoice": "stella",
    "model": "deepseek-flash",
    "reasoningEffort": "none",
    "maxTokens": None,
    "temperature": None,
    "search": False,
    "siderCollapsed": False,
    "siderWidth": 261,
    "outlineEnabled": True,
    "outlineDefaultCollapsed": False,
    "outlineWidth": 212,
    "sessionInfoVisible": True,
    "groupCollapseMode": "expanded",
    "collapsedGroupIds": [],
    "brandIcon": "cat",
    "brandText": "bosimaoyou",
    "fontFamily": "default",
    "provider": "deepseek",
    "ollamaModel": "",
    "ollamaThink": False,
}

DEFAULT_BILLING: dict[str, Any] = {
    "periodMode": "auto",
    "schedule": {
        "mon": [{"start": "09:00", "end": "12:00"}, {"start": "14:00", "end": "18:00"}],
        "tue": [{"start": "09:00", "end": "12:00"}, {"start": "14:00", "end": "18:00"}],
        "wed": [{"start": "09:00", "end": "12:00"}, {"start": "14:00", "end": "18:00"}],
        "thu": [{"start": "09:00", "end": "12:00"}, {"start": "14:00", "end": "18:00"}],
        "fri": [{"start": "09:00", "end": "12:00"}, {"start": "14:00", "end": "18:00"}],
        "sat": [],
        "sun": [],
    },
    "prices": {
        "deepseek-flash": {
            "cacheHit": {"peak": 0.04, "offpeak": 0.02},
            "cacheMiss": {"peak": 2, "offpeak": 1},
            "output": {"peak": 8, "offpeak": 4},
        },
        "deepseek-v4-pro": {
            "cacheHit": {"peak": 0.3, "offpeak": 0.15},
            "cacheMiss": {"peak": 9, "offpeak": 4.5},
            "output": {"peak": 27, "offpeak": 13.5},
        },
    },
}

WEEKDAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
BEIJING = timezone(timedelta(hours=8))


# ---------- 加密 ----------

def _fernet() -> Fernet:
    config.ensure_dirs()
    path = config.SECRET_KEY_PATH
    if not path.exists():
        key = Fernet.generate_key()
        path.write_bytes(key)
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass
        return Fernet(key)
    return Fernet(path.read_bytes().strip())


def encrypt_secret(plain: str) -> str:
    return _fernet().encrypt(plain.encode("utf-8")).decode("ascii")


def decrypt_secret(token: str) -> str:
    if not token:
        return ""
    try:
        return _fernet().decrypt(token.encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError):
        return ""


def mask_secret(secret: str) -> str:
    if not secret:
        return ""
    if len(secret) <= 8:
        return "••••••"
    return f"{secret[:3]}••••••{secret[-4:]}"


# ---------- 设置 ----------

def _read_json(conn, table: str, key: str, value_column: str = "value") -> Any:
    row = conn.execute(
        f"SELECT {value_column} FROM {table} WHERE key = ?", (key,)
    ).fetchone() if table in ("settings", "meta") else None
    if not row:
        return None
    try:
        return json.loads(row[0])
    except (TypeError, ValueError):
        return None


def get_app_settings() -> dict[str, Any]:
    with db() as conn:
        row = conn.execute("SELECT value FROM settings WHERE key = 'app'").fetchone()
    merged = copy.deepcopy(DEFAULT_APP_SETTINGS)
    if row:
        try:
            stored = json.loads(row["value"])
            if isinstance(stored, dict):
                for key in merged:
                    if key in stored:
                        merged[key] = stored[key]
        except (TypeError, ValueError):
            pass
    return merged


def patch_app_settings(partial: dict[str, Any]) -> dict[str, Any]:
    current = get_app_settings()
    for key, value in partial.items():
        if key in DEFAULT_APP_SETTINGS:
            current[key] = value
    with db() as conn:
        conn.execute(
            "INSERT INTO settings(key, value, updated_at) VALUES('app', ?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            (json.dumps(current, ensure_ascii=False), now_ms()),
        )
    return current


def get_billing() -> dict[str, Any]:
    merged = copy.deepcopy(DEFAULT_BILLING)
    with db() as conn:
        row = conn.execute("SELECT value FROM settings WHERE key = 'billing'").fetchone()
    if row:
        try:
            stored = json.loads(row["value"])
            if isinstance(stored, dict):
                if stored.get("periodMode") in ("auto", "peak", "offpeak"):
                    merged["periodMode"] = stored["periodMode"]
                if isinstance(stored.get("schedule"), dict):
                    for day in WEEKDAY_KEYS:
                        ranges = stored["schedule"].get(day)
                        if isinstance(ranges, list):
                            merged["schedule"][day] = [
                                {"start": str(r.get("start", "")), "end": str(r.get("end", ""))}
                                for r in ranges
                                if isinstance(r, dict)
                            ]
                if isinstance(stored.get("prices"), dict):
                    for model in merged["prices"]:
                        src = stored["prices"].get(model)
                        if not isinstance(src, dict):
                            continue
                        for kind in ("cacheHit", "cacheMiss", "output"):
                            pair = src.get(kind)
                            if not isinstance(pair, dict):
                                continue
                            for period in ("peak", "offpeak"):
                                value = pair.get(period)
                                if isinstance(value, (int, float)) and value >= 0:
                                    merged["prices"][model][kind][period] = float(value)
        except (TypeError, ValueError):
            pass
    return merged


def save_billing(billing: dict[str, Any]) -> dict[str, Any]:
    with db() as conn:
        conn.execute(
            "INSERT INTO settings(key, value, updated_at) VALUES('billing', ?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            (json.dumps(billing, ensure_ascii=False), now_ms()),
        )
    return get_billing()


_scoped_user: ContextVar[str | None] = ContextVar("chat_scoped_user", default=None)


def set_scoped_user(user_id: str):
    """远程登录会话把后续 get_active_user_id() 限定到该用户（本机访问不设置）。"""
    return _scoped_user.set(user_id)


def reset_scoped_user(token) -> None:
    _scoped_user.reset(token)


def get_active_user_id() -> str:
    scoped = _scoped_user.get()
    if scoped:
        with db() as conn:
            found = conn.execute("SELECT id FROM users WHERE id = ?", (scoped,)).fetchone()
        if found:
            return found["id"]
    row = None
    with db() as conn:
        row = conn.execute("SELECT value FROM settings WHERE key = 'active_user_id'").fetchone()
        if row:
            found = conn.execute("SELECT id FROM users WHERE id = ?", (row["value"],)).fetchone()
            if found:
                return row["value"]
        first = conn.execute("SELECT id FROM users ORDER BY sort_order, created_at LIMIT 1").fetchone()
        if not first:
            raise RuntimeError("no users")
        active = first["id"]
        conn.execute(
            "INSERT INTO settings(key, value, updated_at) VALUES('active_user_id', ?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            (active, now_ms()),
        )
        return active


def set_active_user_id(user_id: str) -> None:
    with db() as conn:
        conn.execute(
            "INSERT INTO settings(key, value, updated_at) VALUES('active_user_id', ?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            (user_id, now_ms()),
        )


def get_user_settings(keys: list[str]) -> dict[str, Any]:
    user_id = get_active_user_id()
    with db() as conn:
        rows = conn.execute(
            "SELECT key, value FROM user_settings WHERE user_id = ?", (user_id,)
        ).fetchall()
    result: dict[str, Any] = {}
    for row in rows:
        if row["key"] in keys:
            try:
                result[row["key"]] = json.loads(row["value"])
            except (TypeError, ValueError):
                pass
    return result


def set_user_setting(key: str, value: Any) -> None:
    user_id = get_active_user_id()
    with db() as conn:
        conn.execute(
            "INSERT INTO user_settings(user_id, key, value, updated_at) VALUES(?, ?, ?, ?) "
            "ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            (user_id, key, json.dumps(value, ensure_ascii=False), now_ms()),
        )


# ---------- 厂商配置 ----------

def _get_provider_row(provider: str) -> dict[str, Any]:
    with db() as conn:
        row = conn.execute(
            "SELECT config FROM provider_configs WHERE provider = ?", (provider,)
        ).fetchone()
    if not row:
        return {}
    try:
        data = json.loads(row["config"])
        return data if isinstance(data, dict) else {}
    except (TypeError, ValueError):
        return {}


def _set_provider_row(provider: str, data: dict[str, Any]) -> None:
    with db() as conn:
        conn.execute(
            "INSERT INTO provider_configs(provider, config, updated_at) VALUES(?, ?, ?) "
            "ON CONFLICT(provider) DO UPDATE SET config = excluded.config, updated_at = excluded.updated_at",
            (provider, json.dumps(data, ensure_ascii=False), now_ms()),
        )


def get_deepseek_secret() -> dict[str, Any]:
    """内部使用：返回明文 Key、baseUrl 与禁用状态。"""
    data = _get_provider_row("deepseek")
    return {
        "apiKey": decrypt_secret(str(data.get("apiKeyEnc", ""))),
        "baseUrl": str(data.get("baseUrl") or config.DEFAULT_DEEPSEEK_BASE_URL).rstrip("/"),
        "disabled": bool(data.get("disabled")),
    }


def get_deepseek_public() -> dict[str, Any]:
    secret = get_deepseek_secret()
    return {
        "configured": bool(secret["apiKey"]),
        "keyMasked": mask_secret(secret["apiKey"]),
        "baseUrl": secret["baseUrl"],
        "disabled": bool(secret["disabled"]),
    }


def set_deepseek_config(
    api_key: str | None = None,
    base_url: str | None = None,
    disabled: bool | None = None,
) -> dict[str, Any]:
    data = _get_provider_row("deepseek")
    if base_url is not None and base_url.strip():
        data["baseUrl"] = base_url.strip().rstrip("/")
    if api_key is not None:
        if api_key.strip():
            data["apiKeyEnc"] = encrypt_secret(api_key.strip())
        else:
            data["apiKeyEnc"] = ""
    if disabled is not None:
        data["disabled"] = bool(disabled)
    _set_provider_row("deepseek", data)
    return get_deepseek_public()


DEFAULT_OLLAMA_NUM_CTX = 4096
DEFAULT_OLLAMA_KEEP_ALIVE = 3600
OLLAMA_DEFAULT_MODEL_SETTINGS: dict[str, int] = {
    "numCtx": DEFAULT_OLLAMA_NUM_CTX,
    "keepAlive": DEFAULT_OLLAMA_KEEP_ALIVE,
}


def get_ollama_model_settings_map() -> dict[str, dict[str, int]]:
    """已保存的按模型设定（未保存的模型不出现在这里）。"""
    data = _get_provider_row("ollama")
    raw = data.get("modelSettings")
    result: dict[str, dict[str, int]] = {}
    if isinstance(raw, dict):
        for name, item in raw.items():
            if not isinstance(item, dict):
                continue
            entry: dict[str, int] = {}
            num_ctx = item.get("numCtx")
            if isinstance(num_ctx, int) and not isinstance(num_ctx, bool) and 1024 <= num_ctx <= 262144:
                entry["numCtx"] = num_ctx
            keep_alive = item.get("keepAlive")
            if isinstance(keep_alive, int) and not isinstance(keep_alive, bool) and (
                keep_alive == -1 or keep_alive > 0
            ):
                entry["keepAlive"] = keep_alive
            if entry:
                result[str(name)] = entry
    return result


def get_ollama_model_settings(model: str) -> dict[str, int]:
    """某个模型生效的设定：已保存值覆盖默认值（上下文 4k、保持 1 小时）。"""
    stored = get_ollama_model_settings_map().get(model, {})
    return {
        "numCtx": stored.get("numCtx", DEFAULT_OLLAMA_NUM_CTX),
        "keepAlive": stored.get("keepAlive", DEFAULT_OLLAMA_KEEP_ALIVE),
    }


def set_ollama_model_settings(model: str, num_ctx: int, keep_alive: int) -> None:
    data = _get_provider_row("ollama")
    settings = data.get("modelSettings")
    if not isinstance(settings, dict):
        settings = {}
    settings[model] = {"numCtx": int(num_ctx), "keepAlive": int(keep_alive)}
    data["modelSettings"] = settings
    _set_provider_row("ollama", data)


def delete_ollama_model_settings(model: str) -> None:
    data = _get_provider_row("ollama")
    settings = data.get("modelSettings")
    if isinstance(settings, dict) and model in settings:
        del settings[model]
        data["modelSettings"] = settings
        _set_provider_row("ollama", data)


DEFAULT_OLLAMA_WEB_SEARCH_LIMIT = 6
MAX_OLLAMA_WEB_SEARCH_LIMIT = 50


def _parse_web_search_limit(value: Any) -> int:
    """联网搜索次数上限：0 表示不限制，默认 6，最大 50。"""
    if isinstance(value, bool) or value is None:
        return DEFAULT_OLLAMA_WEB_SEARCH_LIMIT
    try:
        number = int(value)
    except (TypeError, ValueError):
        return DEFAULT_OLLAMA_WEB_SEARCH_LIMIT
    if number < 0 or number > MAX_OLLAMA_WEB_SEARCH_LIMIT:
        return DEFAULT_OLLAMA_WEB_SEARCH_LIMIT
    return number


def get_ollama_config() -> dict[str, Any]:
    data = _get_provider_row("ollama")
    keep_alive = str(data.get("keepAlive", "5m"))
    if keep_alive not in ("5m", "30m", "1h", "-1"):
        keep_alive = "5m"
    return {
        "baseUrl": str(data.get("baseUrl") or config.DEFAULT_OLLAMA_BASE_URL).rstrip("/"),
        "keepAlive": keep_alive,
        "disabled": bool(data.get("disabled")),
        "fileToolEnabled": bool(data.get("fileToolEnabled", True)),
        "webSearchEnabled": bool(data.get("webSearchEnabled", False)),
        "webSearchLimit": _parse_web_search_limit(data.get("webSearchLimit", DEFAULT_OLLAMA_WEB_SEARCH_LIMIT)),
        "defaults": dict(OLLAMA_DEFAULT_MODEL_SETTINGS),
        "modelSettings": get_ollama_model_settings_map(),
    }


def set_ollama_config(
    base_url: str | None = None,
    keep_alive: str | None = None,
    disabled: bool | None = None,
    file_tool_enabled: bool | None = None,
    web_search_enabled: bool | None = None,
    web_search_limit: int | None = None,
) -> dict[str, Any]:
    data = _get_provider_row("ollama")
    if base_url is not None and base_url.strip():
        data["baseUrl"] = base_url.strip().rstrip("/")
    if keep_alive is not None and keep_alive in ("5m", "30m", "1h", "-1"):
        data["keepAlive"] = keep_alive
    if disabled is not None:
        data["disabled"] = bool(disabled)
    if file_tool_enabled is not None:
        data["fileToolEnabled"] = bool(file_tool_enabled)
    if web_search_enabled is not None:
        data["webSearchEnabled"] = bool(web_search_enabled)
    if web_search_limit is not None:
        if isinstance(web_search_limit, bool) or not isinstance(web_search_limit, int):
            raise ValueError("联网搜索次数限制需为整数")
        if web_search_limit < 0 or web_search_limit > MAX_OLLAMA_WEB_SEARCH_LIMIT:
            raise ValueError(f"联网搜索次数限制需在 0-{MAX_OLLAMA_WEB_SEARCH_LIMIT} 之间（0 表示不限制）")
        data["webSearchLimit"] = web_search_limit
    _set_provider_row("ollama", data)
    return get_ollama_config()


def ollama_keep_alive_value(keep_alive: str) -> str | int:
    return -1 if keep_alive == "-1" else keep_alive


# ---------- 计费 ----------

def _is_peak(created_at_ms: int, billing: dict[str, Any]) -> bool:
    mode = billing.get("periodMode", "auto")
    if mode == "peak":
        return True
    if mode == "offpeak":
        return False
    local = datetime.fromtimestamp(created_at_ms / 1000, tz=BEIJING)
    day_key = WEEKDAY_KEYS[local.weekday()]
    minutes = local.hour * 60 + local.minute
    for item in billing.get("schedule", {}).get(day_key, []):
        try:
            start_h, start_m = [int(x) for x in str(item.get("start", "0:0")).split(":")]
            end = str(item.get("end", "0:0"))
            end_m = 24 * 60 if end == "24:00" else sum(
                int(x) * mul for x, mul in zip(end.split(":"), (60, 1))
            )
            if start_h * 60 + start_m <= minutes < end_m:
                return True
        except (ValueError, TypeError):
            continue
    return False


def compute_cost(
    provider: str | None,
    model: str | None,
    usage: dict[str, Any] | None,
    created_at_ms: int,
    billing: dict[str, Any] | None = None,
) -> dict[str, float]:
    empty = {"total": 0.0, "hitCost": 0.0, "missCost": 0.0, "outputCost": 0.0}
    if not usage:
        return empty
    if provider and provider != "deepseek":
        return empty
    pricing_table = (billing or get_billing()).get("prices", {})
    prices = pricing_table.get(model or "")
    if not isinstance(prices, dict):
        return empty
    period = "peak" if _is_peak(created_at_ms, billing or get_billing()) else "offpeak"
    input_tokens = int(usage.get("input_tokens") or 0)
    cache_read = int(usage.get("cache_read_input_tokens") or 0)
    cache_write = int(usage.get("cache_creation_input_tokens") or 0)
    output = int(usage.get("output_tokens") or 0)
    try:
        hit = cache_read / 1_000_000 * float(prices["cacheHit"][period])
        miss = (input_tokens + cache_write) / 1_000_000 * float(prices["cacheMiss"][period])
        out = output / 1_000_000 * float(prices["output"][period])
    except (KeyError, TypeError, ValueError):
        return empty
    return {
        "total": hit + miss + out,
        "hitCost": hit,
        "missCost": miss,
        "outputCost": out,
    }


def get_lan_config() -> dict[str, Any]:
    """局域网访问配置（存 settings 表）：是否启用、展示地址、端口。"""
    with db() as conn:
        rows = conn.execute(
            "SELECT key, value FROM settings WHERE key IN ('lan_enabled','lan_host','lan_port')"
        ).fetchall()
    values = {row["key"]: row["value"] for row in rows}
    try:
        port = int(values.get("lan_port") or 8000)
    except ValueError:
        port = 8000
    if port < 1 or port > 65535:
        port = 8000
    return {
        "enabled": values.get("lan_enabled") == "1",
        "host": values.get("lan_host") or "",
        "port": port,
    }


def set_lan_config(
    enabled: bool | None = None,
    host: str | None = None,
    port: int | None = None,
) -> dict[str, Any]:
    current = get_lan_config()
    next_enabled = current["enabled"] if enabled is None else bool(enabled)
    next_host = current["host"] if host is None else host.strip()
    if next_host:
        try:
            ipaddress.IPv4Address(next_host)
        except ValueError as error:
            raise ValueError("局域网地址需为有效的 IPv4 地址（如 192.168.1.20 或 0.0.0.0）") from error
    next_port = current["port"] if port is None else int(port)
    if next_port < 1 or next_port > 65535:
        raise ValueError("端口需在 1-65535 之间")
    with db() as conn:
        now = now_ms()
        for key, value in (
            ("lan_enabled", "1" if next_enabled else "0"),
            ("lan_host", next_host),
            ("lan_port", str(next_port)),
        ):
            conn.execute(
                "INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                (key, value, now),
            )
    return get_lan_config()
