@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title 次元柜

set "VENV_PY=.venv\Scripts\python.exe"
set "VENV_PYW=.venv\Scripts\pythonw.exe"

if not exist "%VENV_PY%" goto :setup
"%VENV_PY%" -c "import flask, PIL, imageio_ffmpeg" >nul 2>nul
if errorlevel 1 goto :setup
goto :launch

:setup
echo.
echo   首次启动：正在准备运行环境（需要联网，约 1~2 分钟）...
echo.
set "PYCMD="
where py >nul 2>nul
if errorlevel 1 goto :try_python
py -3.11 -c "import sys" >nul 2>nul
if errorlevel 1 goto :try_python
set "PYCMD=py -3.11"
goto :make_venv
:try_python
where python >nul 2>nul
if errorlevel 1 goto :no_python
set "PYCMD=python"
:make_venv
if not exist "%VENV_PY%" "%PYCMD%" -m venv .venv
if errorlevel 1 goto :fail
"%VENV_PY%" -m pip install --disable-pip-version-check -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple --trusted-host pypi.tuna.tsinghua.edu.cn --timeout 30 --retries 2
if errorlevel 1 goto :fail

:launch
if exist "%VENV_PYW%" (
  start "" "%VENV_PYW%" app.py %*
) else (
  start "" "%VENV_PY%" app.py %*
)
exit /b 0

:no_python
echo.
echo   未找到 Python 3.11 或更高版本。
echo   请先安装 Python（安装时勾选 "Add python.exe to PATH"）：
echo   https://www.python.org/downloads/windows/
echo.
pause
exit /b 1

:fail
echo.
echo   运行环境准备失败，请检查网络后重新双击本脚本。
echo   也可以手动执行： .venv\Scripts\python.exe -m pip install -r requirements.txt
echo.
pause
exit /b 1
