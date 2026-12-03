/**
 * Filtering and classifying tradeable instruments from the initialization
 * bundle: categories, schedules and per-product lists. Pure, no I/O.
 */
import { INSTRUMENT_TYPE, type InstrumentType, type Product } from '../protocol/constants.js';
import { cleanLabel, displayNameForActive } from './displayNames.js';

type Active = Record<string, any>;

export const ASSET_CATEGORIES = ['forex', 'crypto', 'stock', 'commodity', 'index', 'etf'] as const;
export type AssetCategory = (typeof ASSET_CATEGORIES)[number];

const CATEGORY_ALIASES: Readonly<Record<string, AssetCategory>> = Object.freeze({
  currency: 'forex',
  currencies: 'forex',
  cryptocurrency: 'crypto',
  cryptocurrencies: 'crypto',
  stocks: 'stock',
  share: 'stock',
  shares: 'stock',
  equity: 'stock',
  equities: 'stock',
  commodities: 'commodity',
  indices: 'index',
  indexes: 'index',
  etfs: 'etf',
});

/** Instrument type string for each product. */
export const PRODUCT_INSTRUMENT_TYPE: Readonly<Record<Product, InstrumentType>> = Object.freeze({
  turbo: INSTRUMENT_TYPE.TURBO,
  binary: INSTRUMENT_TYPE.BINARY,
  blitz: INSTRUMENT_TYPE.BLITZ,
  digital: INSTRUMENT_TYPE.DIGITAL,
});

export function instrumentTypesForProducts(products: readonly Product[] | null | undefined): InstrumentType[] {
  return (products ?? []).map((p) => PRODUCT_INSTRUMENT_TYPE[p]).filter(Boolean);
}

const isCategory = (s: string): s is AssetCategory => (ASSET_CATEGORIES as readonly string[]).includes(s);

/** Map a free-form group label ("front.Cryptocurrencies", "Stocks OTC") to a category. */
export function normalizeCategoryName(raw: unknown): AssetCategory | null {
  if (raw == null || raw === '') return null;
  const s = String(raw).toLowerCase().replace(/^front\./, '').replace(/[_-]+/g, ' ').replace(/\s+otc$/, '').trim();
  const compact = s.replace(/\s+/g, '');

  for (const key of [compact, s]) {
    if (isCategory(key)) return key;
    const alias = CATEGORY_ALIASES[key];
    if (alias) return alias;
  }
  for (const key of ASSET_CATEGORIES) {
    if (compact.includes(key) || s.includes(key)) return key;
  }
  for (const [alias, canonical] of Object.entries(CATEGORY_ALIASES)) {
    if (compact.includes(alias) || s.includes(alias)) return canonical;
  }
  return null;
}

const FOREX_PAIR_RE = /^(EUR|GBP|USD|AUD|NZD|CAD|CHF|JPY|NOK|SEK|SGD|HKD|ZAR|MXN|TRY|PLN)(EUR|GBP|USD|AUD|NZD|CAD|CHF|JPY|NOK|SEK|SGD|HKD|ZAR|MXN|TRY|PLN)/i;
const CRYPTO_RE = /BTC|ETH|XRP|LTC|DOGE|ADA|SOL|DOT|AVAX|MATIC|BNB|LINK|UNI|ATOM|NEAR|APT|ARB|SHIB|PEPE|TON|TRX|XLM|BCH|ETC|FIL|ICP|AAVE|MKR|DYDX/i;
const COMMODITY_RE = /XAU|XAG|XPT|XPD|USO|UKO|BRENT|WTI|NATGAS|OIL|GOLD|SILVER|COPPER|NGAS/i;
const INDEX_RE = /SPX|NDX|DJI|DAX|FTSE|NKY|NIKKEI|HSI|CAC|US500|US100|US30|GER40|UK100|JPN225|EUROSTOXX/i;
const ETF_RE = /^(SPY|QQQ|IWM|DIA|EEM|EFA|GLD|SLV|TLT|UVXY|VXX)/i;

