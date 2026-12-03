import { AuthenticationError, IQError } from '../errors.js';
import { DEFAULT_LOGIN_URL } from '../protocol/constants.js';

export const DEFAULT_LOGIN_TIMEOUT_MS = 20_000;
const FALLBACK_LOGIN_URLS = ['https://auth.iqoption.com/api/v1.0/login'];

const LOGIN_HEADERS = {
  Accept: 'application/json',
  'Content-Type': 'application/json',
  Origin: 'https://login.iqoption.com',
  Referer: 'https://login.iqoption.com/en/login',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
} as const;

export interface LoginOptions {
  email: string;
  password: string;
  /** Login endpoint. Defaults to the official auth API. */
  url?: string;
  timeoutMs?: number;
  /** Custom fetch, mainly for tests or proxies. */
  fetch?: typeof fetch;
}

/** Pull the `ssid` cookie value out of one `Set-Cookie` header. */
export function ssidFromCookieHeader(header: string | null | undefined): string | null {
  if (!header) return null;
  const match = /(?:^|[;,]\s*)ssid=([^;]+)/i.exec(header);
  const value = match?.[1]?.trim();
  if (!value) return null;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Find the ssid in a login response's cookies, falling back to its JSON body. */
export function extractSsid(setCookies: readonly string[], body: unknown): string | null {
  for (const header of setCookies) {
    const ssid = ssidFromCookieHeader(header);
    if (ssid) return ssid;
  }
  if (body && typeof body === 'object') {
    const b = body as Record<string, any>;
    const direct = b.ssid ?? b.token ?? b.result?.ssid ?? b.data?.ssid;
    if (typeof direct === 'string' && direct) return direct;
  }
  return null;
}

function parseJson(text: string): Record<string, any> | null {
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, any>) : null;
  } catch {
    return null;
  }
}

function isTwoFactor(body: Record<string, any> | null): boolean {
  const code = String(body?.code ?? body?.error ?? '').toLowerCase();
  return code.includes('2fa') || code.includes('two_factor') || code.includes('verify') || Boolean(body?.two_factor);
}

function isInvalidCredentials(status: number, body: Record<string, any> | null): boolean {
  if (status !== 400 && status !== 401 && status !== 403) return false;
  const code = String(body?.code ?? body?.error ?? '').toLowerCase();
  const msg = String(body?.message ?? body?.msg ?? '').toLowerCase();
  return (
    code.includes('invalid') ||
    code.includes('credentials') ||
    msg.includes('invalid') ||
    msg.includes('password') ||
    msg.includes('identifier')
  );
}

function failureFor(status: number, body: Record<string, any> | null, text: string): Error {
  if (isTwoFactor(body)) {
    return new AuthenticationError('two-factor authentication is enabled; capture a session with the browser helper instead');
  }
  if (isInvalidCredentials(status, body)) return new AuthenticationError('invalid email or password');
  const detail =
    (typeof body?.message === 'string' && body.message) ||
    (typeof body?.msg === 'string' && body.msg) ||
    (typeof body?.code === 'string' && body.code) ||
    text.slice(0, 180);
  return new IQError(`login failed (${status})${detail ? `: ${detail}` : ''}`);
}

/**
 * Log in with email and password and return the session id.
 * TLS certificates are always verified.
 *
 * @throws {AuthenticationError} on bad credentials or when 2FA is required.
 */
export async function loginWithPassword(options: LoginOptions): Promise<string> {
  const { email, password } = options;
  if (!email || !password) throw new AuthenticationError('email and password are required for login');

  const doFetch = options.fetch ?? globalThis.fetch;
  if (typeof doFetch !== 'function') throw new IQError('login needs fetch (Node 18+)');

  const timeoutMs = options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
  const primary = options.url ?? DEFAULT_LOGIN_URL;
  const urls = [...new Set([primary, DEFAULT_LOGIN_URL, ...FALLBACK_LOGIN_URLS])];

  let lastError: Error | null = null;
  for (const endpoint of urls) {
    let res: Response;
    let text: string;
    try {
      res = await doFetch(endpoint, {
        method: 'POST',
        headers: LOGIN_HEADERS,
        body: JSON.stringify({ identifier: email, password }),
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await res.text().catch(() => '');
    } catch (err) {
      const e = err as Error;
      lastError =
        e.name === 'TimeoutError' || e.name === 'AbortError'
          ? new IQError(`login timed out after ${timeoutMs}ms (${endpoint})`)
          : new IQError(`login request failed (${endpoint}): ${e.message}`, 'IQ_ERROR', { cause: err });
      continue;
    }

    const body = parseJson(text);
    const ssid = extractSsid(res.headers.getSetCookie?.() ?? [], body);
    if (ssid) return ssid;

    if (res.status === 404 || res.status === 405) {
      lastError = new IQError(`login endpoint not found (${res.status}): ${endpoint}`);
      continue;
    }
    throw failureFor(res.status, body, text);
  }

  throw lastError ?? new IQError('login failed: no ssid in auth response');
}
