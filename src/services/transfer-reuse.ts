import type { ZoneFile } from './move-export-service.js';

/**
 * Reuse-today's-sync / don't-recompute helpers for the transfer pipeline.
 * Added 2026-11-25: once a combined stock sync has been pulled and a plan
 * compared, creating move docs for another zone must reuse that same runId
 * instead of re-syncing or recomputing. A fresh pull happens only when the
 * user (or FORCE_SYNC=true) explicitly asks for one.
 */

export const FRESH_STOCK_PATTERNS: readonly RegExp[] = [
  /ดึงสต็?[๊็]อกใหม่/,
  /ดึงสต็?[๊็]อกมาอั[ปพ]เด[ตท]ใหม่/,
  /อั[ปพ]เด[ตท]สต็?[๊็]อกใหม่/,
  /อัพเดทสต็?[๊็]อกใหม่/,
  /ซิงก์ใหม่/,
  /ซิงค์ใหม่/,
  /sync\s*ใหม่/i,
  /ดึงใหม่แล้ว/,
];

/** Tokens that look alphanumeric but are not a warehouse zone prefix. */
const RESERVED_ZONE_TOKENS = new Set([
  'FORCE',
  'SYNC',
  'TRUE',
  'FALSE',
  'STOCK',
  'STOCK5',
  'BOT',
  'LINE',
  'RUN',
  'RUNID',
  'AUTO',
  'GV',
  'IMPORT',
  'EXPORT',
  'PLAN',
  'MOVE',
  'MOVES',
]);

export interface TransferCommand {
  wantsFreshStockPull: boolean;
  wantsContinue: boolean;
  targetZonePrefix?: string;
}

export interface ZonePlanSummary {
  zone: string;
  plannedLines: number;
  importedLines: number;
  plannedQty: number;
}

export interface SyncReuseDecision {
  reuse: boolean;
  runId?: string;
  reason: string;
}

export interface ReplanDecision {
  skip: boolean;
  /** When skip is false, pass this to planMoves (undefined = plan every zone). */
  planZoneFilter?: string;
  reason: string;
}

export function wantsFreshStockPull(text: string): boolean {
  return FRESH_STOCK_PATTERNS.some((re) => re.test(text));
}

export function wantsContinueOtherZones(text: string): boolean {
  return /ต่อเลย|สร้างต่อ|โซนอื่น|ตำแหน่งอื่น/.test(text);
}

/**
 * Same matching rule as computeReplenishmentCandidates: `startsWith` against
 * `position.split('-')[0]`, so "F" covers F01+F02+F03.
 */
export function matchesTargetZonePrefix(position: string, prefix?: string): boolean {
  if (!prefix) return true;
  return position.split('-')[0].toUpperCase().startsWith(prefix.trim().toUpperCase());
}

export function parseRunIdTimestamp(runId: string): Date | undefined {
  const match = runId.trim().match(/^(\d{14})/);
  if (!match) return undefined;
  const s = match[1];
  const utc = new Date(Date.UTC(
    Number(s.slice(0, 4)),
    Number(s.slice(4, 6)) - 1,
    Number(s.slice(6, 8)),
    Number(s.slice(8, 10)),
    Number(s.slice(10, 12)),
    Number(s.slice(12, 14)),
  ));
  return Number.isNaN(utc.getTime()) ? undefined : utc;
}

/** Combined-sync runIds are stamped in UTC (`generateRunId` uses toISOString). */
export function isRunIdFromLocalDay(
  runId: string,
  now: Date = new Date(),
  timeZone = 'Asia/Bangkok',
): boolean {
  const stamped = parseRunIdTimestamp(runId);
  if (!stamped) return false;
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  return fmt.format(stamped) === fmt.format(now);
}

