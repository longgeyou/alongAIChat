"""bosimaoyou 后端管理器（Windows 桌面托盘程序）。

功能：
- 启动 / 关闭本地 FastAPI 后端（python main.py --no-browser -p 端口）
- 设置服务器端口（默认 8000，保存在用户配置中）
- 选择用户并跳转到浏览器会话页（调用切换用户接口后打开页面）
- 关闭窗口最小化到系统托盘，托盘右键可显示窗口、启停服务、跳转浏览器或退出
"""
from __future__ import annotations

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
COLOR_RED = "#D64545"
COLOR_AMBER = "#D98A1C"
COLOR_GRAY = "#9A9288"


def resource_path(relative: str) -> Path:
    base = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
    return base / relative


def load_config() -> dict:
    config = {"port": DEFAULT_PORT, "projectDir": "", "pythonPath": "", "selectedUserId": ""}
    try:
        if CONFIG_PATH.exists():
            data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                config.update(data)
    except (OSError, ValueError):
        pass
    try:
        port = int(config.get("port", DEFAULT_PORT))
        config["port"] = port if 1 <= port <= 65535 else DEFAULT_PORT
    except (TypeError, ValueError):
        config["port"] = DEFAULT_PORT
    return config


def save_config(config: dict) -> None:
    try:
        CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
        CONFIG_PATH.write_text(json.dumps(config, ensure_ascii=False, indent=2), encoding="utf-8")
    except OSError:
        pass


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


def lan_effective_port(project_dir: Path) -> int | None:
    """启用局域网访问时，后端实际监听端口以数据库中的局域网端口为准。"""
    import sqlite3

    db_path = project_dir / "data" / "local_ai.db"
    if not db_path.is_file():
        return None
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
        try:
            rows = conn.execute(
                "SELECT key, value FROM settings WHERE key IN ('lan_enabled', 'lan_port')"
            ).fetchall()
        finally:
            conn.close()
    except sqlite3.Error:
        return None
    values = {row[0]: row[1] for row in rows}
    if values.get("lan_enabled") != "1":
        return None
    try:
        port = int(values.get("lan_port") or 8000)
    except (TypeError, ValueError):
        return None
    return port if 1 <= port <= 65535 else None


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


class BackendManager:
    """不依赖界面的后端进程与 HTTP 操作封装，GUI 与 selftest 共用。"""

    def __init__(
        self, project_dir: Path, port: int, python_exe: str, server_exe: Path | None = None
    ) -> None:
        self.project_dir = project_dir
        self.python_exe = python_exe
        self.server_exe = server_exe if server_exe is not None else find_server_executable(project_dir)
        data_base = self.server_exe.parent if self.server_exe is not None else project_dir
        self.port = lan_effective_port(data_base) or port
        self.proc: subprocess.Popen | None = None
        self.log_file = None
        self.log_path = data_base / "logs" / "launcher-server.log"

    def url(self, path: str = "") -> str:
        return f"http://127.0.0.1:{self.port}{path}"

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
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            sock.bind(("127.0.0.1", self.port))
        except OSError as error:
            raise RuntimeError(
                f"端口 {self.port} 已被占用，请先关闭占用的程序（例如已打开的服务器窗口）或更换端口。"
            ) from error
        finally:
            sock.close()

    def start(self) -> None:
        if self.is_running():
            return
        self._check_port_free()
        self.log_path.parent.mkdir(parents=True, exist_ok=True)
        self.log_file = open(self.log_path, "a", encoding="utf-8")
        self.log_file.write(f"\n===== 启动服务 {time.strftime('%Y-%m-%d %H:%M:%S')} · 端口 {self.port} =====\n")
        self.log_file.flush()
        env = os.environ.copy()
        env["PYTHONUNBUFFERED"] = "1"
        env["CHAT_DEMO_PORT"] = str(self.port)
        if self.server_exe is not None:
            command = [str(self.server_exe), "--no-browser", "-p", str(self.port)]
            work_dir = str(self.server_exe.parent)
        else:
            command = [self.python_exe, "-u", "main.py", "--no-browser", "-p", str(self.port)]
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
            raise RuntimeError(f"启动 Python 失败：{error}") from error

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
            # 兜底：只结束本管理器启动的进程树（例如子进程比父进程晚退出）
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


