/**
 * Recovering a fill when the place call timed out or was acked without an id.
 *
 * The broker can open the option and still fail to deliver its "opened" frame
 * before the timeout. Matching positions and orders by instrument, direction,
 * product, stake and recency finds the order so it is not placed twice.
 */
import type { PlaceReply } from '../../api/types.js';
import { INSTRUMENT_TYPE, type Product } from '../../protocol/constants.js';

const INSTRUMENT_TO_PRODUCT: Readonly<Record<string, Product>> = Object.freeze({
  [INSTRUMENT_TYPE.TURBO]: 'turbo',
  [INSTRUMENT_TYPE.BINARY]: 'binary',
  [INSTRUMENT_TYPE.BLITZ]: 'blitz',
  [INSTRUMENT_TYPE.DIGITAL]: 'digital',
  turbo: 'turbo',
  binary: 'binary',
  blitz: 'blitz',
  digital: 'digital',
});

const firstDefined = (...vals: unknown[]) => vals.find((v) => v != null && v !== '') ?? null;

function isNumericId(v: unknown): boolean {
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v === 'string') return /^\d+$/.test(v);
  return false;
}

/** Prefer a numeric broker id over hex/UUID wrapper ids when both are present. */
export function pickNumericFirst(...vals: unknown[]): string | number | null {
  const numeric = vals.find(isNumericId);
  if (numeric != null) return numeric as string | number;
  return firstDefined(...vals) as string | number | null;
}

/** The id of an accepted order from the different reply shapes, or null. */
export function extractPlaceId(res: unknown): string | number | null {
  if (res == null || typeof res !== 'object') return null;
  const r = res as Record<string, any>;
  const raw = nestedRaw(r);
  return pickNumericFirst(
    r.id,
    r.result?.id,
    r.external_id,
    r.option_id,
    r.position_id,
    r.order_id,
    r.result?.external_id,
    r.result?.option_id,
    r.result?.position_id,
    r.result?.order_id,
    raw?.option_id,
    raw?.id,
    raw?.position_id,
    Array.isArray(raw?.order_ids) ? raw.order_ids[0] : null,
    raw?.order_id,
  );
}

function asList(value: any): any[] {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  for (const candidate of [value.items, value.positions, value.positions?.items, value.orders, value.orders?.items, value.result]) {
    if (Array.isArray(candidate)) return candidate;
  }
  if (value.result && typeof value.result === 'object') return asList(value.result);
  return [];
}

/** Rows from a `get-positions` or `get-orders` reply. */
export function flattenPositions(reply: unknown): Record<string, any>[] {
  return asList(reply).filter((row) => row && typeof row === 'object');
}

function nestedRaw(obj: any): any {
  if (!obj?.raw_event || typeof obj.raw_event !== 'object') return null;
  return Object.values(obj.raw_event).find((v) => v && typeof v === 'object') ?? null;
}

function normalizeDirection(value: unknown): string | null {
  if (value == null) return null;
  const s = String(value).toLowerCase();
  if (s === 'call' || s === 'buy' || s === '1') return 'call';
  if (s === 'put' || s === 'sell' || s === '-1') return 'put';
  return s;
}

function productFromInstrumentType(type: unknown, fallback: Product | null = null): Product | null {
  if (type == null || type === '') return fallback;
  const s = String(type).toLowerCase();
  const known = INSTRUMENT_TO_PRODUCT[s];
  if (known) return known;
  if (s.includes('blitz')) return 'blitz';
  if (s.includes('turbo')) return 'turbo';
  if (s.includes('digital')) return 'digital';
  if (s.includes('binary')) return 'binary';
  return fallback;
}

