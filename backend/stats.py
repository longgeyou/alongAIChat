"""统计聚合：全部来自数据库中的会话与 usage_logs。"""
from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from . import settings_store
from .db import db, now_ms

DAY_MS = 24 * 60 * 60 * 1000


def _usage_dict(row) -> dict[str, int]:
    return {
        "input_tokens": int(row["input_tokens"]),
        "cache_read_input_tokens": int(row["cache_read_tokens"]),
        "cache_creation_input_tokens": int(row["cache_write_tokens"]),
        "output_tokens": int(row["output_tokens"]),
    }


def get_stats(days: int = 30) -> dict[str, Any]:
    now = now_ms()
    cutoff = 0 if days <= 0 else now - days * DAY_MS
    billing = settings_store.get_billing()

    with db() as conn:
        users = conn.execute("SELECT id, name FROM users ORDER BY sort_order, created_at").fetchall()
        sessions_count = conn.execute(
            "SELECT COUNT(*) AS c FROM sessions WHERE created_at >= ?", (cutoff,)
        ).fetchone()["c"]
        usage_rows = conn.execute(
            "SELECT user_id, session_id, provider, model, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, created_at "
            "FROM usage_logs WHERE created_at >= ?",
            (cutoff,),
        ).fetchall()

    user_names = {row["id"]: row["name"] for row in users}
    per_user: dict[str, dict[str, Any]] = {
        uid: {"userId": uid, "name": name, "sessions": 0, "calls": 0, "tokens": 0, "cost": 0.0}
        for uid, name in user_names.items()
    }
    with db() as conn:
        for row in conn.execute(
            "SELECT user_id, COUNT(*) AS c FROM sessions WHERE created_at >= ? GROUP BY user_id", (cutoff,)
        ).fetchall():
            if row["user_id"] in per_user:
                per_user[row["user_id"]]["sessions"] = row["c"]

    totals = {"calls": 0, "tokens": 0, "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0}
    provider_calls = {"deepseek": 0, "ollama": 0}
    model_map: dict[tuple[str, str], dict[str, Any]] = {}
    billing_totals = {"total": 0.0, "hitCost": 0.0, "missCost": 0.0, "outputCost": 0.0}
    today = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
    day_keys = [(today - timedelta(days=offset)).strftime("%Y-%m-%d") for offset in range(13, -1, -1)]
    daily = {key: {"date": key, "label": key[5:], "calls": 0, "tokens": 0} for key in day_keys}

    for row in usage_rows:
        provider = row["provider"] or "deepseek"
        tokens = int(row["input_tokens"]) + int(row["cache_read_tokens"]) + int(row["cache_write_tokens"]) + int(row["output_tokens"])
        totals["calls"] += 1
        totals["tokens"] += tokens
        totals["input"] += int(row["input_tokens"]) + int(row["cache_read_tokens"]) + int(row["cache_write_tokens"])
        totals["output"] += int(row["output_tokens"])
        totals["cacheRead"] += int(row["cache_read_tokens"])
        totals["cacheWrite"] += int(row["cache_write_tokens"])
        provider_calls[provider] = provider_calls.get(provider, 0) + 1
        model_key = (provider, row["model"] or "")
        entry = model_map.setdefault(
            model_key, {"model": row["model"] or "未知模型", "provider": provider, "calls": 0, "tokens": 0}
        )
        entry["calls"] += 1
        entry["tokens"] += tokens
        user_entry = per_user.get(row["user_id"])
        cost = settings_store.compute_cost(provider, row["model"], _usage_dict(row), int(row["created_at"]), billing)
        if user_entry:
            user_entry["calls"] += 1
            user_entry["tokens"] += tokens
            user_entry["cost"] += cost["total"]
        for key in billing_totals:
            billing_totals[key] += cost[key]
        date_key = datetime.fromtimestamp(int(row["created_at"]) / 1000).strftime("%Y-%m-%d")
        if date_key in daily:
            daily[date_key]["calls"] += 1
            daily[date_key]["tokens"] += tokens

    models = sorted(model_map.values(), key=lambda item: (-item["calls"], -item["tokens"]))
    users_list = sorted(per_user.values(), key=lambda item: (-item["sessions"], -item["calls"]))

    return {
        "days": days,
        "totals": {
            "users": len(users),
            "sessions": sessions_count,
            **totals,
            "deepseekCalls": provider_calls.get("deepseek", 0),
            "ollamaCalls": provider_calls.get("ollama", 0),
        },
        "daily": list(daily.values()),
        "models": models,
        "users": users_list,
        "billing": billing_totals,
    }
