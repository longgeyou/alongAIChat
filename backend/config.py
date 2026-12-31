"""本地服务的路径、默认配置和常量。"""
from __future__ import annotations

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("CHAT_DEMO_DATA_DIR", str(BASE_DIR / "data")))
DB_PATH = DATA_DIR / "local_ai.db"
FILES_DIR = DATA_DIR / "files"
BACKUPS_DIR = DATA_DIR / "backups"
SECRET_KEY_PATH = DATA_DIR / "secret.key"
LOGS_DIR = BASE_DIR / "logs"
LOG_PATH = LOGS_DIR / "app.log"
DIST_DIR = BASE_DIR / "dist"

APP_VERSION = "0.2.0"
DEFAULT_USER_NAME = "默认用户"

DEFAULT_DEEPSEEK_BASE_URL = os.environ.get(
    "CHAT_DEMO_DEEPSEEK_BASE_URL", "https://api.deepseek.com"
).rstrip("/")
DEFAULT_OLLAMA_BASE_URL = os.environ.get(
    "CHAT_DEMO_OLLAMA_BASE_URL", "http://127.0.0.1:11434"
).rstrip("/")


def ensure_dirs() -> None:
    for path in (DATA_DIR, FILES_DIR, BACKUPS_DIR, LOGS_DIR):
        path.mkdir(parents=True, exist_ok=True)
