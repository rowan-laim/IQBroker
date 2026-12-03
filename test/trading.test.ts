import { describe, expect, it, vi } from 'vitest';
import {
  InvalidDurationError,
  PlacementRejectedError,
  RequestTimeoutError,
  UncertainOutcomeError,
} from '../src/errors.js';
import { TradeLedger } from '../src/ledger/TradeLedger.js';
import { summarizeTrades } from '../src/ledger/metrics.js';
import { binaryExpiryForDuration, blitzExpiryForDuration, nextCandleCloseAt, selectBlitzDuration } from '../src/timing/expiry.js';
import { executeTrade } from '../src/trading/executeTrade.js';
import { assertValidExpiry } from '../src/trading/guards/durationGuard.js';
import { isExplicitRejection } from '../src/trading/guards/executionGuard.js';
import { TradeReconciler } from '../src/trading/recovery/TradeReconciler.js';
import { extractPlaceId, summarizeServerTrade } from '../src/trading/recovery/matching.js';
import type { OrderGateway, TradeRequest } from '../src/trading/types.js';

function gateway(overrides: Partial<Record<'binary' | 'turbo' | 'blitz', any>> = {}): OrderGateway {
  const ok = async () => ({ id: 4242 });
  return {
    options: { binary: overrides.binary ?? ok, turbo: overrides.turbo ?? ok, blitz: overrides.blitz ?? ok },
    digital: { buy: async () => ({ id: 1 }), getInstruments: async () => [] },
  };
}

const request = (extra: Partial<TradeRequest> = {}): TradeRequest => ({
  product: 'binary',
  asset: { activeId: 1, symbol: 'EUR/USD' },
  direction: 'call',
  stake: 1,
  timeframeSeconds: 300,
  wireValue: 1_100_000,
  userBalanceId: 9,
  ...extra,
});

describe('executeTrade', () => {
  it('records only confirmed orders and invents no payout default', async () => {
    const ledger = new TradeLedger();
    const res = await executeTrade(gateway(), request(), { ledger });
    expect(res.placeId).toBe(4242);
    expect(res.record).toBeDefined();
    expect(res.record!.payoutPercent).toBeNull();
    expect(ledger.openTrades).toHaveLength(1);
  });

  it('throws PlacementRejectedError and records nothing on an explicit refusal', async () => {
    const ledger = new TradeLedger();
    const gw = gateway({ binary: async () => ({ success: false, message: 'asset closed' }) });
    await expect(executeTrade(gw, request(), { ledger })).rejects.toBeInstanceOf(PlacementRejectedError);
    expect(ledger.openTrades).toHaveLength(0);
  });

  it('throws UncertainOutcomeError on timeout, and records nothing', async () => {
    const ledger = new TradeLedger();
    const gw = gateway({
      binary: async () => {
        throw new RequestTimeoutError('open', '1');
      },
    });
    await expect(executeTrade(gw, request(), { ledger })).rejects.toBeInstanceOf(UncertainOutcomeError);
    expect(ledger.openTrades).toHaveLength(0);
  });

  it('confirms a timed-out order when the recovery hook finds it', async () => {
    const gw = gateway({
      binary: async () => {
        throw new RequestTimeoutError('open', '1');
      },
    });
    const res = await executeTrade(gw, request({ onRecoverUncertain: async () => ({ id: 777 }) }));
    expect(res.recovered).toBe(true);
    expect(res.placeId).toBe(777);
  });

  it('never sends the order when beforePlace vetoes it', async () => {
    const binary = vi.fn(async () => ({ id: 1 }));
    await expect(
      executeTrade(gateway({ binary }), request({ beforePlace: () => { throw new Error('risk limit'); } })),
    ).rejects.toThrow('risk limit');
    expect(binary).not.toHaveBeenCalled();
  });

  it('refuses an expired or too-short expiry before sending', async () => {
    const binary = vi.fn(async () => ({ id: 1 }));
    const past = Math.floor(Date.now() / 1000) - 10;
    await expect(executeTrade(gateway({ binary }), request({ expired: past }))).rejects.toBeInstanceOf(InvalidDurationError);
    expect(binary).not.toHaveBeenCalled();
  });
});

