"""本地服务启动入口：python main.py [-H 0.0.0.0] [-p 8000] [--no-browser]

默认只监听 127.0.0.1。局域网访问由桌面「alongAIChat 后端管理器」控制：
管理器以 `-H 0.0.0.0 -p <端口>` 启动「局域网服务器」，此时本机 127.0.0.1 免登录、
局域网设备必须使用用户名和密码登录。
"""
from __future__ import annotations

import argparse
import os
import sys
import threading
import time
import webbrowser

import uvicorn


def open_browser_later(url: str) -> None:
    def run() -> None:
        time.sleep(1.2)
        try:
            webbrowser.open(url)
        except Exception:
            pass

    threading.Thread(target=run, daemon=True).start()


def main() -> None:
    parser = argparse.ArgumentParser(description="启动本地聊天后端并托管前端")
    parser.add_argument("-H", "--host", default=None, help="监听地址（未启用局域网时默认 127.0.0.1）")
    parser.add_argument("-p", "--port", type=int, default=None, help="监听端口（未启用局域网时默认 8000）")
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()

    if getattr(sys, "frozen", False):
        root = os.path.dirname(os.path.abspath(sys.executable))
    else:
        root = os.path.dirname(os.path.abspath(__file__))
    os.chdir(root)
    from backend import config, db

    config.ensure_dirs()
    db.init_db()

    # 监听地址与端口由参数或环境变量决定（桌面管理器会显式传入）
    host = args.host or os.environ.get("CHAT_DEMO_HOST") or "127.0.0.1"
    port = args.port or int(os.environ.get("CHAT_DEMO_PORT", "8000"))
    display = f"http://{host}:{port}"

    os.environ["CHAT_DEMO_HOST"] = host
    os.environ["CHAT_DEMO_PORT"] = str(port)
    local_url = f"http://127.0.0.1:{port}"
    if not args.no_browser:
        open_browser_later(local_url)
    print(f"alongAIChat 本地服务：{display}")
    from backend.app import app as fastapi_app

    uvicorn.run(fastapi_app, host=host, port=port, log_level="info", access_log=False)


if __name__ == "__main__":
    main()
