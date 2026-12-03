/** Shapes of the JSON frames exchanged over the socket. */

/** A frame received from the server. */
export interface Frame {
  name?: string;
  request_id?: string | number;
  msg?: any;
  [key: string]: unknown;
}

/** A frame sent to the server. `local_time` is added automatically. */
export interface Envelope {
  name: string;
  request_id?: string;
  msg?: unknown;
  [key: string]: unknown;
}

/** Options accepted by `call()` for a single request. */
export interface CallOptions {
  /** Protocol version of the request. Defaults to `'1.0'`. */
  version?: string;
  /** Per-request timeout in milliseconds. */
  timeoutMs?: number;
  /** Send `body` as the frame's `msg` directly, without the `sendMessage` wrapper. */
  raw?: boolean;
  /**
   * For order placement: after a bare `{ success: true }` ack, wait up to
   * `graceMs` for one of these pushed frames and resolve with its payload.
   */
  awaitPush?: { names: string[]; graceMs: number };
}

/** Options for a stream subscription. `version: null` omits the field. */
export interface SubscribeOptions {
  version?: string | null;
}

/** Returned by every subscription helper. */
export interface Subscription {
  unsubscribe(): void;
}
