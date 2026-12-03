import { EventEmitter } from 'node:events';
import { InvalidArgumentError } from '../errors.js';
import type { Direction, Product } from '../protocol/constants.js';
import { summarizeTrades, type TradeSummary } from './metrics.js';
import {
  collectPositionIds,
  isClosedPosition,
  outcomeFromPosition,
  outcomeFromPrices,
  profitFromPosition,
  rawEventOf,
  type Outcome,
} from './settlement.js';

type Id = string | number;

export interface RecordPlacementInput {
  /** Defaults to a generated id. `executeTrade` passes the broker's id. */
  id?: string;
  orderId?: Id | null;
  positionId?: Id | null;
  externalId?: Id | null;
  activeId: number;
  symbol?: string;
  product: Product;
  direction: Direction;
  stake: number;
  entryPrice?: number;
  /** Epoch ms. */
  entryTime?: number;
  /** Epoch ms. Must be in the future. */
  expiryTime: number;
  /** Set only when known. It is never invented. */
  payoutPercent?: number | null;
  account?: string;
  expirationSize?: number | null;
  instrumentId?: string | null;
  recovered?: boolean;
  /** Mark an order whose broker id is still unknown. Otherwise an id is required. */
  unconfirmed?: boolean;
  /** Anything of yours to carry along (tags, notes, your own ids). */
  meta?: Record<string, unknown>;
}

export interface TradeRecord {
  id: string;
  orderId: Id | null;
  positionId: Id | null;
  externalId: Id | null;
  activeId: number;
  symbol?: string;
  product: Product;
  direction: Direction;
  stake: number;
  entryPrice: number | null;
  entryTime: number;
  expiryTime: number;
  payoutPercent: number | null;
  account?: string;
  expirationSize: number | null;
  instrumentId: string | null;
  status: 'OPEN' | 'SETTLED';
  unconfirmed: boolean;
  recovered: boolean;
  meta: Record<string, unknown>;
  outcome?: Outcome;
  profit?: number;
  exitPrice?: number;
  exitTime?: number;
  closeReason?: string | null;
}

export interface SettleInput {
  exitPrice?: number;
  exitTime?: number;
  /** Take this outcome instead of deriving it from prices. */
  outcome?: Outcome | null;
  /** Server-reported net profit, negative for a loss. */
  profit?: number | null;
  closeReason?: string | null;
}

interface LedgerEvents {
  tradePlaced: [trade: TradeRecord];
  tradeSettled: [trade: TradeRecord];
}

/**
 * An in-memory record of trades: open, indexed by every id the broker might
 * use, and settled. It never talks to the broker and never decides whether an
 * order succeeded: that is `executeTrade`'s job, and only confirmed orders
 * should ever be recorded here.
 */
export class TradeLedger {
  private readonly events = new EventEmitter();
  private readonly open = new Map<string, TradeRecord>();
  private readonly closed: TradeRecord[] = [];
  private readonly byServerId = new Map<string, string>();
  private counter = 0;

  on<K extends keyof LedgerEvents>(event: K, listener: (...args: LedgerEvents[K]) => void): this {
    this.events.on(event, listener as (...args: any[]) => void);
    return this;
  }

  get openTrades(): TradeRecord[] {
    return [...this.open.values()];
  }

  get closedTrades(): readonly TradeRecord[] {
    return this.closed;
  }

  /**
   * Record a placed order.
   *
   * @throws {InvalidArgumentError} if the expiry is not a future time, or if
   *   there is no broker id and the order is not marked `unconfirmed`.
   */
  recordPlacement(input: RecordPlacementInput): TradeRecord {
    const now = Date.now();
    const expiryTime = Number(input.expiryTime);
    if (!Number.isFinite(expiryTime) || expiryTime <= now) {
      throw new InvalidArgumentError(
        `recordPlacement: refusing a trade with an invalid or past expiryTime (expiryTime=${input.expiryTime}, now=${now})`,
      );
    }
    const hasServerId = input.orderId != null || input.positionId != null || input.externalId != null;
    if (!hasServerId && input.unconfirmed !== true) {
      throw new InvalidArgumentError(
        'recordPlacement: no orderId, positionId or externalId, and the trade is not marked unconfirmed',
      );
    }

    const entry = Number(input.entryPrice);
    const serverId = input.orderId ?? input.positionId ?? input.externalId;
    const record: TradeRecord = {
      id: input.id ?? (serverId != null ? String(serverId) : `trade_${now}_${++this.counter}`),
      orderId: input.orderId ?? null,
      positionId: input.positionId ?? null,
      externalId: input.externalId ?? null,
      activeId: input.activeId,
      symbol: input.symbol,
      product: input.product,
      direction: input.direction,
      stake: Number(input.stake),
      entryPrice: Number.isFinite(entry) ? entry : null,
      entryTime: input.entryTime ?? now,
      expiryTime,
      payoutPercent: input.payoutPercent ?? null,
      account: input.account,
      expirationSize: input.expirationSize ?? null,
      instrumentId: input.instrumentId ?? null,
      status: 'OPEN',
      unconfirmed: input.unconfirmed === true,
      recovered: input.recovered === true,
      meta: { ...input.meta },
    };

    this.open.set(record.id, record);
    this.index(record);
    this.events.emit('tradePlaced', record);
    return record;
  }

