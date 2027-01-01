"""alongAIChat 后端管理器（Windows 桌面托盘程序）。

功能：
- 本地服务器：开启 / 关闭 / 重启 / 跳转到浏览器，可设置监听地址与端口（默认 127.0.0.1:8000）
- 局域网服务器：开启 / 关闭 / 重启 / 跳转到浏览器，可设置监听地址与端口（默认 0.0.0.0:8000）
  局域网设备访问必须使用用户名和密码登录，本机 127.0.0.1 仍免登录
- 选择会话用户并跳转到浏览器（先切换用户再打开页面）
- 关闭窗口最小化到系统托盘，托盘右键可显示窗口、启停服务、跳转浏览器或退出
"""
from __future__ import annotations

import ipaddress
import json
import os
import queue
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from pathlib import Path

import tkinter as tk
from tkinter import filedialog, messagebox, ttk

try:
    import pystray
    from PIL import Image, ImageDraw
except Exception:  # pragma: no cover - 缺少依赖时仍可启动窗口，只是没有托盘
    pystray = None
    Image = None
    ImageDraw = None

APP_NAME = "alongAIChat 后端管理器"
CONFIG_DIR = Path(os.environ.get("APPDATA") or (Path.home() / "AppData" / "Roaming")) / "bosimaoyou-launcher"
CONFIG_PATH = Path(os.environ.get("CHAT_LAUNCHER_CONFIG", str(CONFIG_DIR / "config.json")))
DEFAULT_LOCAL_HOST = "127.0.0.1"
DEFAULT_LAN_HOST = "0.0.0.0"
DEFAULT_PORT = 8000
IS_WINDOWS = os.name == "nt"
CREATE_NO_WINDOW = subprocess.CREATE_NO_WINDOW if IS_WINDOWS else 0

# 配色（与应用暖色像素主题一致）
COLOR_BG = "#F7F3EA"
COLOR_CARD = "#FFFDF8"
COLOR_BORDER = "#E7DFD2"
COLOR_TEXT = "#2B2622"
COLOR_MUTED = "#8A8178"
COLOR_ACCENT = "#E88A24"
COLOR_ACCENT_HOVER = "#D87A18"
COLOR_DARK = "#3A332D"
COLOR_DARK_HOVER = "#2A2420"
COLOR_DISABLED_BG = "#E9E3D8"
COLOR_DISABLED_FG = "#A69D91"
COLOR_GREEN = "#1F9D55"
COLOR_GREEN_BG = "#E7F6EC"
COLOR_RED = "#D64545"
COLOR_AMBER = "#B97612"
COLOR_AMBER_BG = "#FFF3DF"
COLOR_GRAY = "#8A8178"
COLOR_GRAY_BG = "#EFE8DC"
COLOR_SOFT = "#FCEBDA"
COLOR_HOVER_SOFT = "#F3ECDF"
COLOR_TEXT_MUTED_BG = "#F3EDE3"

FONT_FAMILY = "Microsoft YaHei UI"


def font(size: int, weight: str = "normal"):
    return (FONT_FAMILY, size, weight) if weight != "normal" else (FONT_FAMILY, size)


def resource_path(relative: str) -> Path:
    base = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
    return base / relative


def _valid_port(value, default: int = DEFAULT_PORT) -> int:
    try:
        port = int(value)
    except (TypeError, ValueError):
        return default
    return port if 1 <= port <= 65535 else default


def _host_ok(host: str) -> bool:
    if not host:
        return False
    if host == "localhost":
        return True
    try:
        ipaddress.IPv4Address(host)
        return True
    except ValueError:
        return False


def load_config() -> dict:
    config = {
        "localHost": DEFAULT_LOCAL_HOST,
        "localPort": DEFAULT_PORT,
        "lanHost": DEFAULT_LAN_HOST,
        "lanPort": DEFAULT_PORT,
        "projectDir": "",
        "pythonPath": "",
        "selectedUserId": "",
        "_panelConfigured": False,
    }
    try:
        if CONFIG_PATH.exists():
            data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                config.update(data)
                config["_panelConfigured"] = any(
                    key in data for key in ("localHost", "localPort", "lanHost", "lanPort")
                )
                # 旧版本的 port 字段迁移为本地服务器端口
                if "localPort" not in data and "port" in data:
                    config["localPort"] = data.get("port")
    except (OSError, ValueError):
        pass
    config["localHost"] = str(config.get("localHost") or DEFAULT_LOCAL_HOST).strip() or DEFAULT_LOCAL_HOST
    config["lanHost"] = str(config.get("lanHost") or DEFAULT_LAN_HOST).strip() or DEFAULT_LAN_HOST
    if not _host_ok(config["localHost"]):
        config["localHost"] = DEFAULT_LOCAL_HOST
    if not _host_ok(config["lanHost"]):
        config["lanHost"] = DEFAULT_LAN_HOST
    config["localPort"] = _valid_port(config.get("localPort", DEFAULT_PORT))
    config["lanPort"] = _valid_port(config.get("lanPort", DEFAULT_PORT))
    return config


def save_config(config: dict) -> None:
    try:
        CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
        clean = {key: value for key, value in config.items() if not key.startswith("_")}
        CONFIG_PATH.write_text(json.dumps(clean, ensure_ascii=False, indent=2), encoding="utf-8")
    except OSError:
        pass


def read_legacy_lan_config(project_dir: Path) -> dict:
    """读取旧版存在数据库里的局域网访问设置，用于首次升级时迁移到管理器配置。"""
    import sqlite3

    db_path = project_dir / "data" / "local_ai.db"
    if not db_path.is_file():
        return {}
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
        try:
            rows = conn.execute(
                "SELECT key, value FROM settings WHERE key IN ('lan_enabled', 'lan_host', 'lan_port')"
            ).fetchall()
        finally:
            conn.close()
    except sqlite3.Error:
        return {}
    values = {row[0]: row[1] for row in rows}
    if values.get("lan_enabled") != "1":
        return {}
    return {
        "port": _valid_port(values.get("lan_port"), DEFAULT_PORT),
        "host": str(values.get("lan_host") or ""),
    }


def config_project_candidates(config: dict) -> list[Path]:
    candidates: list[Path] = []
    env_dir = os.environ.get("CHAT_DEMO_ROOT")
    if env_dir:
        candidates.append(Path(env_dir))
    configured = config.get("projectDir")
    if configured:
        candidates.append(Path(configured))
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        candidates.extend([exe_dir, exe_dir.parent, Path.cwd()])
    else:
        # 源码方式运行：从 scripts/ 及其上一级（工程根）查找
        script_dir = Path(__file__).resolve().parent
        candidates.extend([script_dir, script_dir.parent, Path.cwd()])
    result: list[Path] = []
    seen: set[str] = set()
    for item in candidates:
        key = str(item).lower()
        if key not in seen:
            seen.add(key)
            result.append(item)
    return result


