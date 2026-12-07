@echo off
title Install Edit Studio Kit
if not exist "%~dp0kit\install.ps1" (
  echo.
  echo  Edit Studio can't install from inside the zip.
  echo  Close this window, right-click EditStudio.zip, choose "Extract All",
  echo  then open the extracted folder and double-click Install.bat there.
  echo.
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0kit\install.ps1" %*
rem keep the window open if PowerShell itself couldn't run the installer (blocked, or crashed before its own prompt)
if errorlevel 1 pause
