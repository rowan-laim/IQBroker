/**
 * Wraps one broker "place" call and sorts the result into three outcomes
 * instead of the old "it threw / it didn't":
 *
 *   CONFIRMED  the broker returned a usable id; safe to treat as open.
 *   REJECTED   the broker explicitly refused (a non-timeout error, or a reply
 *              carrying an error shape). Never treat as open.
 *   UNCERTAIN  timeout / socket closed, or a reply with neither id nor error.
 *              The order may or may not exist: resolve it by checking
 *              positions before doing anything else.
 */
import type { PlaceReply } from '../../api/types.js';
import { isUncertainFailure } from '../../errors.js';
import { extractPlaceId } from '../recovery/matching.js';

export const OUTCOME = {
  CONFIRMED: 'CONFIRMED',
  REJECTED: 'REJECTED',
  UNCERTAIN: 'UNCERTAIN',
} as const;
export type PlacementOutcome = (typeof OUTCOME)[keyof typeof OUTCOME];

export interface GuardResult {
  outcome: PlacementOutcome;
  reply?: PlaceReply;
  error?: Error;
  placeId?: string | number | null;
  /** True when the id came from recovery rather than the original reply. */
  recovered?: boolean;
}

const REJECTION_WORDS =
  /\b(reject(ed)?|invalid|fail(ed|ure)?|not allowed|too short|expired|out of range|suspend(ed)?|not available|closed|disabled|maintenance|cannot purchase|insufficient)\b/i;

/**
 * Does a resolved (non-throwing) reply carry an explicit refusal, such as
 * `{ success: false }` or `{ code: 'invalid_expiration' }`?
 *
 * A bare `{ success: true }` is not a refusal: the broker acknowledged the
 * request but has not yet sent the frame with the order id.
 */
export function isExplicitRejection(res: unknown): boolean {
  if (!res || typeof res !== 'object') return false;
  const r = res as Record<string, any>;

  if (r.success === false) return true;
  if (r.status === 'error' || r.result === 'error') return true;

  const hasId = r.id != null || r.order_id != null || r.position_id != null || r.option_id != null;
  if (hasId) return false;
  if (r.success === true) return false;

  const code = r.code ?? r.result?.code ?? r.error?.code;
  if (code != null && /error|reject|invalid|fail/i.test(String(code))) return true;

  const message = String(r.message ?? r.error?.message ?? r.result?.message ?? r.msg ?? '');
  if (message && REJECTION_WORDS.test(message)) return true;

  // A reply with a message and no id, not marked successful, is treated as a refusal.
  return typeof r.message === 'string' && r.message.length > 0;
}

/**
 * Run `placeFn` and classify the result.
 *
 * @param options.onUncertain Called on timeouts and id-less acks. Return a reply
 *   with an id to confirm the order, or null to leave it UNCERTAIN.
 */
export async function guardedPlace(
  placeFn: () => Promise<PlaceReply>,
  options: { onUncertain?: (err: Error | null) => Promise<PlaceReply | null> } = {},
): Promise<GuardResult> {
  const { onUncertain } = options;

  let reply: PlaceReply;
  try {
    reply = await placeFn();
  } catch (err) {
    const error = err as Error;
    if (!isUncertainFailure(error)) return { outcome: OUTCOME.REJECTED, error };
    const recovered = onUncertain ? await onUncertain(error) : null;
    if (recovered) return { outcome: OUTCOME.CONFIRMED, reply: recovered, placeId: extractPlaceId(recovered), recovered: true };
    return { outcome: OUTCOME.UNCERTAIN, error };
  }

  if (isExplicitRejection(reply)) return { outcome: OUTCOME.REJECTED, reply };

  const placeId = extractPlaceId(reply);
  if (placeId != null) return { outcome: OUTCOME.CONFIRMED, reply, placeId };

  // No id and no error shape: ambiguous, never assumed to be a success.
  const recovered = onUncertain ? await onUncertain(null) : null;
  if (recovered) return { outcome: OUTCOME.CONFIRMED, reply: recovered, placeId: extractPlaceId(recovered), recovered: true };
  return { outcome: OUTCOME.UNCERTAIN, reply };
}