def resolve_project_dir(config: dict, root: tk.Misc | None = None, allow_prompt: bool = True) -> Path:
    for candidate in config_project_candidates(config):
        try:
            if (candidate / "main.py").is_file() and (candidate / "backend" / "app.py").is_file():
                return candidate.resolve()
        except OSError:
            continue
    if allow_prompt:
        initial = Path.cwd()
        selected = filedialog.askdirectory(
            parent=root,
            title="请选择项目目录（包含 main.py）",
            initialdir=str(initial),
        )
        if selected:
            selected_path = Path(selected)
            if (selected_path / "main.py").is_file():
                return selected_path.resolve()
    raise RuntimeError("未找到后端项目目录（需要包含 main.py 与 backend/app.py）。")


def _python_candidates(project_dir: Path, config: dict) -> list[str]:
    candidates: list[str] = []
    configured = config.get("pythonPath")
    if isinstance(configured, str) and configured:
        candidates.append(configured)
    venv = project_dir / ".venv" / "Scripts" / "python.exe"
    if venv.exists():
        candidates.append(str(venv))
    if not getattr(sys, "frozen", False):
        candidates.append(sys.executable)
    for name in ("python", "python3"):
        found = shutil.which(name)
        if found:
            candidates.append(found)
    local_app_data = os.environ.get("LOCALAPPDATA")
    if local_app_data:
        python_root = Path(local_app_data) / "Programs" / "Python"
        if python_root.is_dir():
            for folder in sorted(python_root.glob("Python3*"), reverse=True):
                exe = folder / "python.exe"
                if exe.exists():
                    candidates.append(str(exe))
    if IS_WINDOWS:
        for folder in sorted(Path("C:/").glob("Python3*"), reverse=True):
            exe = folder / "python.exe"
            if exe.exists():
                candidates.append(str(exe))
    result: list[str] = []
    seen: set[str] = set()
    for item in candidates:
        try:
            key = str(Path(item).resolve()).lower()
        except OSError:
            key = item.lower()
        if key not in seen:
            seen.add(key)
            result.append(item)
    return result


def _python_has_deps(executable: str) -> bool:
    if not Path(executable).exists():
        return False
    try:
        result = subprocess.run(
            [executable, "-c", "import uvicorn, fastapi, httpx, cryptography, multipart, pypdf"],
            capture_output=True,
            timeout=20,
            creationflags=CREATE_NO_WINDOW,
        )
        return result.returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def find_python(project_dir: Path, config: dict) -> str:
    for candidate in _python_candidates(project_dir, config):
        if _python_has_deps(candidate):
            return candidate
    raise RuntimeError(
        "未找到已安装后端依赖的 Python 环境。\n"
        "请先双击项目目录下的「开启服务器.bat」自动安装依赖，或在配置中指定 pythonPath。"
    )


def read_json_response(response) -> dict:
    raw = response.read()
    if not raw:
        return {}
    try:
        data = json.loads(raw.decode("utf-8", "replace"))
        return data if isinstance(data, dict) else {}
    except ValueError:
        return {}


def error_message_from_payload(payload: dict, fallback: str) -> str:
    error = payload.get("error")
    if isinstance(error, dict) and isinstance(error.get("message"), str):
        return error["message"]
    if isinstance(error, str):
        return error
    if isinstance(payload.get("detail"), str):
        return payload["detail"]
    return fallback


def find_server_executable(project_dir: Path | None = None) -> Path | None:
    """发布版：优先使用随包的后端可执行文件 alongAIChat-server.exe。"""
    candidates: list[Path] = []
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        candidates.extend([exe_dir, exe_dir.parent])
    else:
        script_dir = Path(__file__).resolve().parent
        candidates.extend([script_dir, script_dir.parent, script_dir.parent.parent])
    if project_dir is not None:
        candidates.append(project_dir)
    candidates.append(Path.cwd())
    seen: set[str] = set()
    for base in candidates:
        key = str(base).lower()
        if key in seen:
            continue
        seen.add(key)
        for name in ("alongAIChat-server.exe", "alongAIChat-server"):
            candidate = base / name
            if candidate.is_file():
                return candidate.resolve()
    return None


def local_ipv4_addresses() -> list[str]:
    """获取本机局域网 IPv4 地址，用于界面提示。"""
    addresses: set[str] = set()
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            addresses.add(str(info[4][0]))
    except OSError:
        pass
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            sock.connect(("8.8.8.8", 80))
            addresses.add(sock.getsockname()[0])
        finally:
            sock.close()
    except OSError:
        pass
    return sorted(ip for ip in addresses if not ip.startswith("127.") and ip != "0.0.0.0")


