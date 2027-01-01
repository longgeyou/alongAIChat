@echo off
setlocal
cd /d "%~dp0\.."

set "PY=%PYTHON_EXE%"
if not defined PY if exist "%LOCALAPPDATA%\Programs\Python\Python312\python.exe" set "PY=%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
if not defined PY set "PY=python"

echo Using Python: %PY%
powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\build_release.ps1" -Python "%PY%" %*
set "CODE=%ERRORLEVEL%"
if not "%CODE%"=="0" goto failed
echo.
echo Build finished. Output is in the release folder.
pause
exit /b 0

:failed
echo.
echo Build failed, exit code: %CODE%
pause
exit /b %CODE%
