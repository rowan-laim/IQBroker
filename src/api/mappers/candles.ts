import type { Candle } from '../types.js';

const num = (v: unknown): number => Number(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Normalize one raw candle. The broker uses `min`/`max` for low/high and
 * sometimes abbreviated keys (`o`, `c`, `h`, `l`).
 *
 * Returns `null` when the input has no usable price or timestamp, so bad
 * data is dropped instead of becoming a made-up zero candle.
 */
export function normalizeCandle(raw: unknown, size?: number | null): Candle | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, any>;

  const open = num(r.open ?? r.o);
  const close = num(r.close ?? r.c ?? r.open ?? r.o);
  if (!isNum(open) || !isNum(close)) return null;

  const high = num(r.high ?? r.max ?? r.h ?? Math.max(open, close));
  const low = num(r.low ?? r.min ?? r.l ?? Math.min(open, close));

  let from: number;
  if (r.from != null) from = num(r.from);
  else if (r.time != null) from = Math.floor(num(r.time) / (num(r.time) > 1e11 ? 1000 : 1));
  else return null;
  if (!isNum(from)) return null;

  const effectiveSize = size != null ? num(size) : r.size != null ? num(r.size) : undefined;
  const to = r.to != null ? num(r.to) : effectiveSize ? from + effectiveSize : null;
  const volume = r.volume != null && isNum(num(r.volume)) ? num(r.volume) : 0;
  const activeId = r.active_id != null ? num(r.active_id) : undefined;

  const candle: Candle = {
    id: r.id ?? from,
    time: from * 1000,
    from,
    to: to != null && isNum(to) ? to : null,
    open,
    high,
    low,
    close,
    min: low,
    max: high,
    volume,
  };
  if (activeId !== undefined) candle.activeId = activeId;
  if (effectiveSize !== undefined) candle.size = effectiveSize;
  return candle;
}

/** Find the candle array inside the different reply envelopes the broker uses. */
export function extractCandles(reply: unknown): unknown[] {
  if (Array.isArray(reply)) return reply;
  if (!reply || typeof reply !== 'object') return [];
  const r = reply as Record<string, any>;
  for (const candidate of [r.candles, r.data, r.result?.candles, r.msg?.candles]) {
    if (Array.isArray(candidate)) return candidate;
  }
  return [];
}

/** Normalize a reply into a time-sorted candle array, dropping invalid entries. */
export function normalizeCandles(reply: unknown, size?: number | null): Candle[] {
  return extractCandles(reply)
    .map((c) => normalizeCandle(c, size))
    .filter((c): c is Candle => c !== null)
    .sort((a, b) => a.time - b.time);
}
