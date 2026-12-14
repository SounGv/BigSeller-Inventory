import 'dotenv/config';
import { SheetsClient } from '../src/sheets/sheets-client.js';
import { getLatestSuccessfulRunId, readRowsForRunId } from '../src/services/run-data.js';
import { exportMoveFiles } from '../src/services/move-export-service.js';
import { validateMoveFiles } from '../src/services/move-validation-service.js';
import { importFiles, updateTransferPlanStatus } from '../src/services/import-moves-service.js';
import { notifyTransferBillCreated } from '../src/services/line-notify-service.js';
import { recordPendingDocuments, sendTrackingPrompt } from '../src/services/transfer-tracking-service.js';
import { filterMoveFilesForImport, formatContinueOtherZonesMessage, remainingPlannedZones, summarizePlanByZone } from '../src/services/transfer-reuse.js';
import { logger } from '../src/utils/logger.js';

const WAREHOUSE_NAME = process.env.INVENTORY_WAREHOUSE_NAME ?? 'STOCK_5';
const SHEET_TRANSFER_PLAN = process.env.SHEET_TRANSFER_PLAN ?? 'DB_TRANSFER_PLAN';

/**
 * Phase 9, real mode. Gated by `AUTO_IMPORT=true` — with it unset/false this
 * refuses to run at all. This is the one step in the whole pipeline that
 * creates real, live transfer documents in BigSeller with no undo through the
 * UI. The actual upload/remark/document-tracking logic lives in
 * src/services/import-moves-service.ts — shared with the LINE command-bot
 * (src/services/transfer-command-service.ts) so both entry points run the
 * exact same, live-debugged behavior.
 *
 * TARGET_ZONE_FILTER (optional, e.g. 01U) imports only files whose target
 * pick positions match that prefix, leaving other PLANNED rows for a later
 * command on the same runId. MOVE_ZONE_FILTER still filters by source
 * position (historical name: the ZoneFile.zone field is the source bin).
 */
async function main() {
  const autoImport = (process.env.AUTO_IMPORT ?? 'false').toLowerCase() === 'true';
  if (!autoImport) {
    console.error('[REFUSED] AUTO_IMPORT ไม่ได้ตั้งเป็น true — จะไม่นำเข้าจริง ใช้ "npm run preview:moves" เพื่อดูตัวอย่างก่อน');
    process.exit(1);
  }

  const sheetsClient = await SheetsClient.create();
  const runId = await getLatestSuccessfulRunId(sheetsClient);
  const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');

  const allFiles = await exportMoveFiles(sheetsClient, runId, dateStamp);
  // Still validated as the FULL set (never validate only a subset) — a
  // problem in a zone you're not importing right now is still worth knowing
  // about before it's your turn to import it.
  const validation = await validateMoveFiles(allFiles);
  if (!validation.ok) {
    console.error('[REFUSED] ไฟล์ยังไม่ผ่านการตรวจสอบ — รัน "npm run validate:moves" เพื่อดูรายละเอียด');
    process.exit(1);
  }

  const sourceFilter = (process.env.MOVE_ZONE_FILTER ?? '').split(',').map((z) => z.trim()).filter(Boolean);
  const targetZoneFilter = process.env.TARGET_ZONE_FILTER?.trim() || undefined;
  const files = filterMoveFilesForImport(allFiles, { sourceZones: sourceFilter, targetZonePrefix: targetZoneFilter });
  if (sourceFilter.length > 0 || targetZoneFilter) {
    const bits = [
      sourceFilter.length > 0 ? `MOVE_ZONE_FILTER=${sourceFilter.join(',')}` : '',
      targetZoneFilter ? `TARGET_ZONE_FILTER=${targetZoneFilter}` : '',
    ].filter(Boolean);
    console.log(`${bits.join(' ')} — นำเข้าเฉพาะ ${files.length}/${allFiles.length} ไฟล์`);
    if (files.length === 0) {
      console.error(`[REFUSED] ไม่พบไฟล์ที่ตรงกับตัวกรอง (${bits.join(', ')})`);
      process.exit(1);
    }
  }

  const { results, documents } = await importFiles(sheetsClient, runId, files, WAREHOUSE_NAME);
  await updateTransferPlanStatus(sheetsClient, results);

  const failed = results.filter((r) => !r.ok);
  const succeededFiles = results.length - failed.length;
  console.log(`runId ${runId}: นำเข้าสำเร็จ ${succeededFiles}/${results.length} ไฟล์`);
  await logger.info(`import:moves complete for runId ${runId} — ${succeededFiles}/${results.length} succeeded`);

  const leftovers = remainingPlannedZones(
    summarizePlanByZone(await readRowsForRunId(sheetsClient, SHEET_TRANSFER_PLAN, runId)),
    targetZoneFilter,
  );
  if (leftovers.length > 0) {
    console.log(formatContinueOtherZonesMessage(leftovers, runId, { justFinishedZone: targetZoneFilter }));
  }

  // Notify only once real transfer documents actually exist to act on — never
  // tag the whole team over a run that created nothing. One message per
  // runId, not per document — see line-notify-service.ts for why.
  if (succeededFiles > 0) {
    const succeededRows = results.filter((r) => r.ok).flatMap((r) => r.rows);
    const skuCount = new Set(succeededRows.map((r) => r.sku)).size;
    const totalMoveQty = succeededRows.reduce((sum, r) => sum + r.moveQty, 0);
    const runDateTime = new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date());

    await notifyTransferBillCreated(sheetsClient, {
      runId,
      runDateTime,
      warehouse: WAREHOUSE_NAME,
      skuCount,
      moveRowCount: succeededRows.length,
      totalMoveQty,
      documents,
    });

    // Per explicit user request (2026-11-19): offer per-run status tracking
    // right after the creation report — see transfer-tracking-service.ts.
    await recordPendingDocuments(sheetsClient, runId, documents);
    await sendTrackingPrompt(runId, documents.length);
  }

  if (failed.length > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
