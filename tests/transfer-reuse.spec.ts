import { test, expect } from '@playwright/test';
import {
  wantsFreshStockPull,
  wantsContinueOtherZones,
  parseTransferCommand,
  extractZonePrefix,
  isRunIdFromLocalDay,
  resolveSyncReuse,
  resolveReplan,
  summarizePlanByZone,
  remainingPlannedZones,
  filterFilesByTargetZonePrefix,
  filterMoveFilesForImport,
  formatContinueOtherZonesMessage,
  matchesTargetZonePrefix,
} from '../src/services/transfer-reuse.js';
import type { ZoneFile } from '../src/services/move-export-service.js';

const noonBangkokNov25 = new Date('2026-11-25T06:30:00Z'); // 13:30 Asia/Bangkok

test.describe('wantsFreshStockPull / continue', () => {
  test('ordinary per-zone create is not a fresh pull', () => {
    expect(wantsFreshStockPull('สร้างใบย้าย 01U')).toBe(false);
    expect(wantsFreshStockPull('สร้างใบย้าย 02U ต่อเลย')).toBe(false);
    expect(wantsContinueOtherZones('สร้างใบย้ายตำแหน่งอื่นต่อเลยไหม')).toBe(true);
  });

  test('explicit fresh-stock phrases are detected, including สต๊อก/สต็อก spelling', () => {
    expect(wantsFreshStockPull('ดึงสต๊อกใหม่แล้วสร้างใบย้าย')).toBe(true);
    expect(wantsFreshStockPull('ดึงสต็อกใหม่')).toBe(true);
    expect(wantsFreshStockPull('อัปเดตสต๊อกใหม่แล้วคำนวณ')).toBe(true);
    expect(wantsFreshStockPull('ซิงก์ใหม่แล้วสร้างใบย้าย')).toBe(true);
    expect(wantsFreshStockPull('sync ใหม่')).toBe(true);
  });

  test('คำนวณใหม่ alone does not force a stock re-sync', () => {
    expect(wantsFreshStockPull('คำนวณใหม่จากสต๊อกเดิม')).toBe(false);
    expect(wantsFreshStockPull('คำนวณอีกรอบ')).toBe(false);
  });
});

test.describe('extractZonePrefix / parseTransferCommand', () => {
  test('reads 01U / 02U / 3B / F from Thai commands', () => {
    expect(extractZonePrefix('สร้างใบย้าย 01U')).toBe('01U');
    expect(extractZonePrefix('สร้างใบย้าย 02u ให้หน่อย')).toBe('02U');
    expect(extractZonePrefix('ทำใบย้าย 3B')).toBe('3B');
    expect(extractZonePrefix('สร้างใบย้าย F')).toBe('F');
    expect(extractZonePrefix('สร้างใบย้ายต่อเลย')).toBeUndefined();
  });

  test('strips the bot name so "Bot" is not read as a zone', () => {
    expect(extractZonePrefix('@GV Inventory Bot สร้างใบย้าย 02U', 'GV Inventory Bot')).toBe('02U');
  });

  test('fresh-pull wording is not mistaken for a zone token like SYNC', () => {
    const cmd = parseTransferCommand('ดึงสต๊อกใหม่แล้วสร้างใบย้าย 02U');
    expect(cmd.wantsFreshStockPull).toBe(true);
    expect(cmd.targetZonePrefix).toBe('02U');
  });
});

test.describe('isRunIdFromLocalDay / resolveSyncReuse', () => {
  test('combined-sync stamp is UTC: 20261125061354 is 13:13 Bangkok on 25 Nov', () => {
    expect(isRunIdFromLocalDay('20261125061354-QVNP', noonBangkokNov25)).toBe(true);
    expect(isRunIdFromLocalDay('20261124170000-XXXX', noonBangkokNov25)).toBe(true); // 00:00 Bangkok 25 Nov
    expect(isRunIdFromLocalDay('20261124165959-XXXX', noonBangkokNov25)).toBe(false); // 23:59 Bangkok 24 Nov
    expect(isRunIdFromLocalDay('not-a-runid', noonBangkokNov25)).toBe(false);
  });

  test('reuses today\'s run unless the user asked for a fresh pull', () => {
    const today = resolveSyncReuse({
      forceFreshPull: false,
      latestRunId: '20261125061354-QVNP',
      now: noonBangkokNov25,
    });
    expect(today.reuse).toBe(true);
    expect(today.runId).toBe('20261125061354-QVNP');

    const fresh = resolveSyncReuse({
      forceFreshPull: true,
      latestRunId: '20261125061354-QVNP',
      now: noonBangkokNov25,
    });
    expect(fresh.reuse).toBe(false);

    const stale = resolveSyncReuse({
      forceFreshPull: false,
      latestRunId: '20261114072212-CDN1',
      now: noonBangkokNov25,
    });
    expect(stale.reuse).toBe(false);
  });

  test('explicit RUN_ID is reused even if it is not from today', () => {
    const decided = resolveSyncReuse({
      forceFreshPull: false,
      latestRunId: '20261125061354-QVNP',
      explicitRunId: '20261114072212-CDN1',
      now: noonBangkokNov25,
    });
    expect(decided.reuse).toBe(true);
    expect(decided.runId).toBe('20261114072212-CDN1');
  });
});

