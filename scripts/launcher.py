"""alongAIChat 桌面启动器（Windows 托盘程序）。

界面参考简洁的本地 AI 启动器：
- 启动服务器 / 打开 Web 界面 / 停止服务器
- 显示运行状态、访问地址与日志目录
- 支持设置本地服务器端口（默认 8000）

局域网访问由 Web 端【用户管理 → 局域网访问】控制；
关闭本窗口后程序驻留系统托盘，右键托盘图标可显示窗口、启停服务器或退出。
"""
from __future__ import annotations

import json
import os
import queue
import shutil
import socket
import sqlite3
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import webbrowser
from pathlib import Path

import tkinter as tk
from tkinter import filedialog, messagebox

try:
    import pystray
    from PIL import Image, ImageDraw
except Exception:  # pragma: no cover - 缺少依赖时仍可启动窗口，只是没有托盘
    pystray = None
    Image = None
    ImageDraw = None

APP_NAME = "alongAIChat"
CONFIG_DIR = Path(os.environ.get("APPDATA") or (Path.home() / "AppData" / "Roaming")) / "bosimaoyou-launcher"
CONFIG_PATH = Path(os.environ.get("CHAT_LAUNCHER_CONFIG", str(CONFIG_DIR / "config.json")))
DEFAULT_PORT = 8000
IS_WINDOWS = os.name == "nt"
CREATE_NO_WINDOW = subprocess.CREATE_NO_WINDOW if IS_WINDOWS else 0

# 界面配色（参考简洁浅色启动器）
COLOR_BG = "#F5F6FA"
COLOR_TEXT = "#111827"
COLOR_MUTED = "#6B7280"
COLOR_SUBTLE = "#9CA3AF"
COLOR_BLUE = "#2563EB"
COLOR_BLUE_HOVER = "#1D4ED8"
COLOR_WHITE = "#FFFFFF"
COLOR_BORDER = "#E5E7EB"
COLOR_RED = "#DC2626"
COLOR_RED_BG = "#FDE2E2"
COLOR_RED_BG_HOVER = "#FBD5D5"
COLOR_GREEN = "#16A34A"
COLOR_AMBER = "#D97706"
COLOR_GRAY_BG = "#E5E7EB"
COLOR_DISABLED_FG = "#9CA3AF"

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


def load_config() -> dict:
    config = {"port": DEFAULT_PORT, "projectDir": "", "pythonPath": ""}
    try:
        if CONFIG_PATH.exists():
            data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                if "port" in data:
                    config["port"] = data.get("port")
                elif "localPort" in data:
                    # 兼容上一版管理器配置
                    config["port"] = data.get("localPort")
                config["projectDir"] = data.get("projectDir") or ""
                config["pythonPath"] = data.get("pythonPath") or ""
    except (OSError, ValueError):
        pass
    config["port"] = _valid_port(config.get("port", DEFAULT_PORT))
    return config


def save_config(config: dict) -> None:
    try:
        CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
        clean = {key: value for key, value in config.items() if not key.startswith("_")}
        CONFIG_PATH.write_text(json.dumps(clean, ensure_ascii=False, indent=2), encoding="utf-8")
    except OSError:
        pass


def read_lan_config(project_dir: Path) -> dict:
    """读取网页【用户管理 → 局域网访问】保存在数据库中的配置。"""
    db_path = project_dir / "data" / "local_ai.db"
    if not db_path.is_file():
        return {"enabled": False, "port": DEFAULT_PORT}
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
        try:
            rows = conn.execute(
                "SELECT key, value FROM settings WHERE key IN ('lan_enabled', 'lan_port')"
            ).fetchall()
        finally:
            conn.close()
    except sqlite3.Error:
        return {"enabled": False, "port": DEFAULT_PORT}
    values = {row[0]: row[1] for row in rows}
    return {
        "enabled": values.get("lan_enabled") == "1",
        "port": _valid_port(values.get("lan_port"), DEFAULT_PORT),
    }


