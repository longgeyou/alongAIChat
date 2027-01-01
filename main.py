"""本地服务启动入口：python main.py [-H 0.0.0.0] [-p 8000] [--no-browser]

未启用局域网访问时默认只监听 127.0.0.1；启用后监听所有网卡（0.0.0.0），
端口以【用户管理 → 局域网访问】中的配置为准，本机 127.0.0.1 免登录、局域网访问需登录。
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

    delay_raw = os.environ.pop("ALONG_RESTART_DELAY", "")
    if delay_raw:
        try:
            time.sleep(max(0.0, min(10.0, float(delay_raw))))
        except ValueError:
            pass

    if getattr(sys, "frozen", False):
        root = os.path.dirname(os.path.abspath(sys.executable))
    else:
        root = os.path.dirname(os.path.abspath(__file__))
    os.chdir(root)
    from backend import config, db, settings_store

    config.ensure_dirs()
    db.init_db()
    try:
        lan = settings_store.get_lan_config()
    except Exception:
        lan = {"enabled": False, "host": "", "port": 8000}

    # 记录本地端口，供网页端切换局域网开关后重启时恢复使用
    saved_local_port = os.environ.get("CHAT_DEMO_LOCAL_PORT")
    if args.port is not None:
        local_port = int(args.port)
    elif saved_local_port:
        try:
            local_port = int(saved_local_port)
        except ValueError:
            local_port = 8000
    else:
        try:
            local_port = int(os.environ.get("CHAT_DEMO_PORT", "8000"))
        except ValueError:
            local_port = 8000
    os.environ["CHAT_DEMO_LOCAL_PORT"] = str(local_port)
    try:
        (config.DATA_DIR / "server.pid").write_text(str(os.getpid()), encoding="utf-8")
    except OSError:
        pass

    if lan.get("enabled"):
        # 启用局域网：监听所有网卡，保证本机 127.0.0.1 与局域网地址同时可用；端口以页面配置为准
        host = "0.0.0.0"
        port = int(lan.get("port") or 8000)
        lan_host = lan.get("host") or "<本机IP>"
        display = f"http://{lan_host}:{port}（局域网访问需登录） · 本机 http://127.0.0.1:{port}"
    else:
        host = args.host or os.environ.get("CHAT_DEMO_HOST") or "127.0.0.1"
        port = local_port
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
