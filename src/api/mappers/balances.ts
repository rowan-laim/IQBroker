import type { Balance } from '../types.js';

/** Find the balance array inside the different reply envelopes. */
export function unwrapBalances(reply: any): Balance[] {
  for (const candidate of [reply, reply?.items, reply?.balances, reply?.result, reply?.result?.items]) {
    if (Array.isArray(candidate)) return candidate as Balance[];
  }
  return [];
}

/** Normalize a `balance-changed` push into a flat balance object. */
export function extractBalancePayload(msg: any): Partial<Balance> | null {
  if (!msg || typeof msg !== 'object') return null;
  const nested =
    msg.current_balance ??
    msg.balance ??
    msg.currentBalance ??
    msg.data?.current_balance ??
    msg.data?.balance ??
    msg.result?.current_balance ??
    msg.result?.balance ??
    msg;
  if (!nested || typeof nested !== 'object') return null;

  const id = nested.id ?? nested.user_balance_id ?? nested.balance_id ?? msg.user_balance_id ?? msg.balance_id ?? msg.id;
  const amountRaw =
    nested.amount ?? nested.cash ?? nested.available ?? nested.enrolled_amount ?? msg.amount ?? msg.cash ?? msg.available;
  const type = nested.type ?? nested.balance_type ?? msg.type ?? msg.balance_type;
  const amount = Number(amountRaw);

  const out: Partial<Balance> = { ...nested };
  if (id != null) out.id = id;
  if (type != null) out.type = type;
  if (Number.isFinite(amount)) out.amount = amount;
  return out;
}

/** Choose the balance matching `id` or `type`, preferring fiat and then the larger amount. */
export function pickBalance(balances: unknown, selector: { id?: number; type?: number }): Balance | null {
  const list = unwrapBalances(balances);
  const matches = list.filter((item) => {
    if (!item || typeof item !== 'object') return false;
    if (selector.id != null) return Number(item.id) === Number(selector.id);
    if (selector.type != null) return Number(item.type) === Number(selector.type);
    return false;
  });
  matches.sort((a, b) => {
    const fiat = Number(Boolean(b.is_fiat)) - Number(Boolean(a.is_fiat));
    return fiat || Number(b.amount || 0) - Number(a.amount || 0);
  });
  return matches[0] ?? null;
}
