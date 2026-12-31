"""会话、消息、内容块、分组、侧栏布局与用量日志的持久化。"""
from __future__ import annotations

import json
import re
import uuid
from typing import Any

from . import settings_store
from .db import db, now_ms

MAX_GROUP_DEPTH = 3
DEFAULT_SIDEBAR = {
    "order": {},
    "viewMode": "tree",
    "sortMode": "manual",
    "filter": "hideArchived",
}


# ---------- 分组 ----------

def _group_depth(groups: dict[str, dict[str, Any]], group_id: str) -> int:
    depth = 0
    seen: set[str] = set()
    current = groups.get(group_id)
    while current and current["id"] not in seen:
        seen.add(current["id"])
        depth += 1
        parent_id = current.get("parentId")
        current = groups.get(parent_id) if parent_id else None
    return depth


def _group_rows(conn, user_id: str) -> list[dict[str, Any]]:
    rows = conn.execute(
        "SELECT id, name, created_at, parent_id, sort_order FROM chat_groups WHERE user_id = ? ORDER BY sort_order, created_at",
        (user_id,),
    ).fetchall()
    return [
        {
            "id": row["id"],
            "name": row["name"],
            "createdAt": row["created_at"],
            "parentId": row["parent_id"],
        }
        for row in rows
    ]


def list_groups(user_id: str) -> list[dict[str, Any]]:
    with db() as conn:
        return _group_rows(conn, user_id)


def create_group(
    user_id: str, name: str, parent_id: str | None = None, group_id: str | None = None
) -> dict[str, Any]:
    value = (name or "").strip()[:40]
    if not value:
        raise ValueError("分组名不能为空")
    group_id = (
        group_id
        if group_id and re.fullmatch(r"[A-Za-z0-9_-]{1,80}", group_id)
        else uuid.uuid4().hex
    )
    now = now_ms()
    with db() as conn:
        groups = {g["id"]: g for g in _group_rows(conn, user_id)}
        if parent_id and parent_id not in groups:
            raise ValueError("父分组不存在")
        if parent_id and _group_depth(groups, parent_id) >= MAX_GROUP_DEPTH:
            raise ValueError("分组层级最多 3 层")
        order = conn.execute(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM chat_groups WHERE user_id = ?",
            (user_id,),
        ).fetchone()["next"]
        conn.execute(
            "INSERT INTO chat_groups(id, user_id, parent_id, name, sort_order, created_at) VALUES(?, ?, ?, ?, ?, ?)",
            (group_id, user_id, parent_id, value, order, now),
        )
    return {"id": group_id, "name": value, "createdAt": now, "parentId": parent_id}


def update_group(user_id: str, group_id: str, name: str | None = None, parent_id: Any = ...,) -> dict[str, Any]:
    """name 或 parentId（传 None 表示移到顶层，未传表示不改）。"""
    with db() as conn:
        groups = {g["id"]: g for g in _group_rows(conn, user_id)}
        if group_id not in groups:
            raise ValueError("分组不存在")
        next_name = groups[group_id]["name"]
        if name is not None:
            value = name.strip()[:40]
            if not value:
                raise ValueError("分组名不能为空")
            next_name = value
        next_parent = groups[group_id]["parentId"]
        if parent_id is not ...:
            candidate = parent_id if isinstance(parent_id, str) and parent_id else None
            if candidate is not None:
                if candidate == group_id or candidate not in groups:
                    raise ValueError("无法移动到该分组")
                # 不能移动到自己的后代
                cursor: str | None = candidate
                seen: set[str] = set()
                while cursor and cursor not in seen:
                    seen.add(cursor)
                    if cursor == group_id:
                        raise ValueError("无法移动到子分组")
                    cursor = groups[cursor].get("parentId")
                parent_depth = _group_depth(groups, candidate)
                # 子树高度
                def height(gid: str) -> int:
                    children = [g["id"] for g in groups.values() if g.get("parentId") == gid]
                    return 1 if not children else 1 + max(height(child) for child in children)

                if parent_depth + height(group_id) > MAX_GROUP_DEPTH:
                    raise ValueError("分组层级最多 3 层")
            next_parent = candidate
        conn.execute(
            "UPDATE chat_groups SET name = ?, parent_id = ? WHERE id = ? AND user_id = ?",
            (next_name, next_parent, group_id, user_id),
        )
    return {"id": group_id, "name": next_name, "createdAt": groups[group_id]["createdAt"], "parentId": next_parent}


