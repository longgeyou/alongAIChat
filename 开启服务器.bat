@echo off
chcp 65001 >nul
cd /d "%~dp0"

python -c "import fastapi, uvicorn, httpx, cryptography, multipart, pypdf" >nul 2>nul
if errorlevel 1 (
  echo 正在安装后端依赖，首次运行需要稍等...
  python -m pip install -r requirements.txt
  if errorlevel 1 (
    echo.
    echo 依赖安装失败，请检查 Python 与网络环境后重试。
    pause
    exit /b 1
  )
)

python main.py
pause
