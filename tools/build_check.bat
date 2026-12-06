@echo off
rem L-MPV: quick backend check (run from repo root: tools\build_check.bat)
rem Requires Rust + MSVC (vcvarsall is detected automatically if installed).

if defined VSCMD_VER goto :check
if exist "%ProgramFiles%\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvarsall.bat" (
  call "%ProgramFiles%\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvarsall.bat" x64 >nul
) else if exist "%ProgramFiles(x86)%\Microsoft Visual Studio\2019\Community\VC\Auxiliary\Build\vcvarsall.bat" (
  call "%ProgramFiles(x86)%\Microsoft Visual Studio\2019\Community\VC\Auxiliary\Build\vcvarsall.bat" x64 >nul
)

:check
cd /d "%~dp0..\src-tauri"
cargo check 2>&1
