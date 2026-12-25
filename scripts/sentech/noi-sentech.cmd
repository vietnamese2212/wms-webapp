@echo off
chcp 65001 >nul
title Cau noi Sentech
cd /d "%~dp0..\.."
node scripts\sentech\bridge.mjs
pause