function openTimeMs(obj: any, raw: any): number | null {
  const v = firstDefined(
    obj?.open_time, obj?.openTime, obj?.created, obj?.create_time, obj?.opened_at, obj?.open_at,
    raw?.open_time, raw?.created, raw?.create_time, raw?.open_at,
  );
  if (v == null) return null;
  if (typeof v === 'string' && Number.isNaN(Number(v))) {
    const parsed = Date.parse(v);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n < 1e12 ? n * 1000 : n;
}

/** A position, order or push normalized to the fields matching needs. */
export interface ServerTrade {
  id: string | number | null;
  orderId: string | number | null;
  positionId: string | number | null;
  externalId: string | number | null;
  activeId: number | null;
  direction: string | null;
  product: Product | null;
  instrumentType: string | null;
  instrumentId: string | null;
  stake: number | null;
  openedAt: number | null;
  status: string | null;
  raw: unknown;
}

export function summarizeServerTrade(obj: any): ServerTrade | null {
  if (!obj || typeof obj !== 'object') return null;
  const raw = nestedRaw(obj);

  const instrumentType = firstDefined(obj.instrument_type, obj.instrumentType, raw?.instrument_type, obj.type, raw?.type);
  const product = productFromInstrumentType(instrumentType, productFromInstrumentType(obj.type));
  const activeId = firstDefined(
    obj.active_id, obj.activeId, obj.act, obj.asset_id, obj.assetId,
    raw?.active_id, raw?.activeId, raw?.act, raw?.asset_id,
  );
  const direction = normalizeDirection(firstDefined(obj.direction, raw?.direction, obj.side, raw?.side));
  const stake = Number(
    firstDefined(obj.invest, obj.buy_amount, obj.amount, obj.price, raw?.invest, raw?.buy_amount, raw?.amount, raw?.price),
  );
  const id = pickNumericFirst(
    obj.external_id,
    obj.option_id,
    obj.order_id,
    raw?.option_id,
    raw?.id,
    raw?.position_id,
    Array.isArray(raw?.order_ids) ? raw.order_ids[0] : null,
    obj.position_id,
    obj.id,
  );
  const orderId = pickNumericFirst(
    obj.order_id,
    Array.isArray(raw?.order_ids) ? raw.order_ids[0] : null,
    Array.isArray(obj.order_ids) ? obj.order_ids[0] : null,
    raw?.order_id,
    obj.external_id,
    raw?.id,
  );
  const positionId = pickNumericFirst(obj.external_id, raw?.option_id, raw?.id, obj.position_id, raw?.position_id, obj.id);
  const instrumentId = firstDefined(obj.instrument_id, obj.instrumentId, raw?.instrument_id);
  const status = String(firstDefined(obj.status, raw?.status) ?? '').toLowerCase();

  return {
    id: id as ServerTrade['id'],
    orderId: orderId as ServerTrade['orderId'],
    positionId: positionId as ServerTrade['positionId'],
    externalId: firstDefined(obj.external_id, id) as ServerTrade['externalId'],
    activeId: activeId != null ? Number(activeId) : null,
    direction,
    product,
    instrumentType: instrumentType != null ? String(instrumentType) : null,
    instrumentId: instrumentId != null ? String(instrumentId) : null,
    stake: Number.isFinite(stake) ? stake : null,
    openedAt: openTimeMs(obj, raw),
    status: status || null,
    raw: obj,
  };
}

/** What we tried to place, to be matched against what the server shows. */
export interface PlacementIntent {
  activeId: number;
  direction?: string;
  product?: string;
  instrumentId?: string;
  stake?: number;
  /** Epoch ms when the order was sent. */
  startedAt?: number;
}

export function matchesIntent(
  intent: PlacementIntent,
  found: ServerTrade | null,
  options: { now?: number; alreadyTracked?: (id: string | number) => boolean } = {},
): boolean {
  if (!intent || !found) return false;
  const { now = Date.now(), alreadyTracked } = options;

  if (found.id == null && found.orderId == null && found.positionId == null) return false;
  if (found.activeId != null && Number(found.activeId) !== Number(intent.activeId)) return false;
  if (intent.direction && found.direction && found.direction !== intent.direction) return false;
  if (intent.product && found.product && found.product !== intent.product) return false;
  if (intent.instrumentId && found.instrumentId && String(found.instrumentId) !== String(intent.instrumentId)) return false;
  if (Number.isFinite(Number(intent.stake)) && found.stake != null && Math.abs(found.stake - Number(intent.stake)) > 0.05) return false;
  if (found.status && found.status !== 'open' && found.status !== 'pending' && found.status !== 'filled') return false;

  if (alreadyTracked) {
    const ids = [found.id, found.orderId, found.positionId, found.externalId].filter((x): x is string | number => x != null);
    if (ids.some((id) => alreadyTracked(id))) return false;
  }

  const openedAt = found.openedAt;
  if (openedAt != null && Number.isFinite(Number(intent.startedAt))) {
    if (openedAt < Number(intent.startedAt) - 5_000) return false;
    if (openedAt > now + 5_000) return false;
  }
  return true;
}

/** The most recent server row matching the intent, or null. */
export function pickBestMatch(
  intent: PlacementIntent,
  candidates: readonly unknown[] | null | undefined,
  options?: Parameters<typeof matchesIntent>[2],
): ServerTrade | null {
  const hits = (candidates ?? [])
    .map(summarizeServerTrade)
    .filter((row): row is ServerTrade => row !== null && matchesIntent(intent, row, options));
  hits.sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0));
  return hits[0] ?? null;
}

/** Turn a matched server row into a reply shaped like a normal place reply. */
export function toRecoveredPlaceReply(found: ServerTrade | null): PlaceReply | null {
  if (!found) return null;
  return {
    id: (found.orderId ?? found.id ?? found.positionId) ?? undefined,
    position_id: (found.positionId ?? found.id) ?? undefined,
    order_id: found.orderId ?? undefined,
    external_id: (found.externalId ?? found.id) ?? undefined,
    recovered: true,
    recoverySource: found.status ? `server:${found.status}` : 'server',
  };
}