def delete_group(user_id: str, group_id: str) -> None:
    with db() as conn:
        row = conn.execute(
            "SELECT id, parent_id FROM chat_groups WHERE id = ? AND user_id = ?", (group_id, user_id)
        ).fetchone()
        if not row:
            return
        fallback = row["parent_id"]
        conn.execute(
            "UPDATE chat_groups SET parent_id = ? WHERE parent_id = ? AND user_id = ?",
            (fallback, group_id, user_id),
        )
        conn.execute(
            "UPDATE sessions SET group_id = ? WHERE group_id = ? AND user_id = ?",
            (fallback, group_id, user_id),
        )
        conn.execute("DELETE FROM chat_groups WHERE id = ? AND user_id = ?", (group_id, user_id))


# ---------- 侧栏布局 ----------

def get_sidebar_layout(user_id: str) -> dict[str, Any]:
    with db() as conn:
        row = conn.execute(
            "SELECT value FROM user_settings WHERE user_id = ? AND key = 'sidebar'", (user_id,)
        ).fetchone()
    merged = json.loads(json.dumps(DEFAULT_SIDEBAR))
    if row:
        try:
            stored = json.loads(row["value"])
            if isinstance(stored, dict):
                if isinstance(stored.get("order"), dict):
                    merged["order"] = {
                        str(k): [str(x) for x in v] for k, v in stored["order"].items() if isinstance(v, list)
                    }
                for key, choices in (
                    ("viewMode", ("tree", "flat")),
                    ("sortMode", ("manual", "recent")),
                    ("filter", ("hideArchived", "all", "archivedOnly")),
                ):
                    if stored.get(key) in choices:
                        merged[key] = stored[key]
        except (TypeError, ValueError):
            pass
    return merged


def save_sidebar_layout(user_id: str, layout: dict[str, Any]) -> dict[str, Any]:
    value = {
        "order": layout.get("order") if isinstance(layout.get("order"), dict) else {},
        "viewMode": layout.get("viewMode") if layout.get("viewMode") in ("tree", "flat") else "tree",
        "sortMode": layout.get("sortMode") if layout.get("sortMode") in ("manual", "recent") else "manual",
        "filter": layout.get("filter")
        if layout.get("filter") in ("hideArchived", "all", "archivedOnly")
        else "hideArchived",
    }
    with db() as conn:
        conn.execute(
            "INSERT INTO user_settings(user_id, key, value, updated_at) VALUES(?, 'sidebar', ?, ?) "
            "ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            (user_id, json.dumps(value, ensure_ascii=False), now_ms()),
        )
    return value


# ---------- 会话与消息 ----------

def _usage_counts(usage: dict[str, Any] | None) -> tuple[int, int, int, int]:
    if not isinstance(usage, dict):
        return 0, 0, 0, 0
    return (
        int(usage.get("input_tokens") or 0),
        int(usage.get("cache_read_input_tokens") or 0),
        int(usage.get("cache_creation_input_tokens") or 0),
        int(usage.get("output_tokens") or 0),
    )


