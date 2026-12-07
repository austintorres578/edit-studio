@echo off
title Make USB Kit
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0make_usb_kit.ps1" %*
