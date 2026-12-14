import 'dotenv/config';
import { SheetsClient } from '../src/sheets/sheets-client.js';
import { getLatestSuccessfulRunId, readRowsForRunId } from '../src/services/run-data.js';
import { validateSync } from '../src/services/validate-sync.js';
import { planMoves } from '../src/services/transfer-plan-service.js';
import { resolveReplan, summarizePlanByZone } from '../src/services/transfer-reuse.js';
import { logger } from '../src/utils/logger.js';

const SHEET_TRANSFER_PLAN = process.env.SHEET_TRANSFER_PLAN ?? 'DB_TRANSFER_PLAN';

/**
 * Optional manual override for one run — e.g. `TARGET_ZONE_FILTER=F npm run
 * plan:moves` plans only zone F (F01+F02+F03, prefix match). Same underlying
 * filter the LINE command-bot's per-zone trigger uses (see
 * computeReplenishmentCandidates in transfer-plan-service.ts); exposed here
 * too so a one-off/manual planning run doesn't need the LINE bot running.
 * Leave unset for normal use — every zone gets planned, same as before this
 * existed.
 *
 * As of 2026-11-25 this script reuses an existing plan for the current runId
 * instead of recomputing, unless FORCE_REPLAN=true or the requested zone has
 * no rows yet (fill-in from the same snapshot). It never syncs stock — run
 * `npm run sync:bigseller` only when a fresh pull is explicitly requested.
 */
const TARGET_ZONE_FILTER = process.env.TARGET_ZONE_FILTER?.trim() || undefined;
const FORCE_REPLAN = (process.env.FORCE_REPLAN ?? 'false').toLowerCase() === 'true';

function printZoneSummary(runId: string, rows: Array<{ status?: string; targetPosition?: string; targetZone?: string; moveQty?: string | number }>): void {
  const summaries = summarizePlanByZone(rows);
  if (summaries.length === 0) {
    console.log(`runId ${runId}: ยังไม่มีแถวในแผน`);
    return;
  }
  console.log(`runId ${runId}: สรุปแผนตามโซน`);
  for (const zone of summaries) {
    console.log(`- ${zone.zone}: PLANNED ${zone.plannedLines} รายการ (${zone.plannedQty} ชิ้น), IMPORTED ${zone.importedLines} รายการ`);
  }
  const remaining = summaries.filter((z) => z.plannedLines > 0).map((z) => z.zone);
  if (remaining.length > 0) {
    console.log(`โซนที่ยังค้าง: ${remaining.join(', ')} — นำเข้าเฉพาะโซนด้วย TARGET_ZONE_FILTER=<โซน> npm run import:moves (อย่าดึงสต๊อกใหม่ถ้ายังใช้รอบนี้)`);
  } else {
    console.log('ไม่มีแถว PLANNED ค้าง — ถ้าต้องการคำนวณใหม่จากสต๊อกชุดเดิมใช้ FORCE_REPLAN=true / ถ้าต้องการสต๊อกใหม่ให้รัน npm run sync:bigseller ก่อน');
  }
}

/** Phase 3+4+5. Re-validates the sync before planning — a plan must never be built from data that hasn't passed Phase 2. */
async function main() {
  const sheetsClient = await SheetsClient.create();
  const runId = await getLatestSuccessfulRunId(sheetsClient);

  const validation = await validateSync(sheetsClient, runId);
  if (!validation.ok) {
    console.error(`[FAIL] runId ${runId} ไม่ผ่าน validate:sync — รัน "npm run validate:sync" เพื่อดูรายละเอียด`);
    process.exit(1);
  }

  const existingRows = await readRowsForRunId(sheetsClient, SHEET_TRANSFER_PLAN, runId);
  const decision = resolveReplan({
    existingRows,
    requestedZone: TARGET_ZONE_FILTER,
    forceReplan: FORCE_REPLAN,
  });
  console.log(decision.reason);

  if (decision.skip) {
    printZoneSummary(runId, existingRows);
    await logger.info(`plan:moves skipped recompute for runId ${runId}${TARGET_ZONE_FILTER ? ` (TARGET_ZONE_FILTER=${TARGET_ZONE_FILTER})` : ''}`);
    return;
  }

  if (decision.planZoneFilter) {
    console.log(`TARGET_ZONE_FILTER=${decision.planZoneFilter} — วางแผนเฉพาะโซนนี้จากสต๊อกชุดเดิม`);
  } else if (TARGET_ZONE_FILTER && !FORCE_REPLAN) {
    console.log(`จะวางแผนทุกโซนครั้งเดียวจากสต๊อกรอบนี้ (คำสั่งระบุ ${TARGET_ZONE_FILTER} แต่ยังไม่มีแผน — คำนวณครบไว้ให้สร้างโซนอื่นต่อได้โดยไม่ต้องคำนวณซ้ำ)`);
  }

  const { plan, exceptions } = await planMoves(sheetsClient, runId, decision.planZoneFilter);
  console.log(`runId ${runId}: สร้างแผนย้าย ${plan.length} รายการ, ข้อยกเว้น ${exceptions.length} รายการ`);
  const refreshed = await readRowsForRunId(sheetsClient, SHEET_TRANSFER_PLAN, runId);
  printZoneSummary(runId, refreshed);
  await logger.info(`plan:moves complete for runId ${runId} — ${plan.length} plan rows, ${exceptions.length} exceptions${decision.planZoneFilter ? ` (TARGET_ZONE_FILTER=${decision.planZoneFilter})` : ''}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
