import 'dotenv/config';
import { SheetsClient } from '../src/sheets/sheets-client.js';
import { getLatestSuccessfulRunId, readRowsForRunId } from '../src/services/run-data.js';
import { isRunIdFromLocalDay, remainingPlannedZones, summarizePlanByZone } from '../src/services/transfer-reuse.js';

const SHEET_TRANSFER_PLAN = process.env.SHEET_TRANSFER_PLAN ?? 'DB_TRANSFER_PLAN';

/**
 * Read-only: shows the latest combined-sync runId and which zones still have
 * PLANNED rows. Does not sync, plan, export, or import.
 */
async function main() {
  const sheetsClient = await SheetsClient.create();
  const runId = await getLatestSuccessfulRunId(sheetsClient);
  const today = isRunIdFromLocalDay(runId);
  console.log(`runId ล่าสุด: ${runId} (${today ? 'รอบวันนี้ — ใช้ต่อได้โดยไม่ต้องดึงสต๊อกใหม่' : 'ไม่ใช่รอบวันนี้ — ดึงสต๊อกใหม่เฉพาะเมื่อสั่งชัดเจน'})`);

  const rows = await readRowsForRunId(sheetsClient, SHEET_TRANSFER_PLAN, runId);
  const summaries = summarizePlanByZone(rows);
  if (summaries.length === 0) {
    console.log('ยังไม่มีแผนของรอบนี้ — รัน npm run plan:moves เพื่อคำนวณครั้งเดียวทุกโซน');
    return;
  }

  for (const zone of summaries) {
    console.log(`- ${zone.zone}: PLANNED ${zone.plannedLines} รายการ (${zone.plannedQty} ชิ้น), IMPORTED ${zone.importedLines} รายการ`);
  }

  const leftover = remainingPlannedZones(summaries);
  if (leftover.length > 0) {
    console.log(`จะสร้างใบย้ายตำแหน่งอื่นต่อจากรอบนี้: TARGET_ZONE_FILTER=${leftover[0].zone} npm run import:moves`);
    console.log('หรือไม่ใส่ตัวกรองเพื่อนำเข้าโซนที่ค้างทั้งหมด — อย่าดึงสต๊อกใหม่ถ้ายังใช้รอบนี้');
  } else {
    console.log('ไม่มีแถว PLANNED ค้างในรอบนี้');
    console.log('ถ้าต้องการดึงสต๊อกมาอัปเดตใหม่แล้วคำนวณใหม่: npm run sync:bigseller แล้วค่อย npm run plan:moves');
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
