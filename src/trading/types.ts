import type { DigitalApi } from '../api/DigitalApi.js';
import type { OptionsApi } from '../api/OptionsApi.js';
import type { PlaceReply } from '../api/types.js';
import type { Direction, Product } from '../protocol/constants.js';

/** The slice of the client that placers need. `IQClient` satisfies it. */
export interface OrderGateway {
  options: Pick<OptionsApi, 'turbo' | 'binary' | 'blitz'>;
  digital: Pick<DigitalApi, 'buy' | 'getInstruments'>;
}

/** The instrument an order is for. `TradeableAsset` from `selectTradeableAssets` fits. */
export interface TradeAsset {
  activeId: number;
  symbol?: string;
  /** `100 - commission` when known. */
  payoutPercent?: number | null;
  /** Blitz lengths the broker advertises, in seconds. */
  availableDurations?: readonly number[];
  /** Raw record from the initialization bundle (used for turbo expiry grids). */
  raw?: Record<string, any>;
}

export interface TradeRequest {
  product: Product;
  asset: TradeAsset;
  direction: Direction;
  stake: number;
  /** Intended option length in seconds. Used to choose an expiry. */
  timeframeSeconds: number;
  /** Quote scaled to an integer, see `toWireValue`. Not used for digital. */
  wireValue: number;
  userBalanceId: number;
  /** Force an expiry (Unix seconds) instead of computing one. */
  expired?: number;
  /** Force a blitz length in seconds. */
  expirationSize?: number;
  /** Entry quote to store on the ledger record. */
  entryPrice?: number;
  /** Free-form label, e.g. `'real'` or `'practice'`. Stored on the record. */
  account?: string;
  /** Smallest acceptable time to expiry. Default 5000 ms. */
  minDurationMs?: number;
  /**
   * Runs synchronously right before the order is sent. Throw to veto it
   * (a place for your own risk checks).
   */
  beforePlace?: (info: { prepared: Prepared; product: Product }) => void;
  /**
   * Called when the outcome is unknown (timeout, or an ack without an id).
   * Return a reply with an id if you can find the fill, otherwise null.
   */
  onRecoverUncertain?: (err: Error | null) => Promise<PlaceReply | null>;
  /** Extra data copied to the ledger record's `meta`. */
  meta?: Record<string, unknown>;
}

/** What a placer decided before sending the order. */
export interface Prepared {
  /** Expiry as Unix seconds. */
  expired: number;
  expirationSize?: number | null;
  /** Digital only: the strike symbol that will be bought. */
  instrumentId?: string;
  [key: string]: unknown;
}

export interface PlacementContext extends TradeRequest {
  client: OrderGateway;
}

/**
 * One implementation per product. `prepare` decides the expiry and must never
 * send an order; `place` sends it. The split lets `executeTrade` validate the
 * expiry between the two, always.
 */
export interface Placer {
  readonly product: string;
  prepare(ctx: PlacementContext): Prepared | Promise<Prepared>;
  place(ctx: PlacementContext, prepared: Prepared): Promise<PlaceReply>;
}
