"""后端接口冒烟测试：健康检查、用户隔离、会话持久化与附件存取。"""
from __future__ import annotations

import time

import pytest
from fastapi.testclient import TestClient

from backend.app import app


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as test_client:
        yield test_client


def test_health_and_bootstrap(client: TestClient) -> None:
    res = client.get("/api/health")
    assert res.status_code == 200
    assert res.json()["ok"] is True

    boot = client.get("/api/bootstrap")
    assert boot.status_code == 200
    data = boot.json()
    assert data["users"]
    assert "settings" in data and "ollama" in data


def test_ollama_defaults_and_disable_roundtrip(client: TestClient) -> None:
    config = client.get("/api/ollama/config")
    assert config.status_code == 200
    initial = config.json()
    assert initial["fileToolEnabled"] is True

    try:
        res = client.put("/api/ollama/config", json={"disabled": True})
        assert res.status_code == 200 and res.json()["disabled"] is True
        overview = client.get("/api/ollama/overview").json()
        assert overview["disabled"] is True and overview["online"] is False
        # 禁用时所有 Ollama 操作接口都应被拒绝
        assert client.post("/api/ollama/start", json={"model": "x"}).status_code == 403
    finally:
        res = client.put("/api/ollama/config", json={"disabled": False})
        assert res.status_code == 200 and res.json()["disabled"] is False


def test_user_isolation_and_session_roundtrip(client: TestClient) -> None:
    default_id = client.get("/api/users").json()["activeUserId"]
    created = client.post("/api/users", json={"name": f"smoke-{int(time.time() * 1000)}"})
    assert created.status_code == 200, created.text
    other_id = created.json()["id"]

    now = int(time.time() * 1000)
    session = {
        "id": "smoke-session",
        "title": "冒烟会话",
        "createdAt": now,
        "updatedAt": now,
        "messages": [
            {"id": "u1", "role": "user", "content": "你好", "files": [], "createdAt": now}
        ],
    }
    try:
        assert client.put("/api/sessions/smoke-session", json=session).status_code == 200
        listed = client.get("/api/sessions").json()
        ids = [item["id"] for item in listed.get("sessions", listed if isinstance(listed, list) else [])]
        assert "smoke-session" in ids

        # 切换到新用户后看不到默认用户的会话
        assert client.post(f"/api/users/{other_id}/activate").status_code == 200
        other_list = client.get("/api/sessions").json()
        other_ids = [
            item["id"] for item in other_list.get("sessions", other_list if isinstance(other_list, list) else [])
        ]
        assert "smoke-session" not in other_ids

        # 切回原用户并能重新读出会话
        assert client.post(f"/api/users/{default_id}/activate").status_code == 200
        loaded = client.get("/api/sessions/smoke-session")
        assert loaded.status_code == 200
        assert loaded.json()["title"] == "冒烟会话"
    finally:
        client.post(f"/api/users/{default_id}/activate")
        client.delete("/api/sessions/smoke-session")
        client.delete(f"/api/users/{other_id}")


def test_file_upload_and_download(client: TestClient) -> None:
    res = client.post(
        "/api/files/smoke-file",
        files={"file": ("note.txt", b"hello local file", "text/plain")},
        data={"name": "note.txt", "mime_type": "text/plain", "is_image": "false"},
    )
    assert res.status_code == 200, res.text

    fetched = client.get("/api/files/smoke-file")
    assert fetched.status_code == 200
    assert fetched.content == b"hello local file"


