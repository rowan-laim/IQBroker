import type { BalanceType, Direction, InstrumentType } from '../protocol/constants.js';

/** A normalized OHLC candle. Times are milliseconds except `from`/`to` (seconds). */
export interface Candle {
  id: number | string;
  /** Open time in milliseconds. */
  time: number;
  /** Open time in seconds. */
  from: number;
  /** Close time in seconds, when known. */
  to: number | null;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Alias of `low`. */
  min: number;
  /** Alias of `high`. */
  max: number;
  volume: number;
  activeId?: number;
  /** Candle size in seconds. */
  size?: number;
}

export interface Balance {
  id: number;
  type: BalanceType | number;
  amount: number;
  currency?: string;
  is_fiat?: boolean;
  [key: string]: unknown;
}

export interface GetCandlesParams {
  activeId: number;
  /** Candle size in seconds, e.g. 60. */
  size: number;
  count?: number;
  /** Unix seconds. */
  from?: number;
  /** Unix seconds. With `count` and no `to`/`toId`, defaults to now. */
  to?: number;
  fromId?: number;
  toId?: number;
  onlyClosed?: boolean;
}

export interface GetPositionsParams {
  userBalanceId: number;
  instrumentTypes: readonly InstrumentType[];
  offset?: number;
  limit?: number;
  timeoutMs?: number;
}

export interface GetOrdersParams {
  userBalanceId: number;
  kind?: string;
  instrumentTypes?: readonly InstrumentType[];
  timeoutMs?: number;
}

export interface OpenOptionParams {
  userBalanceId: number;
  activeId: number;
  direction: Direction;
  /** Expiry as Unix seconds. */
  expired: number;
  /** Stake amount. */
  price: number;
  /** Quote scaled to an integer, see `toWireValue`. */
  value: number;
  profitPercent?: number;
  refundValue?: number;
}

export interface BlitzOptionParams extends OpenOptionParams {
  /** Option length in seconds. */
  expirationSize: number;
}

export interface BuyDigitalParams {
  userBalanceId: number;
  /** Strike symbol such as `do76A20260807D231900T1MPSPT`. */
  instrumentId: string;
  amount: number | string;
  /** The parent instrument's `index`. */
  instrumentIndex: number;
  assetId: number;
}

/** Reply to an accepted order. The broker may add more fields. */
export interface PlaceReply {
  id?: number | string;
  position_id?: number | string;
  order_id?: number | string;
  [key: string]: unknown;
}
