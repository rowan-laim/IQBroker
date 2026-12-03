/**
 * iqbroker: a typed client for the IQ Option (Quadcode) WebSocket API.
 *
 * Unofficial and not affiliated with IQ Option. Trading carries risk.
 *
 * @packageDocumentation
 */

// Client
export { IQClient } from './client/index.js';
export type { IQClientOptions } from './client/index.js';

// Authentication
export * from './auth/index.js';

// Errors and logging
export * from './errors.js';
export { createConsoleLogger, silentLogger } from './logging/Logger.js';
export type { Logger, LogLevel } from './logging/Logger.js';

// Protocol constants and types
export * from './protocol/constants.js';
export type { CallOptions, Envelope, Frame, Subscription, SubscribeOptions } from './protocol/messages.js';

// Domain APIs and data types
export * from './api/index.js';

// Transport (for advanced use and testing)
export { WebSocketTransport, isAuthSuccess } from './transport/index.js';
export type { Transport, WebSocketTransportOptions } from './transport/index.js';

// Pure helpers
export * as timing from './timing/index.js';
export * from './assets/index.js';

// Order placement and recovery
export * from './trading/index.js';

// Optional trade ledger
export * from './ledger/index.js';
