import { describe, expect, it, vi } from 'vitest';
import { CandlesApi } from '../src/api/CandlesApi.js';
import { OptionsApi } from '../src/api/OptionsApi.js';
import { PositionsApi } from '../src/api/PositionsApi.js';
import { normalizeCandle } from '../src/api/mappers/candles.js';
import { extractSsid, ssidFromCookieHeader, loginWithPassword } from '../src/auth/login.js';
import { AuthenticationError, InvalidArgumentError, isAuthenticationError } from '../src/errors.js';
import type { Transport } from '../src/transport/WebSocketTransport.js';

function fakeTransport(reply: unknown = {}): Transport & { calls: any[] } {
  const calls: any[] = [];
  return {
    calls,
    call: vi.fn(async (name: string, body?: unknown, options?: unknown) => {
      calls.push({ name, body, options });
      return reply;
    }) as any,
    send: vi.fn((e) => e),
    subscribe: vi.fn(() => 's_1'),
    unsubscribe: vi.fn(),
    onPush: vi.fn(() => () => {}),
  };
}

describe('normalizeCandle', () => {
  it('drops empty input instead of fabricating a zero candle', () => {
    expect(normalizeCandle({})).toBeNull();
    expect(normalizeCandle(null)).toBeNull();
  });

  it('maps min/max to low/high and keeps aliases', () => {
    const c = normalizeCandle({ from: 1000, open: 1, close: 2, min: 0.5, max: 2.5, volume: 7 }, 60)!;
    expect(c).toMatchObject({ low: 0.5, high: 2.5, min: 0.5, max: 2.5, time: 1_000_000, to: 1060, volume: 7 });
  });
});

describe('API methods always return rejected promises, never throw synchronously', () => {
  it('positions.get with bad input', async () => {
    const api = new PositionsApi(fakeTransport());
    let thrown: unknown;
    let promise: Promise<unknown> | undefined;
    try {
      promise = api.get({} as any);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeUndefined();
    await expect(promise).rejects.toBeInstanceOf(InvalidArgumentError);
  });

  it('options.turbo rejects a bad direction and a non-positive stake', async () => {
    const api = new OptionsApi(fakeTransport());
    const base = { userBalanceId: 1, activeId: 1, expired: 9e9, value: 1, price: 1 };
    await expect(api.turbo({ ...base, direction: 'up' as any })).rejects.toBeInstanceOf(InvalidArgumentError);
    await expect(api.turbo({ ...base, direction: 'call', price: 0 })).rejects.toBeInstanceOf(InvalidArgumentError);
  });
});

describe('CandlesApi', () => {
  it('defaults `to` to now only when count is used without a range end', async () => {
    const t = fakeTransport({ candles: [] });
    const api = new CandlesApi(t);
    await api.get({ activeId: 1, size: 60, count: 10 });
    expect(typeof t.calls[0].body.to).toBe('number');
    await api.get({ activeId: 1, size: 60, count: 10, toId: 5 });
    expect(t.calls[1].body.to).toBeUndefined();
  });
});

describe('login', () => {
  it('extracts the ssid cookie', () => {
    expect(ssidFromCookieHeader('ssid=abc%20123; Path=/; Secure')).toBe('abc 123');
    expect(extractSsid([], { ssid: 'fromBody' })).toBe('fromBody');
  });

  it('throws a typed AuthenticationError on invalid credentials', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ code: 'invalid_credentials' }), { status: 401 }));
    const err = await loginWithPassword({ email: 'a@b.c', password: 'x', fetch: fetchMock as any }).catch((e) => e);
    expect(err).toBeInstanceOf(AuthenticationError);
    expect(isAuthenticationError(err)).toBe(true);
  });
});
