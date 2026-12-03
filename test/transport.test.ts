import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { AuthenticationError, RequestRejectedError, RequestTimeoutError } from '../src/errors.js';
import { RequestTracker } from '../src/transport/RequestTracker.js';
import { SubscriptionRegistry } from '../src/transport/SubscriptionRegistry.js';
import { WebSocketTransport } from '../src/transport/WebSocketTransport.js';

describe('RequestTracker', () => {
  it('routes a pushed frame to the matching order, not to another in flight', async () => {
    const t = new RequestTracker();
    const awaitPush = { names: ['option'], graceMs: 500 };
    const a = t.track<any>('1', 'open', 5000, () => {}, { awaitPush });
    const b = t.track<any>('2', 'open', 5000, () => {}, { awaitPush });

    t.handleReply('1', { name: 'result', msg: { success: true } });
    t.handleReply('2', { name: 'result', msg: { success: true } });

    t.offerPush('option', { name: 'option', request_id: '2', msg: { id: 222 } });
    t.offerPush('option', { name: 'option', request_id: '1', msg: { id: 111 } });

    expect((await a).id).toBe(111);
    expect((await b).id).toBe(222);
  });

  it('settles at most one waiter per push', async () => {
    const t = new RequestTracker();
    const awaitPush = { names: ['option'], graceMs: 30 };
    const a = t.track<any>('1', 'open', 5000, () => {}, { awaitPush });
    const b = t.track<any>('2', 'open', 5000, () => {}, { awaitPush });
    t.handleReply('1', { name: 'result', msg: { success: true } });
    t.handleReply('2', { name: 'result', msg: { success: true } });

    t.offerPush('option', { name: 'option', msg: { id: 1 } });
    expect((await a).id).toBe(1);
    // b was not stolen by the same push: it falls back to its bare ack after the grace period.
    expect((await b).success).toBe(true);
  });

  it('rejects explicit failures and times out silently-dropped requests', async () => {
    const t = new RequestTracker();
    const failed = t.track('1', 'x', 5000, () => {});
    t.handleReply('1', { name: 'result', msg: { success: false, message: 'nope' } });
    await expect(failed).rejects.toBeInstanceOf(RequestRejectedError);

    await expect(t.track('2', 'x', 20, () => {})).rejects.toBeInstanceOf(RequestTimeoutError);
  });
});

describe('SubscriptionRegistry', () => {
  it('replays the exact version a subscription was created with', () => {
    const r = new SubscriptionRegistry();
    r.add('a', { x: 1 });
    r.add('b', { x: 2 }, { version: null });
    const byName = Object.fromEntries(r.all().map((s) => [s.streamName, s.version]));
    expect(byName).toEqual({ a: '1.0', b: null });
  });
});

describe('WebSocketTransport (local server)', () => {
  let wss: WebSocketServer | undefined;
  afterEach(() => new Promise<void>((done) => (wss ? wss.close(() => done()) : done())));

  function serve(onMessage: (msg: any, reply: (m: unknown) => void) => void): string {
    wss = new WebSocketServer({ port: 0 });
    wss.on('connection', (ws) => {
      ws.on('message', (raw) => onMessage(JSON.parse(raw.toString()), (m) => ws.send(JSON.stringify(m))));
    });
    return `ws://127.0.0.1:${(wss.address() as { port: number }).port}`;
  }

  it('authenticates, correlates a request, and sends a non-negative local_time', async () => {
    const seen: any[] = [];
    const url = serve((msg, reply) => {
      seen.push(msg);
      if (msg.name === 'authenticate') reply({ name: 'authenticated', request_id: msg.request_id, msg: true });
      if (msg.name === 'sendMessage') reply({ name: 'result', request_id: msg.request_id, msg: { hello: 'world' } });
    });
    const t = new WebSocketTransport({ url, ssid: 'abc' });
    await t.connect();
    expect(await t.call('core.get-profile')).toEqual({ hello: 'world' });
    t.close();
    for (const m of seen) expect(m.local_time).toBeGreaterThanOrEqual(0);
  });

  it('rejects a bad ssid with AuthenticationError and does not retry forever', async () => {
    const url = serve((msg, reply) => {
      if (msg.name === 'authenticate') reply({ name: 'authenticated', request_id: msg.request_id, msg: false });
    });
    const t = new WebSocketTransport({ url, ssid: 'bad' });
    await expect(t.connect()).rejects.toBeInstanceOf(AuthenticationError);
    t.close();
  });

  it('turns TLS verification into the default (no rejectUnauthorized override)', () => {
    const t = new WebSocketTransport({ ssid: 'x' });
    expect((t as any).wsOptions.rejectUnauthorized).toBeUndefined();
  });
});
