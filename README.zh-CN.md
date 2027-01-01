# alongAIChat

[English](README.md) | 简体中文

本地优先的 AI 聊天工作台：同时接入 **DeepSeek 云端 API** 与 **Ollama 本地模型**，自带 FastAPI + SQLite 后端、多用户空间、管理页面，以及 Windows 桌面启动器 alongAIChat。

> 界面基于 [deepseek-ai/chat-demo](https://github.com/deepseek-ai/deepseek-chat-demo)（MIT）重构，已整体改造为前后端一体、数据落本地数据库的完整应用。数据保存在本机 `data/` 目录，浏览器不再作为存储。

## 功能概览

- **会话与左侧栏**：分组（最多 3 层）、多选批量删除 / 归档 / 导出 ZIP（保留目录结构）、拖拽排序、搜索、归档淡化、会话导出（Markdown 文本 ZIP）。
- **输入区**：模型与参数菜单（DeepSeek：模型 / 推理等级 / 最大输出 / 温度；Ollama：本地模型 / 思考开关）、语音输入、附件上传；输入框下方四个统计入口：会话统计、Token 用量、上下文已用（动态圆环，本地模型跟随其上下文设定）、计费统计（本地模型不计费也不统计 token）。
- **回答区**：流式输出、思考过程自动收起、消息分支与重答、代码高亮 / KaTeX 公式 / Mermaid 图表；每条回答底部有用量、费用、耗时。
- **两个模型来源（配置互相独立）**：
  - **DeepSeek**：走官方 Anthropic 兼容协议，由后端代理转发，API Key 加密保存在后端，不再下发到浏览器。
  - **Ollama**：使用原生 API（`/api/chat`、`/api/tags`、`/api/ps`、`/api/show` 等），支持本地启动 / 关闭 Ollama 服务、模型启动 / 重启 / 卸载、按模型的上下文大小（1k–256k）与保持连接时间（`10m/1h/永久`）设定、与「用于对话」联动。
- **Ollama 文件读取工具**：本地模型可读取上传的 `txt`、`pdf`、`docx` 与图片（支持视觉的模型直接看图；支持 tools 的模型自动走 `read_file` 工具调用，否则回退为内容预注入）。在【Ollama 本地】页面用按钮开启 / 关闭。
- **四个管理页面**（侧栏功能区入口）：Ollama 本地、用户管理、统计、后端管理（状态 / 配置 / 日志 / 备份下载）。
- **多用户空间**：无密码无登录，仅做本地空间隔离；切换用户后会话、分组、附件、设置各自独立。
- **主题与外观**：浅色 / 深色 / 像素 / 赛博 / 系统主题；主题色由图标（优雅猫 + 水果）主体色动态生成；字体可选默认 / 霞鹜文楷 / 华文楷体 / 微软雅黑；中英文界面。
- **Windows 桌面启动器 alongAIChat**：极简浅色界面，提供【启动服务器】【打开 Web 界面】【停止服务器】与端口设置，显示运行状态、访问地址与日志目录；支持托盘常驻。
- **用户与局域网访问**：默认用户 `admin`（管理员，不可删除）；本机 `127.0.0.1` 访问免登录；【用户管理】中的【局域网访问】以「启动中的网段 / 可用的网段」列表管理网卡与端口，点击「启动」会自动重启后端服务并开放局域网访问；局域网设备必须使用用户名与密码（3-128 位）登录，普通成员只能聊天，管理页面（DeepSeek 模型、Ollama 本地、用户管理、统计、后端管理、数据管理）仅管理员可用。
- **DeepSeek 模型页**：独立管理页面，设置 API Key（加密存入数据库）并可启用 / 禁用云端模型；禁用后会话菜单不再提供 DeepSeek。
- **数据管理与附件管理**：导出数据库 / 数据包（全部或按用户，ZIP 或 `.db`）、导入恢复、备份列表（下载 / 删除 / 恢复）；【后端管理】内按用户查看附件并单个 / 批量 / 清空删除；多选会话可导出为数据库（ZIP / `.db`）。
- **Ollama 联网搜索**：内置免 Key 搜索（抓取 Bing / DuckDuckGo）与网页正文读取工具 `web_fetch`，在【Ollama 本地】页面开关；流式超时与错误会及时终止并提示，不再卡住会话。

## 目录结构

```text
main.py                 # 后端入口（FastAPI，托管 dist/）
backend/                # Python 后端：SQLite 数据层、DeepSeek 代理、Ollama 适配、文件读取、统计、系统管理
src/                    # 前端源码（React + TypeScript + rspack，CSS Modules + 主题变量）
scripts/                # 桌面启动器 launcher.py、图标资源与一键发布打包脚本 build_release.ps1
docs/                   # 设计稿与说明文档
tests/                  # 后端冒烟测试（pytest）
开启服务器.bat          # Windows 双击启动脚本（首次运行自动安装 Python 依赖）
```

以下内容不入版本库（见 `.gitignore`）：`data/`（SQLite 数据库、附件、密钥、备份）、`logs/`、`dist/`、`node_modules/`、`alongAIChat.exe`。

## 快速开始

环境要求：Windows（主要支持）、Python 3.11+、Node.js 22+、pnpm（仅构建前端时需要）。如需本地模型，另需安装 [Ollama](https://ollama.com)。

```sh
# 1. 构建前端
pnpm install
pnpm build

# 2. 安装后端依赖
pip install -r requirements.txt

# 3. 启动本地服务（默认 http://127.0.0.1:8000，自动打开浏览器）
python main.py
```

Windows 下也可以直接双击 `开启服务器.bat`（首次会自动安装依赖）。

启动后：
- **DeepSeek 云端**：在设置中填入 API Key（Key 只保存到后端并加密）。
- **Ollama 本地**：确保本机已安装并启动 Ollama，在侧栏【Ollama 本地】页确认连接、加载模型并设置参数，然后在输入区模型菜单切换到本地模型。

### 开发模式

```sh
python main.py --no-browser        # 终端 1：后端 http://127.0.0.1:8000
pnpm dev                           # 终端 2：前端开发服务（热更新，接口指向后端）
```

常用命令：

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 前端开发服务 |
| `pnpm build` | 构建前端到 `dist/` |
| `pnpm type` | TypeScript 类型检查 |
| `pnpm lint` | oxlint 检查 |
| `pnpm format` | oxfmt 格式化 |
| `python main.py` | 启动本地后端并托管前端 |
| `python main.py -p 8010 --no-browser` | 指定端口、不自动打开浏览器 |
| `python -m pytest tests -q` | 运行后端冒烟测试 |

## 发布打包（v0.0.1）

运行一键脚本生成免 Python 的独立发布包（需要 Node.js/pnpm 与安装了 PyInstaller、pystray、pillow 及 `requirements.txt` 的 Python）：

```powershell
pwsh -File scripts/build_release.ps1            # 或 powershell -ExecutionPolicy Bypass -File scripts/build_release.ps1
```

产物位于 `release/alongAIChat-v0.0.1-win64/` 与 `release/alongAIChat-v0.0.1-win64.zip`（附 `.sha256`）：

```text
alongAIChat-v0.0.1-win64/
  alongAIChat-server.exe   # 后端服务（PyInstaller 单文件，内置 FastAPI + 全部 Python 依赖）
  alongAIChat.exe           # 桌面启动器（启动 / 停止服务器、打开 Web 界面、设置端口）
  dist/                    # 前端构建产物（由后端托管）
  README.md / README.zh-CN.md / LICENSE
```

用户解压后双击 `alongAIChat.exe`，点击「启动服务器」即可使用；data 与 logs 会生成在发布目录旁。请保持 `alongAIChat-server.exe`、`alongAIChat.exe` 与 `dist/` 在同一目录。

## 桌面管理器（Windows）

源码在 `scripts/launcher.py`（tkinter 界面 + pystray 托盘），用 PyInstaller 打包为单文件 exe：

```sh
cd scripts
pip install pyinstaller pystray pillow
pyinstaller --noconfirm --clean --onefile --windowed --name "alongAIChat" ^
  --icon "launcher_assets/launcher.ico" ^
  --distpath "dist" --workpath "build" --specpath "build" ^
  --add-data "launcher_assets/launcher.ico;launcher_assets" ^
  --add-data "launcher_assets/launcher.png;launcher_assets" ^
  --hidden-import "pystray._win32" launcher.py
```

把 `scripts/dist/alongAIChat.exe` 放到项目根目录或桌面即可双击使用（不随仓库分发，可到 Releases 下载）。

- 功能：启动服务器、重启服务器、打开 Web 界面、停止服务器、端口设置（默认 `8000`，输入后点击其他位置自动保存），显示服务器状态、访问地址与日志目录。
- 关闭窗口不会退出，程序驻留右下角系统托盘；托盘菜单可显示窗口、启停服务器、退出。
- 配置保存在 `%APPDATA%\bosimaoyou-launcher\config.json`（包含端口与工程目录）；首次启动会自动探测工程目录，找不到时会让你手动选择一次（包含 `main.py` 的目录）。

## 数据与安全

- 会话、分组、附件、用量日志与设置全部保存在后端 SQLite（`data/local_ai.db` + `data/files/`）；`CHAT_DEMO_DATA_DIR` 可指定其他数据目录。首次启动会自动把旧版浏览器（localStorage / IndexedDB）中的数据迁移到默认用户。
- DeepSeek API Key 由后端使用本机密钥（`data/secret.key`）加密存储，接口只返回掩码；Ollama 配置与模型参数设定同样保存在数据库。
- 服务默认监听 `127.0.0.1`，本机访问免登录；在网页【用户管理 → 局域网访问】中启用后监听 `0.0.0.0`，局域网设备必须使用用户名与密码登录（scrypt 加盐哈希存储），普通成员只能聊天。传输为 HTTP 明文，请不要直接暴露到公网。
- `data/` 与 `logs/` 已被忽略，切勿提交真实会话数据与密钥文件。

### 环境变量

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `CHAT_DEMO_HOST` | 后端监听地址 | `127.0.0.1` |
| `CHAT_DEMO_PORT` | 后端监听端口 | `8000` |
| `CHAT_DEMO_DATA_DIR` | 数据目录（数据库 / 附件 / 密钥 / 备份） | `<项目根>/data` |
| `CHAT_DEMO_DEEPSEEK_BASE_URL` | DeepSeek API 地址 | `https://api.deepseek.com` |
| `CHAT_DEMO_OLLAMA_BASE_URL` | Ollama 服务地址 | `http://127.0.0.1:11434` |

## 持续集成

`.github/workflows/ci.yml` 在推送到 `main` 或提交 PR 时运行：

- 前端：`pnpm install --frozen-lockfile` + `pnpm type` + `pnpm lint` + `pnpm build`；
- 后端：安装 `requirements.txt` 后执行 `python -m pytest tests -q`。

## 已知限制与后续计划

- 以本地单机使用为主，可选启用局域网访问（需用户名 + 密码登录；传输为 HTTP 明文，暂不支持 HTTPS 与外网穿透）。
- Ollama 本地模型支持文件读取与内置免 Key 联网搜索（不使用第三方搜索 API）。
- 桌面管理器仅支持 Windows；Ollama 本地启动 / 关闭依赖本机 `ollama` 命令与本机地址。
- 上下文用量统计基于模型报告的实际 token；总用时 / TTFT / TPS 只统计已结束且有有效用量的回复（本地模型优先使用 Ollama 的 `eval_duration`）。

## 许可证

[MIT](LICENSE)。界面与部分代码源自 [deepseek-ai/chat-demo](https://github.com/deepseek-ai/deepseek-chat-demo)，保留其原始版权声明。
