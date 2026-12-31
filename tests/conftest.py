"""测试前置：使用临时数据目录，避免读写真实 data/ 目录。"""
from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

os.environ.setdefault("CHAT_DEMO_DATA_DIR", tempfile.mkdtemp(prefix="chat-demo-test-"))
