import type { Balance, PlaceReply } from '../../api/types.js';
import type { Subscription } from '../../protocol/messages.js';
import { pickNumericFirst } from './matching.js';

/** The parts of the client the reconciler listens to. `IQClient` satisfies it. */
export interface ReconcilerSource {
  positions: { onPositionChanged(handler: (pos: any) => void): Subscription };
  balances: { onChanged(handler: (balance: Partial<Balance>) => void): Subscription };
}

interface PositionEvent {
  id: string | null;
  orderId: number | null;
  activeId: number;
  direction: string;
  invest: number;
  openQuote: number;
  receivedAt: number;
  raw: unknown;
}

interface BalanceEvent {
  id: unknown;
  amount: number;
  delta: number | null;
  ts: number;
}

export interface ReconcileIntent {
  activeId: number;
  direction: string;
  stake: number;
  /** Epoch ms when the order was sent. Defaults to now. */
  initiatedAt?: number;
  windowMs?: number;
  /** Total time `reconcileWithRetry` may keep trying. Default 5000. */
  maxWaitMs?: number;
}

export interface Reconciliation {
  reconciled: true;
  recovered: true;
  orderId: number | string | null;
  openQuote: number | null;
  positionId: string | null;
  /** True when a balance drop equal to the stake was also seen. */
  balanceDeductionConfirmed: boolean;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Finds an order whose placement call timed out or came back without an id.
 *
 * It keeps a short memory of live position and balance pushes, and matches
 * an intent (instrument, direction, stake, time window) against them.
 * Plug `reconcileWithRetry` into `TradeRequest.onRecoverUncertain`.
 */
export class TradeReconciler {
  private readonly positions: PositionEvent[] = [];
  private readonly balances: BalanceEvent[] = [];
  private subscriptions: Subscription[] = [];
  private readonly maxEvents: number;
  private readonly windowMs: number;

  constructor(options: { maxEvents?: number; windowMs?: number } = {}) {
    this.maxEvents = options.maxEvents ?? 100;
    this.windowMs = options.windowMs ?? 6000;
  }

  /** Start listening to the client's position and balance pushes. */
  attach(source: ReconcilerSource): this {
    this.subscriptions.push(
      source.positions.onPositionChanged((pos) => pos && this.recordPosition(pos)),
      source.balances.onChanged((bal) => bal && this.recordBalance(bal)),
    );
    return this;
  }

  /** Stop listening and forget everything seen so far. */
  detach(): void {
    for (const sub of this.subscriptions) {
      try {
        sub.unsubscribe();
      } catch {
        /* already removed */
      }
    }
    this.subscriptions = [];
    this.positions.length = 0;
    this.balances.length = 0;
  }

  recordPosition(pos: any): void {
    const raw =
      pos?.raw_event && typeof pos.raw_event === 'object'
        ? (Object.values(pos.raw_event).find((v) => v && typeof v === 'object') as Record<string, any> | undefined)
        : undefined;
    const picked = pickNumericFirst(
      pos.order_id,
      Array.isArray(raw?.order_ids) ? raw.order_ids[0] : null,
      raw?.order_id,
      pos.external_id,
      pos.option_id,
      raw?.option_id,
      raw?.id,
      pos.position_id,
      pos.id,
    );
    const numeric = picked != null ? Number(picked) : NaN;
    const orderId = Number.isFinite(numeric) && numeric > 0 ? numeric : null;
    this.positions.unshift({
      id: pos.id != null ? String(pos.id) : null,
      orderId,
      activeId: Number(pos.active_id ?? pos.activeId),
      direction: String(pos.dir ?? pos.direction ?? '').toLowerCase(),
      invest: Number(pos.invest ?? pos.amount ?? pos.price ?? 0),
      openQuote: Number(pos.open_quote ?? pos.openPrice ?? pos.quote ?? 0),
      receivedAt: Date.now(),
      raw: pos,
    });
    if (this.positions.length > this.maxEvents) this.positions.pop();
  }

  recordBalance(bal: Partial<Balance>): void {
    const previous = this.balances[0]?.amount ?? null;
    const current = Number(bal.amount ?? (bal as any).cash ?? 0);
    const delta = previous != null ? current - previous : null;
    this.balances.unshift({ id: bal.id, amount: current, delta: Number.isFinite(delta) ? delta : null, ts: Date.now() });
    if (this.balances.length > this.maxEvents) this.balances.pop();
  }

  /** Look once for a match among recent pushes. */
  reconcile(intent: ReconcileIntent): Reconciliation | null {
    const { activeId, direction, stake, initiatedAt = Date.now(), windowMs = this.windowMs } = intent;
    const targetDirection = String(direction).toLowerCase();
    const targetStake = Number(stake);
    const minTime = initiatedAt - 2000;
    const maxTime = Date.now() + 2000 + windowMs;

    const position = this.positions.find(
      (p) =>
        p.activeId === Number(activeId) &&
        (!p.direction || p.direction === targetDirection) &&
        !(targetStake > 0 && Math.abs(p.invest - targetStake) > 0.05) &&
        p.receivedAt >= minTime &&
        p.receivedAt <= maxTime,
    );

    const balance = this.balances.find(
      (b) =>
        b.ts >= minTime &&
        b.ts <= maxTime &&
        targetStake > 0 &&
        b.delta != null &&
        Math.abs(Math.abs(b.delta) - targetStake) < 0.05,
    );

    if (position) {
      const orderId = position.orderId ?? position.id;
      return {
        reconciled: true,
        recovered: true,
        orderId,
        openQuote: position.openQuote,
        positionId: position.id,
        balanceDeductionConfirmed: Boolean(balance),
      };
    }
    // A matching balance debit alone proves an order opened, even if its push was lost.
    if (balance) {
      return { reconciled: true, recovered: true, orderId: null, openQuote: null, positionId: null, balanceDeductionConfirmed: true };
    }
    return null;
  }

  /** Keep looking, with growing pauses, until `maxWaitMs` runs out. */
  async reconcileWithRetry(intent: ReconcileIntent): Promise<Reconciliation | null> {
    const maxWaitMs = intent.maxWaitMs ?? 5000;
    const start = Date.now();
    for (const delay of [0, 300, 700, 1500, 2500]) {
      const remaining = maxWaitMs - (Date.now() - start);
      if (remaining <= 0) break;
      if (delay > 0) await sleep(Math.min(delay, remaining));
      const hit = this.reconcile(intent);
      if (hit) return hit;
    }
    return this.reconcile(intent);
  }

  /** Adapter for `TradeRequest.onRecoverUncertain`. A match without an order id is not enough to confirm. */
  asRecoveryHook(intent: Omit<ReconcileIntent, 'initiatedAt'>): () => Promise<PlaceReply | null> {
    const initiatedAt = Date.now();
    return async () => {
      const hit = await this.reconcileWithRetry({ ...intent, initiatedAt });
      if (!hit || hit.orderId == null) return null;
      return { id: hit.orderId, order_id: hit.orderId, position_id: hit.positionId ?? undefined, recovered: true };
    };
  }
}
