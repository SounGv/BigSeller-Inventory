import { SheetsClient } from '../sheets/sheets-client.js';
import { withBigSellerPage } from '../utils/browser-runner.js';
import { syncBigSeller } from './sync-service.js';
import { validateSync } from './validate-sync.js';
import { planMoves } from './transfer-plan-service.js';
import { exportMoveFiles } from './move-export-service.js';
import { validateMoveFiles } from './move-validation-service.js';
import { importFiles, updateTransferPlanStatus } from './import-moves-service.js';
import { notifyTransferBillCreated, type DocumentInfo } from './line-notify-service.js';
import { recordPendingDocuments, sendTrackingPrompt } from './transfer-tracking-service.js';
import { getLatestSuccessfulRunId, readRowsForRunId } from './run-data.js';
import {
  filterMoveFilesForImport,
  formatContinueOtherZonesMessage,
  matchesTargetZonePrefix,
  remainingPlannedZones,
  resolveReplan,
  resolveSyncReuse,
  summarizePlanByZone,
  type ZonePlanSummary,
} from './transfer-reuse.js';
import { logger } from '../utils/logger.js';

const WAREHOUSE_NAME = process.env.INVENTORY_WAREHOUSE_NAME ?? 'STOCK_5';
const SHEET_TRANSFER_PLAN = process.env.SHEET_TRANSFER_PLAN ?? 'DB_TRANSFER_PLAN';

export type PipelineStage = 'gate' | 'sync' | 'validate-sync' | 'plan' | 'export' | 'validate-moves' | 'import' | 'done';

export interface PipelineOutcome {
  ok: boolean;
  stage: PipelineStage;
  message: string;
  runId?: string;
  succeededFiles?: number;
  totalFiles?: number;
  documents?: DocumentInfo[];
  reusedSync?: boolean;
  skippedPlan?: boolean;
  continueOffer?: string;
  remainingZones?: ZonePlanSummary[];
}

export interface TransferPipelineOptions {
  targetZonePrefix?: string;
  forceFreshPull?: boolean;
}

function describeError(error: unknown): string {
  if (error instanceof Error && error.name === 'SessionExpiredError') {
    return 'BigSeller session หมดอายุระหว่างทำงาน — ต้องให้พนักงานที่มีสิทธิ์รัน "npm run login:bigseller" เพื่อล็อกอินใหม่ก่อน แล้วค่อยสั่งงานอีกครั้ง';
  }
  return error instanceof Error ? error.message : String(error);
}

function envFlag(name: string): boolean {
  return (process.env[name] ?? 'false').toLowerCase() === 'true';
}

/**
 * End-to-end Phase 1-9, run in one shot for the LINE command-bot
 * (scripts/line-command-bot.ts): sync -> validate -> plan -> export ->
 * validate -> import. Mirrors the sequence of the separate `npm run`
 * scripts exactly (see scripts/plan-moves.ts, export-moves.ts,
 * validate-moves.ts, import-moves.ts) so a staff member watching the Google
 * Sheet sees the identical trail either way — the only difference is that
 * here every phase runs inside one process instead of one per `npm run`
 * invocation, because a LINE command has to produce one final answer.
 *
 * Never throws — every failure mode returns a PipelineOutcome with ok:false
 * so the caller can always push a status message back to the group instead
 * of leaving staff wondering whether anything happened.
 *
 * `targetZonePrefix` (optional, e.g. "02U") restricts which TARGET positions
 * get imported on this command. A combined sync from today is reused instead
 * of calling syncBigSeller again, and an existing plan for that runId is
 * reused instead of recomputing, unless the caller sets forceFreshPull
 * (or FORCE_SYNC=true). The first plan of a run covers every zone so later
 * zone commands can import from the same snapshot. See transfer-reuse.ts.
 */