def test_deepseek_disable_roundtrip(client: TestClient) -> None:
    try:
        res = client.put("/api/deepseek/config", json={"disabled": True})
        assert res.status_code == 200 and res.json()["disabled"] is True
        boot = client.get("/api/bootstrap").json()
        assert boot["deepseek"]["disabled"] is True

        # 禁用期间：代理接口与配置修改一律 403
        assert (
            client.post(
                "/api/deepseek/anthropic/v1/messages", json={"model": "deepseek-flash", "messages": []}
            ).status_code
            == 403
        )
        assert (
            client.post(
                "/api/deepseek/v1/tools/asr",
                files={"file": ("a.wav", b"x", "audio/wav")},
            ).status_code
            == 403
        )
        assert client.post("/api/deepseek/verify", json={}).status_code == 403
        assert client.put("/api/deepseek/config", json={"apiKey": "sk-test"}).status_code == 403
    finally:
        res = client.put("/api/deepseek/config", json={"disabled": False})
        assert res.status_code == 200 and res.json()["disabled"] is False
    # 重新启用后接口可访问（未配置 Key 时返回 400 而不是 403）
    after = client.post(
        "/api/deepseek/anthropic/v1/messages", json={"model": "deepseek-flash", "messages": []}
    )
    assert after.status_code == 400


def test_deepseek_disable_roundtrip(client: TestClient) -> None:
    try:
        res = client.put("/api/deepseek/config", json={"disabled": True})
        assert res.status_code == 200 and res.json()["disabled"] is True
        boot = client.get("/api/bootstrap").json()
        assert boot["deepseek"]["disabled"] is True

        # 禁用期间：代理接口与配置修改一律 403
        assert (
            client.post(
                "/api/deepseek/anthropic/v1/messages", json={"model": "deepseek-flash", "messages": []}
            ).status_code
            == 403
        )
        assert (
            client.post(
                "/api/deepseek/v1/tools/asr",
                files={"file": ("a.wav", b"x", "audio/wav")},
            ).status_code
            == 403
        )
        assert client.post("/api/deepseek/verify", json={}).status_code == 403
        assert client.put("/api/deepseek/config", json={"apiKey": "sk-test"}).status_code == 403
    finally:
        res = client.put("/api/deepseek/config", json={"disabled": False})
        assert res.status_code == 200 and res.json()["disabled"] is False
    # 重新启用后接口可访问（未配置 Key 时返回 400 而不是 403）
    after = client.post(
        "/api/deepseek/anthropic/v1/messages", json={"model": "deepseek-flash", "messages": []}
    )
    assert after.status_code == 400