class LauncherApp:
    def __init__(self, root: tk.Tk, config: dict, project_dir: Path, python_exe: str) -> None:
        self.root = root
        self.config = config
        self.project_dir = project_dir
        self.manager = BackendManager(project_dir, int(config.get("port", DEFAULT_PORT)), python_exe)
        self.mode = "stopped"  # stopped | starting | running | stopping
        self.exiting = False
        self.tray_icon = None
        self.display_to_id: dict[str, str] = {}
        self.id_to_display: dict[str, str] = {}
        self.cmd_queue: queue.Queue = queue.Queue()

        root.title(APP_NAME)
        root.configure(bg=COLOR_BG)
        root.resizable(False, False)
        icon_path = resource_path("launcher_assets/launcher.ico")
        if icon_path.exists():
            try:
                root.iconbitmap(default=str(icon_path))
            except tk.TclError:
                pass
        self._center_window(580, 458)
        self._build_ui()
        root.protocol("WM_DELETE_WINDOW", self.hide_window)
        self._refresh_ui()
        self._setup_tray()
        self._pump_queue()
        self._set_message("就绪：点击「启动本地服务器」开始。")

    def _center_window(self, width: int, height: int) -> None:
        self.root.update_idletasks()
        screen_w = self.root.winfo_screenwidth()
        screen_h = self.root.winfo_screenheight()
        x = max(0, (screen_w - width) // 2)
        y = max(0, (screen_h - height) // 2)
        self.root.geometry(f"{width}x{height}+{x}+{y}")

    def _build_ui(self) -> None:
        root = self.root
        font_base = ("Microsoft YaHei UI", 10)
        font_small = ("Microsoft YaHei UI", 9)
        font_title = ("Microsoft YaHei UI", 16, "bold")

        header = tk.Frame(root, bg=COLOR_BG)
        header.pack(fill="x", padx=24, pady=(20, 6))
        tk.Label(header, text=APP_NAME, bg=COLOR_BG, fg=COLOR_TEXT, font=font_title).pack(anchor="w")
        tk.Label(
            header,
            text="本地后端服务管理 · 用户切换与浏览器会话",
            bg=COLOR_BG,
            fg=COLOR_MUTED,
            font=font_small,
        ).pack(anchor="w", pady=(4, 0))

        # 状态卡片
        card = tk.Frame(root, bg=COLOR_CARD, highlightbackground=COLOR_BORDER, highlightthickness=1)
        card.pack(fill="x", padx=24, pady=(12, 8))
        inner = tk.Frame(card, bg=COLOR_CARD)
        inner.pack(fill="x", padx=16, pady=13)
        self.dot_canvas = tk.Canvas(inner, width=14, height=14, bg=COLOR_CARD, highlightthickness=0, bd=0)
        self.dot_canvas.pack(side="left", pady=(2, 0))
        self.dot_id = self.dot_canvas.create_oval(2, 2, 12, 12, fill=COLOR_GRAY, outline="")
        status_text_box = tk.Frame(inner, bg=COLOR_CARD)
        status_text_box.pack(side="left", padx=(10, 0), fill="x", expand=True)
        self.status_label = tk.Label(status_text_box, text="已停止", bg=COLOR_CARD, fg=COLOR_TEXT, font=("Microsoft YaHei UI", 11, "bold"))
        self.status_label.pack(anchor="w")
        self.status_detail = tk.Label(status_text_box, text="", bg=COLOR_CARD, fg=COLOR_MUTED, font=font_small)
        self.status_detail.pack(anchor="w", pady=(2, 0))

        # 表单
        form = tk.Frame(root, bg=COLOR_BG)
        form.pack(fill="x", padx=24, pady=(6, 2))
        form.grid_columnconfigure(2, weight=1)

        tk.Label(form, text="服务器端口", bg=COLOR_BG, fg=COLOR_TEXT, font=font_base).grid(row=0, column=0, sticky="w", pady=8)
        self.port_var = tk.StringVar(value=str(self.config.get("port", DEFAULT_PORT)))
        port_box = tk.Frame(form, bg=COLOR_BG)
        port_box.grid(row=0, column=1, columnspan=2, sticky="w", padx=(18, 0), pady=8)
        self.port_entry = tk.Entry(
            port_box,
            textvariable=self.port_var,
            width=8,
            font=font_base,
            bg=COLOR_CARD,
            fg=COLOR_TEXT,
            insertbackground=COLOR_TEXT,
            relief="solid",
            bd=1,
            highlightthickness=1,
            highlightbackground=COLOR_BORDER,
            highlightcolor=COLOR_ACCENT,
            justify="center",
        )
        self.port_entry.pack(side="left", ipady=4)
        tk.Label(port_box, text="默认 8000（1–65535）", bg=COLOR_BG, fg=COLOR_MUTED, font=font_small).pack(side="left", padx=(10, 0))

        tk.Label(form, text="会话用户", bg=COLOR_BG, fg=COLOR_TEXT, font=font_base).grid(row=1, column=0, sticky="w", pady=8)
        user_box = tk.Frame(form, bg=COLOR_BG)
        user_box.grid(row=1, column=1, columnspan=2, sticky="w", padx=(18, 0), pady=8)
        style = ttk.Style(root)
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
        style.map("Launcher.TCombobox", fieldbackground=[("readonly", COLOR_CARD)], foreground=[("readonly", COLOR_TEXT)])
        self.user_var = tk.StringVar()
        self.user_combo = ttk.Combobox(
            user_box,
            textvariable=self.user_var,
            state="disabled",
            width=24,
            font=font_base,
            style="Launcher.TCombobox",
        )
        self.user_combo.pack(side="left")
        self.refresh_users_btn = tk.Button(
            user_box,
            text="刷新",
            command=self.refresh_users_clicked,
            font=font_small,
            bg=COLOR_BG,
            fg=COLOR_MUTED,
            activebackground=COLOR_CARD,
            activeforeground=COLOR_TEXT,
            relief="flat",
            bd=0,
            cursor="hand2",
            padx=8,
        )
        self.refresh_users_btn.pack(side="left", padx=(8, 0))

        tk.Label(
            root,
            text="选择用户后点击「跳转到浏览器」，会先切换为该用户，再打开会话页面。",
            bg=COLOR_BG,
            fg=COLOR_MUTED,
            font=font_small,
        ).pack(anchor="w", padx=24, pady=(0, 8))

        # 操作按钮
        actions = tk.Frame(root, bg=COLOR_BG)
        actions.pack(fill="x", padx=24, pady=(10, 6))
        self.btn_start = tk.Button(
            actions,
            text="启动本地服务器",
            command=self.start_clicked,
            font=("Microsoft YaHei UI", 10, "bold"),
            bg=COLOR_ACCENT,
            fg="#FFFFFF",
            activebackground=COLOR_ACCENT_HOVER,
            activeforeground="#FFFFFF",
            relief="flat",
            bd=0,
            height=2,
            cursor="hand2",
        )
        self.btn_start.pack(side="left", fill="x", expand=True)
        self.btn_stop = tk.Button(
            actions,
            text="关闭服务器",
            command=self.stop_clicked,
            font=font_base,
            bg=COLOR_CARD,
            fg=COLOR_TEXT,
            activebackground="#EFE8DC",
            activeforeground=COLOR_TEXT,
            relief="solid",
            bd=1,
            highlightthickness=1,
            highlightbackground=COLOR_BORDER,
            height=2,
            cursor="hand2",
        )
        self.btn_stop.pack(side="left", fill="x", expand=True, padx=(10, 0))
        self.btn_restart = tk.Button(
            actions,
            text="重启服务器",
            command=self.restart_clicked,
            font=font_base,
            bg=COLOR_CARD,
            fg=COLOR_TEXT,
            activebackground="#EFE8DC",
            activeforeground=COLOR_TEXT,
            relief="solid",
            bd=1,
            highlightthickness=1,
            highlightbackground=COLOR_BORDER,
            height=2,
            cursor="hand2",
        )
        self.btn_restart.pack(side="left", fill="x", expand=True, padx=(10, 0))
        self.btn_browser = tk.Button(
            actions,
            text="跳转到浏览器",
            command=self.browser_clicked,
            font=font_base,
            bg=COLOR_DARK,
            fg="#FFFFFF",
            activebackground=COLOR_DARK_HOVER,
            activeforeground="#FFFFFF",
            relief="flat",
            bd=0,
            height=2,
            cursor="hand2",
        )
        self.btn_browser.pack(side="left", fill="x", expand=True, padx=(10, 0))

        # 底部提示与最近消息
        self.message_label = tk.Label(
            root,
            text="",
            bg=COLOR_BG,
            fg=COLOR_MUTED,
            font=font_small,
            wraplength=530,
            justify="left",
            anchor="w",
        )
        self.message_label.pack(fill="x", padx=24, pady=(10, 0))
        tk.Label(
            root,
            text="关闭本窗口后会在系统托盘继续运行；右键托盘图标可显示窗口或退出程序。",
            bg=COLOR_BG,
            fg=COLOR_MUTED,
            font=font_small,
        ).pack(anchor="w", padx=24, pady=(8, 0))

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
                    self._set_message(f"界面错误：{error}")
        except queue.Empty:
            pass
        if not self.exiting:
            self.root.after(80, self._pump_queue)

    def _set_message(self, text: str) -> None:
        self.message_label.configure(text=text)

    # ---------- 界面状态 ----------

    def _refresh_ui(self) -> None:
        mode = self.mode
        running = mode == "running"
        stopped = mode == "stopped"

        self.dot_canvas.itemconfigure(
            self.dot_id,
            fill={
                "stopped": COLOR_GRAY,
                "starting": COLOR_AMBER,
                "running": COLOR_GREEN,
                "stopping": COLOR_AMBER,
                "restarting": COLOR_AMBER,
            }[mode],
        )
        self.status_label.configure(
            text={
                "stopped": "已停止",
                "starting": "正在启动…",
                "running": "运行中",
                "stopping": "正在关闭…",
                "restarting": "正在重启…",
            }[mode]
        )
        self.status_detail.configure(
            text=f"http://127.0.0.1:{self.manager.port}" if running else "服务未运行"
        )

        self._set_button_enabled(self.btn_start, stopped, COLOR_ACCENT, "#FFFFFF", COLOR_ACCENT_HOVER)
        self._set_button_enabled(self.btn_stop, running, COLOR_CARD, COLOR_TEXT, "#EFE8DC")
        self._set_button_enabled(self.btn_restart, running or stopped, COLOR_CARD, COLOR_TEXT, "#EFE8DC")
        self._set_button_enabled(self.btn_browser, running, COLOR_DARK, "#FFFFFF", COLOR_DARK_HOVER)

        self.port_entry.configure(
            state="disabled" if not stopped else "normal",
            disabledbackground=COLOR_DISABLED_BG,
            disabledforeground=COLOR_DISABLED_FG,
        )
        if not stopped:
            self.user_combo.configure(state="disabled")
            self.refresh_users_btn.configure(state="disabled")
        else:
            self.user_combo.configure(state="disabled")
            self.refresh_users_btn.configure(state="disabled")
        if running:
            if self.display_to_id:
                self.user_combo.configure(state="readonly")
            self.refresh_users_btn.configure(state="normal")

        if self.tray_icon is not None:
            try:
                self.tray_icon.title = f"{APP_NAME} · {'运行中' if running else '已停止'}"
            except Exception:
                pass

    @staticmethod
    def _set_button_enabled(button: tk.Button, enabled: bool, bg: str, fg: str, active_bg: str) -> None:
        if enabled:
            button.configure(state="normal", bg=bg, fg=fg, activebackground=active_bg, cursor="hand2")
        else:
            button.configure(state="disabled", bg=COLOR_DISABLED_BG, fg=COLOR_DISABLED_FG, cursor="arrow")

    # ---------- 操作逻辑 ----------

    def _parse_port(self) -> int:
        raw = self.port_var.get().strip()
        try:
            port = int(raw)
        except ValueError as error:
            raise ValueError("端口必须是 1–65535 的整数。") from error
        if not 1 <= port <= 65535:
            raise ValueError("端口必须在 1–65535 之间。")
        return port

    def start_clicked(self) -> None:
        if self.mode != "stopped":
            return
        try:
            port = self._parse_port()
        except ValueError as error:
            messagebox.showwarning("端口无效", str(error), parent=self.root)
            return
        self.config["port"] = port
        save_config(self.config)
        effective = lan_effective_port(self.manager.project_dir) or port
        self.manager.port = effective
        self.mode = "starting"
        self._refresh_ui()
        self._set_message(f"正在启动本地服务器（端口 {effective}）…")
        threading.Thread(target=self._start_worker, daemon=True).start()

    def _start_worker(self) -> None:
        port = self.manager.port
        try:
            self.manager.start()
            self.manager.wait_ready(timeout=30)
            users = self.manager.fetch_users()
            self.post(lambda: self._on_started(port, users))
        except Exception as error:
            message = str(error)
            try:
                self.manager.stop()
            except Exception:
                pass
            self.post(lambda: self._on_start_failed(message))

    def _on_started(self, port: int, users_payload: dict) -> None:
        self.mode = "running"
        self._populate_users(users_payload)
        self._refresh_ui()
        self._set_message(f"服务已启动 · {self.manager.url()}")

    def _on_start_failed(self, message: str) -> None:
        self.mode = "stopped"
        self._refresh_ui()
        short = message if len(message) <= 600 else message[:600] + "…"
        self._set_message("启动失败：" + short.splitlines()[0])
        messagebox.showerror("启动失败", short, parent=self.root)

    def restart_clicked(self) -> None:
        if self.mode == "stopped":
            self.start_clicked()
            return
        if self.mode != "running":
            return
        self.mode = "restarting"
        self._refresh_ui()
        self._set_message("正在重启本地服务器…")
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
            try:
                port = self._parse_port()
            except ValueError:
                port = int(self.config.get("port", DEFAULT_PORT) or DEFAULT_PORT)
            effective = lan_effective_port(self.manager.project_dir) or port
            self.manager.port = effective
            self.mode = "starting"
            self._refresh_ui()
            self._set_message(f"正在重启本地服务器（端口 {effective}）…")
            threading.Thread(target=self._start_worker, daemon=True).start()

        self.post(cont)

    def stop_clicked(self) -> None:
        if self.mode != "running":
            return
        self.mode = "stopping"
        self._refresh_ui()
        self._set_message("正在关闭本地服务器…")
        threading.Thread(target=self._stop_worker, daemon=True).start()

    def _stop_worker(self) -> None:
        error_message = None
        try:
            self.manager.stop()
        except Exception as error:
            error_message = str(error)
        self.post(lambda: self._on_stopped(error_message))

    def _on_stopped(self, error_message: str | None) -> None:
        self.mode = "stopped"
        self._refresh_ui()
        if error_message:
            self._set_message(f"关闭时出现问题：{error_message}")
        else:
            self._set_message("服务器已关闭。")
        if self.exiting:
            self._finish_exit()

    def refresh_users_clicked(self) -> None:
        if self.mode != "running":
            return
        self._set_message("正在刷新用户列表…")
        threading.Thread(target=self._refresh_users_worker, daemon=True).start()

    def _refresh_users_worker(self) -> None:
        try:
            users = self.manager.fetch_users()
            self.post(lambda: self._on_users_refreshed(users))
        except Exception as error:
            message = str(error)
            self.post(lambda: self._on_users_failed(message))

    def _on_users_refreshed(self, users_payload: dict) -> None:
        self._populate_users(users_payload)
        self._refresh_ui()
        self._set_message("用户列表已刷新。")

    def _on_users_failed(self, message: str) -> None:
        self._set_message(f"读取用户失败：{message}")

    def _populate_users(self, users_payload: dict) -> None:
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
        self.user_combo.configure(values=values)
        target_id = str(self.config.get("selectedUserId") or active_id or "")
        if target_id not in reverse and isinstance(active_id, str):
            target_id = active_id
        label = reverse.get(target_id) or (values[0] if values else "")
        self.user_var.set(label)
        if label and mapping.get(label):
            self.config["selectedUserId"] = mapping[label]
            save_config(self.config)

    def browser_clicked(self) -> None:
        if self.mode != "running":
            messagebox.showinfo("提示", "请先启动本地服务器。", parent=self.root)
            return
        label = self.user_var.get()
        user_id = self.display_to_id.get(label)
        if user_id:
            self.config["selectedUserId"] = user_id
            save_config(self.config)
        url = self.manager.url()
        self._set_message("正在切换用户并打开浏览器…")
        threading.Thread(target=self._browser_worker, args=(user_id, url), daemon=True).start()

    def _browser_worker(self, user_id: str | None, url: str) -> None:
        try:
            if user_id:
                self.manager.activate_user(user_id)
            self.post(lambda: self._on_browser_ready(url))
        except Exception as error:
            message = str(error)
            self.post(lambda: self._on_browser_failed(message))

    def _on_browser_ready(self, url: str) -> None:
        try:
            webbrowser.open(url)
        except Exception as error:
            self._set_message(f"打开浏览器失败：{error}")
            return
        self._set_message(f"已在浏览器打开 {url}")

    def _on_browser_failed(self, message: str) -> None:
        self._set_message(f"切换用户失败：{message}")
        messagebox.showerror("跳转失败", message, parent=self.root)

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

        def tray_start(icon, item):
            self.post(self.start_clicked)

        def tray_stop(icon, item):
            self.post(self.stop_clicked)

        def tray_restart(icon, item):
            self.post(self.restart_clicked)

        def tray_browser(icon, item):
            self.post(self.browser_clicked)

        def tray_exit(icon, item):
            self.post(self.exit_app)

        menu = pystray.Menu(
            pystray.MenuItem("显示窗口", tray_show, default=True),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("启动本地服务器", tray_start),
            pystray.MenuItem("关闭服务器", tray_stop),
            pystray.MenuItem("重启服务器", tray_restart),
            pystray.MenuItem("跳转到浏览器", tray_browser),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("退出程序", tray_exit),
        )
        self.tray_icon = pystray.Icon("bosimaoyou-backend-manager", image, APP_NAME, menu)
        threading.Thread(target=self.tray_icon.run, daemon=True).start()

    def exit_app(self) -> None:
        if self.mode in ("starting", "stopping"):
            messagebox.showinfo("提示", "服务器状态正在切换，请稍候再退出。", parent=self.root)
            return
        if self.mode == "running":
            if not messagebox.askyesno(
                "退出程序",
                "本地服务器仍在运行，退出将同时关闭服务器。确定退出吗？",
                parent=self.root,
            ):
                return
            self.exiting = True
            self.mode = "stopping"
            self._refresh_ui()
            self._set_message("正在关闭服务器并退出…")
            threading.Thread(target=self._stop_worker, daemon=True).start()
            return
        self._finish_exit()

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
        manager = BackendManager(project_dir, port, python_exe, server_exe)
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
    config["projectDir"] = str(project_dir)
    config["pythonPath"] = python_exe
    save_config(config)

    app = LauncherApp(root, config, project_dir, python_exe)
    root.deiconify()
    root.mainloop()
    return 0


if __name__ == "__main__":
    sys.exit(main())
