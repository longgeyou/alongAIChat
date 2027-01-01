param(
    [string]$Version = "",
    [switch]$SkipFrontend,
    [string]$Python = "python"
)
# 原生程序（pnpm / PyInstaller）会向 stderr 输出日志，这里不能因 stderr 终止；关键步骤均显式检查退出码
$ErrorActionPreference = "Continue"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

# 双击 / 普通 cmd 启动时 PATH 可能没有 pnpm，自动尝试常见安装位置（WorkBuddy 自带 node、npm 全局目录、系统 Node）
if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
    $pnpmDirs = @()
    if ($env:APPDATA) { $pnpmDirs += (Join-Path $env:APPDATA "npm") }
    if ($env:ProgramFiles) { $pnpmDirs += (Join-Path $env:ProgramFiles "nodejs") }
    $wbNodeRoot = Join-Path $env:USERPROFILE ".workbuddy/binaries/node/versions"
    if (Test-Path $wbNodeRoot) {
        $pnpmDirs += Get-ChildItem $wbNodeRoot -Directory -ErrorAction SilentlyContinue |
            Sort-Object Name -Descending |
            ForEach-Object { $_.FullName }
    }
    foreach ($dir in $pnpmDirs) {
        if (Test-Path (Join-Path $dir "pnpm.cmd")) {
            $env:PATH = "$dir;$env:PATH"
            Write-Host "已自动加入 PATH：$dir"
            break
        }
    }
}

if (-not $Version) {
    $configText = Get-Content (Join-Path $Root "backend/config.py") -Raw
    if ($configText -match 'APP_VERSION\s*=\s*"([^"]+)"') {
        $Version = $Matches[1]
    } else {
        $Version = "0.0.1"
    }
}
$PackageName = "alongAIChat-v$Version-win64"
$BuildDir = Join-Path $Root "release_build"
$ReleaseRoot = Join-Path $Root "release"
$ReleaseDir = Join-Path $ReleaseRoot $PackageName
Write-Host "== alongAIChat 发布打包 v$Version =="

if (-not $SkipFrontend) {
    if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
        throw "未找到 pnpm：请安装 Node.js 与 pnpm，也可先手动构建前端后加 -SkipFrontend"
    }
    Write-Host "[1/4] 构建前端..."
    pnpm install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { throw "pnpm install 失败" }
    pnpm build
    if ($LASTEXITCODE -ne 0) { throw "pnpm build 失败" }
}
if (-not (Test-Path (Join-Path $Root "dist/index.html"))) {
    throw "缺少 dist/index.html，请先执行 pnpm build"
}

Remove-Item $BuildDir -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path $BuildDir | Out-Null

Write-Host "[2/4] 打包后端 alongAIChat-server.exe ..."
& $Python -m PyInstaller --noconfirm --clean --onefile --console --name "alongAIChat-server" `
    --distpath (Join-Path $BuildDir "server-dist") `
    --workpath (Join-Path $BuildDir "server-build") `
    --specpath $BuildDir `
    --collect-submodules uvicorn --collect-submodules httpx --collect-submodules anyio `
    --hidden-import backend.app --hidden-import multipart --hidden-import multipart.multipart `
    --hidden-import uvicorn.logging --hidden-import uvicorn.loops.auto --hidden-import uvicorn.loops.asyncio `
    --hidden-import uvicorn.protocols.http.auto --hidden-import uvicorn.protocols.http.h11_impl `
    --hidden-import uvicorn.protocols.http.httptools_impl --hidden-import uvicorn.protocols.websockets.auto `
    --hidden-import uvicorn.lifespan.on --hidden-import httptools --hidden-import h11 --hidden-import websockets `
    (Join-Path $Root "main.py")
if ($LASTEXITCODE -ne 0) { throw "后端打包失败" }

Write-Host "[3/4] 打包桌面启动器 alongAIChat.exe ..."
& $Python -m PyInstaller --noconfirm --clean --onefile --windowed --name "alongAIChat" `
    --icon (Join-Path $Root "scripts/launcher_assets/launcher.ico") `
    --distpath (Join-Path $BuildDir "launcher-dist") `
    --workpath (Join-Path $BuildDir "launcher-build") `
    --specpath $BuildDir `
    --add-data "$(Join-Path $Root 'scripts/launcher_assets/launcher.ico');launcher_assets" `
    --add-data "$(Join-Path $Root 'scripts/launcher_assets/launcher.png');launcher_assets" `
    --hidden-import "pystray._win32" `
    (Join-Path $Root "scripts/launcher.py")
if ($LASTEXITCODE -ne 0) { throw "管理器打包失败" }

Write-Host "[4/4] 组装发布目录与 ZIP ..."
Remove-Item $ReleaseDir -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path $ReleaseDir -Force | Out-Null
Copy-Item (Join-Path $BuildDir "server-dist/alongAIChat-server.exe") $ReleaseDir
Copy-Item (Join-Path $BuildDir "launcher-dist/alongAIChat.exe") $ReleaseDir
Copy-Item (Join-Path $Root "dist") (Join-Path $ReleaseDir "dist") -Recurse
foreach ($doc in "README.md", "README.zh-CN.md", "LICENSE") {
    if (Test-Path (Join-Path $Root $doc)) {
        Copy-Item (Join-Path $Root $doc) $ReleaseDir
    }
}
$zipPath = Join-Path $ReleaseRoot "$PackageName.zip"
Remove-Item $zipPath -Force -ErrorAction SilentlyContinue
Compress-Archive -Path (Join-Path $ReleaseDir "*") -DestinationPath $zipPath -CompressionLevel Optimal
$hash = (Get-FileHash $zipPath -Algorithm SHA256).Hash.ToLower()
"$hash  $PackageName.zip" | Out-File (Join-Path $ReleaseRoot "$PackageName.zip.sha256") -Encoding ascii

Write-Host ""
Write-Host "发布包已生成："
Write-Host "  目录：$ReleaseDir"
Write-Host "  压缩包：$zipPath"
Write-Host "  SHA256：$hash"