export function resolveSyncReuse(opts: {
  forceFreshPull: boolean;
  latestRunId?: string | null;
  explicitRunId?: string | null;
  now?: Date;
  timeZone?: string;
}): SyncReuseDecision {
  if (opts.forceFreshPull) {
    return { reuse: false, reason: 'ผู้ใช้สั่งดึงสต๊อกใหม่ — จะซิงก์และคำนวณใหม่' };
  }
  const explicit = opts.explicitRunId?.trim();
  if (explicit) {
    return { reuse: true, runId: explicit, reason: `ใช้ RUN_ID ที่ระบุไว้แล้ว (${explicit}) ไม่ดึงสต๊อกใหม่` };
  }
  const latest = opts.latestRunId?.trim();
  if (latest && isRunIdFromLocalDay(latest, opts.now, opts.timeZone)) {
    return { reuse: true, runId: latest, reason: `ใช้สต๊อกรอบวันนี้ ${latest} ที่ดึงไว้แล้ว ไม่ดึงใหม่และไม่คำนวณซ้ำถ้ามีแผนแล้ว` };
  }
  if (latest) {
    return { reuse: false, runId: latest, reason: `รอบล่าสุด ${latest} ไม่ใช่รอบวันนี้ — จะซิงก์สต๊อกใหม่ก่อนสร้างใบย้าย` };
  }
  return { reuse: false, reason: 'ยังไม่มีรอบซิงก์สำเร็จ — จะซิงก์สต๊อกก่อนสร้างใบย้าย' };
}

export function summarizePlanByZone(
  rows: Array<{ status?: string; targetPosition?: string; targetZone?: string; moveQty?: string | number }>,
): ZonePlanSummary[] {
  const map = new Map<string, ZonePlanSummary>();
  for (const row of rows) {
    const zone = (row.targetPosition?.split('-')[0] || row.targetZone || '').toUpperCase();
    if (!zone) continue;
    const entry = map.get(zone) ?? { zone, plannedLines: 0, importedLines: 0, plannedQty: 0 };
    const status = (row.status ?? '').toUpperCase();
    const qty = Number(row.moveQty) || 0;
    if (status === 'PLANNED') {
      entry.plannedLines += 1;
      entry.plannedQty += qty;
    } else if (status === 'IMPORTED') {
      entry.importedLines += 1;
    }
    map.set(zone, entry);
  }
  return [...map.values()].sort((a, b) => a.zone.localeCompare(b.zone));
}

export function remainingPlannedZones(summaries: ZonePlanSummary[], excludePrefix?: string): ZonePlanSummary[] {
  return summaries.filter((s) => s.plannedLines > 0 && !matchesTargetZonePrefix(s.zone, excludePrefix));
}

export function resolveReplan(opts: {
  existingRows: Array<{ status?: string; targetPosition?: string; targetZone?: string; moveQty?: string | number }>;
  requestedZone?: string;
  forceReplan?: boolean;
}): ReplanDecision {
  if (opts.forceReplan) {
    return {
      skip: false,
      planZoneFilter: undefined,
      reason: 'FORCE_REPLAN — จะคำนวณแผนใหม่จากสต๊อกชุดเดิม (ไม่ดึงสต๊อกใหม่)',
    };
  }
  const summaries = summarizePlanByZone(opts.existingRows);
  if (summaries.length === 0) {
    return {
      skip: false,
      planZoneFilter: undefined,
      reason: 'ยังไม่มีแผนของรอบนี้ — จะคำนวณทุกโซนจากสต๊อกชุดนี้ครั้งเดียว',
    };
  }
  const requested = opts.requestedZone?.trim();
  if (requested) {
    const matching = summaries.filter((s) => matchesTargetZonePrefix(s.zone, requested));
    const hasAny = matching.some((s) => s.plannedLines + s.importedLines > 0);
    if (hasAny) {
      return {
        skip: true,
        reason: `มีแผนโซน ${requested.toUpperCase()} ในรอบนี้อยู่แล้ว — ไม่คำนวณซ้ำ จะใช้แถว PLANNED ที่ค้างอยู่`,
      };
    }
    return {
      skip: false,
      planZoneFilter: requested,
      reason: `รอบนี้มีแผนโซนอื่นแล้ว แต่ยังไม่มีโซน ${requested.toUpperCase()} — จะคำนวณเฉพาะโซนนี้จากสต๊อกชุดเดิม`,
    };
  }
  return {
    skip: true,
    reason: 'มีแผนของรอบนี้อยู่แล้ว — ไม่คำนวณซ้ำ จะใช้แถว PLANNED ที่ค้างอยู่',
  };
}

