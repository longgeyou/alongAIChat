"""本地服务的路径、默认配置和常量。"""
from __future__ import annotations

import os
import sys
from pathlib import Path

# 冻结为可执行文件（PyInstaller）时，数据、日志与 dist 都放在 exe 所在目录；
# 源码运行时则以项目根目录（backend 的上一级）为基准。
if getattr(sys, "frozen", False):
    BASE_DIR = Path(sys.executable).resolve().parent
else:
    BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("CHAT_DEMO_DATA_DIR", str(BASE_DIR / "data")))
DB_PATH = DATA_DIR / "local_ai.db"
FILES_DIR = DATA_DIR / "files"
BACKUPS_DIR = DATA_DIR / "backups"
SECRET_KEY_PATH = DATA_DIR / "secret.key"
LOGS_DIR = BASE_DIR / "logs"
LOG_PATH = LOGS_DIR / "app.log"
DIST_DIR = BASE_DIR / "dist"

APP_VERSION = "0.0.1"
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