def _save_session(conn, user_id: str, session: dict[str, Any], billing: dict[str, Any]) -> None:
    session_id = str(session.get("id") or "")
    if not session_id:
        raise ValueError("会话缺少 id")
    now = now_ms()
    created_at = int(session.get("createdAt") or now)
    updated_at = int(session.get("updatedAt") or created_at)
    group_id = session.get("groupId") or None
    if group_id:
        exists = conn.execute(
            "SELECT 1 FROM chat_groups WHERE id = ? AND user_id = ?", (group_id, user_id)
        ).fetchone()
        if not exists:
            group_id = None
    root_message_id = session.get("rootMessageId")
    root_message_id = str(root_message_id) if root_message_id else None
    owner = conn.execute("SELECT user_id, sort_order FROM sessions WHERE id = ?", (session_id,)).fetchone()
    if owner is None:
        order = conn.execute(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM sessions WHERE user_id = ?",
            (user_id,),
        ).fetchone()["next"]
        conn.execute(
            "INSERT INTO sessions(id, user_id, group_id, title, archived, root_message_id, sort_order, created_at, updated_at) "
            "VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                session_id,
                user_id,
                group_id,
                str(session.get("title") or ""),
                1 if session.get("archived") else 0,
                root_message_id,
                order,
                created_at,
                updated_at,
            ),
        )
    else:
        conn.execute(
            "UPDATE sessions SET group_id = ?, title = ?, archived = ?, root_message_id = ?, created_at = ?, updated_at = ? "
            "WHERE id = ? AND user_id = ?",
            (
                group_id,
                str(session.get("title") or ""),
                1 if session.get("archived") else 0,
                root_message_id,
                created_at,
                updated_at,
                session_id,
                user_id,
            ),
        )

    messages = session.get("messages") if isinstance(session.get("messages"), list) else []
    # 整体替换消息，级联清理旧的内容块和消息-附件关联；相关文件元数据会在下方重建。
    conn.execute("DELETE FROM messages WHERE session_id = ?", (session_id,))
    conn.execute("DELETE FROM usage_logs WHERE session_id = ?", (session_id,))

    for seq, message in enumerate(messages):
        if not isinstance(message, dict):
            continue
        message_id = str(message.get("id") or "")
        role = message.get("role")
        if not message_id or role not in ("user", "assistant"):
            continue
        if role == "user":
            conn.execute(
                "INSERT INTO messages(id, session_id, role, parent_id, selected_child_id, content, created_at, seq) "
                "VALUES(?, ?, 'user', ?, ?, ?, ?, ?)",
                (
                    message_id,
                    session_id,
                    message.get("parentId"),
                    message.get("selectedChildId"),
                    str(message.get("content") or ""),
                    int(message.get("createdAt") or created_at),
                    seq,
                ),
            )
            files = message.get("files") if isinstance(message.get("files"), list) else []
            for position, file in enumerate(files):
                if not isinstance(file, dict) or not file.get("id"):
                    continue
                file_id = str(file["id"])
                conn.execute(
                    """
                    INSERT INTO files(id, user_id, name, size, mime_type, is_image, server_id, image_size_checked, created_at)
                    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET
                      name = excluded.name,
                      size = excluded.size,
                      mime_type = excluded.mime_type,
                      is_image = excluded.is_image,
                      server_id = excluded.server_id,
                      image_size_checked = excluded.image_size_checked
                    """,
                    (
                        file_id,
                        user_id,
                        str(file.get("name") or ""),
                        int(file.get("size") or 0),
                        str(file.get("mimeType") or ""),
                        1 if file.get("isImage") else 0,
                        file.get("serverId"),
                        None
                        if file.get("imageSizeChecked") is None
                        else (1 if file.get("imageSizeChecked") else 0),
                        created_at,
                    ),
                )
                conn.execute(
                    "INSERT OR REPLACE INTO message_files(message_id, file_id, position) VALUES(?, ?, ?)",
                    (message_id, file_id, position),
                )
        else:
            provider = message.get("provider")
            if provider not in ("deepseek", "ollama"):
                provider = "deepseek"
            model = message.get("model")
            if not isinstance(model, str) or not model:
                model = None
            usage = message.get("usage") if isinstance(message.get("usage"), dict) else None
            conn.execute(
                """
                INSERT INTO messages(
                  id, session_id, role, parent_id, selected_child_id, created_at, finished_at,
                  provider, model, response_model, thinking, reasoning_effort, max_tokens, temperature,
                  search, prefix, latest_reminder, status, stop_reason, stop_details, error, usage,
                  first_token_at, generation_ms, seq
                ) VALUES(?, ?, 'assistant', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    message_id,
                    session_id,
                    message.get("parentId"),
                    message.get("selectedChildId"),
                    int(message.get("createdAt") or created_at),
                    message.get("finishedAt"),
                    provider,
                    model,
                    message.get("responseModel"),
                    None if message.get("thinking") is None else (1 if message.get("thinking") else 0),
                    message.get("reasoningEffort"),
                    message.get("maxTokens"),
                    message.get("temperature"),
                    None if message.get("search") is None else (1 if message.get("search") else 0),
                    1 if message.get("prefix", True) else 0,
                    message.get("latestReminder"),
                    message.get("status"),
                    message.get("stopReason"),
                    json.dumps(message.get("stopDetails"), ensure_ascii=False)
                    if message.get("stopDetails") is not None
                    else None,
                    json.dumps(message.get("error"), ensure_ascii=False)
                    if message.get("error") is not None
                    else None,
                    json.dumps(usage, ensure_ascii=False) if usage is not None else None,
                    message.get("firstTokenAt") if isinstance(message.get("firstTokenAt"), (int, float)) else None,
                    message.get("generationMs") if isinstance(message.get("generationMs"), (int, float)) else None,
                    seq,
                ),
            )
            blocks = message.get("blocks") if isinstance(message.get("blocks"), list) else []
            for position, block in enumerate(blocks):
                if not isinstance(block, dict) or not block.get("type"):
                    continue
                conn.execute(
                    "INSERT INTO message_blocks(message_id, position, type, data) VALUES(?, ?, ?, ?)",
                    (message_id, position, str(block["type"]), json.dumps(block, ensure_ascii=False)),
                )
            if usage is not None and message.get("status") == "done" or (
                usage is not None and message.get("status") == "stopped"
            ):
                input_tokens, cache_read, cache_write, output_tokens = _usage_counts(usage)
                cost = settings_store.compute_cost(
                    provider,
                    message.get("responseModel") or model,
                    usage,
                    int(message.get("createdAt") or created_at),
                    billing,
                )["total"]
                conn.execute(
                    """
                    INSERT INTO usage_logs(
                      user_id, session_id, message_id, provider, model,
                      input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, cost, created_at
                    ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        user_id,
                        session_id,
                        message_id,
                        provider,
                        str(message.get("responseModel") or model or ""),
                        input_tokens,
                        cache_read,
                        cache_write,
                        output_tokens,
                        cost,
                        int(message.get("createdAt") or created_at),
                    ),
                )