def effective_port(project_dir: Path, local_port: int) -> int:
    """启用局域网访问时后端实际监听数据库里的局域网端口，否则使用本地端口。"""
    lan = read_lan_config(project_dir)
    return lan["port"] if lan["enabled"] else local_port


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
        selected = filedialog.askdirectory(
            parent=root,
            title="请选择项目目录（包含 main.py）",
            initialdir=str(Path.cwd()),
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
    """后端进程与健康检查封装，GUI 与 selftest 共用。"""

    def __init__(
        self,
        project_dir: Path,
        port: int,
        python_exe: str,
        server_exe: Path | None = None,
        log_name: str = "server",
    ) -> None:
        self.project_dir = project_dir
        self.python_exe = python_exe
        self.port = port
        self.active_port = effective_port(project_dir, port)
        self.server_exe = server_exe if server_exe is not None else find_server_executable(project_dir)
        data_base = self.server_exe.parent if self.server_exe is not None else project_dir
        self.proc: subprocess.Popen | None = None
        self.log_file = None
        self.log_name = log_name
        self.log_path = data_base / "logs" / f"launcher-{log_name}.log"

    def url(self, path: str = "") -> str:
        return f"http://127.0.0.1:{self.active_port}{path}"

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
            return "\n".join(text.strip().splitlines()[-lines:])
        except OSError:
            return ""

    def _check_port_free(self) -> None:
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            sock.bind(("127.0.0.1", self.active_port))
        except OSError as error:
            raise RuntimeError(
                f"端口 {self.active_port} 已被占用，请关闭占用该端口的程序，或更换端口后重试。"
            ) from error
        finally:
            sock.close()

    def start(self) -> None:
        if self.is_running():
            return
        self.active_port = effective_port(self.project_dir, self.port)
        self._check_port_free()
        self.log_path.parent.mkdir(parents=True, exist_ok=True)
        self.log_file = open(self.log_path, "a", encoding="utf-8")
        self.log_file.write(
            f"\n===== 启动服务 {time.strftime('%Y-%m-%d %H:%M:%S')} · 端口 {self.port} =====\n"
        )
        self.log_file.flush()
        env = os.environ.copy()
        env["PYTHONUNBUFFERED"] = "1"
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
        self._kill_pid_file()
        deadline = time.time() + 4
        while time.time() < deadline:
            if not self.health(timeout=0.4):
                break
            time.sleep(0.2)

    def _kill_pid_file(self) -> None:
        """网页端重启后服务进程可能已脱离管理器跟踪，按 pid 文件兜底关闭。"""
        base = self.server_exe.parent if self.server_exe is not None else self.project_dir
        pid_path = base / "data" / "server.pid"
        try:
            raw = pid_path.read_text(encoding="utf-8").strip()
            pid = int(raw)
        except (OSError, ValueError):
            return
        if pid <= 0:
            return
        if IS_WINDOWS:
            try:
                check = subprocess.run(
                    ["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"],
                    capture_output=True,
                    creationflags=CREATE_NO_WINDOW,
                )
                output = (check.stdout or b"").lower()
                if b"python" in output or b"alongaichat" in output:
                    subprocess.run(
                        ["taskkill", "/PID", str(pid), "/T", "/F"],
                        capture_output=True,
                        creationflags=CREATE_NO_WINDOW,
                    )
            except OSError:
                pass
        else:
            try:
                os.kill(pid, 15)
            except OSError:
                pass

    def fetch_users(self) -> dict:
        with urllib.request.urlopen(self.url("/api/users"), timeout=5.0) as response:
            return read_json_response(response)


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
    image = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle([4, 4, 60, 60], radius=14, fill=(37, 99, 235, 255))
    draw.polygon([(24, 18), (24, 46), (48, 32)], fill=(255, 255, 255, 255))
    return image


class LauncherApp:
    def __init__(self, root: tk.Tk, config: dict, project_dir: Path, python_exe: str) -> None:
        self.root = root
        self.config = config
        self.project_dir = project_dir
        self.python_exe = python_exe
        self.exiting = False
        self.tray_icon = None
        self.cmd_queue: queue.Queue = queue.Queue()
        self.mode = "stopped"
        self.manager = BackendManager(
            project_dir, int(config["port"]), python_exe, log_name="server"
        )
        self.port_var = tk.StringVar(value=str(config["port"]))
        self.status_label: tk.Label | None = None
        self.url_label: tk.Label | None = None
        self.hint_label: tk.Label | None = None
        self.log_label: tk.Label | None = None
        self.port_entry: tk.Entry | None = None
        self.btn_save_port: tk.Button | None = None
        self._status_flash_job = None
        self._status_flash_active = False
        self._port_save_job = None
        self.btn_start: tk.Button | None = None
        self.btn_restart: tk.Button | None = None
        self.btn_open: tk.Button | None = None
        self.btn_stop: tk.Button | None = None

        root.title(APP_NAME)
        root.configure(bg=COLOR_BG)
        root.resizable(False, False)
        icon_path = resource_path("launcher_assets/launcher.ico")
        if icon_path.exists():
            try:
                root.iconbitmap(default=str(icon_path))
            except tk.TclError:
                pass
        self._center_window(480, 590)
        self._build_ui()
        self.refresh_ui()
        root.protocol("WM_DELETE_WINDOW", self.hide_window)
        self._setup_tray()
        self._pump_queue()

    def _center_window(self, width: int, height: int) -> None:
        self.root.update_idletasks()
        screen_w = self.root.winfo_screenwidth()
        screen_h = self.root.winfo_screenheight()
        x = max(0, (screen_w - width) // 2)
        y = max(0, (screen_h - height) // 2)
        self.root.geometry(f"{width}x{height}+{x}+{y}")

    def _build_ui(self) -> None:
        root = self.root
        body = tk.Frame(root, bg=COLOR_BG)
        body.pack(fill="both", expand=True, padx=24, pady=20)

        tk.Label(body, text=APP_NAME, bg=COLOR_BG, fg=COLOR_TEXT, font=font(22, "bold")).pack(
            pady=(6, 2)
        )
        tk.Label(
            body,
            text="本地 AI 工作台 · 对话 / 文件 / 工具 / 搜索",
            bg=COLOR_BG,
            fg=COLOR_MUTED,
            font=font(10),
        ).pack(pady=(0, 18))

        actions = tk.Frame(body, bg=COLOR_BG, width=280, height=186)
        actions.pack_propagate(False)
        actions.pack(pady=(0, 6))

        self.btn_start = self._big_button(actions, "启动服务器", self.start_clicked, "primary")
        self.btn_start.pack(fill="x", pady=(0, 8), ipady=7)

        self.btn_restart = self._big_button(actions, "重启服务器", self.restart_clicked, "light")
        self.btn_restart.pack(fill="x", pady=(0, 8), ipady=7)

        self.btn_open = self._big_button(actions, "打开 Web 界面", self.open_web_clicked, "light")
        self.btn_open.pack(fill="x", pady=(0, 8), ipady=7)

        self.btn_stop = self._big_button(actions, "停止服务器", self.stop_clicked, "danger")
        self.btn_stop.pack(fill="x", ipady=7)

        self.status_label = tk.Label(
            body, text="服务器未启动", bg=COLOR_BG, fg=COLOR_RED, font=font(12, "bold")
        )
        self.status_label.pack(pady=(16, 4))

        self.url_label = tk.Label(
            body, text=self._display_url(), bg=COLOR_BG, fg=COLOR_MUTED, font=font(10)
        )
        self.url_label.pack(pady=(0, 12))

        port_row = tk.Frame(body, bg=COLOR_BG)
        port_row.pack(pady=(0, 6))
        tk.Label(port_row, text="端口设置", bg=COLOR_BG, fg=COLOR_MUTED, font=font(10)).pack(
            side="left", padx=(0, 8)
        )
        self.port_entry = tk.Entry(
            port_row,
            textvariable=self.port_var,
            width=7,
            font=font(10),
            bg=COLOR_WHITE,
            fg=COLOR_TEXT,
            insertbackground=COLOR_TEXT,
            relief="flat",
            highlightthickness=1,
            highlightbackground=COLOR_BORDER,
            highlightcolor=COLOR_BLUE,
            justify="center",
        )
        self.port_entry.pack(side="left", ipady=4)
        self.port_entry.bind("<Return>", self._on_port_enter)
        self.root.bind_all("<Button-1>", self._on_global_click, add="+")
        self.root.bind_all("<FocusOut>", self._on_any_focus_out, add="+")
        try:
            self.root.bind("<Deactivate>", self._on_window_deactivate, add="+")
        except tk.TclError:
            pass
        self.port_var.trace_add("write", self._on_port_var_change)
        self.btn_save_port = tk.Button(
            port_row,
            text="保存",
            command=self.save_port_clicked,
            font=font(9),
            bg=COLOR_WHITE,
            fg=COLOR_TEXT,
            activebackground="#F3F4F6",
            activeforeground=COLOR_TEXT,
            relief="flat",
            bd=0,
            highlightthickness=1,
            highlightbackground=COLOR_BORDER,
            cursor="hand2",
            padx=10,
            pady=3,
        )
        self.btn_save_port.pack(side="left", padx=(8, 0))

        self.hint_label = tk.Label(
            body, text="", bg=COLOR_BG, fg=COLOR_SUBTLE, font=font(8), wraplength=420, justify="center"
        )
        self.hint_label.pack(pady=(0, 8))

        self.log_label = tk.Label(
            body,
            text=f"日志目录：{self.project_dir / 'logs'}",
            bg=COLOR_BG,
            fg=COLOR_SUBTLE,
            font=font(8),
            wraplength=420,
            justify="center",
        )
        self.log_label.pack(pady=(0, 2))
        tk.Label(
            body,
            text="关闭窗口后将在系统托盘继续运行",
            bg=COLOR_BG,
            fg=COLOR_SUBTLE,
            font=font(8),
        ).pack()

    def _big_button(self, parent, text: str, command, kind: str) -> tk.Button:
        palette = {
            "primary": {
                "bg": COLOR_BLUE,
                "fg": COLOR_WHITE,
                "activebackground": COLOR_BLUE_HOVER,
                "activeforeground": COLOR_WHITE,
            },
            "light": {
                "bg": COLOR_WHITE,
                "fg": COLOR_TEXT,
                "activebackground": "#F3F4F6",
                "activeforeground": COLOR_TEXT,
            },
            "danger": {
                "bg": COLOR_RED_BG,
                "fg": COLOR_RED,
                "activebackground": COLOR_RED_BG_HOVER,
                "activeforeground": COLOR_RED,
            },
        }[kind]
        button = tk.Button(
            parent,
            text=text,
            command=command,
            font=font(11, "bold"),
            bg=palette["bg"],
            fg=palette["fg"],
            activebackground=palette["activebackground"],
            activeforeground=palette["activeforeground"],
            disabledforeground=COLOR_DISABLED_FG,
            relief="flat",
            bd=0,
            highlightthickness=0,
            cursor="hand2",
        )
        button._kind = kind  # type: ignore[attr-defined]
        return button

    def _set_button(self, button: tk.Button | None, enabled: bool, kind: str) -> None:
        if button is None:
            return
        if not enabled:
            button.configure(
                state="disabled",
                bg=COLOR_GRAY_BG if kind != "danger" else "#F3F4F6",
                fg=COLOR_DISABLED_FG,
                cursor="arrow",
            )
            return
        palette = {
            "primary": (COLOR_BLUE, COLOR_WHITE, COLOR_BLUE_HOVER),
            "light": (COLOR_WHITE, COLOR_TEXT, "#F3F4F6"),
            "danger": (COLOR_RED_BG, COLOR_RED, COLOR_RED_BG_HOVER),
        }[kind]
        button.configure(
            state="normal",
            bg=palette[0],
            fg=palette[1],
            activebackground=palette[2],
            activeforeground=palette[1],
            cursor="hand2",
        )

    def _display_url(self) -> str:
        port = effective_port(self.project_dir, self.manager.port)
        return f"http://127.0.0.1:{port}"

    def refresh_ui(self) -> None:
        mode = self.mode
        running = mode == "running"
        stopped = mode == "stopped"

        if self.status_label is not None and not self._status_flash_active:
            if mode == "stopped":
                text, color = "服务器未启动", COLOR_RED
            elif mode == "starting":
                text, color = "正在启动服务器…", COLOR_AMBER
            elif mode == "stopping":
                text, color = "正在停止服务器…", COLOR_AMBER
            elif mode == "restarting":
                text, color = "正在重启服务器…", COLOR_AMBER
            else:
                text, color = "服务器已启动", COLOR_GREEN
            self.status_label.configure(text=text, fg=color)

        if self.url_label is not None:
            self.url_label.configure(text=self._display_url())

        if self.hint_label is not None:
            lan = read_lan_config(self.project_dir)
            if lan["enabled"]:
                self.hint_label.configure(
                    text=f"网页端已开启局域网访问，实际监听端口为 {lan['port']}（可在用户管理页修改）"
                )
            else:
                self.hint_label.configure(text="输入端口后点击「保存」或点击其他位置即可保存，下次启动生效")

        self._set_button(self.btn_start, stopped, "primary")
        self._set_button(self.btn_restart, running, "light")
        self._set_button(self.btn_open, running, "light")
        self._set_button(self.btn_stop, running, "danger")

        if self.port_entry is not None:
            self.port_entry.configure(state="disabled" if not stopped else "normal")

        if self.tray_icon is not None:
            try:
                self.tray_icon.title = f"{APP_NAME} · {'运行中' if running else '已停止'}"
            except Exception:
                pass

    # ---------- 线程安全的 UI 调度 ----------

    def post(self, callback) -> None:
        self.cmd_queue.put(callback)

    def _pump_queue(self) -> None:
        try:
            while True:
                callback = self.cmd_queue.get_nowait()
                try:
                    callback()
                except Exception as error:  # pragma: no cover
                    if self.status_label is not None:
                        self.status_label.configure(text=f"界面错误：{error}", fg=COLOR_RED)
        except queue.Empty:
            pass
        if not self.exiting:
            self.root.after(80, self._pump_queue)

    # ---------- 操作 ----------

    def flash_status(self, text: str, color: str, duration: int = 1600) -> None:
        """在状态区临时显示提示，随后恢复「服务器未启动」等状态文字。"""
        if self.status_label is None:
            return
        self._cancel_status_flash()
        self._status_flash_active = True
        self.status_label.configure(text=text, fg=color)
        try:
            self._status_flash_job = self.root.after(duration, self._clear_status_flash)
        except tk.TclError:
            self._status_flash_active = False

    def _cancel_status_flash(self) -> None:
        if self._status_flash_job is not None:
            try:
                self.root.after_cancel(self._status_flash_job)
            except (tk.TclError, ValueError):
                pass
            self._status_flash_job = None
        self._status_flash_active = False

    def _clear_status_flash(self) -> None:
        self._status_flash_job = None
        self._status_flash_active = False
        self.refresh_ui()

    def commit_port(
        self, notify_invalid: bool = False, flash: bool = False, force_flash: bool = False
    ) -> bool:
        """保存端口：点击「保存」、失焦或点击其他位置都会写入配置，不移动输入框光标。"""
        if self.port_entry is None or self.mode != "stopped":
            return True
        raw = self.port_var.get().strip()
        try:
            port = int(raw)
        except ValueError:
            port = 0
        valid = 1 <= port <= 65535
        if self.port_entry is not None:
            self.port_entry.configure(highlightbackground=COLOR_BORDER if valid else COLOR_RED)
        if not valid:
            if flash or notify_invalid:
                self.flash_status("端口无效（需为 1–65535 的整数）", COLOR_RED, 1800)
            if notify_invalid:
                messagebox.showwarning("端口无效", "端口必须是 1–65535 的整数。", parent=self.root)
            return False
        changed = port != self.config.get("port") or port != self.manager.port
        if changed:
            self.config["port"] = port
            self.manager.port = port
            self.manager.active_port = effective_port(self.project_dir, port)
            save_config(self.config)
            if self.url_label is not None:
                self.url_label.configure(text=self._display_url())
        if force_flash or (flash and changed):
            self.flash_status(f"保存成功 · 端口 {port}", COLOR_GREEN, 1800)
        return True

    def save_port_clicked(self) -> None:
        self.commit_port(notify_invalid=False, flash=True, force_flash=True)

    def _on_port_enter(self, _event=None) -> None:
        self.commit_port(notify_invalid=False, flash=True, force_flash=True)

    def _on_any_focus_out(self, event) -> None:
        if self.port_entry is not None and event.widget is self.port_entry:
            self.commit_port(notify_invalid=False, flash=True)

    def _on_window_deactivate(self, _event=None) -> None:
        if self.mode == "stopped":
            self.commit_port(notify_invalid=False, flash=True)

    def _on_port_var_change(self, *_args) -> None:
        if self.mode != "stopped":
            return
        if self._port_save_job is not None:
            try:
                self.root.after_cancel(self._port_save_job)
            except (tk.TclError, ValueError):
                pass
        try:
            self._port_save_job = self.root.after(450, self._debounced_port_save)
        except tk.TclError:
            self._port_save_job = None

    def _debounced_port_save(self) -> None:
        self._port_save_job = None
        if not self.exiting and self.mode == "stopped":
            self.commit_port(notify_invalid=False, flash=False)

    def _on_global_click(self, event) -> None:
        if self.mode != "stopped":
            return
        if self.port_entry is not None and event.widget is self.port_entry:
            return
        self.root.after_idle(self._commit_port_on_click)

    def _commit_port_on_click(self) -> None:
        if not self.exiting and self.mode == "stopped":
            self.commit_port(notify_invalid=False, flash=True)

    def start_clicked(self) -> None:
        self._cancel_status_flash()
        if self.mode != "stopped":
            return
        if not self.commit_port(notify_invalid=True):
            return
        self.mode = "starting"
        self.refresh_ui()
        threading.Thread(target=self._start_worker, daemon=True).start()

    def _start_worker(self) -> None:
        mode = "error"
        message = ""
        try:
            self.manager.start()
            self.manager.wait_ready(timeout=30)
            mode = "running"
        except Exception as error:
            message = str(error)
            try:
                self.manager.stop()
            except Exception:
                pass
        self.post(lambda: self._on_started(mode, message))

    def _on_started(self, mode: str, message: str) -> None:
        if mode == "running":
            self.mode = "running"
            self.refresh_ui()
            return
        self.mode = "stopped"
        self.refresh_ui()
        short = message if len(message) <= 600 else message[:600] + "…"
        messagebox.showerror("启动失败", short, parent=self.root)

    def restart_clicked(self) -> None:
        self._cancel_status_flash()
        if self.mode != "running":
            return
        if not self.commit_port(notify_invalid=False):
            pass
        self.mode = "restarting"
        self.refresh_ui()
        threading.Thread(target=self._restart_worker, daemon=True).start()

    def _restart_worker(self) -> None:
        mode = "error"
        message = ""
        try:
            self.manager.stop()
            self.manager.start()
            self.manager.wait_ready(timeout=30)
            mode = "running"
        except Exception as error:
            message = str(error)
            try:
                self.manager.stop()
            except Exception:
                pass
        self.post(lambda: self._on_restarted(mode, message))

    def _on_restarted(self, mode: str, message: str) -> None:
        if mode == "running":
            self.mode = "running"
            self.refresh_ui()
            return
        self.mode = "stopped"
        self.refresh_ui()
        short = message if len(message) <= 600 else message[:600] + "…"
        messagebox.showerror("重启失败", short, parent=self.root)

    def stop_clicked(self) -> None:
        self._cancel_status_flash()
        if self.mode != "running":
            return
        self.mode = "stopping"
        self.refresh_ui()
        threading.Thread(target=self._stop_worker, daemon=True).start()

    def _stop_worker(self) -> None:
        try:
            self.manager.stop()
        except Exception:
            pass
        self.post(self._on_stopped)

    def _on_stopped(self) -> None:
        self.mode = "stopped"
        self.refresh_ui()
        self.maybe_finish_exit()

    def open_web_clicked(self) -> None:
        if self.mode != "running":
            messagebox.showinfo("提示", "请先启动服务器。", parent=self.root)
            return
        try:
            webbrowser.open(self.manager.url())
        except Exception as error:
            messagebox.showwarning("打开失败", f"打开浏览器失败：{error}", parent=self.root)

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

        def tray_restart(icon, item):
            self.post(self.restart_clicked)

        def tray_stop(icon, item):
            self.post(self.stop_clicked)

        def tray_exit(icon, item):
            self.post(self.exit_app)

        menu = pystray.Menu(
            pystray.MenuItem("显示窗口", tray_show, default=True),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("启动服务器", tray_start),
            pystray.MenuItem("重启服务器", tray_restart),
            pystray.MenuItem("停止服务器", tray_stop),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("退出程序", tray_exit),
        )
        self.tray_icon = pystray.Icon("alongaichat-launcher", image, APP_NAME, menu)
        threading.Thread(target=self.tray_icon.run, daemon=True).start()

    def maybe_finish_exit(self) -> None:
        if self.exiting and self.mode == "stopped":
            self._finish_exit()

    def exit_app(self) -> None:
        if self.mode in ("starting", "stopping", "restarting"):
            messagebox.showinfo("提示", "服务器状态正在切换，请稍候再退出。", parent=self.root)
            return
        if self.mode == "running":
            if not messagebox.askyesno(
                "退出程序", "服务器仍在运行，退出将同时关闭服务器。确定退出吗？", parent=self.root
            ):
                return
            self.exiting = True
            self.mode = "stopping"
            self.refresh_ui()
            threading.Thread(target=self._stop_worker, daemon=True).start()
            return
        self._finish_exit()

    def _finish_exit(self) -> None:
        self.exiting = True
        self._cancel_status_flash()
        if self._port_save_job is not None:
            try:
                self.root.after_cancel(self._port_save_job)
            except (tk.TclError, ValueError):
                pass
            self._port_save_job = None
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
        handle = kernel32.CreateMutexW(None, False, "Global\\alongaichat-launcher")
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
            project_dir, port, python_exe, server_exe, log_name="selftest"
        )
        result["effectivePort"] = manager.active_port
        manager.start()
        try:
            manager.wait_ready(timeout=30)
            health_ok = manager.health()
            users = manager.fetch_users()
            names = [str(u.get("name")) for u in users.get("users", []) if isinstance(u, dict)]
            result["health"] = health_ok
            result["users"] = names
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
        messagebox.showinfo(APP_NAME, "alongAIChat 已经在运行，请在系统托盘中查看。", parent=root)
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

    LauncherApp(root, config, project_dir, python_exe)
    root.deiconify()
    root.mainloop()
    return 0


if __name__ == "__main__":
    sys.exit(main())