  /** Attach ids learned after placement (for digital: order id first, position id later). */
  attachIds(tradeId: Id, ids: { orderId?: Id; positionId?: Id; externalId?: Id }): TradeRecord | null {
    const trade = this.find(tradeId);
    if (!trade) return null;
    this.unindex(trade);
    if (ids.orderId != null) trade.orderId = ids.orderId;
    if (ids.positionId != null) trade.positionId = ids.positionId;
    if (ids.externalId != null) trade.externalId = ids.externalId;
    if (trade.orderId != null || trade.positionId != null) trade.unconfirmed = false;
    this.index(trade);
    return trade;
  }

  /** An open trade by its id or any id the broker uses for it. */
  find(anyId: Id | null | undefined): TradeRecord | null {
    if (anyId == null) return null;
    const key = String(anyId);
    const direct = this.open.get(key);
    if (direct) return direct;
    const mapped = this.byServerId.get(key);
    return mapped ? (this.open.get(mapped) ?? null) : null;
  }

  /** True if any open trade uses this id. Handy as `alreadyTracked` for recovery. */
  has(anyId: Id): boolean {
    return this.find(anyId) !== null;
  }

  /**
   * Settle an open trade. The outcome is, in order of preference, the one you
   * give, then the one derived from entry and exit prices, then TIE.
   * Profit is the server's figure when given, else computed from the payout.
   */
  settle(tradeId: Id, input: SettleInput = {}): TradeRecord | null {
    const trade = this.find(tradeId);
    if (!trade) return null;

    const exit = Number(input.exitPrice);
    if (Number.isFinite(exit)) trade.exitPrice = exit;
    trade.exitTime = input.exitTime ?? Date.now();
    trade.closeReason = input.closeReason ?? null;

    const derived =
      trade.exitPrice != null && trade.entryPrice != null
        ? outcomeFromPrices(trade.direction, trade.entryPrice, trade.exitPrice)
        : null;
    const outcome: Outcome = input.outcome ?? derived ?? 'TIE';
    trade.outcome = outcome;
    trade.status = 'SETTLED';

    const serverProfit = Number(input.profit);
    if (input.profit != null && Number.isFinite(serverProfit)) {
      trade.profit = Number(serverProfit.toFixed(2));
    } else if (outcome === 'WIN') {
      // Without a known payout there is no honest figure; report 0 instead of guessing.
      trade.profit = trade.payoutPercent != null ? Number(((trade.stake * trade.payoutPercent) / 100).toFixed(2)) : 0;
    } else if (outcome === 'LOSS') {
      trade.profit = -trade.stake;
    } else {
      trade.profit = 0;
    }

    this.unindex(trade);
    this.open.delete(trade.id);
    this.closed.push(trade);
    this.events.emit('tradeSettled', trade);
    return trade;
  }

  /**
   * Feed a `position-changed` push. Settles the matching trade when the push
   * says it closed, otherwise just refreshes its ids. Returns the trade, or
   * null when no open trade matches.
   */
  applyPositionChanged(msg: any): TradeRecord | null {
    if (!msg || typeof msg !== 'object') return null;
    const raw = rawEventOf(msg);

    let trade: TradeRecord | null = null;
    for (const id of collectPositionIds(msg, raw)) {
      trade = this.find(id);
      if (trade) break;
    }
    if (!trade) return null;

    this.attachIds(trade.id, {
      orderId: raw?.order_ids?.[0] ?? undefined,
      positionId: raw?.id ?? msg.external_id ?? undefined,
      externalId: msg.external_id ?? raw?.option_id ?? raw?.id ?? undefined,
    });

    if (!isClosedPosition(msg, raw)) return trade;

    const exitPrice = msg.close_quote ?? raw?.close_underlying_price ?? raw?.expiration_value ?? msg.current_price;
    const exitTime = Number(msg.close_time ?? raw?.close_at) || Date.now();
    return this.settle(trade.id, {
      exitPrice: exitPrice != null ? Number(exitPrice) : undefined,
      exitTime,
      outcome: outcomeFromPosition(msg, raw, trade.stake),
      profit: profitFromPosition(msg, raw, trade.stake),
      closeReason: msg.close_reason ?? raw?.close_reason ?? raw?.result ?? null,
    });
  }

  /** Statistics over settled trades, optionally filtered. */
  summary(filter?: (trade: TradeRecord) => boolean): TradeSummary {
    return summarizeTrades(filter ? this.closed.filter(filter) : this.closed);
  }

  private index(trade: TradeRecord): void {
    for (const id of [trade.orderId, trade.positionId, trade.externalId]) {
      if (id != null) this.byServerId.set(String(id), trade.id);
    }
  }

  private unindex(trade: TradeRecord): void {
    for (const id of [trade.orderId, trade.positionId, trade.externalId]) {
      if (id != null && this.byServerId.get(String(id)) === trade.id) this.byServerId.delete(String(id));
    }
  }
}
