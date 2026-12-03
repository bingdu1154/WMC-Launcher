@echo off
rem ============================================================================
rem  WMC 一键启动（双击即可）
rem  ---------------------------------------------------------------------------
rem  做三件事：
rem    1) 清掉可能被继承的 ELECTRON_RUN_AS_NODE（会让 Electron 退化成纯 Node）
rem    2) 调用 start-wmc.mjs（它负责：项目内配置目录 + no-sandbox + 日志落盘）
rem    3) 出错时暂停，方便你看到原因（双击时窗口不会一闪而过）
rem
rem  想跑最小验证窗口：双击本文件前先把它复制成 start-min.cmd，
rem  或在命令行里执行： node start-wmc.mjs --minimal
rem ============================================================================
setlocal
set "ELECTRON_RUN_AS_NODE="
set "ELECTRON_NO_ATTACH_CONSOLE="
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [WMC] 找不到 node.exe —— 请先安装 Node.js，或把 node 加入 PATH。
  pause
  exit /b 1
)

node "%~dp0start-wmc.mjs" %*
if errorlevel 1 (
  echo.
  echo [WMC] 启动失败，请看上面的输出与 .verify\launch.log
  pause
  exit /b 1
)
exit /b 0