def test_data_management_and_attachments(client: TestClient) -> None:
    default_id = client.get("/api/users").json()["activeUserId"]
    assert client.post(f"/api/users/{default_id}/activate").status_code == 200
    now = int(time.time() * 1000)
    for fid, name in (("dm_keep", "keep.txt"), ("dm_orphan", "orphan.txt")):
        res = client.post(
            f"/api/files/{fid}",
            files={"file": (name, b"hello", "text/plain")},
            data={"name": name, "mime_type": "text/plain", "is_image": "false"},
        )
        assert res.status_code == 200, res.text
    session = {
        "id": "dm-session",
        "title": "数据管理测试",
        "createdAt": now,
        "updatedAt": now,
        "rootMessageId": "dm-u1",
        "messages": [
            {
                "id": "dm-u1",
                "role": "user",
                "content": "看看文件",
                "files": [{"id": "dm_keep", "name": "keep.txt", "size": 5, "mimeType": "text/plain"}],
                "createdAt": now,
                "selectedChildId": "dm-a1",
            },
            {
                "id": "dm-a1",
                "role": "assistant",
                "createdAt": now + 1,
                "finishedAt": now + 50,
                "model": "deepseek-flash",
                "provider": "deepseek",
                "prefix": True,
                "status": "done",
                "blocks": [{"type": "text", "text": "ok"}],
                "parentId": "dm-u1",
            },
        ],
    }
    assert client.put("/api/sessions/dm-session", json=session).status_code == 200

    files = {f["id"]: f for u in client.get("/api/admin/attachments").json()["users"] for f in u["files"]}
    assert files["dm_keep"]["refCount"] == 1

    cleaned = client.post("/api/admin/attachments/cleanup", json={}).json()
    assert cleaned["removed"] >= 1
    files = {f["id"]: f for u in client.get("/api/admin/attachments").json()["users"] for f in u["files"]}
    assert "dm_orphan" not in files and "dm_keep" in files

    # 导出用户数据包（ZIP）并导入为新用户
    exported = client.post("/api/data/export", json={"scope": "user", "userId": default_id, "format": "zip"})
    assert exported.status_code == 200 and exported.content[:2] == b"PK"
    imported = client.post(
        "/api/data/import",
        data={"mode": "overwrite"},
        files={"file": ("u.zip", exported.content, "application/zip")},
    ).json()
    assert imported["kind"] == "user" and imported["sessions"] >= 1, imported
    assert imported["mode"] == "overwrite" and imported["merged"] is False
    new_user_id = imported["userId"]
    try:
        assert client.post(f"/api/users/{new_user_id}/activate").status_code == 200
        titles = [s["title"] for s in client.get("/api/sessions").json().get("sessions", [])]
        assert "数据管理测试" in titles
    finally:
        assert client.post(f"/api/users/{default_id}/activate").status_code == 200

    # 用户包「并入」同名用户：会话并入并追加「 - 并入」后缀
    merged_user = client.post(
        "/api/data/import",
        data={"mode": "merge"},
        files={"file": ("u.zip", exported.content, "application/zip")},
    ).json()
    assert merged_user["kind"] == "user" and merged_user["merged"] is True, merged_user
    assert merged_user["userId"] == default_id
    titles = [s["title"] for s in client.get("/api/sessions").json().get("sessions", [])]
    assert "数据管理测试 - 并入" in titles, titles

    # 全量包「并入」：同名用户合并，不覆盖当前数据库
    full_export = client.post("/api/data/export", json={"scope": "all", "format": "zip"})
    assert full_export.status_code == 200 and full_export.content[:2] == b"PK"
    merged_full = client.post(
        "/api/data/import",
        data={"mode": "merge"},
        files={"file": ("all.zip", full_export.content, "application/zip")},
    ).json()
    assert merged_full["kind"] == "full" and merged_full["mode"] == "merge", merged_full
    assert merged_full["usersMerged"] >= 1 and merged_full["sessions"] >= 1, merged_full
    titles = [s["title"] for s in client.get("/api/sessions").json().get("sessions", [])]
    assert "数据管理测试 - 并入 2" in titles, titles

    # 单用户 .db 导出可用作 SQLite 文件
    db_export = client.post("/api/data/export", json={"scope": "user", "userId": default_id, "format": "db"})
    assert db_export.status_code == 200 and db_export.content[:15] == b"SQLite format 3"

    # 会话包导出并合并导入：重名标题追加后缀
    zip_sessions = client.post(
        "/api/data/export", json={"scope": "sessions", "sessionIds": ["dm-session"], "format": "zip"}
    )
    assert zip_sessions.status_code == 200 and zip_sessions.content[:2] == b"PK"
    merged = client.post(
        "/api/data/import", files={"file": ("s.zip", zip_sessions.content, "application/zip")}
    ).json()
    assert merged["kind"] == "sessions" and merged["imported"] == 1, merged
    titles = [s["title"] for s in client.get("/api/sessions").json().get("sessions", [])]
    assert "数据管理测试 - 并入 3" in titles, titles

    # 备份：创建 -> 列表 -> 删除
    backup = client.post("/api/data/backups", json={}).json()
    assert backup["name"].endswith(".db") and backup["size"] > 0
    names = [item["name"] for item in client.get("/api/data/backups").json()["backups"]]
    assert backup["name"] in names
    assert client.delete(f"/api/data/backups/{backup['name']}").status_code == 200

    # 删除附件后，会话中不再带附件引用
    deleted = client.post("/api/admin/attachments/delete", json={"ids": ["dm_keep"]}).json()
    assert deleted["removed"] == 1
    loaded = client.get("/api/sessions/dm-session").json()
    assert not any(message.get("files") for message in loaded["messages"])

    client.delete(f"/api/users/{new_user_id}")