export function filterFilesByTargetZonePrefix<T extends { targetRow?: string; rows?: Array<{ targetPosition?: string; targetZone?: string }> }>(
  files: T[],
  prefix?: string,
): T[] {
  if (!prefix) return files;
  return files.filter((file) => {
    if (file.targetRow && matchesTargetZonePrefix(file.targetRow, prefix)) return true;
    return (file.rows ?? []).some((row) =>
      matchesTargetZonePrefix(row.targetPosition || row.targetZone || '', prefix),
    );
  });
}

export function filterMoveFilesForImport(
  files: ZoneFile[],
  opts: { sourceZones?: string[]; targetZonePrefix?: string } = {},
): ZoneFile[] {
  let out: ZoneFile[] = files;
  const sourceZones = (opts.sourceZones ?? []).map((z) => z.trim()).filter(Boolean);
  if (sourceZones.length > 0) {
    const set = new Set(sourceZones);
    out = out.filter((f) => set.has(f.zone));
  }
  return filterFilesByTargetZonePrefix(out, opts.targetZonePrefix);
}

export function formatContinueOtherZonesMessage(
  remaining: ZonePlanSummary[],
  runId: string,
  opts: { reusedSync?: boolean; justFinishedZone?: string } = {},
): string {
  if (remaining.length === 0) return '';
  const lines: string[] = [];
  lines.push(`สต๊อกรอบ ${runId} ดึงลงชีตและคำนวณครบแล้ว — ไม่ได้ดึงหรือคำนวณใหม่`);
  if (opts.justFinishedZone) {
    lines.push(`โซน ${opts.justFinishedZone} เสร็จแล้ว`);
  }
  lines.push('โซนที่ยังมีแผนค้าง (ยังไม่ได้สร้างใบ):');
  for (const z of remaining) {
    lines.push(`- ${z.zone}: ${z.plannedLines} รายการ (${z.plannedQty} ชิ้น)`);
  }
  lines.push('');
  lines.push('จะสร้างใบย้ายตำแหน่งอื่นต่อเลยไหม?');
  lines.push(`พิมพ์ "สร้างใบย้าย ${remaining[0].zone}" เพื่อทำโซนถัดไป หรือพิมพ์ "สร้างใบย้าย" / "ต่อเลย" เพื่อสร้างโซนที่เหลือทั้งหมดจากข้อมูลชุดนี้`);
  lines.push('ถ้าต้องการดึงสต๊อกมาอัปเดตใหม่แล้วคำนวณใหม่ ให้พิมพ์ชัดเจน เช่น "ดึงสต๊อกใหม่แล้วสร้างใบย้าย"');
  return lines.join('\n');
}

/**
 * Pulls an optional zone-code token (e.g. "02U", "3B", "F") out of a command
 * like "สร้างใบย้าย 02U ให้หน่อย". Skips reserved English tokens so a phrase
 * like "ดึงสต๊อกใหม่แล้วสร้างใบย้าย" is not mistaken for a zone named SYNC.
 */
export function extractZonePrefix(text: string, botName = ''): string | undefined {
  const withoutBotName = botName ? text.split(botName).join(' ') : text;
  const tokens = withoutBotName.toUpperCase().match(/[A-Z0-9]{1,6}/g) ?? [];
  const zones = tokens.filter((token) => {
    if (RESERVED_ZONE_TOKENS.has(token)) return false;
    return /^\d/.test(token) || /^[A-Z]{1,3}\d/.test(token) || token === 'F' || ['CW', 'CB', 'CR', 'CY'].includes(token);
  });
  return zones[0];
}

export function parseTransferCommand(text: string, botName = ''): TransferCommand {
  return {
    wantsFreshStockPull: wantsFreshStockPull(text),
    wantsContinue: wantsContinueOtherZones(text),
    targetZonePrefix: extractZonePrefix(text, botName),
  };
}
