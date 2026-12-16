@echo off
chcp 65001 >nul
title Cau noi Cognex
cd /d "%~dp0..\.."
node scripts\cognex\bridge.mjs
pause
