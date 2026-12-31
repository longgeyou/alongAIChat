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