function bareSymbol(active: Active): string {
  for (const field of [active?.ticker, active?.name, active?.description, active?.underlying]) {
    const compact = (cleanLabel(field) ?? '')
      .replace(/-op$/i, '')
      .replace(/\s*\(\s*OTC\s*\)\s*/gi, '')
      .replace(/[-_\s]OTC$/i, '')
      .replace(/\//g, '')
      .replace(/\s+/g, '');
    if (compact && !/^otc$/i.test(compact)) return compact;
  }
  return '';
}

function inferCategoryFromName(active: Active): AssetCategory | null {
  const symbol = bareSymbol(active);
  if (!symbol) return null;
  if (ETF_RE.test(symbol)) return 'etf';
  if (INDEX_RE.test(symbol)) return 'index';
  if (COMMODITY_RE.test(symbol)) return 'commodity';
  if (CRYPTO_RE.test(symbol)) return 'crypto';
  if (FOREX_PAIR_RE.test(symbol)) return 'forex';
  return null;
}

function categoryFromGroupLabel(raw: unknown): AssetCategory | null {
  const category = normalizeCategoryName(raw);
  if (category) return category;
  if (raw == null || raw === '') return null;
  const s = String(raw).toLowerCase().replace(/^front\./, '');
  if (/crypto/.test(s)) return 'crypto';
  if (/commodit/.test(s)) return 'commodity';
  if (/indic/.test(s)) return 'index';
  if (/\betf\b/.test(s)) return 'etf';
  if (/(forex|currency)/.test(s)) return 'forex';
  if (/equit|stock|share|industrial|health|technology|consumer|utilit|financial|material|energy|telecom|real estate|bond/.test(s)) {
    return 'stock';
  }
  return null;
}

/** Build an `activeId -> category` map from a `get-actives-index` reply. */
export function indexToCategoryMap(indexPayload: any): Map<number | string, AssetCategory> {
  const map = new Map<number | string, AssetCategory>();
  const root = indexPayload?.result && typeof indexPayload.result === 'object' ? indexPayload.result : indexPayload;
  if (!root || typeof root !== 'object') return map;
  for (const [key, ids] of Object.entries(root)) {
    const category = normalizeCategoryName(key);
    if (!category || !Array.isArray(ids)) continue;
    for (const id of ids) {
      const numeric = Number(id);
      map.set(Number.isFinite(numeric) ? numeric : id, category);
    }
  }
  return map;
}

/** Work out an instrument's category from the index, its own fields, its group, or its name. */
export function classifyActiveCategory(
  active: Active,
  categoryIndex: ReadonlyMap<number | string, AssetCategory> | null = null,
  groups: Record<string, unknown> | null = null,
): AssetCategory | null {
  const id = active?.id ?? active?.active_id;
  if (categoryIndex && id != null && categoryIndex.has(id)) return categoryIndex.get(id) ?? null;

  for (const field of [active?.group_name, active?.active_type, active?.type, active?.group, active?.image]) {
    if (typeof field === 'number') continue;
    const category = normalizeCategoryName(field);
    if (category) return category;
  }

  const gid = active?.group_id ?? active?.active_group_id;
  if (groups && gid != null) {
    const fromGroup = categoryFromGroupLabel(groups[String(gid)]);
    if (fromGroup) return fromGroup;
  }
  return inferCategoryFromName(active);
}

// ---- schedules --------------------------------------------------------------

/** Find an instrument's trading schedule, also looking at its siblings in other products. */
export function findActiveSchedule(active: Active | null | undefined, initPayload: Record<string, any> | null = null): unknown[] | null {
  const own = [active?.schedule, active?.option?.schedule].find((s) => Array.isArray(s) && s.length > 0);
  if (own) return own as unknown[];
  if (initPayload && active?.id) {
    for (const product of ['turbo', 'binary', 'blitz', 'digital']) {
      const other = initPayload[product]?.actives?.[active.id];
      const found = [other?.schedule, other?.option?.schedule].find((s) => Array.isArray(s) && s.length > 0);
      if (found) return found as unknown[];
    }
  }
  return null;
}

/** `[start, end]` or `{ open|start|from, close|end|to }` to bounds in seconds. */
export function scheduleRangeBounds(range: unknown): { startSec: number; endSec: number } {
  if (Array.isArray(range) && range.length >= 2) return { startSec: Number(range[0]), endSec: Number(range[1]) };
  if (range && typeof range === 'object') {
    const r = range as Record<string, unknown>;
    return { startSec: Number(r.open ?? r.start ?? r.from), endSec: Number(r.close ?? r.end ?? r.to) };
  }
  return { startSec: NaN, endSec: NaN };
}

export interface ScheduleStatus {
  isClosed: boolean;
  closeAtSec: number | null;
  timeUntilCloseSec: number;
}

/** Is the instrument open now, and until when? */
export function parseAssetSchedule(
  active: Active | null | undefined,
  nowSec: number = Math.floor(Date.now() / 1000),
  initPayload: Record<string, any> | null = null,
): ScheduleStatus {
  const closed: ScheduleStatus = { isClosed: true, closeAtSec: null, timeUntilCloseSec: 0 };
  if (!active || active.enabled === false || active.is_enabled === false || active.is_suspended || active.is_open === false) {
    return closed;
  }
  const schedule = findActiveSchedule(active, initPayload);
  if (!schedule?.length) return { isClosed: false, closeAtSec: null, timeUntilCloseSec: Infinity };

  for (const range of schedule) {
    const { startSec, endSec } = scheduleRangeBounds(range);
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec)) continue;
    if (nowSec >= startSec && nowSec <= endSec) {
      return { isClosed: false, closeAtSec: endSec, timeUntilCloseSec: endSec - nowSec };
    }
  }
  return closed;
}

// ---- selection --------------------------------------------------------------