export async function runFullTransferPipeline(
  sheetsClient: SheetsClient,
  targetZonePrefixOrOptions?: string | TransferPipelineOptions,
): Promise<PipelineOutcome> {
  const options: TransferPipelineOptions = typeof targetZonePrefixOrOptions === 'string' || targetZonePrefixOrOptions === undefined
    ? { targetZonePrefix: targetZonePrefixOrOptions }
    : targetZonePrefixOrOptions;
  const targetZonePrefix = options.targetZonePrefix?.trim() || undefined;
  const forceFreshPull = options.forceFreshPull === true || envFlag('FORCE_SYNC');
  const forceReplan = envFlag('FORCE_REPLAN');

  const autoImport = envFlag('AUTO_IMPORT');
  if (!autoImport) {
    return {
      ok: false,
      stage: 'gate',
      message: 'ระบบปิดการนำเข้าอัตโนมัติอยู่ (AUTO_IMPORT=false) — ต้องให้แอดมินเปิดค่านี้ใน .env ก่อนจึงจะสั่งสร้างใบย้ายผ่าน LINE ได้',
    };
  }

  let runId: string;
  let reusedSync = false;
  try {
    let latest: string | undefined;
    try {
      latest = await getLatestSuccessfulRunId(sheetsClient);
    } catch {
      latest = undefined;
    }
    const syncDecision = resolveSyncReuse({
      forceFreshPull,
      latestRunId: latest,
      explicitRunId: process.env.RUN_ID,
    });
    if (syncDecision.reuse && syncDecision.runId) {
      runId = syncDecision.runId;
      reusedSync = true;
      await logger.info(`transfer pipeline: ${syncDecision.reason}`);
    } else {
      await logger.info(`transfer pipeline: ${syncDecision.reason}`);
      const syncResult = await withBigSellerPage('bigseller-sync', (page) => syncBigSeller(page, sheetsClient));
      runId = syncResult.runId;
    }
  } catch (error) {
    return { ok: false, stage: 'sync', message: describeError(error) };
  }

  const validation = await validateSync(sheetsClient, runId).catch((error) => ({ ok: false as const, problems: [describeError(error)] }));
  if (!validation.ok) {
    return { ok: false, stage: 'validate-sync', runId, reusedSync, message: validation.problems.join('; ') };
  }

  let skippedPlan = false;
  let plan: Array<{ targetPosition?: string }>;
  try {
    const existingRows = await readRowsForRunId(sheetsClient, SHEET_TRANSFER_PLAN, runId);
    const replan = resolveReplan({ existingRows, requestedZone: targetZonePrefix, forceReplan });
    if (replan.skip) {
      skippedPlan = true;
      plan = existingRows.filter((row) => row.status === 'PLANNED');
      await logger.info(`transfer pipeline: ${replan.reason}`);
    } else {
      await logger.info(`transfer pipeline: ${replan.reason}`);
      ({ plan } = await planMoves(sheetsClient, runId, replan.planZoneFilter));
    }
  } catch (error) {
    return { ok: false, stage: 'plan', runId, reusedSync, skippedPlan, message: describeError(error) };
  }

  const plannedForRequest = targetZonePrefix
    ? plan.filter((row) => matchesTargetZonePrefix(row.targetPosition ?? '', targetZonePrefix))
    : plan;
  if (plannedForRequest.length === 0) {
    const leftovers = await listRemaining(sheetsClient, runId, targetZonePrefix);
    const zoneNote = targetZonePrefix ? `ในโซน ${targetZonePrefix} ` : '';
    const continueOffer = leftovers.length > 0
      ? formatContinueOtherZonesMessage(leftovers, runId, { reusedSync, justFinishedZone: targetZonePrefix })
      : undefined;
    return {
      ok: true,
      stage: 'done',
      runId,
      reusedSync,
      skippedPlan,
      succeededFiles: 0,
      totalFiles: 0,
      remainingZones: leftovers,
      continueOffer,
      message: leftovers.length > 0
        ? `ไม่มีรายการค้างที่ต้องสร้างใบ${zoneNote}ในรอบนี้`
        : `ตรวจสอบแล้ว — ไม่มีตำแหน่ง${zoneNote}ที่ต้องเติมสต็อกในรอบนี้ ไม่ได้สร้างใบย้ายใดๆ`,
    };
  }

  const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  let allFiles;
  try {
    allFiles = await exportMoveFiles(sheetsClient, runId, dateStamp);
  } catch (error) {
    return { ok: false, stage: 'export', runId, reusedSync, skippedPlan, message: describeError(error) };
  }

  const moveValidation = await validateMoveFiles(allFiles);
  if (!moveValidation.ok) {
    return { ok: false, stage: 'validate-moves', runId, reusedSync, skippedPlan, message: moveValidation.problems.slice(0, 10).join('; ') };
  }

  const files = filterMoveFilesForImport(allFiles, { targetZonePrefix });
  if (files.length === 0) {
    const leftovers = await listRemaining(sheetsClient, runId, targetZonePrefix);
    const continueOffer = leftovers.length > 0
      ? formatContinueOtherZonesMessage(leftovers, runId, { reusedSync, justFinishedZone: targetZonePrefix })
      : undefined;
    return {
      ok: true,
      stage: 'done',
      runId,
      reusedSync,
      skippedPlan,
      succeededFiles: 0,
      totalFiles: 0,
      remainingZones: leftovers,
      continueOffer,
      message: `ไม่มีไฟล์นำเข้าสำหรับโซน ${targetZonePrefix} ในแผนรอบนี้`,
    };
  }

  let results, documents: DocumentInfo[];
  try {
    ({ results, documents } = await importFiles(sheetsClient, runId, files, WAREHOUSE_NAME));
  } catch (error) {
    return { ok: false, stage: 'import', runId, reusedSync, skippedPlan, message: describeError(error) };
  }

  await updateTransferPlanStatus(sheetsClient, results);
  await logger.info(`line-command-bot: import complete for runId ${runId} — ${results.filter((r) => r.ok).length}/${results.length} succeeded`);

  const failed = results.filter((r) => !r.ok);
  const succeededFiles = results.length - failed.length;
  const leftovers = await listRemaining(sheetsClient, runId, targetZonePrefix);
  const continueOffer = leftovers.length > 0
    ? formatContinueOtherZonesMessage(leftovers, runId, { reusedSync, justFinishedZone: targetZonePrefix })
    : undefined;

  if (succeededFiles > 0) {
    const succeededRows = results.filter((r) => r.ok).flatMap((r) => r.rows);
    const skuCount = new Set(succeededRows.map((r) => r.sku)).size;
    const totalMoveQty = succeededRows.reduce((sum, r) => sum + r.moveQty, 0);
    const runDateTime = new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date());

    // This already pushes the full P1-P4 breakdown to the group — the
    // "แจ้งกลับในกลุ่มเมื่อทำเสร็จ" requirement for the success case is
    // satisfied here, not by a second message from the bot itself.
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
    // right after the creation report, not on by default — see
    // transfer-tracking-service.ts. Recorded regardless of LINE being
    // enabled so a later `npm run check:transfer-status` always has
    // something real to query, even if no one ever answers the prompt.
    await recordPendingDocuments(sheetsClient, runId, documents);
    await sendTrackingPrompt(runId, documents.length);

    return {
      ok: failed.length === 0,
      stage: 'done',
      runId,
      reusedSync,
      skippedPlan,
      succeededFiles,
      totalFiles: results.length,
      documents,
      remainingZones: leftovers,
      continueOffer,
      message: `นำเข้าสำเร็จ ${succeededFiles}/${results.length} ไฟล์`,
    };
  }

  return {
    ok: false,
    stage: 'import',
    runId,
    reusedSync,
    skippedPlan,
    succeededFiles: 0,
    totalFiles: results.length,
    remainingZones: leftovers,
    continueOffer,
    message: `นำเข้าไม่สำเร็จเลยทั้ง ${results.length} ไฟล์ — ดูรายละเอียดใน ERROR_LOG`,
  };
}

async function listRemaining(sheetsClient: SheetsClient, runId: string, justFinishedZone?: string): Promise<ZonePlanSummary[]> {
  const rows = await readRowsForRunId(sheetsClient, SHEET_TRANSFER_PLAN, runId);
  return remainingPlannedZones(summarizePlanByZone(rows), justFinishedZone);
}
