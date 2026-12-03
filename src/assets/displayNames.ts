/**
 * Turns the broker's raw instrument records into the names the traderoom
 * shows ("EUR/USD (OTC)", "JP 225", "Gold"). Pure functions, no I/O.
 */

type Active = Record<string, any>;

const FOREX_CCY =
  'EUR|GBP|USD|AUD|NZD|CAD|CHF|JPY|NOK|SEK|SGD|HKD|ZAR|MXN|TRY|PLN|AED|INR|BRL|CLP|COP|IDR|EGP|MYR|PHP|PKR|SAR|THB|VND|RUB|CNH|CNY|KRW|ILS|CZK|HUF|RON|PEN|ARS|NGN|DOP|BOB|BDT';
const QUOTE_CCY = 'USD|EUR|GBP|JPY|AUD|CAD|CHF|NZD|USDT|USDC|AED|PHP|BRL|INR|BTC|ETH';

const FOREX_PAIR_NAME_RE = new RegExp(`^(${FOREX_CCY})(${FOREX_CCY})$`, 'i');
const QUOTED_PAIR_NAME_RE = new RegExp(`^([A-Z]{2,20})(${QUOTE_CCY})$`, 'i');
const OTC_ONLY_RE = /^[-_\s(]*otc[-_\s)]*$/i;
const SPOT_INDEX_LABEL_RE = /\bspot\s+index$/i;
const INDEX_CODE_RE = /^[A-Z]+\d+$/;

/** Short names for index codes, as the traderoom writes them. */
const INDEX_SHORT_NAMES: Readonly<Record<string, string>> = Object.freeze({
  JAPAN225: 'JP 225',
  JP225: 'JP 225',
  GERMANY30: 'GER 30',
  GER30: 'GER 30',
  FRANCE40: 'FR 40',
  FR40: 'FR 40',
  SPAIN35: 'SP 35',
  SP35: 'SP 35',
  SPX: 'S&P 500',
  HONGKONG33: 'HK 33',
  HK33: 'HK 33',
  EURO50: 'EU 50',
  EU50: 'EU 50',
  USSPX500: 'US 500',
  US500: 'US 500',
  SP500: 'S&P 500',
  USNDAQ100: 'US 100',
  US100: 'US 100',
  US30: 'US 30',
  UK100: 'UK 100',
  AUS200: 'AUS 200',
  US2000: 'US 2000',
});

const CLIENT_BRAND_TOKENS: Readonly<Record<string, string>> = Object.freeze({
  ishares: 'iShares',
  vaneck: 'VanEck',
  proshares: 'ProShares',
  ultrapro: 'UltraPro',
  ultrashort: 'UltraShort',
  spdr: 'SPDR',
  's&p': 'S&P',
  's&p500': 'S&P500',
  etf: 'ETF',
  qqq: 'QQQ',
});

const METAL_DISPLAY_NAMES: Readonly<Record<string, string>> = Object.freeze({
  XAU: 'Gold',
  XAG: 'Silver',
  GOLD: 'Gold',
  SILVER: 'Silver',
});

