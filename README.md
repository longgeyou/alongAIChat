# alongAIChat

English | [简体中文](README.zh-CN.md)

A local-first AI chat workbench that talks to both the **DeepSeek cloud API** and **Ollama local models**. It ships with a FastAPI + SQLite backend, per-user spaces, four admin pages, and a Windows desktop launcher.

> The UI is rebuilt from [deepseek-ai/chat-demo](https://github.com/deepseek-ai/deepseek-chat-demo) (MIT). All data now lives in a local database under `data/`; the browser is no longer used as storage.

## Features

- **Chats and sidebar**: groups up to 3 levels deep, multi-select delete / archive / ZIP export (keeps folder structure), drag-and-drop reordering, search, archived styling, Markdown ZIP export.
- **Composer**: model and parameter menu (DeepSeek: model / reasoning effort / max output / temperature; Ollama: local model / thinking switch), voice input, attachments; four stat entries below the input: session stats, token usage, context used (live ring, local models use their configured context size), billing (local models cost nothing and count no tokens).
- **Replies**: streaming, auto-collapsed thinking, branching / regenerate, code highlight, KaTeX, Mermaid; per-reply usage, cost and time.
- **Two independent providers**:
  - **DeepSeek**: official Anthropic-compatible protocol proxied by the backend; API key encrypted at rest on the server and never sent to the browser.
  - **Ollama**: native API (`/api/chat`, `/api/tags`, `/api/ps`, `/api/show`), start / stop the local Ollama service, load / restart / unload models, per-model context size (1k–256k) and keep-alive (`10m / 1h / forever`) settings shared with "use in chat".
- **Ollama file-reading tool**: local models can read uploaded `txt`, `pdf`, `docx` and image files (vision models see images directly; tool-capable models call `read_file`, others fall back to content injection). Toggle it on the Ollama page.
- **Four admin pages**: Ollama local, users, stats, backend (status / config / logs / backup download).
- **Local user spaces**: no password or login, only data isolation; each user has separate sessions, groups, files and view settings.
- **Themes**: light / dark / pixel / cyber / system; brand color derived from the chosen icon (elegant cat + 7 fruits); fonts: default / LXGW WenKai / STKaiti / Microsoft YaHei; Chinese and English UI.
- **Windows desktop launcher**: tray-resident manager with two server panels — Local server and LAN server (start / stop / restart / open browser, editable address and port) — plus user selection before opening the browser.
- **Users and LAN access**: default `admin` account (administrator, cannot be deleted); local `127.0.0.1` access needs no login; enable the LAN server from the desktop launcher — LAN devices must sign in with username and password (3-128 chars), members can only chat, admin pages are restricted to administrators.
- **DeepSeek Model page**: standalone page to set the API key (encrypted in the database) and enable / disable cloud models.
- **Data and attachment management**: export databases / packages (all or per user, ZIP or `.db`), import, and manage backups (download / delete / restore); attachment manager in Backend (per-user, single / batch / clear); multi-select chats can be exported as a database (ZIP or `.db`).
- **Ollama web search**: built-in keyless search (Bing / DuckDuckGo scraping) with a `web_fetch` tool, toggled on the Ollama page; streaming timeouts and upstream errors now terminate replies instead of hanging.

## Project layout

```text
main.py                # Backend entry (FastAPI, serves dist/)
backend/               # Python backend: SQLite layer, DeepSeek proxy, Ollama adapter, file reader, stats, system
src/                   # Frontend source (React + TypeScript + rspack, CSS Modules + theme tokens)
scripts/               # Desktop launcher (launcher.py), icon assets and one-click release script build_release.ps1
docs/                  # Design documents
tests/                 # Backend smoke tests (pytest)
开启服务器.bat          # One-click start script for Windows (installs Python deps on first run)
```

Not tracked (see `.gitignore`): `data/` (SQLite DB, files, secret key, backups), `logs/`, `dist/`, `node_modules/`, `后端管理器.exe`.

## Quick start

Requirements: Windows (primary target), Python 3.11+, Node.js 22+, pnpm (frontend build only); [Ollama](https://ollama.com) if you want local models.

```sh
# 1. Build frontend
pnpm install
pnpm build

# 2. Install backend dependencies
pip install -r requirements.txt

# 3. Start the local server (http://127.0.0.1:8000, opens the browser)
python main.py
```

On Windows you can also double-click `开启服务器.bat`.

After startup:
- **DeepSeek**: enter your API key in Settings (stored encrypted on the backend only).
- **Ollama**: install and run Ollama locally, then use the Ollama page to connect, load a model and adjust settings, and switch to a local model in the composer model menu.

### Development

```sh
python main.py --no-browser        # terminal 1: backend on 127.0.0.1:8000
pnpm dev                           # terminal 2: frontend dev server with HMR
```

Common commands:

| Command | Description |
| --- | --- |
| `pnpm dev` | Start the frontend dev server |
| `pnpm build` | Build the frontend into `dist/` |
| `pnpm type` | TypeScript type check |
| `pnpm lint` | Lint with oxlint |
| `pnpm format` | Format with oxfmt |
| `python main.py` | Start the backend and serve `dist/` |
| `python main.py -p 8010 --no-browser` | Custom port, no browser window |
| `python -m pytest tests -q` | Run backend smoke tests |

## Release build (v0.0.1)

Run the one-click script to produce a Python-free release package:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/build_release.ps1
```

Outputs `release/alongAIChat-v0.0.1-win64/` and `release/alongAIChat-v0.0.1-win64.zip` (plus `.sha256`), containing `alongAIChat-server.exe`, `后端管理器.exe`, `dist/` and docs. Keep them in the same folder; data and logs are created next to the executables.

## Windows desktop launcher

Source: `scripts/launcher.py` (tkinter UI + pystray tray). Build a single-file exe with PyInstaller:

```sh
cd scripts
pip install pyinstaller pystray pillow
pyinstaller --noconfirm --clean --onefile --windowed --name "后端管理器" ^
  --icon "launcher_assets/launcher.ico" ^
  --distpath "dist" --workpath "build" --specpath "build" ^
  --add-data "launcher_assets/launcher.ico;launcher_assets" ^
  --add-data "launcher_assets/launcher.png;launcher_assets" ^
  --hidden-import "pystray._win32" launcher.py
```

Copy `scripts/dist/后端管理器.exe` to the project root or Desktop (about 32 MB, excluded from git; grab it from Releases). Closing the window hides it to the system tray; the tray menu can show the window, start/stop the local or LAN server, or exit. The launcher has two panels — Local server (default `127.0.0.1:8000`) and LAN server (default `0.0.0.0:8000`) — each with start / stop / restart / open browser and editable host & port. Launcher config is stored in `%APPDATA%\bosimaoyou-launcher\config.json`.

## Data and security

- Sessions, groups, attachments, usage logs and settings live in SQLite (`data/local_ai.db` + `data/files/`). Set `CHAT_DEMO_DATA_DIR` to relocate them. Legacy browser data (localStorage / IndexedDB) is migrated to the default user on first start.
- The DeepSeek API key is encrypted with a local key (`data/secret.key`) and stored server-side; only a mask is ever returned. Ollama config and per-model settings are also stored in the database.
- The server binds to `127.0.0.1` by default: local `127.0.0.1` access needs no login. Starting the LAN server binds `0.0.0.0`; LAN devices must sign in with username and password (scrypt-hashed), and members can only chat. Plain HTTP only — do not expose it to the public internet.
- `data/` and `logs/` are git-ignored; never commit real conversations or key files.

### Environment variables

| Variable | Description | Default |
| --- | --- | --- |
| `CHAT_DEMO_HOST` | Bind address | `127.0.0.1` |
| `CHAT_DEMO_PORT` | Listen port | `8000` |
| `CHAT_DEMO_DATA_DIR` | Data directory (DB / files / secret key / backups) | `<repo>/data` |
| `CHAT_DEMO_DEEPSEEK_BASE_URL` | DeepSeek API base URL | `https://api.deepseek.com` |
| `CHAT_DEMO_OLLAMA_BASE_URL` | Ollama base URL | `http://127.0.0.1:11434` |

## Continuous integration

`.github/workflows/ci.yml` runs on pushes to `main` and pull requests:

- Frontend: `pnpm install --frozen-lockfile`, `pnpm type`, `pnpm lint`, `pnpm build`;
- Backend: install `requirements.txt` then `python -m pytest tests -q`.

## Known limitations

- Primarily for local use; optional LAN access (username/password login over plain HTTP; no HTTPS or public hosting yet).
- Ollama local models support file reading and built-in keyless web search (no third-party search API).
- The desktop launcher is Windows-only; starting/stopping Ollama requires the local `ollama` command and a localhost URL.
- Timing stats (total time / TTFT / TPS) count only finished replies with valid usage; local models use Ollama's reported `eval_duration`.

## License

[MIT](LICENSE). UI and portions of code derive from [deepseek-ai/chat-demo](https://github.com/deepseek-ai/deepseek-chat-demo); its original copyright notice is preserved.