describe('guards', () => {
  it('treats a bare success ack as not-a-rejection', () => {
    expect(isExplicitRejection({ success: true })).toBe(false);
    expect(isExplicitRejection({ success: false })).toBe(true);
    expect(isExplicitRejection({ id: 5 })).toBe(false);
  });

  it('assertValidExpiry rejects zero, past and sub-minimum durations', () => {
    const now = 1_000_000;
    expect(() => assertValidExpiry(0, { now })).toThrow(InvalidDurationError);
    expect(() => assertValidExpiry(now / 1000 - 1, { now })).toThrow(InvalidDurationError);
    expect(() => assertValidExpiry(now / 1000 + 1, { now })).toThrow(InvalidDurationError);
    expect(assertValidExpiry(now / 1000 + 60, { now })).toBe(60_000);
  });
});

describe('timing', () => {
  it('binary expiry runs a full duration after the next boundary', () => {
    // 10:04:00 -> a 5-minute binary settles at 10:10:00
    const t = Date.UTC(2026, 0, 1, 10, 4, 0) / 1000;
    expect(binaryExpiryForDuration(300, t)).toBe(Date.UTC(2026, 0, 1, 10, 10, 0) / 1000);
  });
  it('blitz counts from now; candle close snaps to the grid', () => {
    expect(blitzExpiryForDuration(30, 1000)).toBe(1030);
    expect(nextCandleCloseAt(300, 1000)).toBe(1200);
  });
  it('blitz duration picks the closest advertised length', () => {
    expect(selectBlitzDuration([5, 15, 30], 20)).toBe(15);
    expect(selectBlitzDuration([5, 15, 30], 30)).toBe(30);
  });
});

describe('TradeLedger', () => {
  const base = { activeId: 1, product: 'binary' as const, direction: 'call' as const, stake: 10, expiryTime: Date.now() + 60_000 };

  it('refuses a trade with no broker id unless explicitly unconfirmed', () => {
    const l = new TradeLedger();
    expect(() => l.recordPlacement(base)).toThrow();
    expect(l.recordPlacement({ ...base, unconfirmed: true }).unconfirmed).toBe(true);
  });

  it('settles from prices and from server push, with honest profit when payout is unknown', () => {
    const l = new TradeLedger();
    const a = l.recordPlacement({ ...base, orderId: 1, entryPrice: 1.1, payoutPercent: 80 });
    expect(l.settle(a.id, { exitPrice: 1.2 })).toMatchObject({ outcome: 'WIN', profit: 8 });

    const b = l.recordPlacement({ ...base, orderId: 2, entryPrice: 1.1 });
    expect(l.settle(b.id, { exitPrice: 1.2 })).toMatchObject({ outcome: 'WIN', profit: 0 });

    const c = l.recordPlacement({ ...base, orderId: 3 });
    const settled = l.applyPositionChanged({ external_id: 3, status: 'closed', close_reason: 'loose', pnl_net: -10 });
    expect(settled).toMatchObject({ id: c.id, outcome: 'LOSS', profit: -10 });
  });

  it('summarizes without floating-point drift', () => {
    const s = summarizeTrades([
      { outcome: 'WIN', profit: 0.1, stake: 1 },
      { outcome: 'WIN', profit: 0.2, stake: 1 },
      { outcome: 'LOSS', profit: -0.3, stake: 1 },
    ]);
    expect(s.netPnl).toBe(0);
    expect(s.winRate).toBeCloseTo(2 / 3);
  });

  it('uses the broker id as record.id when input.id is omitted', () => {
    const l = new TradeLedger();
    const t = l.recordPlacement({ ...base, orderId: 14508319057 });
    expect(t.id).toBe('14508319057');
  });
});

describe('broker id preference', () => {
  it('extractPlaceId and summarizeServerTrade prefer numeric broker ids over hex wrapper ids', () => {
    const push = {
      id: '063b693d4acaf675f9ca6a20025da30a',
      external_id: 14508319057,
      active_id: 1,
      direction: 'call',
      invest: 10,
      raw_event: { position_changed: { id: 14508319057, order_ids: [99887766] } },
    };
    expect(extractPlaceId(push)).toBe(14508319057);
    const summary = summarizeServerTrade(push);
    expect(summary?.id).toBe(14508319057);
    expect(summary?.orderId).toBe(99887766);
  });

  it('TradeReconciler prefers numeric broker id over hex position id', () => {
    const reconciler = new TradeReconciler();
    reconciler.recordPosition({
      id: '063b693d4acaf675f9ca6a20025da30a',
      external_id: 14508319057,
      active_id: 1,
      direction: 'call',
      invest: 10,
      raw_event: { position_changed: { id: 14508319057, order_ids: [99887766] } },
    });
    const hit = reconciler.reconcile({ activeId: 1, direction: 'call', stake: 10 });
    expect(hit?.orderId).toBe(99887766);
  });
});
