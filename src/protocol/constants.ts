/**
 * Wire-protocol constants for the IQ Option (Quadcode) WebSocket API.
 * Plain frozen objects, no logic and no I/O.
 */

export const BALANCE_TYPE = {
  REAL: 1,
  TOURNAMENT: 2,
  PRACTICE: 4,
} as const;
export type BalanceType = (typeof BALANCE_TYPE)[keyof typeof BALANCE_TYPE];

/** `option_type_id` values accepted by `binary-options.open-option`. */
export const OPTION_TYPE_ID = {
  /** Classic option, longer fixed expiry. */
  BINARY: 1,
  /** Short (about 1-5 minute) fixed-grid expiry. */
  TURBO: 3,
  /** Seconds-based expiry, requires `expiration_size`. */
  BLITZ: 12,
} as const;

export const INSTRUMENT_TYPE = {
  BINARY: 'binary-option',
  TURBO: 'turbo-option',
  BLITZ: 'blitz-option',
  DIGITAL: 'digital-option',
  FX: 'fx-option',
  EXCHANGE: 'exchange-option',
  MARGINAL_FOREX: 'marginal-forex',
  MARGINAL_CFD: 'marginal-cfd',
  MARGINAL_CRYPTO: 'marginal-crypto',
} as const;
export type InstrumentType = (typeof INSTRUMENT_TYPE)[keyof typeof INSTRUMENT_TYPE];

export const DIRECTION = {
  CALL: 'call',
  PUT: 'put',
} as const;
export type Direction = (typeof DIRECTION)[keyof typeof DIRECTION];

/** Option products supported by the placement layer. */
export type Product = 'turbo' | 'binary' | 'blitz' | 'digital';

/** Request names sent inside a `sendMessage` envelope. */
export const METHOD = {
  AUTHENTICATE: 'authenticate',
  GET_PROFILE: 'core.get-profile',
  GET_BALANCES: 'internal-billing.get-balances',
  GET_CANDLES: 'get-candles',
  GET_FIRST_CANDLES: 'get-first-candles',
  GET_POSITIONS: 'portfolio.get-positions',
  GET_ORDERS: 'portfolio.get-orders',
  SUBSCRIBE_POSITIONS: 'subscribe-positions',
  OPEN_OPTION: 'binary-options.open-option',
  ROLLOVER_OPTION: 'rollover-option',
  SELL_OPTIONS: 'sell-options',
  PLACE_DIGITAL_OPTION: 'digital-options.place-digital-option',
  GET_DIGITAL_INSTRUMENTS: 'digital-option-instruments.get-instruments',
  GET_DIGITAL_UNDERLYINGS: 'digital-option-instruments.get-underlying-list',
  GET_TOP_ASSETS: 'get-top-assets',
  GET_ACTIVE: 'get-active',
  GET_ACTIVES_INDEX: 'get-actives-index',
  GET_INITIALIZATION_DATA: 'get-initialization-data',
  GET_BINARY_INITIALIZATION_DATA: 'binary-options.get-initialization-data',
  GET_TRADING_GROUP_PARAMS: 'trading-settings.get-trading-group-params',
  GET_SCRIPT_INDICATORS: 'tech-instruments.get-script-indicators',
} as const;

/** Stream names used in `subscribeMessage` / pushed back as frames. */
export const STREAM = {
  CANDLE_GENERATED: 'candle-generated',
  CANDLES_GENERATED: 'candles-generated',
  POSITIONS_STATE: 'positions-state',
  POSITION_CHANGED: 'portfolio.position-changed',
  POSITION_CHANGED_PUSH: 'position-changed',
  ORDER_CHANGED: 'portfolio.order-changed',
  ORDER_CHANGED_PUSH: 'order-changed',
  BALANCE_CHANGED: 'balances.balance-changed',
  INTERNAL_BILLING_BALANCE_CHANGED: 'internal-billing.balance-changed',
  DIGITAL_CLIENT_PRICE_SUBSCRIBE: 'trading-settings.digital-option-client-price-generated',
  DIGITAL_CLIENT_PRICE: 'digital-option-client-price-generated',
  STANDARD_LIBRARY_CHANGED: 'tech-instruments.standard-library-changed',
  PROFILE_CHANGED: 'core.profile-changed',
} as const;

export const DEFAULT_WS_URL = 'wss://ws.iqoption.com/echo/websocket';
export const DEFAULT_LOGIN_URL = 'https://auth.iqoption.com/api/v2/login';