test.describe('resolveReplan / remaining zones', () => {
  const rows = [
    { status: 'IMPORTED', targetPosition: '01U-01-02', moveQty: 450 },
    { status: 'PLANNED', targetPosition: '02U-02-01', moveQty: 880 },
    { status: 'PLANNED', targetPosition: '02U-03-08', moveQty: 900 },
    { status: 'PLANNED', targetPosition: '3B-10-21', moveQty: 22 },
  ];

  test('after 01U is imported, skip replan and list remaining PLANNED zones', () => {
    const decision = resolveReplan({ existingRows: rows, requestedZone: '02U' });
    expect(decision.skip).toBe(true);

    const summaries = summarizePlanByZone(rows);
    const remaining = remainingPlannedZones(summaries, '01U');
    expect(remaining.map((z) => z.zone)).toEqual(['02U', '3B']);
    expect(remaining[0].plannedLines).toBe(2);
    expect(remaining[0].plannedQty).toBe(1780);
  });

  test('no existing plan means plan every zone once, even if the user named 01U', () => {
    const decision = resolveReplan({ existingRows: [], requestedZone: '01U' });
    expect(decision.skip).toBe(false);
    expect(decision.planZoneFilter).toBeUndefined();
  });

  test('fill in a missing zone from the same snapshot without recomputing others', () => {
    const decision = resolveReplan({ existingRows: rows, requestedZone: 'F' });
    expect(decision.skip).toBe(false);
    expect(decision.planZoneFilter).toBe('F');
  });

  test('FORCE_REPLAN recomputes every zone from the same snapshot', () => {
    const decision = resolveReplan({ existingRows: rows, requestedZone: '02U', forceReplan: true });
    expect(decision.skip).toBe(false);
    expect(decision.planZoneFilter).toBeUndefined();
  });
});

test.describe('filter files by target zone, not source position', () => {
  const files = [
    { zone: 'PC-033', targetRow: '01U-08', rows: [{ targetPosition: '01U-08-03' }] },
    { zone: 'PC-033', targetRow: '02U-02', rows: [{ targetPosition: '02U-02-01' }] },
    { zone: 'PH-001', targetRow: 'F01-02', rows: [{ targetPosition: 'F01-02-11' }] },
  ];

  test('TARGET_ZONE_FILTER=01U keeps only 01U files (MOVE_ZONE_FILTER would have kept both PC-033 files)', () => {
    const filtered = filterFilesByTargetZonePrefix(files, '01U');
    expect(filtered).toHaveLength(1);
    expect(filtered[0].targetRow).toBe('01U-08');
  });

  test('prefix F matches F01/F02/F03 together', () => {
    expect(matchesTargetZonePrefix('F01-02-11', 'F')).toBe(true);
    expect(matchesTargetZonePrefix('01U-08-03', 'F')).toBe(false);
    expect(filterFilesByTargetZonePrefix(files, 'F')).toHaveLength(1);
  });

  test('source + target filters can be combined', () => {
    const asZoneFiles = files as unknown as ZoneFile[];
    const only = filterMoveFilesForImport(asZoneFiles, { sourceZones: ['PC-033'], targetZonePrefix: '02U' });
    expect(only).toHaveLength(1);
    expect(only[0].targetRow).toBe('02U-02');
  });
});

test.describe('continue-other-zones message', () => {
  test('lists remaining zones and tells the user how to continue vs pull fresh stock', () => {
    const text = formatContinueOtherZonesMessage(
      [
        { zone: '02U', plannedLines: 2, importedLines: 0, plannedQty: 2292 },
        { zone: '3B', plannedLines: 1, importedLines: 0, plannedQty: 22 },
      ],
      '20261125061354-QVNP',
      { justFinishedZone: '01U', reusedSync: true },
    );
    expect(text).toContain('20261125061354-QVNP');
    expect(text).toContain('โซน 01U เสร็จแล้ว');
    expect(text).toContain('02U: 2 รายการ');
    expect(text).toContain('3B: 1 รายการ');
    expect(text).toContain('สร้างใบย้าย 02U');
    expect(text).toContain('ต่อเลย');
    expect(text).toContain('ดึงสต๊อกใหม่แล้วสร้างใบย้าย');
    expect(text).not.toContain('ดึงสต๊อกใหม่แล้วคำนวณอีกรอบ');
  });

  test('empty remaining list yields no offer', () => {
    expect(formatContinueOtherZonesMessage([], '20261125061354-QVNP')).toBe('');
  });
});