export interface TradeableAsset {
  activeId: number;
  product: Product;
  category: AssetCategory | null;
  instrumentType: InstrumentType;
  symbol: string;
  precision: number;
  /** `100 - commission`, or null when the broker did not say. */
  payoutPercent: number | null;
  minimumStake: number | undefined;
  availableDurations: number[];
  closeAtSec: number | null;
  timeUntilCloseSec: number;
  /** The raw instrument record from the initialization bundle. */
  raw: Active;
}

export interface SelectAssetsOptions {
  /** Products to include. Default: all four. */
  products?: readonly Product[];
  /** Keep only these categories. */
  categories?: readonly AssetCategory[];
  /** Keep only these instrument ids. */
  ids?: ReadonlyArray<number | string>;
  /** Skip these instrument ids. */
  excludeIds?: ReadonlySet<number | string>;
  minPayoutPercent?: number;
  /** Skip instruments whose minimum bet exceeds this stake. */
  stake?: number;
  /** Skip instruments that close sooner than this. Default 60. */
  minTimeRemainingSec?: number;
  categoryIndex?: ReadonlyMap<number | string, AssetCategory> | null;
  nowSec?: number;
}

function payoutPercent(active: Active): number | null {
  const commission = active?.option?.profit?.commission;
  return Number.isFinite(commission) ? 100 - commission : null;
}

/** An instrument offered in several products is kept only under the product that pays most. */
function dedupeToHighestPayout(byProduct: Map<Product, TradeableAsset[]>): Map<Product, TradeableAsset[]> {
  const best = new Map<number, { product: Product; payout: number }>();
  for (const [product, list] of byProduct) {
    for (const item of list) {
      const payout = item.payoutPercent ?? -Infinity;
      const current = best.get(item.activeId);
      if (!current || payout > current.payout) best.set(item.activeId, { product, payout });
    }
  }
  const out = new Map<Product, TradeableAsset[]>();
  for (const [product, list] of byProduct) {
    out.set(product, list.filter((item) => best.get(item.activeId)?.product === product));
  }
  return out;
}

/** Tradeable instruments from an initialization bundle, grouped by product. */
export function selectTradeableAssets(init: Record<string, any> | null | undefined, options: SelectAssetsOptions = {}): Map<Product, TradeableAsset[]> {
  const products = options.products ?? (['turbo', 'binary', 'blitz', 'digital'] as const);
  const allowedIds = new Set((options.ids ?? []).map(String));
  const allowedCategories = new Set(options.categories ?? []);
  const minPayout = options.minPayoutPercent ?? 0;
  const minRemaining = options.minTimeRemainingSec ?? 60;
  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  const groups = (init?.groups ?? null) as Record<string, unknown> | null;

  const byProduct = new Map<Product, TradeableAsset[]>(products.map((p) => [p, []]));

  for (const product of products) {
    const actives: Record<string, Active> = init?.[product]?.actives ?? {};
    for (const active of Object.values(actives)) {
      if (!active?.id) continue;
      if (active.enabled === false || active.is_enabled === false || active.is_suspended || active.is_open === false) continue;
      if (active.option?.enabled === false) continue;
      if (options.stake != null && active.minimal_bet && active.minimal_bet > options.stake) continue;

      const schedule = parseAssetSchedule(active, nowSec, init ?? null);
      if (schedule.isClosed || schedule.timeUntilCloseSec < minRemaining) continue;

      if (allowedIds.size && !allowedIds.has(String(active.id))) continue;
      if (options.excludeIds?.has(active.id)) continue;

      const payout = payoutPercent(active);
      if (payout != null && payout < minPayout) continue;

      const category = classifyActiveCategory(active, options.categoryIndex ?? null, groups);
      if (allowedCategories.size && (!category || !allowedCategories.has(category))) continue;

      byProduct.get(product)?.push({
        activeId: active.id,
        product,
        category,
        instrumentType: PRODUCT_INSTRUMENT_TYPE[product],
        symbol: displayNameForActive(active, active.id),
        precision: active.precision ?? 6,
        payoutPercent: payout,
        minimumStake: active.minimal_bet,
        availableDurations: active.option?.expiration_times ?? [],
        closeAtSec: schedule.closeAtSec,
        timeUntilCloseSec: schedule.timeUntilCloseSec,
        raw: active,
      });
    }
  }
  return dedupeToHighestPayout(byProduct);
}

/** Flatten a per-product map into one list with each instrument once. */
export function flattenTradeableUniverse(byProduct: ReadonlyMap<Product, readonly TradeableAsset[]> | null | undefined): TradeableAsset[] {
  const seen = new Set<number>();
  const all: TradeableAsset[] = [];
  for (const list of byProduct?.values() ?? []) {
    for (const item of list) {
      if (seen.has(item.activeId)) continue;
      seen.add(item.activeId);
      all.push(item);
    }
  }
  return all;
}
