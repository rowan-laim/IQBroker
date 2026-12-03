/**
 * Expiry rules for each option product. Pure functions, no I/O.
 * All timestamps are Unix seconds unless a name ends in `Ms`.
 */
import { InvalidArgumentError } from '../errors.js';

const nowSeconds = () => Math.floor(Date.now() / 1000);

function assertDuration(durationSeconds: number): void {
  if (!Number.isInteger(durationSeconds) || durationSeconds <= 0) {
    throw new InvalidArgumentError(`durationSeconds must be a positive integer, got ${durationSeconds}`);
  }
}

/** The next candle-close boundary on the wall-clock grid (5m candles close at :00, :05, ...). */
export function nextCandleCloseAt(timeframeSeconds: number, nowSec: number = nowSeconds()): number {
  assertDuration(timeframeSeconds);
  if (!Number.isFinite(nowSec)) throw new InvalidArgumentError(`nowSec must be a finite number, got ${nowSec}`);
  return (Math.floor(nowSec / timeframeSeconds) + 1) * timeframeSeconds;
}

/** Milliseconds until the next candle close, plus an optional grace period. */
export function msUntilNextCandleClose(timeframeSeconds: number, nowMs: number = Date.now(), graceMs = 0): number {
  if (!Number.isFinite(graceMs) || graceMs < 0) throw new InvalidArgumentError(`graceMs must be >= 0, got ${graceMs}`);
  const closeAtMs = nextCandleCloseAt(timeframeSeconds, Math.floor(nowMs / 1000)) * 1000 + graceMs;
  return Math.max(0, closeAtMs - nowMs);
}

// ---- binary / blitz -------------------------------------------------------

/**
 * Binary options start at the next duration boundary and then run a full
 * duration: a 5-minute option bought at 10:04 settles at 10:10, not 10:05.
 */
export function binaryExpiryForDuration(durationSeconds: number, nowSec: number = nowSeconds()): number {
  assertDuration(durationSeconds);
  return Math.ceil(nowSec / durationSeconds) * durationSeconds + durationSeconds;
}

/** Blitz is counted from order acceptance and is not aligned to any grid. */
export function blitzExpiryForDuration(durationSeconds: number, nowSec: number = nowSeconds()): number {
  assertDuration(durationSeconds);
  return nowSec + durationSeconds;
}

function advertisedBlitzDurations(available: readonly unknown[] | null | undefined): number[] {
  return [...new Set((available ?? []).map(Number))].filter((v) => Number.isInteger(v) && v > 0).sort((a, b) => a - b);
}

/**
 * Choose a blitz `expiration_size`: the exact desired length when the broker
 * advertises it, otherwise the closest advertised one (ties go to the shorter).
 */
export function selectBlitzDuration(availableDurations: readonly unknown[] | null | undefined, desiredSeconds: number): number {
  assertDuration(desiredSeconds);
  const available = advertisedBlitzDurations(availableDurations);
  if (!available.length || available.includes(desiredSeconds)) return desiredSeconds;
  return available.reduce((best, value) => {
    const dNew = Math.abs(value - desiredSeconds);
    const dBest = Math.abs(best - desiredSeconds);
    if (dNew < dBest) return value;
    if (dNew === dBest) return Math.min(value, best);
    return best;
  });
}

// ---- digital --------------------------------------------------------------

const DIGITAL_MINUTE_PERIODS = new Set([1, 5, 15]);
const DIGITAL_ENTRY_SLACK_SEC = 20;
const DIGITAL_MIN_REMAINING_SEC = 15;

/** Digital periods are 1m / 5m / 15m. Bare 1, 5 and 15 are read as minutes, never seconds. */
export function digitalPeriodSeconds(duration: number): number {
  const i = Math.round(Number(duration));
  if (!Number.isInteger(i) || i <= 0) {
    throw new InvalidArgumentError(`digital duration must be a positive integer (1m/5m/15m or 60s/300s/900s), got ${duration}`);
  }
  return DIGITAL_MINUTE_PERIODS.has(i) ? i * 60 : i;
}

/** Wire `period` to seconds, or `NaN` when unusable. */
export function instrumentPeriodSeconds(period: unknown): number {
  const i = Math.round(Number(period));
  if (!Number.isInteger(i) || i <= 0) return NaN;
  return DIGITAL_MINUTE_PERIODS.has(i) ? i * 60 : i;
}

/** The least time that must remain on a digital instrument for it to be tradeable. */
export function digitalMinRemainingSec(periodSec: number, minRemainingSec: number | null = null): number {
  if (minRemainingSec != null) return minRemainingSec;
  return Math.max(DIGITAL_MIN_REMAINING_SEC, Math.min(DIGITAL_ENTRY_SLACK_SEC, periodSec - 10));
}

/** The next aligned expiry that still has a full window (a 5m request at 10:04:59 lands on 10:10). */
export function digitalTargetExpiry(duration: number, nowSec: number = nowSeconds(), slackSec = DIGITAL_ENTRY_SLACK_SEC): number {
  const periodSec = digitalPeriodSeconds(duration);
  let close = nextCandleCloseAt(periodSec, nowSec);
  if (close - nowSec < periodSec - slackSec) close += periodSec;
  return close;
}

export interface DigitalInstrument {
  index?: number | string;
  period?: number | string;
  expiration?: number | string;
  data?: Array<{ strike?: string; direction?: string; symbol?: string }>;
  prices?: Array<Record<string, any>>;
  [key: string]: unknown;
}