/** Strip prefixes the web client leaves on name fields ("front.EURUSD-OTC" becomes "EURUSD-OTC"). */
export function cleanLabel(value: unknown): string | null {
  if (value == null) return null;
  let s = String(value).replace(/^front\./i, '').replace(/^exchange_/i, '').trim();
  // Drop a duplicated leading ticker ("MSFT Microsoft Corporation" becomes "Microsoft Corporation").
  const match = /^[A-Z]{2,5}\s+([A-Z][a-zA-Z0-9\s.,&'-]+)$/.exec(s);
  if (match?.[1] && /[a-z]/.test(match[1])) s = match[1];
  return s || null;
}

function isOtcOnlyLabel(value: unknown): boolean {
  return Boolean(value) && OTC_ONLY_RE.test(String(value).trim());
}

function hasOtcMarker(active: Active | null | undefined, value: unknown): boolean {
  if (active?.is_otc) return true;
  const s = String(value ?? '').trim();
  if (!s) return false;
  return /[-_\s]OTC$/i.test(s) || /\(\s*OTC\s*\)/i.test(s) || OTC_ONLY_RE.test(s);
}

function stripOtcMarker(value: unknown): string {
  return String(value ?? '')
    .replace(/\s*\(\s*OTC\s*\)\s*/gi, ' ')
    .replace(/[-_\s]OTC$/i, '')
    .trim();
}

function stripSpotIndexMarker(value: unknown): string {
  return String(value ?? '').replace(/:N$/i, '').trim();
}

function stripInstrumentSuffixes(value: unknown): string {
  return stripSpotIndexMarker(stripOtcMarker(value)).replace(/-op$/i, '').trim();
}

function activeIsOtc(active: Active | null | undefined, extra: unknown = null): boolean {
  if (active?.is_otc) return true;
  const fields = [extra, active?.name, active?.description, active?.display_name, active?.underlying];
  return fields.some((field) => {
    const cleaned = cleanLabel(field);
    return Boolean(cleaned) && !isOtcOnlyLabel(cleaned) && hasOtcMarker(active, field);
  });
}

function applyOtcSuffix(label: string | null, active: Active | null | undefined, extra: unknown = null): string | null {
  if (!label) return label;
  const body = String(label).replace(/\s*\(\s*OTC\s*\)$/i, '').trim();
  if (activeIsOtc(active, extra) || /\(\s*OTC\s*\)$/i.test(label)) return `${body} (OTC)`;
  return body;
}

function isSpotIndexLabel(value: unknown): boolean {
  return Boolean(value) && SPOT_INDEX_LABEL_RE.test(String(value).trim());
}

function compactIndexCode(value: unknown): string {
  return stripSpotIndexMarker(stripOtcMarker(cleanLabel(value) ?? '')).replace(/\s+/g, '').toUpperCase();
}

function formatIndexToken(value: unknown): string | null {
  const compact = compactIndexCode(value);
  if (!compact) return null;
  const known = INDEX_SHORT_NAMES[compact];
  if (known) return known;
  if (!INDEX_CODE_RE.test(compact)) return null;
  const match = /^([A-Z]+)(\d+)$/.exec(compact);
  return match ? `${match[1]} ${match[2]}` : null;
}

function displayLeg(value: unknown): string | null {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const compact = raw.replace(/\s+/g, '').replace(/:N$/i, '').toUpperCase();
  const metal = METAL_DISPLAY_NAMES[compact];
  if (metal) return metal;
  const indexName = formatIndexToken(compact);
  if (indexName) return indexName;
  if (/^[A-Za-z]{2,6}$/.test(raw)) return raw.toUpperCase();
  return raw;
}

function formatIndexDisplayName(value: unknown, active: Active | null | undefined): string | null {
  const raw = cleanLabel(value);
  if (!raw || isOtcOnlyLabel(raw)) return null;
  if (stripInstrumentSuffixes(raw).includes('/')) return null;
  const formatted = formatIndexToken(raw);
  if (!formatted) return null;
  return applyOtcSuffix(formatted, active, raw);
}

function isAllCapsPhrase(value: unknown): boolean {
  const s = String(value ?? '').trim();
  if (!s || s.includes('/') || !/\s/.test(s)) return false;
  const letters = s.replace(/[^A-Za-z]/g, '');
  return letters.length >= 2 && letters === letters.toUpperCase();
}

function titleCaseClientLabel(value: string): string {
  return value
    .split(/(\s+)/)
    .map((token) => {
      if (!token || /^\s+$/.test(token)) return token;
      const brand = CLIENT_BRAND_TOKENS[token.toLowerCase()];
      if (brand) return brand;
      if (!/[A-Za-z]/.test(token)) return token;
      return token.charAt(0).toUpperCase() + token.slice(1).toLowerCase();
    })
    .join('');
}

function formatPairLabel(value: unknown): string | null {
  const raw = cleanLabel(value);
  if (!raw || isOtcOnlyLabel(raw)) return null;
  const body = stripInstrumentSuffixes(raw);
  if (!body) return null;

  if (body.includes('/')) {
    const parts = body.split('/').map((p) => p.trim()).filter(Boolean);
    if (parts.length !== 2) return null;
    const left = displayLeg(parts[0]);
    const right = displayLeg(parts[1]);
    if (!left || !right) return null;
    // Index crosses keep the traderoom's spaced notation; FX and crypto stay compact.
    const indexCross = Boolean(formatIndexToken(parts[0]) && formatIndexToken(parts[1]));
    return indexCross ? `${left} / ${right}` : `${left}/${right}`;
  }

  const compact = body.replace(/\s+/g, '');
  const forex = FOREX_PAIR_NAME_RE.exec(compact);
  if (forex) return `${displayLeg(forex[1])}/${displayLeg(forex[2])}`;
  const quoted = QUOTED_PAIR_NAME_RE.exec(compact);
  if (quoted) return `${displayLeg(quoted[1])}/${displayLeg(quoted[2])}`;
  return null;
}

function pairFromSides(active: Active): string | null {
  const left = cleanLabel(active?.currency_left_side);
  const right = cleanLabel(active?.currency_right_side);
  if (!left || !right || isOtcOnlyLabel(left) || isOtcOnlyLabel(right)) return null;
  if (left.includes(':') || right.includes(':')) return null;
  return formatPairLabel(`${left}/${right}`) ?? `${displayLeg(left)}/${displayLeg(right)}`;
}

function formatWireDisplayName(value: unknown, active: Active | null | undefined): string | null {
  const pair = formatPairLabel(value);
  if (pair) return applyOtcSuffix(pair, active, value);
  const raw = cleanLabel(value);
  if (!raw || isOtcOnlyLabel(raw)) return null;
  const body = stripInstrumentSuffixes(raw);
  if (!body || isOtcOnlyLabel(body)) return null;
  return applyOtcSuffix(body, active, raw);
}

/**
 * The name shown on the IQ Option client: "EUR/USD (OTC)" for pairs,
 * "JP 225" for indices (never backend tickers like "NKY"), client casing for ETFs.
 */
export function displayNameForActive(active: Active | null | undefined, fallback: string | number | null = null): string {
  if (active && typeof active === 'object') {
    const fromSides = pairFromSides(active);
    if (fromSides) return applyOtcSuffix(fromSides, active) ?? fromSides;

    for (const field of [active.name, active.description, active.display_name, active.ticker]) {
      const pair = formatPairLabel(field);
      if (pair) return applyOtcSuffix(pair, active, field) ?? pair;
    }

    for (const field of [active.description, active.display_name]) {
      const cleaned = cleanLabel(field);
      if (!cleaned || isOtcOnlyLabel(cleaned)) continue;
      const stripped = cleaned.replace(/\s+(TURBO|BINARY|BLITZ|DIGITAL)$/i, '').trim();
      if (isSpotIndexLabel(stripped)) continue;
      const core = stripOtcMarker(stripped);
      const label = isAllCapsPhrase(core) ? titleCaseClientLabel(core) : core;
      return applyOtcSuffix(label, active, field) ?? label;
    }

    const indexName = formatIndexDisplayName(active.name, active);
    if (indexName) return indexName;

    for (const field of [active.name, active.ticker, active.underlying, active.image]) {
      const formatted = formatWireDisplayName(field, active);
      if (formatted) return formatted;
    }
  }

  if (fallback != null && String(fallback)) {
    const pair = formatPairLabel(fallback);
    if (pair) return applyOtcSuffix(pair, active, fallback) ?? pair;
    return formatIndexDisplayName(fallback, active) ?? formatWireDisplayName(fallback, active) ?? String(fallback);
  }
  const id = active?.id ?? active?.active_id;
  return id != null ? `active-${id}` : '';
}

export interface FormattedActive {
  id: number | null;
  name: string | null;
  description: string;
  /** Compact wire symbol, e.g. "EURUSD". */
  symbol: string | null;
  group: string | null;
  isOtc: boolean;
  precision: number;
  label: string | null;
}

/** Human-friendly fields from a `get-active` or initialization-data record. */
export function formatActive(active: Active | null | undefined): FormattedActive | null {
  if (!active || typeof active !== 'object') return null;
  const id: number | null = active.id ?? active.active_id ?? null;
  const name = cleanLabel(active.name) ?? cleanLabel(active.ticker) ?? (id != null ? `active-${id}` : null);
  const description = displayNameForActive(active, name);
  const symbol =
    pairFromSides(active)?.replace(/\//g, '').replace(/\s+/g, '') ??
    (stripOtcMarker(name ?? '').replace(/\//g, '').replace(/\s+/g, '') || name);

  return {
    id,
    name,
    description,
    symbol,
    group: cleanLabel(active.group_name) ?? cleanLabel(active.active_type) ?? null,
    isOtc: Boolean(active.is_otc) || hasOtcMarker(active, name) || hasOtcMarker(active, description),
    precision: active.precision ?? 6,
    label: id != null ? `${description || symbol || name}#${id}` : description || symbol || name,
  };
}

/**
 * Scale a live quote to the integer `value` an order expects:
 * `round(quote * 10^precision)`, with precision from the instrument record.
 */
export function toWireValue(quote: number, precision = 6): number {
  const q = Number(quote);
  if (!Number.isFinite(q)) throw new TypeError(`toWireValue: invalid quote ${quote}`);
  return Math.round(q * 10 ** precision);
}
