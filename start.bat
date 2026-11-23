@echo off
chcp 65001 >nul
cd /d "%~dp0"
where py >nul 2>nul
if %errorlevel% equ 0 (
    py -3 -m wechat_gift_insights serve --open
) else (
    python -m wechat_gift_insights serve --open
)
if errorlevel 1 pause
