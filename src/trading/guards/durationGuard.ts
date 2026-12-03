import { InvalidDurationError } from '../../errors.js';

/**
 * Anything shorter than this is effectively a zero-length option, even if it
 * is technically above 0 ms (a stale quote or a wrong duration-table entry).
 */
export const DEFAULT_MIN_DURATION_MS = 5000;

/** Milliseconds until `expiredEpochSeconds`, or `NaN` when the value is unusable. */
export function resolveDurationMs(expiredEpochSeconds: unknown, now: number = Date.now()): number {
  const n = Number(expiredEpochSeconds);
  if (!Number.isFinite(n) || n <= 0) return NaN;
  return n * 1000 - now;
}

/**
 * Throw {@link InvalidDurationError} unless the expiry is a finite time in the
 * future, at least `minDurationMs` away. A bad value is never replaced with a
 * made-up one: treat a throw as "do not place this order".
 *
 * @returns the time to expiry in milliseconds.
 */
export function assertValidExpiry(
  expired: unknown,
  options: { now?: number; minDurationMs?: number; label?: string } = {},
): number {
  const { now = Date.now(), minDurationMs = DEFAULT_MIN_DURATION_MS, label = 'trade' } = options;
  const durationMs = resolveDurationMs(expired, now);

  if (!Number.isFinite(durationMs)) {
    throw new InvalidDurationError(`${label}: expiry is missing or not a finite positive value (expired=${String(expired)})`, {
      expired,
      durationMs,
    });
  }
  if (durationMs <= 0) {
    throw new InvalidDurationError(`${label}: expiry is in the past or equal to now (durationMs=${durationMs})`, {
      expired,
      durationMs,
    });
  }
  if (durationMs < minDurationMs) {
    throw new InvalidDurationError(`${label}: duration ${durationMs}ms is below the minimum safe duration ${minDurationMs}ms`, {
      expired,
      durationMs,
      minDurationMs,
    });
  }
  return durationMs;
}
