import type { PlaceReply } from '../api/types.js';
import { InvalidArgumentError, PlacementRejectedError, UncertainOutcomeError } from '../errors.js';
import { DEFAULT_MIN_DURATION_MS, assertValidExpiry } from './guards/durationGuard.js';
import { OUTCOME, guardedPlace } from './guards/executionGuard.js';
import type { TradeLedger, TradeRecord } from '../ledger/TradeLedger.js';
import { PlacerRegistry, createDefaultRegistry } from './placers/PlacerRegistry.js';
import type { OrderGateway, Prepared, TradeRequest } from './types.js';

export interface ExecuteTradeOptions {
  /** Custom placers. Defaults to turbo, binary, blitz and digital. */
  registry?: PlacerRegistry;
  /** When given, a confirmed order is recorded here. Rejected or uncertain ones never are. */
  ledger?: TradeLedger;
}

export interface ExecuteTradeResult {
  placeId: string | number;
  reply: PlaceReply;
  prepared: Prepared;
  /** Set when a ledger was supplied. */
  record?: TradeRecord;
  /** True when the id was recovered after a timeout instead of coming from the reply. */
  recovered: boolean;
}

const defaultRegistry = createDefaultRegistry();

/**
 * Place an order through a fixed pipeline, with no shortcuts:
 *
 *  1. `placer.prepare`        choose the expiry (never sends anything);
 *  2. `assertValidExpiry`     refuse zero, past or too-short expiries;
 *  3. `beforePlace`           your optional last-moment veto;
 *  4. `guardedPlace`          send it and classify the answer.
 *
 * Only a CONFIRMED order is returned (and recorded). A refusal throws
 * {@link PlacementRejectedError}; an unknown result throws
 * {@link UncertainOutcomeError}. Check positions before retrying that one.
 */
export async function executeTrade(
  client: OrderGateway,
  request: TradeRequest,
  options: ExecuteTradeOptions = {},
): Promise<ExecuteTradeResult> {
  const { product, asset } = request;
  if (!product) throw new InvalidArgumentError('executeTrade: request.product is required');
  if (!asset || asset.activeId == null) throw new InvalidArgumentError('executeTrade: request.asset.activeId is required');

  const placer = (options.registry ?? defaultRegistry).get(product);
  const ctx = { ...request, client };

  const prepared = await placer.prepare(ctx);
  const now = Date.now();
  assertValidExpiry(prepared.expired, {
    now,
    minDurationMs: request.minDurationMs ?? DEFAULT_MIN_DURATION_MS,
    label: product,
  });

  request.beforePlace?.({ prepared, product });

  const result = await guardedPlace(() => placer.place(ctx, prepared), { onUncertain: request.onRecoverUncertain });

  if (result.outcome === OUTCOME.REJECTED) {
    const message = result.error?.message ?? `${product} order was rejected by the broker`;
    throw new PlacementRejectedError(message, result.reply, { cause: result.error });
  }

  if (result.outcome === OUTCOME.UNCERTAIN || result.placeId == null || !result.reply) {
    throw new UncertainOutcomeError(
      `${product} order outcome is uncertain: no order id was returned and none was recovered. ` +
        'It may or may not have been filled. Check positions before placing again. Nothing was recorded.',
      result.reply,
      { cause: result.error },
    );
  }

  const record = options.ledger?.recordPlacement({
    id: String(result.placeId),
    orderId: result.placeId,
    positionId: product === 'digital' ? null : result.placeId,
    externalId: product === 'digital' ? null : result.placeId,
    activeId: asset.activeId,
    symbol: asset.symbol,
    product,
    direction: request.direction,
    stake: request.stake,
    entryPrice: request.entryPrice,
    entryTime: now,
    expiryTime: prepared.expired * 1000,
    payoutPercent: asset.payoutPercent ?? null,
    account: request.account,
    expirationSize: prepared.expirationSize ?? null,
    instrumentId: prepared.instrumentId ?? null,
    recovered: result.recovered === true,
    meta: request.meta,
  });

  return { placeId: result.placeId, reply: result.reply, prepared, record, recovered: result.recovered === true };
}