def test_remote_login_roles_and_lan_settings(client: TestClient, monkeypatch) -> None:
    from backend import auth as auth_module

    users = client.get("/api/users").json()["users"]
    admin = next(user for user in users if user["role"] == "admin")
    assert admin["name"] == "admin"
    # 默认管理员不可删除、不可改名
    assert client.delete(f"/api/users/{admin['id']}").status_code == 400
    assert client.patch(f"/api/users/{admin['id']}", json={"name": "other"}).status_code == 400
    # 给管理员设置登录密码；创建普通成员并带密码
    assert client.post(f"/api/users/{admin['id']}/password", json={"password": "adminpass"}).status_code == 200
    created = client.post("/api/users", json={"name": "lanmember", "password": "pass1234"})
    assert created.status_code == 200, created.text
    member_id = created.json()["id"]
    assert created.json()["role"] == "member" and created.json()["hasPassword"] is True

    # 模拟来自局域网的请求
    monkeypatch.setattr(auth_module, "is_local_request", lambda request: False)
    try:
        # 未登录：健康检查与登录接口公开，其余 401
        assert client.get("/api/health").status_code == 200
        assert client.get("/api/bootstrap").status_code == 401
        assert client.get("/api/sessions").status_code == 401
        me = client.get("/api/auth/me").json()
        assert me["authenticated"] is False and me["local"] is False

        # 错误密码
        assert (
            client.post("/api/auth/login", json={"username": "lanmember", "password": "bad"}).status_code
            == 401
        )
        # 普通成员登录
        login = client.post("/api/auth/login", json={"username": "lanmember", "password": "pass1234"})
        assert login.status_code == 200 and login.json()["user"]["role"] == "member", login.text
        me = client.get("/api/auth/me").json()
        assert me["authenticated"] is True and me["role"] == "member"
        boot = client.get("/api/bootstrap")
        assert boot.status_code == 200
        data = boot.json()
        assert data["auth"]["role"] == "member" and data["auth"]["local"] is False
        assert [user["id"] for user in data["users"]] == [member_id]
        # 成员允许聊天相关接口
        assert client.get("/api/sessions").status_code == 200
        assert client.get("/api/settings").status_code == 200
        # 成员禁止管理功能
        for path in (
            "/api/users",
            "/api/stats",
            "/api/system/status",
            "/api/data/backups",
            "/api/admin/attachments",
            "/api/lan",
        ):
            assert client.get(path).status_code == 403, path
        assert client.put("/api/lan", json={"enabled": True}).status_code == 403
        assert client.put("/api/deepseek/config", json={"disabled": True}).status_code == 403
        # 登出后恢复未登录
        assert client.post("/api/auth/logout").status_code == 200
        assert client.get("/api/bootstrap").status_code == 401

        # 管理员远程登录后可访问管理接口，并设置局域网访问
        login = client.post("/api/auth/login", json={"username": "admin", "password": "adminpass"})
        assert login.status_code == 200 and login.json()["user"]["role"] == "admin", login.text
        assert client.get("/api/users").status_code == 200
        lan = client.put("/api/lan", json={"enabled": True, "host": "192.168.1.20", "port": 8123})
        assert lan.status_code == 200, lan.text
        assert lan.json()["config"] == {"enabled": True, "host": "192.168.1.20", "port": 8123}
        assert lan.json()["restartRequired"] is True
        # 非法地址与端口
        assert client.put("/api/lan", json={"host": "not-an-ip"}).status_code == 400
        assert client.put("/api/lan", json={"port": 70000}).status_code == 400
        current = client.get("/api/lan").json()
        assert current["config"]["enabled"] is True and "interfaces" in current
        # 恢复默认关闭
        assert (
            client.put("/api/lan", json={"enabled": False, "host": "", "port": 8000}).status_code == 200
        )
    finally:
        # 清理测试成员与管理员密码
        client.post("/api/auth/logout")
        monkeypatch.setattr(auth_module, "is_local_request", lambda request: True)
        client.delete(f"/api/users/{member_id}")
