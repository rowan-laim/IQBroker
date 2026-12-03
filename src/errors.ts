/**
 * Error hierarchy for iqbroker.
 *
 * Every error thrown by the library extends {@link IQError} and carries a
 * stable string `code`, so callers can branch on `err.code` or `instanceof`
 * instead of parsing messages.
 */

export type IQErrorCode =
  | 'AUTH_FAILED'
  | 'REQUEST_TIMEOUT'
  | 'REQUEST_REJECTED'
  | 'TRANSPORT'
  | 'INVALID_ARGUMENT'
  | 'INVALID_DURATION'
  | 'PLACEMENT_REJECTED'
  | 'PLACEMENT_UNCERTAIN'
  | 'IQ_ERROR';

/** Base class for all errors thrown by this library. */
export class IQError extends Error {
  readonly code: IQErrorCode;

  constructor(message: string, code: IQErrorCode = 'IQ_ERROR', options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
  }
}

/** The session id was missing, rejected, or could not be refreshed. */
export class AuthenticationError extends IQError {
  constructor(message = 'authentication failed: ssid rejected', options?: { cause?: unknown }) {
    super(message, 'AUTH_FAILED', options);
  }
}

/** A request got no reply within its timeout. */
export class RequestTimeoutError extends IQError {
  readonly requestName: string;
  constructor(requestName: string, requestId: string) {
    super(`request ${requestId} (${requestName}) timed out`, 'REQUEST_TIMEOUT');
    this.requestName = requestName;
  }
}

/** The broker answered a request with an explicit failure. */
export class RequestRejectedError extends IQError {
  readonly reply: unknown;
  constructor(message: string, reply?: unknown) {
    super(message, 'REQUEST_REJECTED');
    this.reply = reply;
  }
}

/** The socket is not open, or closed while a request was in flight. */
export class TransportError extends IQError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, 'TRANSPORT', options);
  }
}

/** A caller-supplied argument was missing or malformed. */
export class InvalidArgumentError extends IQError {
  constructor(message: string) {
    super(message, 'INVALID_ARGUMENT');
  }
}

/** An expiry was missing, in the past, or shorter than the safe minimum. */
export class InvalidDurationError extends IQError {
  readonly details: Record<string, unknown>;
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'INVALID_DURATION');
    this.details = details;
  }
}

/** The broker explicitly refused an order. */
export class PlacementRejectedError extends IQError {
  readonly reply: unknown;
  constructor(message: string, reply?: unknown, options?: { cause?: unknown }) {
    super(message, 'PLACEMENT_REJECTED', options);
    this.reply = reply;
  }
}

/**
 * It is unknown whether an order was filled (timeout, or an ack without an id).
 * Check positions before retrying, or you may place the order twice.
 */
export class UncertainOutcomeError extends IQError {
  readonly reply: unknown;
  constructor(message: string, reply?: unknown, options?: { cause?: unknown }) {
    super(message, 'PLACEMENT_UNCERTAIN', options);
    this.reply = reply;
  }
}

/** True for {@link AuthenticationError} and anything tagged `AUTH_FAILED`. */
export function isAuthenticationError(err: unknown): err is AuthenticationError {
  return (
    err instanceof AuthenticationError ||
    (typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'AUTH_FAILED')
  );
}

/** True when a failure means the order may or may not have been filled. */
export function isUncertainFailure(err: unknown): boolean {
  return err instanceof RequestTimeoutError || err instanceof TransportError;
}
