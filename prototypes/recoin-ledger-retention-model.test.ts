/**
 * Synthetic RECOIN ledger retention and anti-gaming model.
 *
 * This does not inspect or mutate the live RECOIN ledger. It demonstrates why
 * a bounded display page must not also be the accounting/idempotency authority.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

type Entry = { key: string; day: string; amount: number };

function legacyBoundedLedger(entries: Entry[]): Entry[] {
  return entries.slice(0, 300);
}

class FullLedgerAuthority {
  private readonly entries: Entry[] = [];
  private readonly keys = new Set<string>();
  private readonly dailyTotals = new Map<string, number>();

  award(entry: Entry, dailyCap: number): 'awarded' | 'duplicate' | 'daily-cap' {
    if (this.keys.has(entry.key)) return 'duplicate';
    const current = this.dailyTotals.get(entry.day) ?? 0;
    if (current + entry.amount > dailyCap) return 'daily-cap';
    this.entries.unshift(entry);
    this.keys.add(entry.key);
    this.dailyTotals.set(entry.day, current + entry.amount);
    return 'awarded';
  }

  page(limit: number, offset = 0): Entry[] {
    const safeLimit = Math.max(1, Math.min(80, Math.floor(limit)));
    return this.entries.slice(offset, offset + safeLimit);
  }

  totalForDay(day: string): number {
    return this.dailyTotals.get(day) ?? 0;
  }

  get historyLength(): number {
    return this.entries.length;
  }
}

test('legacy 300-entry window drops old dedupe evidence after enough awards', () => {
  const entries: Entry[] = [{ key: 'original-event', day: '2026-12-11', amount: 150 }];
  for (let i = 0; i < 300; i += 1) {
    entries.unshift({ key: `later-${i}`, day: '2026-12-11', amount: 1 });
  }
  const retained = legacyBoundedLedger(entries);

  assert.equal(retained.length, 300);
  assert.equal(retained.some((entry) => entry.key === 'original-event'), false);
});

test('legacy 300-entry window can undercount same-day issuance after older entries fall out', () => {
  const entries: Entry[] = [{ key: 'large-first-award', day: '2026-12-11', amount: 150 }];
  for (let i = 0; i < 300; i += 1) {
    entries.unshift({ key: `small-${i}`, day: '2026-12-11', amount: 1 });
  }
  const retainedDailyTotal = legacyBoundedLedger(entries)
    .filter((entry) => entry.day === '2026-12-11')
    .reduce((sum, entry) => sum + entry.amount, 0);
  const trueDailyTotal = entries.reduce((sum, entry) => sum + entry.amount, 0);

  assert.equal(retainedDailyTotal, 300);
  assert.equal(trueDailyTotal, 450);
  assert.equal(retainedDailyTotal + 100 <= 400, true);
  assert.equal(trueDailyTotal + 100 > 400, true);
});

test('full ledger authority retains dedupe and daily-cap evidence beyond 300 records', () => {
  const ledger = new FullLedgerAuthority();
  assert.equal(ledger.award({ key: 'original-event', day: '2026-12-11', amount: 150 }, 400), 'awarded');
  for (let i = 0; i < 300; i += 1) {
    assert.equal(
      ledger.award({ key: `later-${i}`, day: '2026-12-11', amount: 1 }, 500),
      'awarded',
    );
  }

  assert.equal(ledger.historyLength, 301);
  assert.equal(ledger.totalForDay('2026-12-11'), 450);
  assert.equal(
    ledger.award({ key: 'original-event', day: '2026-12-11', amount: 150 }, 1_000),
    'duplicate',
  );
  assert.equal(
    ledger.award({ key: 'new-over-cap', day: '2026-12-11', amount: 1 }, 400),
    'daily-cap',
  );
});

test('bounded display pagination does not truncate authoritative history or totals', () => {
  const ledger = new FullLedgerAuthority();
  for (let i = 0; i < 350; i += 1) {
    assert.equal(
      ledger.award({ key: `event-${i}`, day: '2026-12-11', amount: 1 }, 1_000),
      'awarded',
    );
  }

  assert.equal(ledger.page(80).length, 80);
  assert.equal(ledger.page(10_000).length, 80);
  assert.equal(ledger.historyLength, 350);
  assert.equal(ledger.totalForDay('2026-12-11'), 350);
});
