@echo off
setlocal
rem Hidden live preview: the project's own electron.exe runs scripts\preview-launcher.cjs.
set "ELECTRON_RUN_AS_NODE="
set "ELECTRON_RENDERER_URL="
set "ELECTRON=%~dp0node_modules\electron"
if not exist "%ELECTRON%\dist\electron.exe" if not exist "%ELECTRON%\install.js" (
  echo Dependencies are missing. Run npm.cmd ci in this folder first.
  pause
  exit /b 1
)
rem npm ci brings only the installer of Electron, not the program itself.
if not exist "%ELECTRON%\dist\electron.exe" (
  echo Fetching Electron once. This can take a few minutes.
  node.exe "%ELECTRON%\install.js"
)
if not exist "%ELECTRON%\dist\electron.exe" (
  echo Electron could not be downloaded. Check the network and start this again.
  pause
  exit /b 1
)
start "" "%ELECTRON%\dist\electron.exe" "%~dp0scripts\preview-launcher.cjs"
exit /b 0
