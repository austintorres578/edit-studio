@echo off
title Install Edit Studio Kit
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0kit\install.ps1" %*
