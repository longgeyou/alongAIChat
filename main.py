"""本地服务启动入口：python main.py [-p 8000] [--no-browser]"""
from __future__ import annotations

import argparse
import os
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
    parser.add_argument("-H", "--host", default=os.environ.get("CHAT_DEMO_HOST", "127.0.0.1"))
    parser.add_argument("-p", "--port", type=int, default=int(os.environ.get("CHAT_DEMO_PORT", "8000")))
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    os.environ["CHAT_DEMO_HOST"] = args.host
    os.environ["CHAT_DEMO_PORT"] = str(args.port)

    root = os.path.dirname(os.path.abspath(__file__))
    os.chdir(root)
    url = f"http://{args.host}:{args.port}"
    if not args.no_browser:
        open_browser_later(url)
    print(f"bosimaoyou 本地服务：{url}")
    uvicorn.run("backend.app:app", host=args.host, port=args.port, log_level="info", access_log=False)


if __name__ == "__main__":
    main()
