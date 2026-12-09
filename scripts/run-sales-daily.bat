@echo off
rem Daily sales per channel into the tab "สรุปยอดขายรายวัน", run 3 times a day by Task Scheduler (task BigSeller-Sync-SalesDaily).
rem Keep this file ASCII only: cmd misreads other characters in comments.
cd /d "%~dp0.."
if not exist logs mkdir logs
echo [%date% %time%] Starting sync:sales-daily (DRY_RUN=%DRY_RUN%) >> logs\scheduled-sales-daily.log
call npm run sync:sales-daily >> logs\scheduled-sales-daily.log 2>&1
set SYNC_EXIT=%errorlevel%
echo [%date% %time%] Finished sync:sales-daily with exit code %SYNC_EXIT% >> logs\scheduled-sales-daily.log
exit /b %SYNC_EXIT%