def save_session(user_id: str, session: dict[str, Any]) -> None:
    billing = settings_store.get_billing()
    with db() as conn:
        _save_session(conn, user_id, session, billing)


def list_sessions(user_id: str) -> list[dict[str, Any]]:
    with db() as conn:
        rows = conn.execute(
            "SELECT id, title, created_at, updated_at, group_id, archived FROM sessions "
            "WHERE user_id = ? ORDER BY updated_at DESC",
            (user_id,),
        ).fetchall()
        usage_rows = conn.execute(
            "SELECT session_id, created_at, model, response_model, usage FROM messages "
            "WHERE session_id IN (SELECT id FROM sessions WHERE user_id = ?) "
            "AND role = 'assistant' AND usage IS NOT NULL ORDER BY seq",
            (user_id,),
        ).fetchall()
    usage_map: dict[str, list[dict[str, Any]]] = {}
    for row in usage_rows:
        try:
            usage = json.loads(row["usage"])
        except (TypeError, ValueError):
            continue
        usage_map.setdefault(row["session_id"], []).append(
            {
                "createdAt": row["created_at"],
                "model": row["model"],
                "responseModel": row["response_model"],
                "usage": usage,
            }
        )
    return [
        {
            "id": row["id"],
            "title": row["title"],
            "createdAt": row["created_at"],
            "updatedAt": row["updated_at"],
            "groupId": row["group_id"],
            "archived": bool(row["archived"]),
            "usageEntries": usage_map.get(row["id"], []),
        }
        for row in rows
    ]


def load_session(user_id: str, session_id: str) -> dict[str, Any] | None:
    with db() as conn:
        session = conn.execute(
            "SELECT * FROM sessions WHERE id = ? AND user_id = ?", (session_id, user_id)
        ).fetchone()
        if not session:
            return None
        messages = conn.execute(
            "SELECT * FROM messages WHERE session_id = ? ORDER BY seq", (session_id,)
        ).fetchall()
        blocks = conn.execute(
            "SELECT mb.message_id, mb.data FROM message_blocks mb "
            "JOIN messages m ON m.id = mb.message_id WHERE m.session_id = ? ORDER BY mb.message_id, mb.position",
            (session_id,),
        ).fetchall()
        file_rows = conn.execute(
            "SELECT mf.message_id, mf.position, f.* FROM message_files mf "
            "JOIN messages m ON m.id = mf.message_id JOIN files f ON f.id = mf.file_id "
            "WHERE m.session_id = ? ORDER BY mf.message_id, mf.position",
            (session_id,),
        ).fetchall()
    block_map: dict[str, list[dict[str, Any]]] = {}
    for row in blocks:
        try:
            block_map.setdefault(row["message_id"], []).append(json.loads(row["data"]))
        except (TypeError, ValueError):
            continue
    file_map: dict[str, list[dict[str, Any]]] = {}
    for row in file_rows:
        file_map.setdefault(row["message_id"], []).append(
            {
                "id": row["id"],
                "serverId": row["server_id"],
                "name": row["name"],
                "size": row["size"],
                "isImage": bool(row["is_image"]),
                "mimeType": row["mime_type"],
                **({"imageSizeChecked": True} if row["image_size_checked"] == 1 else {}),
            }
        )
    result_messages: list[dict[str, Any]] = []
    for row in messages:
        base: dict[str, Any] = {"id": row["id"], "role": row["role"], "createdAt": row["created_at"]}
        if row["parent_id"]:
            base["parentId"] = row["parent_id"]
        if row["selected_child_id"]:
            base["selectedChildId"] = row["selected_child_id"]
        if row["role"] == "user":
            base["content"] = row["content"] or ""
            base["files"] = file_map.get(row["id"], [])
        else:
            base.update(
                {
                    "model": row["model"],
                    "prefix": bool(row["prefix"]) if row["prefix"] is not None else True,
                    "status": row["status"] or "done",
                    "blocks": block_map.get(row["id"], []),
                }
            )
            if row["provider"] != "deepseek":
                base["provider"] = row["provider"]
            elif row["provider"] == "deepseek":
                base["provider"] = "deepseek"
            for key, column in (
                ("finishedAt", "finished_at"),
                ("responseModel", "response_model"),
                ("reasoningEffort", "reasoning_effort"),
                ("maxTokens", "max_tokens"),
                ("temperature", "temperature"),
                ("latestReminder", "latest_reminder"),
                ("stopReason", "stop_reason"),
                ("firstTokenAt", "first_token_at"),
                ("generationMs", "generation_ms"),
            ):
                value = row[column]
                if value is not None:
                    base[key] = value
            if row["thinking"] is not None:
                base["thinking"] = bool(row["thinking"])
            if row["search"] is not None:
                base["search"] = bool(row["search"])
            for key, column in (("stopDetails", "stop_details"), ("error", "error"), ("usage", "usage")):
                raw = row[column]
                if raw:
                    try:
                        base[key] = json.loads(raw)
                    except (TypeError, ValueError):
                        pass
        result_messages.append(base)
    result: dict[str, Any] = {
        "id": session["id"],
        "title": session["title"],
        "createdAt": session["created_at"],
        "updatedAt": session["updated_at"],
        "messages": result_messages,
        "groupId": session["group_id"],
        "archived": bool(session["archived"]),
    }
    if session["root_message_id"] is not None:
        result["rootMessageId"] = session["root_message_id"]
    return result


