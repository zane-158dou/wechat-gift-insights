@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
    echo 请先安装包含 npm 的 Node.js 22 或更新版本，再重新双击此文件。
    pause
    exit /b 1
)
node "%~dp0scripts\start-local.mjs" %*
if errorlevel 1 pause
