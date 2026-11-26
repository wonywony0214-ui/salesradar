@echo off
setlocal
cd /d "%~dp0"
where py >nul 2>nul
if not errorlevel 1 (
  py -3 -c "import sys; raise SystemExit(0 if sys.version_info >= (3,11) else 1)" >nul 2>nul
  if not errorlevel 1 (
    py -3 "%~dp0procurement_api_collector.py"
    goto finished
  )
)
where python >nul 2>nul
if not errorlevel 1 (
  python -c "import sys; raise SystemExit(0 if sys.version_info >= (3,11) else 1)" >nul 2>nul
  if not errorlevel 1 (
    python "%~dp0procurement_api_collector.py"
    goto finished
  )
)
echo Python 3.11 or later is required. See README_KO.txt.
start "" notepad.exe "%~dp0README_KO.txt"
:finished
if errorlevel 1 pause
endlocal
