@echo off
cd /d "%~dp0"

REM Prefer the pre-built release exe when it exists: it starts in seconds
REM without compiling Rust or waiting for the vite dev server.
REM NOTE: keep this file pure ASCII. Non-ASCII comments get decoded under the
REM       console code page and their bytes can be read as command separators,
REM       which breaks the script before it reaches npm.
set "RELEASE_EXE=%~dp0src-tauri\target\release\my-chat.exe"
if exist "%RELEASE_EXE%" (
  echo Starting My AI Chat in release mode...
  start "" "%RELEASE_EXE%"
  exit /b 0
)

echo [INFO] Release exe not found: %RELEASE_EXE%
echo        Build it once with:  cd src-tauri ^&^& cargo build --release
echo        Falling back to dev mode...
echo.

REM Prepend cargo's own directory. Newly added PATH entries do NOT reach
REM already-running explorer / terminal processes, which is why double-clicking
REM used to fail with "cargo metadata: program not found".
set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"

where cargo >nul 2>nul
if errorlevel 1 (
  echo [WARN] cargo not found in PATH.
  echo        Looked in: %USERPROFILE%\.cargo\bin
  echo        If it is missing, install Rust from https://rustup.rs
  echo.
)

echo Starting My AI Chat...
echo.
echo First launch may take 1-2 min to compile Rust backend.
echo The app window will open automatically when ready.
echo.
call npm run tauri dev
pause
