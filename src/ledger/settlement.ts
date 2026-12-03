/**
 * Translate raw server push shapes (position-changed, order-changed,
 * recovered rows) into an outcome, a profit and the ids that identify a trade.
 * Pure functions: test them with captured payloads.
 */

export type Outcome = 'WIN' | 'LOSS' | 'TIE';

const TERMINAL_CLOSE_REASONS = new Set(['win', 'won', 'loose', 'lose', 'lost', 'loss', 'equal', 'tie', 'draw', 'sold', 'expired']);

/** The first nested object under `raw_event`, where the broker puts the full position. */
export function rawEventOf(msg: any): any {
  return msg?.raw_event && typeof msg.raw_event === 'object' ? (Object.values(msg.raw_event)[0] ?? null) : null;
}

export function isClosedPosition(msg: any, raw: any = rawEventOf(msg)): boolean {
  const status = String(msg?.status ?? raw?.status ?? '').toLowerCase();
  if (status === 'closed') return true;
  const reason = String(msg?.close_reason ?? raw?.close_reason ?? raw?.result ?? '').toLowerCase();
  return TERMINAL_CLOSE_REASONS.has(reason);
}

/** Every id a push might use to refer to a trade. */
export function collectPositionIds(msg: any, raw: any = rawEventOf(msg)): Array<string | number> {
  const ids: Array<string | number> = [];
  const push = (v: unknown) => {
    if (v != null && v !== '') ids.push(v as string | number);
  };
  push(msg?.external_id);
  push(msg?.id);
  push(raw?.option_id);
  push(raw?.id);
  push(raw?.position_id);
  if (Array.isArray(raw?.order_ids)) raw.order_ids.forEach(push);
  push(raw?.order_id);
  return ids;
}

/**
 * WIN / LOSS / TIE from the platform's close fields, or null when the push
 * does not say. Preference: close reason, then net P&L, then payout versus stake.
 */
export function outcomeFromPosition(msg: any, raw: any, stake: number): Outcome | null {
  const reason = String(msg?.close_reason ?? raw?.close_reason ?? raw?.result ?? raw?.win ?? '').toLowerCase();
  if (reason === 'win' || reason === 'won') return 'WIN';
  if (['loose', 'lose', 'lost', 'loss'].includes(reason)) return 'LOSS';
  if (['equal', 'tie', 'draw'].includes(reason)) return 'TIE';

  const pnl = Number(msg?.pnl_net ?? msg?.pnl_realized ?? raw?.pnl_realized ?? raw?.pnl_net);
  if (Number.isFinite(pnl)) {
    if (pnl > 0.0001) return 'WIN';
    if (pnl < -0.0001) return 'LOSS';
    return 'TIE';
  }

  const closeProfit = Number(msg?.close_profit ?? msg?.close_effect_amount ?? raw?.close_effect_amount);
  const invest = Number(msg?.invest ?? raw?.buy_amount ?? stake);
  if (Number.isFinite(closeProfit) && Number.isFinite(invest)) {
    if (Math.abs(closeProfit - invest) < 0.0001) return 'TIE';
    if (closeProfit > invest) return 'WIN';
    return 'LOSS';
  }
  return null;
}

/** Net profit (negative for a loss) from a close push, or null when it does not say. */
export function profitFromPosition(msg: any, raw: any, stake: number): number | null {
  const pnl = Number(msg?.pnl_net ?? msg?.pnl_realized ?? raw?.pnl_realized);
  if (Number.isFinite(pnl)) return pnl;

  const closeProfit = Number(msg?.close_profit ?? msg?.close_effect_amount ?? raw?.close_effect_amount);
  const invest = Number(msg?.invest ?? raw?.buy_amount ?? stake);
  return Number.isFinite(closeProfit) && Number.isFinite(invest) ? closeProfit - invest : null;
}

/** WIN / LOSS / TIE by comparing exit with entry for a call or put. */
export function outcomeFromPrices(direction: string, entryPrice: number, exitPrice: number): Outcome | null {
  const entry = Number(entryPrice);
  const exit = Number(exitPrice);
  if (!Number.isFinite(entry) || !Number.isFinite(exit)) return null;
  if (direction !== 'call' && direction !== 'put') return null;
  if (exit === entry) return 'TIE';
  return (direction === 'call') === exit > entry ? 'WIN' : 'LOSS';
}