class BackendManager:
    """不依赖界面的后端进程与 HTTP 操作封装，GUI 与 selftest 共用。"""

    def __init__(
        self,
        project_dir: Path,
        host: str,
        port: int,
        python_exe: str,
        server_exe: Path | None = None,
        log_name: str = "server",
    ) -> None:
        self.project_dir = project_dir
        self.python_exe = python_exe
        self.host = host
        self.port = port
        self.server_exe = server_exe if server_exe is not None else find_server_executable(project_dir)
        data_base = self.server_exe.parent if self.server_exe is not None else project_dir
        self.proc: subprocess.Popen | None = None
        self.log_file = None
        self.log_name = log_name
        self.log_path = data_base / "logs" / f"launcher-{log_name}.log"

    def probe_host(self) -> str:
        if self.host in ("", "0.0.0.0", "::"):
            return "127.0.0.1"
        return self.host

    def url(self, path: str = "") -> str:
        return f"http://{self.probe_host()}:{self.port}{path}"

    def display_address(self) -> str:
        return f"{self.host}:{self.port}"

    def is_running(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def health(self, timeout: float = 0.8) -> bool:
        try:
            with urllib.request.urlopen(self.url("/api/health"), timeout=timeout) as response:
                payload = read_json_response(response)
            return response.status < 400 and payload.get("ok") is True
        except (urllib.error.URLError, OSError, ValueError):
            return False

    def tail_log(self, lines: int = 10) -> str:
        try:
            if not self.log_path.exists():
                return ""
            text = self.log_path.read_text(encoding="utf-8", errors="replace")
            tail = text.strip().splitlines()[-lines:]
            return "\n".join(tail)
        except OSError:
            return ""

    def _check_port_free(self) -> None:
        bind_host = "127.0.0.1" if self.host == "localhost" else self.host
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            sock.bind((bind_host, self.port))
        except OSError as error:
            raise RuntimeError(
                f"端口 {self.port} 已被占用（或地址 {self.host} 不可用），"
                "请先关闭占用该端口的程序，或更改端口后重试。"
            ) from error
        finally:
            sock.close()

    def start(self) -> None:
        if self.is_running():
            return
        self._check_port_free()
        self.log_path.parent.mkdir(parents=True, exist_ok=True)
        self.log_file = open(self.log_path, "a", encoding="utf-8")
        self.log_file.write(
            f"\n===== 启动服务 {time.strftime('%Y-%m-%d %H:%M:%S')} · {self.display_address()} =====\n"
        )
        self.log_file.flush()
        env = os.environ.copy()
        env["PYTHONUNBUFFERED"] = "1"
        env["CHAT_DEMO_PORT"] = str(self.port)
        env["CHAT_DEMO_HOST"] = self.host
        if self.server_exe is not None:
            command = [
                str(self.server_exe),
                "--no-browser",
                "-H",
                self.host,
                "-p",
                str(self.port),
            ]
            work_dir = str(self.server_exe.parent)
        else:
            command = [
                self.python_exe,
                "-u",
                "main.py",
                "--no-browser",
                "-H",
                self.host,
                "-p",
                str(self.port),
            ]
            work_dir = str(self.project_dir)
        try:
            self.proc = subprocess.Popen(
                command,
                cwd=work_dir,
                stdin=subprocess.DEVNULL,
                stdout=self.log_file,
                stderr=subprocess.STDOUT,
                env=env,
                creationflags=CREATE_NO_WINDOW,
            )
        except OSError as error:
            self._close_log()
            raise RuntimeError(f"启动后端失败：{error}") from error

    def wait_ready(self, timeout: float = 30.0) -> None:
        deadline = time.time() + timeout
        while time.time() < deadline:
            if self.proc is not None and self.proc.poll() is not None:
                raise RuntimeError("服务器启动失败：\n" + (self.tail_log() or "进程已退出"))
            if self.health():
                return
            time.sleep(0.25)
        raise RuntimeError("服务器启动超时：\n" + (self.tail_log() or "未检测到健康检查响应"))

    def _close_log(self) -> None:
        if self.log_file is not None:
            try:
                self.log_file.close()
            except OSError:
                pass
            self.log_file = None

    def stop(self, timeout: float = 8.0) -> None:
        proc = self.proc
        self.proc = None
        pid = proc.pid if proc is not None else None
        if proc is not None and proc.poll() is None:
            if IS_WINDOWS and pid is not None:
                # PyInstaller onefile 可执行文件会派生实际服务的子进程，必须按进程树结束
                try:
                    subprocess.run(
                        ["taskkill", "/PID", str(pid), "/T", "/F"],
                        capture_output=True,
                        creationflags=CREATE_NO_WINDOW,
                    )
                except OSError:
                    pass
                try:
                    proc.wait(timeout=min(timeout, 5.0))
                except subprocess.TimeoutExpired:
                    try:
                        proc.kill()
                    except OSError:
                        pass
            else:
                try:
                    proc.terminate()
                    proc.wait(timeout=timeout)
                except subprocess.TimeoutExpired:
                    try:
                        proc.kill()
                    except OSError:
                        pass
                except OSError:
                    pass
        self._close_log()
        # 稍等端口释放
        deadline = time.time() + 4
        while time.time() < deadline:
            if not self.health(timeout=0.4):
                break
            time.sleep(0.2)
        if IS_WINDOWS and self.health(timeout=0.5):
            if pid is not None and self.server_exe is not None:
                try:
                    subprocess.run(
                        ["taskkill", "/PID", str(pid), "/T", "/F"],
                        capture_output=True,
                        creationflags=CREATE_NO_WINDOW,
                    )
                except OSError:
                    pass
                time.sleep(0.5)

    def _request(self, path: str, method: str = "GET", timeout: float = 5.0) -> dict:
        request = urllib.request.Request(self.url(path), method=method)
        if method in ("POST", "PUT", "PATCH"):
            request.add_header("Content-Type", "application/json")
            request.data = b"{}"
        with urllib.request.urlopen(request, timeout=timeout) as response:
            payload = read_json_response(response)
            if response.status >= 400:
                raise RuntimeError(error_message_from_payload(payload, f"HTTP {response.status}"))
            return payload

    def fetch_users(self) -> dict:
        return self._request("/api/users")

    def activate_user(self, user_id: str) -> None:
        self._request(f"/api/users/{urllib.parse.quote(user_id, safe='')}/activate", method="POST")


def load_tray_image():
    if Image is None:
        return None
    for name in ("launcher.png", "launcher.ico"):
        path = resource_path(f"launcher_assets/{name}")
        if path.exists():
            try:
                return Image.open(path).convert("RGBA")
            except OSError:
                continue
    # 掠过资源时兜底绘制一个简单图标
    image = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle([4, 4, 60, 60], radius=14, fill=(232, 138, 36, 255))
    draw.polygon([(24, 18), (24, 46), (48, 32)], fill=(255, 253, 249, 255))
    return image


def make_button(parent, text: str, command, kind: str = "secondary", size: int = 10, bold: bool = False):
    styles = {
        "primary": {
            "bg": COLOR_ACCENT,
            "fg": "#FFFFFF",
            "activebackground": COLOR_ACCENT_HOVER,
            "activeforeground": "#FFFFFF",
            "disabledbackground": COLOR_DISABLED_BG,
            "disabledforeground": COLOR_DISABLED_FG,
            "highlightbackground": COLOR_ACCENT,
        },
        "secondary": {
            "bg": COLOR_CARD,
            "fg": COLOR_TEXT,
            "activebackground": COLOR_HOVER_SOFT,
            "activeforeground": COLOR_TEXT,
            "disabledbackground": COLOR_DISABLED_BG,
            "disabledforeground": COLOR_DISABLED_FG,
            "highlightbackground": COLOR_BORDER,
        },
        "dark": {
            "bg": COLOR_DARK,
            "fg": "#FFFFFF",
            "activebackground": COLOR_DARK_HOVER,
            "activeforeground": "#FFFFFF",
            "disabledbackground": COLOR_DISABLED_BG,
            "disabledforeground": COLOR_DISABLED_FG,
            "highlightbackground": COLOR_DARK,
        },
        "ghost": {
            "bg": COLOR_BG,
            "fg": COLOR_MUTED,
            "activebackground": COLOR_CARD,
            "activeforeground": COLOR_TEXT,
            "disabledbackground": COLOR_BG,
            "disabledforeground": COLOR_DISABLED_FG,
            "highlightbackground": COLOR_BG,
        },
    }
    style = styles[kind]
    button = tk.Button(
        parent,
        text=text,
        command=command,
        font=font(size, "bold" if bold else "normal"),
        relief="flat",
        bd=0,
        highlightthickness=1,
        highlightbackground=style["highlightbackground"],
        activebackground=style["activebackground"],
        activeforeground=style["activeforeground"],
        disabledforeground=style["disabledforeground"],
        bg=style["bg"],
        fg=style["fg"],
        cursor="hand2",
        padx=12,
        pady=7,
    )
    button._kind = kind  # type: ignore[attr-defined]
    return button


def set_button_enabled(button: tk.Button, enabled: bool) -> None:
    kind = getattr(button, "_kind", "secondary")
    if enabled:
        palette = {
            "primary": (COLOR_ACCENT, "#FFFFFF", COLOR_ACCENT_HOVER, COLOR_ACCENT),
            "secondary": (COLOR_CARD, COLOR_TEXT, COLOR_HOVER_SOFT, COLOR_BORDER),
            "dark": (COLOR_DARK, "#FFFFFF", COLOR_DARK_HOVER, COLOR_DARK),
            "ghost": (COLOR_BG, COLOR_MUTED, COLOR_CARD, COLOR_BG),
        }[kind]
        bg, fg, active_bg, border = palette
        button.configure(
            state="normal",
            bg=bg,
            fg=fg,
            activebackground=active_bg,
            activeforeground=fg,
            highlightbackground=border,
            cursor="hand2",
        )
    else:
        button.configure(
            state="disabled",
            bg=COLOR_DISABLED_BG,
            fg=COLOR_DISABLED_FG,
            highlightbackground=COLOR_DISABLED_BG,
            cursor="arrow",
        )


def make_entry(parent, variable: tk.StringVar, width: int) -> tk.Entry:
    return tk.Entry(
        parent,
        textvariable=variable,
        width=width,
        font=font(10),
        bg=COLOR_CARD,
        fg=COLOR_TEXT,
        insertbackground=COLOR_TEXT,
        relief="flat",
        bd=0,
        highlightthickness=1,
        highlightbackground=COLOR_BORDER,
        highlightcolor=COLOR_ACCENT,
        justify="left",
    )


def set_entry_enabled(entry: tk.Entry, enabled: bool) -> None:
    if enabled:
        entry.configure(
            state="normal",
            disabledbackground=COLOR_DISABLED_BG,
            disabledforeground=COLOR_DISABLED_FG,
            bg=COLOR_CARD,
            fg=COLOR_TEXT,
        )
    else:
        entry.configure(
            state="disabled",
            disabledbackground=COLOR_DISABLED_BG,
            disabledforeground=COLOR_DISABLED_FG,
        )


class ServerPanel:
    """单个服务器（本地或局域网）的界面与控制逻辑。"""

    MODE_TEXT = {
        "stopped": "已停止",
        "starting": "正在开启…",
        "running": "运行中",
        "stopping": "正在关闭…",
        "restarting": "正在重启…",
    }

    def __init__(
        self,
        app: "LauncherApp",
        parent: tk.Misc,
        key: str,
        title: str,
        subtitle: str,
        icon_text: str,
        host: str,
        port: int,
    ) -> None:
        self.app = app
        self.key = key
        self.title = title
        self.subtitle = subtitle
        self.mode = "stopped"
        self.manager = BackendManager(
            app.project_dir, host, port, app.python_exe, log_name=key
        )
        self.host_var = tk.StringVar(value=host)
        self.port_var = tk.StringVar(value=str(port))
        self.host_entry: tk.Entry | None = None
        self.port_entry: tk.Entry | None = None
        self.status_label: tk.Label | None = None
        self.btn_start: tk.Button | None = None
        self.btn_stop: tk.Button | None = None
        self.btn_restart: tk.Button | None = None
        self.btn_browser: tk.Button | None = None
        self._build(parent, icon_text)

    def _build(self, parent: tk.Misc, icon_text: str) -> None:
        section = tk.Frame(parent, bg=COLOR_BG)
        section.pack(fill="x", padx=28, pady=(10, 2))

        head = tk.Frame(section, bg=COLOR_BG)
        head.pack(fill="x", pady=(0, 8))

        icon_box = tk.Frame(head, width=36, height=36, bg=COLOR_SOFT)
        icon_box.pack_propagate(False)
        icon_box.pack(side="left", padx=(0, 10))
        tk.Label(icon_box, text=icon_text, bg=COLOR_SOFT, fg=COLOR_ACCENT, font=font(9, "bold")).pack(
            expand=True
        )

        text_box = tk.Frame(head, bg=COLOR_BG)
        text_box.pack(side="left", fill="x", expand=True)
        tk.Label(text_box, text=self.title, bg=COLOR_BG, fg=COLOR_TEXT, font=font(13, "bold")).pack(
            anchor="w"
        )
        tk.Label(
            text_box,
            text=self.subtitle,
            bg=COLOR_BG,
            fg=COLOR_MUTED,
            font=font(8),
            justify="left",
            anchor="w",
        ).pack(anchor="w", pady=(1, 0))

        self.status_label = tk.Label(
            head,
            text="已停止",
            bg=COLOR_GRAY_BG,
            fg=COLOR_GRAY,
            font=font(9, "bold"),
            padx=10,
            pady=4,
        )
        self.status_label.pack(side="right", anchor="n", pady=(2, 0))

        card = tk.Frame(section, bg=COLOR_CARD, highlightthickness=1, highlightbackground=COLOR_BORDER)
        card.pack(fill="x")
        inner = tk.Frame(card, bg=COLOR_CARD)
        inner.pack(fill="x", padx=16, pady=13)

        fields = tk.Frame(inner, bg=COLOR_CARD)
        fields.pack(fill="x")
        fields.grid_columnconfigure(5, weight=1)

        tk.Label(fields, text="监听地址", bg=COLOR_CARD, fg=COLOR_TEXT, font=font(9)).grid(
            row=0, column=0, sticky="w"
        )
        self.host_entry = make_entry(fields, self.host_var, 16)
        self.host_entry.grid(row=0, column=1, sticky="w", padx=(10, 16), ipady=5)
        tk.Label(fields, text="端口", bg=COLOR_CARD, fg=COLOR_TEXT, font=font(9)).grid(
            row=0, column=2, sticky="w"
        )
        self.port_entry = make_entry(fields, self.port_var, 6)
        self.port_entry.grid(row=0, column=3, sticky="w", padx=(10, 16), ipady=5)
        default_hint = (
            f"默认 {DEFAULT_LOCAL_HOST} · {DEFAULT_PORT}（仅本机访问）"
            if self.key == "local"
            else f"默认 {DEFAULT_LAN_HOST} · {DEFAULT_PORT}（局域网设备需登录）"
        )
        tk.Label(
            fields,
            text=default_hint,
            bg=COLOR_CARD,
            fg=COLOR_MUTED,
            font=font(8),
        ).grid(row=0, column=5, sticky="e")

        actions = tk.Frame(inner, bg=COLOR_CARD)
        actions.pack(fill="x", pady=(12, 0))
        for index in range(4):
            actions.grid_columnconfigure(index, weight=1, uniform="actions")

        self.btn_start = make_button(actions, "开启", self.start_clicked, kind="primary", bold=True)
        self.btn_start.grid(row=0, column=0, sticky="ew", padx=(0, 4))
        self.btn_stop = make_button(actions, "关闭", self.stop_clicked, kind="secondary")
        self.btn_stop.grid(row=0, column=1, sticky="ew", padx=4)
        self.btn_restart = make_button(actions, "重启", self.restart_clicked, kind="secondary")
        self.btn_restart.grid(row=0, column=2, sticky="ew", padx=4)
        self.btn_browser = make_button(actions, "跳转到浏览器", self.browser_clicked, kind="dark")
        self.btn_browser.grid(row=0, column=3, sticky="ew", padx=(4, 0))

        self.refresh_ui()

    def refresh_ui(self) -> None:
        mode = self.mode
        running = mode == "running"
        stopped = mode == "stopped"
        mid = mode in ("starting", "stopping", "restarting")

        if self.status_label is not None:
            if running:
                text = f"运行中 · {self.manager.display_address()}"
                bg, fg = COLOR_GREEN_BG, COLOR_GREEN
            elif mode in ("starting", "restarting"):
                text = self.MODE_TEXT[mode]
                bg, fg = COLOR_AMBER_BG, COLOR_AMBER
            elif mode == "stopping":
                text = self.MODE_TEXT[mode]
                bg, fg = COLOR_AMBER_BG, COLOR_AMBER
            else:
                text = "已停止"
                bg, fg = COLOR_GRAY_BG, COLOR_GRAY
            self.status_label.configure(text=text, bg=bg, fg=fg)

        if self.btn_start is not None:
            set_button_enabled(self.btn_start, stopped)
        if self.btn_stop is not None:
            set_button_enabled(self.btn_stop, running)
        if self.btn_restart is not None:
            set_button_enabled(self.btn_restart, running or stopped)
        if self.btn_browser is not None:
            set_button_enabled(self.btn_browser, running)

        if self.host_entry is not None:
            set_entry_enabled(self.host_entry, stopped)
        if self.port_entry is not None:
            set_entry_enabled(self.port_entry, stopped)

        self.app.on_panel_changed()

    def _read_settings(self) -> tuple[str, int]:
        host = self.host_var.get().strip()
        if not host:
            raise ValueError("监听地址不能为空（本地服务器可用 127.0.0.1，局域网服务器可用 0.0.0.0）。")
        if not _host_ok(host):
            raise ValueError("监听地址需为 IPv4 地址（如 127.0.0.1、0.0.0.0、192.168.1.20）或 localhost。")
        raw_port = self.port_var.get().strip()
        try:
            port = int(raw_port)
        except ValueError as error:
            raise ValueError("端口必须是 1–65535 的整数。") from error
        if not 1 <= port <= 65535:
            raise ValueError("端口必须在 1–65535 之间。")
        return host, port

    def _apply_settings(self, host: str, port: int) -> None:
        self.manager.host = host
        self.manager.port = port
        self.app.save_panel_config(self.key, host, port)

    def start_clicked(self) -> None:
        if self.mode != "stopped":
            return
        try:
            host, port = self._read_settings()
        except ValueError as error:
            messagebox.showwarning("设置无效", str(error), parent=self.app.root)
            return
        self._apply_settings(host, port)
        self.mode = "starting"
        self.refresh_ui()
        self.app.set_message(f"正在开启{self.title}（{host}:{port}）…")
        threading.Thread(target=self._start_worker, daemon=True).start()

    def _start_worker(self) -> None:
        try:
            self.manager.start()
            self.manager.wait_ready(timeout=30)
            users = self.manager.fetch_users()
            self.app.post(lambda: self._on_started(users))
        except Exception as error:
            message = str(error)
            try:
                self.manager.stop()
            except Exception:
                pass
            self.app.post(lambda: self._on_start_failed(message))

    def _on_started(self, users_payload: dict) -> None:
        self.mode = "running"
        self.refresh_ui()
        self.app.populate_users(users_payload)
        self.app.set_message(f"{self.title}已开启 · {self.manager.url()}")

    def _on_start_failed(self, message: str) -> None:
        self.mode = "stopped"
        self.refresh_ui()
        short = message if len(message) <= 600 else message[:600] + "…"
        self.app.set_message(f"{self.title}开启失败：" + short.splitlines()[0])
        messagebox.showerror("开启失败", short, parent=self.app.root)

    def stop_clicked(self) -> None:
        if self.mode != "running":
            return
        self.mode = "stopping"
        self.refresh_ui()
        self.app.set_message(f"正在关闭{self.title}…")
        threading.Thread(target=self._stop_worker, daemon=True).start()

    def _stop_worker(self) -> None:
        error_message = None
        try:
            self.manager.stop()
        except Exception as error:
            error_message = str(error)
        self.app.post(lambda: self._on_stopped(error_message))

    def _on_stopped(self, error_message: str | None) -> None:
        self.mode = "stopped"
        self.refresh_ui()
        if error_message:
            self.app.set_message(f"关闭{self.title}时出现问题：{error_message}")
        else:
            self.app.set_message(f"{self.title}已关闭。")
        self.app.maybe_finish_exit()

    def restart_clicked(self) -> None:
        if self.mode == "stopped":
            self.start_clicked()
            return
        if self.mode != "running":
            return
        try:
            host, port = self._read_settings()
        except ValueError:
            host, port = self.manager.host, self.manager.port
        self._apply_settings(host, port)
        self.mode = "restarting"
        self.refresh_ui()
        self.app.set_message(f"正在重启{self.title}（{host}:{port}）…")
        threading.Thread(target=self._restart_worker, daemon=True).start()

    def _restart_worker(self) -> None:
        error_message = None
        try:
            self.manager.stop()
        except Exception as error:
            error_message = str(error)

        def cont() -> None:
            if error_message:
                self._on_stopped(error_message)
                return
            self.mode = "starting"
            self.refresh_ui()
            self.app.set_message(
                f"正在重启{self.title}（{self.manager.host}:{self.manager.port}）…"
            )
            threading.Thread(target=self._start_worker, daemon=True).start()

        self.app.post(cont)

    def browser_clicked(self) -> None:
        if self.mode != "running":
            messagebox.showinfo("提示", f"请先开启{self.title}。", parent=self.app.root)
            return
        self.app.open_browser(self)


class LauncherApp:
    def __init__(self, root: tk.Tk, config: dict, project_dir: Path, python_exe: str) -> None:
        self.root = root
        self.config = config
        self.project_dir = project_dir
        self.python_exe = python_exe
        self.exiting = False
        self.tray_icon = None
        self.display_to_id: dict[str, str] = {}
        self.id_to_display: dict[str, str] = {}
        self.cmd_queue: queue.Queue = queue.Queue()
        self.panels: dict[str, ServerPanel] = {}
        self.local_panel: ServerPanel | None = None
        self.lan_panel: ServerPanel | None = None
        self.user_combo: ttk.Combobox | None = None
        self.user_var = tk.StringVar()
        self.refresh_users_btn: tk.Button | None = None
        self.message_label: tk.Label | None = None

        root.title(APP_NAME)
        root.configure(bg=COLOR_BG)
        root.resizable(False, False)
        icon_path = resource_path("launcher_assets/launcher.ico")
        if icon_path.exists():
            try:
                root.iconbitmap(default=str(icon_path))
            except tk.TclError:
                pass
        self._setup_style()
        self._center_window(760, 640)
        self._build_ui()
        root.protocol("WM_DELETE_WINDOW", self.hide_window)
        self._setup_tray()
        self._pump_queue()
        self.on_panel_changed()
        self.set_message("就绪：点击「开启」启动本地或局域网服务器。")

    def _setup_style(self) -> None:
        style = ttk.Style(self.root)
        try:
            style.theme_use("clam")
        except tk.TclError:
            pass
        style.configure(
            "Launcher.TCombobox",
            fieldbackground=COLOR_CARD,
            background=COLOR_CARD,
            foreground=COLOR_TEXT,
            arrowcolor=COLOR_MUTED,
            bordercolor=COLOR_BORDER,
            lightcolor=COLOR_BORDER,
            darkcolor=COLOR_BORDER,
            padding=4,
        )
        style.map(
            "Launcher.TCombobox",
            fieldbackground=[("readonly", COLOR_CARD)],
            foreground=[("readonly", COLOR_TEXT)],
        )

    def _center_window(self, width: int, height: int) -> None:
        self.root.update_idletasks()
        screen_w = self.root.winfo_screenwidth()
        screen_h = self.root.winfo_screenheight()
        x = max(0, (screen_w - width) // 2)
        y = max(0, (screen_h - height) // 2)
        self.root.geometry(f"{width}x{height}+{x}+{y}")

    def _build_ui(self) -> None:
        root = self.root

        # 头部（与 web 管理页一致的 eyebrow + 图标块 + 标题 + 说明）
        header = tk.Frame(root, bg=COLOR_BG)
        header.pack(fill="x", padx=28, pady=(18, 4))
        tk.Label(
            header,
            text="ALONG AICHAT",
            bg=COLOR_BG,
            fg=COLOR_MUTED,
            font=font(8, "bold"),
        ).pack(anchor="w")
        title_row = tk.Frame(header, bg=COLOR_BG)
        title_row.pack(fill="x", pady=(4, 0))
        icon_box = tk.Frame(title_row, width=40, height=40, bg=COLOR_SOFT)
        icon_box.pack_propagate(False)
        icon_box.pack(side="left", padx=(0, 11))
        tk.Label(icon_box, text="A", bg=COLOR_SOFT, fg=COLOR_ACCENT, font=font(16, "bold")).pack(
            expand=True
        )
        title_box = tk.Frame(title_row, bg=COLOR_BG)
        title_box.pack(side="left", fill="x", expand=True)
        tk.Label(title_box, text=APP_NAME, bg=COLOR_BG, fg=COLOR_TEXT, font=font(17, "bold")).pack(
            anchor="w"
        )
        tk.Label(
            title_box,
            text="本地与局域网服务器管理 · 用户切换与浏览器会话",
            bg=COLOR_BG,
            fg=COLOR_MUTED,
            font=font(9),
        ).pack(anchor="w", pady=(2, 0))

        # 会话用户卡片（两个服务器共用）
        user_wrap = tk.Frame(root, bg=COLOR_BG)
        user_wrap.pack(fill="x", padx=28, pady=(8, 2))
        user_head = tk.Frame(user_wrap, bg=COLOR_BG)
        user_head.pack(fill="x", pady=(0, 6))
        tk.Label(user_head, text="会话用户", bg=COLOR_BG, fg=COLOR_TEXT, font=font(11, "bold")).pack(
            side="left"
        )
        tk.Label(
            user_head,
            text="跳转到浏览器前会先切换为该用户",
            bg=COLOR_BG,
            fg=COLOR_MUTED,
            font=font(8),
        ).pack(side="left", padx=(8, 0), pady=(2, 0))
        user_card = tk.Frame(
            user_wrap, bg=COLOR_CARD, highlightthickness=1, highlightbackground=COLOR_BORDER
        )
        user_card.pack(fill="x")
        user_inner = tk.Frame(user_card, bg=COLOR_CARD)
        user_inner.pack(fill="x", padx=16, pady=10)
        self.user_combo = ttk.Combobox(
            user_inner,
            textvariable=self.user_var,
            state="disabled",
            width=26,
            font=font(10),
            style="Launcher.TCombobox",
        )
        self.user_combo.pack(side="left")
        self.refresh_users_btn = make_button(
            user_inner, "刷新用户", self.refresh_users_clicked, kind="secondary", size=9
        )
        self.refresh_users_btn.pack(side="left", padx=(10, 0))
        tk.Label(
            user_inner,
            text="需先开启任意一个服务器才能读取用户列表",
            bg=COLOR_CARD,
            fg=COLOR_MUTED,
            font=font(8),
        ).pack(side="left", padx=(12, 0))

        # 两个服务器区块
        self.local_panel = ServerPanel(
            self,
            root,
            "local",
            "本地服务器",
            "仅本机访问（127.0.0.1），免登录直接进入，适合个人本地使用",
            "本地",
            str(self.config.get("localHost") or DEFAULT_LOCAL_HOST),
            _valid_port(self.config.get("localPort", DEFAULT_PORT)),
        )
        lan_host_value = str(self.config.get("lanHost") or DEFAULT_LAN_HOST)
        lan_subtitle = "监听局域网地址；局域网设备需用户名和密码登录，本机 127.0.0.1 仍免登录"
        ip_hint = local_ipv4_addresses()
        if ip_hint:
            lan_subtitle += f"（本机 IP：{' / '.join(ip_hint[:2])}）"
        self.lan_panel = ServerPanel(
            self,
            root,
            "lan",
            "局域网服务器",
            lan_subtitle,
            "LAN",
            lan_host_value,
            _valid_port(self.config.get("lanPort", DEFAULT_PORT)),
        )
        self.panels = {"local": self.local_panel, "lan": self.lan_panel}

        # 底部提示
        self.message_label = tk.Label(
            root,
            text="",
            bg=COLOR_BG,
            fg=COLOR_MUTED,
            font=font(9),
            wraplength=700,
            justify="left",
            anchor="w",
        )
        self.message_label.pack(fill="x", padx=28, pady=(10, 0))
        tk.Label(
            root,
            text="关闭本窗口后会在系统托盘继续运行；右键托盘图标可显示窗口或退出程序。",
            bg=COLOR_BG,
            fg=COLOR_MUTED,
            font=font(8),
        ).pack(anchor="w", padx=28, pady=(4, 0))

    # ---------- 线程安全的 UI 调度 ----------

    def post(self, callback) -> None:
        self.cmd_queue.put(callback)

    def _pump_queue(self) -> None:
        try:
            while True:
                callback = self.cmd_queue.get_nowait()
                try:
                    callback()
                except Exception as error:  # pragma: no cover - 防止界面回调异常中断循环
                    self.set_message(f"界面错误：{error}")
        except queue.Empty:
            pass
        if not self.exiting:
            self.root.after(80, self._pump_queue)

    def set_message(self, text: str) -> None:
        if self.message_label is not None:
            self.message_label.configure(text=text)

    # ---------- 配置与用户 ----------

    def save_panel_config(self, key: str, host: str, port: int) -> None:
        self.config[f"{key}Host"] = host
        self.config[f"{key}Port"] = port
        save_config(self.config)

    def on_panel_changed(self) -> None:
        running_panel = next(
            (panel for panel in self.panels.values() if panel.mode == "running"), None
        )
        if self.refresh_users_btn is not None:
            set_button_enabled(self.refresh_users_btn, running_panel is not None)
        if self.user_combo is not None:
            if running_panel is not None and self.display_to_id:
                self.user_combo.configure(state="readonly")
            else:
                self.user_combo.configure(state="disabled")
        if self.tray_icon is not None:
            statuses = []
            if self.local_panel and self.local_panel.mode == "running":
                statuses.append("本地运行中")
            if self.lan_panel and self.lan_panel.mode == "running":
                statuses.append("局域网运行中")
            title = f"{APP_NAME} · {' / '.join(statuses) if statuses else '已停止'}"
            try:
                self.tray_icon.title = title
            except Exception:
                pass

    def show_users_failure(self, message: str) -> None:
        self.set_message(f"读取用户失败：{message}")

    def refresh_users_clicked(self) -> None:
        panel = next(
            (item for item in self.panels.values() if item.mode == "running"), None
        )
        if panel is None:
            messagebox.showinfo("提示", "请先开启本地服务器或局域网服务器。", parent=self.root)
            return
        self.set_message("正在刷新用户列表…")
        threading.Thread(target=self._refresh_users_worker, args=(panel,), daemon=True).start()

    def _refresh_users_worker(self, panel: ServerPanel) -> None:
        try:
            users = panel.manager.fetch_users()
            self.post(lambda: self._on_users_refreshed(users))
        except Exception as error:
            message = str(error)
            self.post(lambda: self.show_users_failure(message))

    def _on_users_refreshed(self, users_payload: dict) -> None:
        self.populate_users(users_payload)
        self.on_panel_changed()
        self.set_message("用户列表已刷新。")

    def populate_users(self, users_payload: dict) -> None:
        users = users_payload.get("users") if isinstance(users_payload, dict) else None
        active_id = users_payload.get("activeUserId") if isinstance(users_payload, dict) else None
        mapping: dict[str, str] = {}
        reverse: dict[str, str] = {}
        values: list[str] = []
        if isinstance(users, list):
            used: dict[str, int] = {}
            for item in users:
                if not isinstance(item, dict) or not isinstance(item.get("id"), str):
                    continue
                base_name = str(item.get("name") or "未命名用户").strip() or "未命名用户"
                used[base_name] = used.get(base_name, 0) + 1
                label = base_name if used[base_name] == 1 else f"{base_name} ({used[base_name]})"
                mapping[label] = item["id"]
                reverse[item["id"]] = label
                values.append(label)
        self.display_to_id = mapping
        self.id_to_display = reverse
        if self.user_combo is not None:
            self.user_combo.configure(values=values)
        target_id = str(self.config.get("selectedUserId") or active_id or "")
        if target_id not in reverse and isinstance(active_id, str):
            target_id = active_id
        label = reverse.get(target_id) or (values[0] if values else "")
        self.user_var.set(label)
        if label and mapping.get(label):
            self.config["selectedUserId"] = mapping[label]
            save_config(self.config)

    def open_browser(self, panel: ServerPanel) -> None:
        label = self.user_var.get()
        user_id = self.display_to_id.get(label)
        if user_id:
            self.config["selectedUserId"] = user_id
            save_config(self.config)
        url = panel.manager.url()
        self.set_message(f"正在切换用户并打开浏览器（{url}）…")
        threading.Thread(
            target=self._browser_worker, args=(panel, user_id, url), daemon=True
        ).start()

    def _browser_worker(self, panel: ServerPanel, user_id: str | None, url: str) -> None:
        try:
            if user_id:
                panel.manager.activate_user(user_id)
            self.post(lambda: self._on_browser_ready(url))
        except Exception as error:
            message = str(error)
            self.post(lambda: self._on_browser_failed(message))

    def _on_browser_ready(self, url: str) -> None:
        try:
            webbrowser.open(url)
        except Exception as error:
            self.set_message(f"打开浏览器失败：{error}")
            return
        self.set_message(f"已在浏览器打开 {url}")

    def _on_browser_failed(self, message: str) -> None:
        self.set_message(f"切换用户失败：{message}")

    # ---------- 窗口与托盘 ----------

    def hide_window(self) -> None:
        self.root.withdraw()
        if self.tray_icon is not None:
            try:
                self.tray_icon.notify("已最小化到系统托盘，右键托盘图标可退出。", APP_NAME)
            except Exception:
                pass

    def show_window(self) -> None:
        self.root.deiconify()
        self.root.lift()
        try:
            self.root.attributes("-topmost", True)
            self.root.after(120, lambda: self.root.attributes("-topmost", False))
        except tk.TclError:
            pass
        self.root.focus_force()

    def _setup_tray(self) -> None:
        if pystray is None:
            return
        image = load_tray_image()
        if image is None:
            return

        def tray_show(icon, item):
            self.post(self.show_window)

        def tray_local_start(icon, item):
            self.post(lambda: self.local_panel and self.local_panel.start_clicked())

        def tray_local_stop(icon, item):
            self.post(lambda: self.local_panel and self.local_panel.stop_clicked())

        def tray_local_restart(icon, item):
            self.post(lambda: self.local_panel and self.local_panel.restart_clicked())

        def tray_lan_start(icon, item):
            self.post(lambda: self.lan_panel and self.lan_panel.start_clicked())

        def tray_lan_stop(icon, item):
            self.post(lambda: self.lan_panel and self.lan_panel.stop_clicked())

        def tray_lan_restart(icon, item):
            self.post(lambda: self.lan_panel and self.lan_panel.restart_clicked())

        def tray_browser(icon, item):
            self.post(self.tray_browser_clicked)

        def tray_exit(icon, item):
            self.post(self.exit_app)

        menu = pystray.Menu(
            pystray.MenuItem("显示窗口", tray_show, default=True),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("开启本地服务器", tray_local_start),
            pystray.MenuItem("关闭本地服务器", tray_local_stop),
            pystray.MenuItem("重启本地服务器", tray_local_restart),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("开启局域网服务器", tray_lan_start),
            pystray.MenuItem("关闭局域网服务器", tray_lan_stop),
            pystray.MenuItem("重启局域网服务器", tray_lan_restart),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("跳转到浏览器", tray_browser),
            pystray.MenuItem("退出程序", tray_exit),
        )
        self.tray_icon = pystray.Icon("bosimaoyou-backend-manager", image, APP_NAME, menu)
        threading.Thread(target=self.tray_icon.run, daemon=True).start()

    def tray_browser_clicked(self) -> None:
        panel = next((item for item in self.panels.values() if item.mode == "running"), None)
        if panel is None:
            messagebox.showinfo("提示", "请先开启本地服务器或局域网服务器。", parent=self.root)
            return
        self.open_browser(panel)

    def maybe_finish_exit(self) -> None:
        if self.exiting and all(panel.mode == "stopped" for panel in self.panels.values()):
            self._finish_exit()

    def exit_app(self) -> None:
        busy = any(
            panel.mode in ("starting", "stopping", "restarting")
            for panel in self.panels.values()
        )
        if busy:
            messagebox.showinfo("提示", "服务器状态正在切换，请稍候再退出。", parent=self.root)
            return
        running = [panel for panel in self.panels.values() if panel.mode == "running"]
        if running:
            names = "、".join(panel.title for panel in running)
            if not messagebox.askyesno(
                "退出程序",
                f"{names}仍在运行，退出将同时关闭服务器。确定退出吗？",
                parent=self.root,
            ):
                return
            self.exiting = True
            self.set_message("正在关闭服务器并退出…")
            for panel in running:
                panel.mode = "stopping"
                panel.refresh_ui()
            threading.Thread(
                target=self._exit_stop_worker, args=(running,), daemon=True
            ).start()
            return
        self._finish_exit()

    def _exit_stop_worker(self, panels: list[ServerPanel]) -> None:
        for panel in panels:
            try:
                panel.manager.stop()
            except Exception:
                pass
            self.post(lambda item=panel: item._on_stopped(None))

    def _finish_exit(self) -> None:
        self.exiting = True
        if self.tray_icon is not None:
            try:
                self.tray_icon.stop()
            except Exception:
                pass
        try:
            self.root.destroy()
        except tk.TclError:
            pass


def acquire_single_instance():
    if not IS_WINDOWS:
        return True
    try:
        import ctypes

        kernel32 = ctypes.windll.kernel32
        handle = kernel32.CreateMutexW(None, False, "Global\\bosimaoyou-backend-manager")
        if handle and kernel32.GetLastError() == 183:
            kernel32.CloseHandle(handle)
            return None
        return handle
    except Exception:
        return True


def run_selftest(port: int) -> int:
    config = load_config()
    result = {"ok": False, "port": port, "error": None}
    project_dir: Path | None = None
    try:
        server_exe = find_server_executable()
        if server_exe is not None:
            project_dir = server_exe.parent
            result["projectDir"] = str(project_dir)
            result["server"] = str(server_exe)
            python_exe = ""
        else:
            project_dir = resolve_project_dir(config, root=None, allow_prompt=False)
            result["projectDir"] = str(project_dir)
            python_exe = find_python(project_dir, config)
            result["python"] = python_exe
        manager = BackendManager(
            project_dir, "127.0.0.1", port, python_exe, server_exe, log_name="selftest"
        )
        manager.start()
        try:
            manager.wait_ready(timeout=30)
            health_ok = manager.health()
            users = manager.fetch_users()
            names = [str(u.get("name")) for u in users.get("users", []) if isinstance(u, dict)]
            result["health"] = health_ok
            result["users"] = names
            active_id = users.get("activeUserId")
            if isinstance(active_id, str) and active_id:
                manager.activate_user(active_id)
                result["activate"] = True
            result["ok"] = bool(health_ok)
        finally:
            manager.stop()
        manager_stopped = not manager.health(timeout=0.5)
        result["stopped"] = manager_stopped
        if not manager_stopped:
            result["ok"] = False
            result["error"] = "服务器未能关闭"
    except Exception as error:
        result["error"] = str(error)
    log_dir = (project_dir or Path(__file__).resolve().parent) / "logs"
    try:
        log_dir.mkdir(parents=True, exist_ok=True)
        out_path = log_dir / "launcher-selftest.json"
        out_path.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    except OSError:
        pass
    try:
        print(json.dumps(result, ensure_ascii=False))
    except Exception:
        pass
    return 0 if result["ok"] else 1


def main() -> int:
    args = sys.argv[1:]
    if "--selftest" in args:
        port = DEFAULT_PORT
        if "--port" in args:
            idx = args.index("--port")
            if idx + 1 < len(args):
                try:
                    port = int(args[idx + 1])
                except ValueError:
                    pass
        return run_selftest(port)

    mutex_handle = acquire_single_instance()
    if mutex_handle is None:
        root = tk.Tk()
        root.withdraw()
        messagebox.showinfo(APP_NAME, "后端管理器已经在运行，请在系统托盘中查看。", parent=root)
        root.destroy()
        return 0

    config = load_config()
    root = tk.Tk()
    root.withdraw()
    try:
        server_exe = find_server_executable()
        if server_exe is not None:
            project_dir = server_exe.parent
            python_exe = ""
        else:
            project_dir = resolve_project_dir(config, root=root, allow_prompt=True)
            python_exe = find_python(project_dir, config)
    except Exception as error:
        messagebox.showerror(APP_NAME, str(error), parent=root)
        root.destroy()
        return 1
    if not config.get("_panelConfigured"):
        legacy = read_legacy_lan_config(project_dir)
        if legacy:
            # 旧版在网页里启用过局域网访问：保留端口为默认，局域网服务器监听全部网卡
            config["localPort"] = legacy["port"]
            config["lanPort"] = legacy["port"]
            config["lanHost"] = DEFAULT_LAN_HOST
            config["_panelConfigured"] = True
    config["projectDir"] = str(project_dir)
    config["pythonPath"] = python_exe
    save_config(config)

    app = LauncherApp(root, config, project_dir, python_exe)
    root.deiconify()
    root.mainloop()
    return 0


if __name__ == "__main__":
    sys.exit(main())
