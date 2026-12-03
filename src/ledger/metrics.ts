import type { Outcome } from './settlement.js';

/** The fields a summary needs from a settled trade. */
export interface SettledTrade {
  outcome?: Outcome | null;
  /** Net profit, negative for a loss. */
  profit?: number | null;
  stake: number;
}

export interface TradeSummary {
  total: number;
  wins: number;
  losses: number;
  ties: number;
  /** wins / (wins + losses), or 0 when there are none. Ties are not counted. */
  winRate: number;
  grossProfit: number;
  grossLoss: number;
  netPnl: number;
  /** grossProfit / grossLoss, or null when there are no losses. */
  profitFactor: number | null;
  maxConsecutiveWins: number;
  maxConsecutiveLosses: number;
  /** Largest peak-to-trough drop of cumulative P&L. */
  maxDrawdown: number;
}

/** Money is summed in cents to avoid floating-point drift. */
const toCents = (v: number) => Math.round(v * 100);
const fromCents = (c: number) => c / 100;

/** Win/loss/P&L summary over settled trades, in order. Pure. */
export function summarizeTrades(trades: readonly SettledTrade[]): TradeSummary {
  let wins = 0;
  let losses = 0;
  let ties = 0;
  let gross = 0;
  let lossSum = 0;
  let net = 0;
  let peak = 0;
  let drawdown = 0;
  let winStreak = 0;
  let lossStreak = 0;
  let maxWinStreak = 0;
  let maxLossStreak = 0;

  for (const t of trades) {
    const profit = toCents(Number.isFinite(Number(t.profit)) ? Number(t.profit) : 0);
    if (t.outcome === 'WIN') {
      wins++;
      winStreak++;
      lossStreak = 0;
    } else if (t.outcome === 'LOSS') {
      losses++;
      lossStreak++;
      winStreak = 0;
    } else {
      ties++;
      winStreak = 0;
      lossStreak = 0;
    }
    maxWinStreak = Math.max(maxWinStreak, winStreak);
    maxLossStreak = Math.max(maxLossStreak, lossStreak);

    if (profit > 0) gross += profit;
    if (profit < 0) lossSum += -profit;
    net += profit;
    peak = Math.max(peak, net);
    drawdown = Math.max(drawdown, peak - net);
  }

  const decided = wins + losses;
  return {
    total: trades.length,
    wins,
    losses,
    ties,
    winRate: decided ? wins / decided : 0,
    grossProfit: fromCents(gross),
    grossLoss: fromCents(lossSum),
    netPnl: fromCents(net),
    profitFactor: lossSum ? gross / lossSum : null,
    maxConsecutiveWins: maxWinStreak,
    maxConsecutiveLosses: maxLossStreak,
    maxDrawdown: fromCents(drawdown),
  };
}