export function digitalInstrumentStillValid(
  instrument: DigitalInstrument | null | undefined,
  timeframeSeconds: number,
  nowMs: number = Date.now(),
): boolean {
  if (!instrument) return false;
  const periodSec = instrumentPeriodSeconds(instrument.period) || digitalPeriodSeconds(timeframeSeconds);
  const remainMs = Number(instrument.expiration) * 1000 - nowMs;
  return Number.isFinite(remainMs) && remainMs >= digitalMinRemainingSec(periodSec) * 1000;
}

/** Pick the soonest digital instrument of the right period that still has enough time left. */
export function selectDigitalInstrument(
  instruments: readonly DigitalInstrument[] | null | undefined,
  durationSeconds: number,
  nowSec: number = nowSeconds(),
  targetExpirySec: number | null = null,
  minRemainingSec: number | null = null,
): DigitalInstrument | null {
  const periodSec = digitalPeriodSeconds(durationSeconds);
  const minRemain = digitalMinRemainingSec(periodSec, minRemainingSec);
  const target = targetExpirySec != null ? Number(targetExpirySec) : null;

  const candidates = (instruments ?? [])
    .filter((item) => {
      if (instrumentPeriodSeconds(item?.period) !== periodSec) return false;
      const exp = Number(item?.expiration);
      if (!Number.isFinite(exp) || exp <= nowSec + minRemain) return false;
      if (target !== null && Number.isFinite(target) && Math.abs(exp - target) > 5 && exp < target) return false;
      return true;
    })
    .sort((a, b) => Number(a.expiration) - Number(b.expiration));
  return candidates[0] ?? null;
}

/**
 * The at-the-money spot (SPT) strike symbol for a direction. The digital
 * order endpoint needs this symbol, not the parent instrument row. Only SPT
 * is considered; another strike would silently change the contract.
 */
export function selectDigitalStrike(
  instrument: DigitalInstrument | null | undefined,
  direction: 'call' | 'put',
): { symbol: string; strike: 'SPT'; direction: 'call' | 'put' } | null {
  if (!instrument || (direction !== 'call' && direction !== 'put')) return null;

  const rows = Array.isArray(instrument.data) ? instrument.data : [];
  const spt = rows.find(
    (row) =>
      row && String(row.strike).toUpperCase() === 'SPT' && String(row.direction).toLowerCase() === direction && row.symbol,
  );
  if (spt?.symbol) return { symbol: spt.symbol, strike: 'SPT', direction };

  const prices = Array.isArray(instrument.prices) ? instrument.prices : [];
  const price = prices.find((p) => String(p?.strike).toUpperCase() === 'SPT') ?? prices[0];
  const side = price?.[direction];
  if (String(price?.strike).toUpperCase() === 'SPT' && side?.symbol) {
    return { symbol: side.symbol as string, strike: 'SPT', direction };
  }
  return null;
}

// ---- turbo ----------------------------------------------------------------

/** The subset of the init payload that turbo expiry selection reads. */
export interface TurboInit {
  deadtime?: number | string;
  option?: {
    exp_time?: number | string;
    expiration_times?: Array<number | string>;
    start_time?: number | string;
    count?: number | string;
  };
  [key: string]: unknown;
}

/** The rolling grid of turbo expiries on offer, or null when the payload is unusable. */
export function turboGridExpiries(activeInit: TurboInit | null | undefined, nowSec: number = nowSeconds()) {
  const option = activeInit?.option;
  const gridSeconds = Number(option?.exp_time || option?.expiration_times?.[0]);
  const start = Number(option?.start_time);
  const rawCount = Number(option?.count);
  const deadtime = Number(activeInit?.deadtime || 0);
  if (!Number.isInteger(gridSeconds) || gridSeconds <= 0) return null;

  const count = Number.isInteger(rawCount) && rawCount > 0 ? rawCount : 5;
  const phase = Number.isInteger(start) ? ((start % gridSeconds) + gridSeconds) % gridSeconds : 0;

  let base = Math.floor(nowSec / gridSeconds) * gridSeconds + phase;
  if (base < nowSec) base += gridSeconds;

  const slots = Math.max(count, 5) + 5;
  const expiries = Array.from({ length: slots }, (_, i) => base + i * gridSeconds);
  return { expiries, deadtime, gridSeconds, start, count };
}

/**
 * Select a turbo expiry from the live grid. Prefers the next candle close
 * (or `targetExpiry`) when that slot is open, otherwise the nearest open one.
 */
export function selectTurboExpiry(
  activeInit: TurboInit | null | undefined,
  timeframeSeconds: number,
  nowSec: number = nowSeconds(),
  targetExpiry?: number,
): number {
  assertDuration(timeframeSeconds);
  const grid = turboGridExpiries(activeInit, nowSec);
  if (!grid) throw new InvalidArgumentError('turbo initialization data does not contain a usable expiry grid');

  const { expiries, deadtime } = grid;
  const minExpiry = nowSec + deadtime;

  let desired: number;
  if (targetExpiry == null) {
    desired = nextCandleCloseAt(timeframeSeconds, nowSec);
    while (desired <= minExpiry) desired += timeframeSeconds;
  } else {
    desired = Number(targetExpiry);
    if (!Number.isInteger(desired)) throw new InvalidArgumentError(`targetExpiry must be a Unix-second integer, got ${targetExpiry}`);
  }

  if (expiries.includes(desired) && desired > minExpiry) return desired;

  const live = expiries.filter((e) => e > minExpiry);
  if (!live.length) throw new InvalidArgumentError(`turbo expiry grid has no live slot after ${minExpiry}s (deadtime ${deadtime}s)`);
  return live.reduce((best, e) => (Math.abs(e - desired) < Math.abs(best - desired) ? e : best));
}
