@echo off
rem Daily order reports (online/offline) and the per-shop report from BigSeller into the team report workbook.
rem Run once a day after midnight by Task Scheduler (BigSeller counts the new day only after midnight).
rem Pulls the last SALES_REPORT_DAYS days (default 3) ending yesterday, and the shop block first-of-month to yesterday. Keep this file ASCII only.
cd /d "%~dp0.."
if not exist logs mkdir logs
echo [%date% %time%] Starting sync:sales-reports (DRY_RUN=%DRY_RUN%) >> logs\scheduled-sales-reports.log
call npm run sync:sales-reports >> logs\scheduled-sales-reports.log 2>&1
set SYNC_EXIT=%errorlevel%
echo [%date% %time%] Finished sync:sales-reports with exit code %SYNC_EXIT% >> logs\scheduled-sales-reports.log
exit /b %SYNC_EXIT%
