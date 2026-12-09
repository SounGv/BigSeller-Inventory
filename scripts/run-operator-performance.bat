@echo off
rem Work per person per day (BigSeller report) into the tab "work performance" of the team report workbook.
rem Run once a day after midnight by Task Scheduler (BigSeller counts the new day only after midnight; today is never available).
rem Pulls the last OPERATOR_PERFORMANCE_DAYS days (default 3) ending yesterday. Keep this file ASCII only: cmd misreads other characters in comments.
cd /d "%~dp0.."
if not exist logs mkdir logs
echo [%date% %time%] Starting sync:operator-performance (DRY_RUN=%DRY_RUN%) >> logs\scheduled-operator-performance.log
call npm run sync:operator-performance >> logs\scheduled-operator-performance.log 2>&1
set SYNC_EXIT=%errorlevel%
echo [%date% %time%] Finished sync:operator-performance with exit code %SYNC_EXIT% >> logs\scheduled-operator-performance.log
exit /b %SYNC_EXIT%