def rename_session(user_id: str, session_id: str, title: str) -> None:
    with db() as conn:
        conn.execute(
            "UPDATE sessions SET title = ?, updated_at = ? WHERE id = ? AND user_id = ?",
            (title, now_ms(), session_id, user_id),
        )


def update_session_fields(user_id: str, session_id: str, group_id: Any = ..., archived: Any = ...) -> None:
    with db() as conn:
        if group_id is not ...:
            candidate = group_id if isinstance(group_id, str) and group_id else None
            if candidate:
                ok = conn.execute(
                    "SELECT 1 FROM chat_groups WHERE id = ? AND user_id = ?", (candidate, user_id)
                ).fetchone()
                if not ok:
                    # 分组已被删除（例如删除分组与移动会话并发）：忽略这次写入，保留后端删除时设置的父级。
                    candidate = ...
            if candidate is not ...:
                conn.execute(
                    "UPDATE sessions SET group_id = ? WHERE id = ? AND user_id = ?",
                    (candidate, session_id, user_id),
                )
        if archived is not ...:
            conn.execute(
                "UPDATE sessions SET archived = ? WHERE id = ? AND user_id = ?",
                (1 if archived else 0, session_id, user_id),
            )


def _purge_orphan_files(conn, user_id: str) -> list[str]:
    rows = conn.execute(
        "SELECT id, storage_path FROM files WHERE user_id = ? AND id NOT IN (SELECT file_id FROM message_files)",
        (user_id,),
    ).fetchall()
    conn.execute(
        "DELETE FROM files WHERE user_id = ? AND id NOT IN (SELECT file_id FROM message_files)",
        (user_id,),
    )
    return [row["storage_path"] for row in rows if row["storage_path"]]


def delete_session(user_id: str, session_id: str) -> None:
    with db() as conn:
        conn.execute("DELETE FROM sessions WHERE id = ? AND user_id = ?", (session_id, user_id))
        paths = _purge_orphan_files(conn, user_id)
    from . import files as files_service

    for path in paths:
        files_service.remove_stored(path)


def replace_sessions(user_id: str, sessions: list[dict[str, Any]]) -> int:
    """历史导入：清空当前用户会话并写入新会话（附件原件由前端另行上传）。"""
    billing = settings_store.get_billing()
    with db() as conn:
        conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
        for session in sessions:
            if isinstance(session, dict):
                _save_session(conn, user_id, session, billing)
        # 新会话的消息已经重新关联好附件，此时再清理无人引用的旧附件，避免误删刚上传的文件。
        paths = _purge_orphan_files(conn, user_id)
    from . import files as files_service

    for path in paths:
        files_service.remove_stored(path)
    return len(sessions)


def clear_sessions(user_id: str) -> None:
    replace_sessions(user_id, [])
