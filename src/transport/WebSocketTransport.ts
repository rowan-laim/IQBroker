import { EventEmitter } from 'node:events';
import WebSocket, { type ClientOptions, type RawData } from 'ws';
import { AuthenticationError, isAuthenticationError, TransportError } from '../errors.js';
import { silentLogger, type Logger } from '../logging/Logger.js';
import { DEFAULT_WS_URL } from '../protocol/constants.js';
import type { CallOptions, Envelope, Frame, SubscribeOptions } from '../protocol/messages.js';
import { RequestTracker } from './RequestTracker.js';
import { SubscriptionRegistry } from './SubscriptionRegistry.js';

const REQUEST_TIMEOUT_MS = 10_000;
const RECONNECT_BASE_MS = 500;
const RECONNECT_MAX_MS = 15_000;
const HEARTBEAT_MS = 15_000;

/** What the API classes need from a transport. Tests can supply a fake. */
export interface Transport {
  call<T = any>(name: string, body?: unknown, options?: CallOptions): Promise<T>;
  send(envelope: Envelope): Envelope;
  subscribe(streamName: string, params?: Record<string, unknown>, options?: SubscribeOptions): string;
  unsubscribe(streamName: string, params?: Record<string, unknown>, options?: SubscribeOptions): void;
  /** Listen for a pushed frame by name. Returns a function that removes the listener. */
  onPush(name: string, handler: (msg: any, frame: Frame) => void): () => void;
}

export interface WebSocketTransportOptions {
  url?: string;
  ssid?: string;
  logger?: Logger;
  /** Passed to `ws`. TLS certificate verification stays ON unless you change it here. */
  wsOptions?: ClientOptions;
  requestTimeoutMs?: number;
}

export interface ConnectOptions {
  /** True when this connect follows a drop; reported on the `ready` event. */
  reconnected?: boolean;
  /** Emit `authFailed` if authentication fails. Defaults to `reconnected`. */
  notifyAuthFailed?: boolean;
}

interface TransportEvents {
  ready: [info: { reconnected: boolean }];
  disconnected: [code: number];
  authFailed: [err: Error];
  socketError: [err: Error];
  frame: [frame: Frame];
}

/**
 * Low-level transport: connection, authentication handshake, heartbeat,
 * reconnect with backoff, request correlation and subscription replay.
 * It knows nothing about trading.
 */
export class WebSocketTransport implements Transport {
  readonly url: string;
  private ssid: string;
  private readonly log: Logger;
  private readonly wsOptions: ClientOptions;
  private readonly requestTimeoutMs: number;

  private readonly events = new EventEmitter();
  private readonly tracker = new RequestTracker();
  private readonly subscriptions = new SubscriptionRegistry();
  private readonly pushEvents = new EventEmitter();

  private ws: WebSocket | null = null;
  private isOpen = false;
  private isAuthenticated = false;
  private manualClose = false;
  private authFailed = false;
  private authRequestId: string | null = null;
  private subCounter = 0;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private cancelConnect: ((err: Error) => void) | null = null;

  constructor(options: WebSocketTransportOptions = {}) {
    this.url = options.url ?? DEFAULT_WS_URL;
    this.ssid = options.ssid ?? '';
    this.log = options.logger ?? silentLogger;
    this.wsOptions = { ...options.wsOptions };
    this.requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
    this.events.setMaxListeners(0);
    this.pushEvents.setMaxListeners(0);
  }

  // ---- state ---------------------------------------------------------------

  get connected(): boolean {
    return this.isOpen;
  }

  get authenticated(): boolean {
    return this.isAuthenticated;
  }

  get currentSsid(): string {
    return this.ssid;
  }

  setSsid(ssid: string): void {
    if (!ssid) throw new AuthenticationError('a non-empty ssid is required');
    this.ssid = ssid;
  }

  // ---- events --------------------------------------------------------------

  on<K extends keyof TransportEvents>(event: K, listener: (...args: TransportEvents[K]) => void): this {
    this.events.on(event, listener as (...args: any[]) => void);
    return this;
  }

  off<K extends keyof TransportEvents>(event: K, listener: (...args: TransportEvents[K]) => void): this {
    this.events.off(event, listener as (...args: any[]) => void);
    return this;
  }

  onPush(name: string, handler: (msg: any, frame: Frame) => void): () => void {
    this.pushEvents.on(name, handler);
    return () => {
      this.pushEvents.off(name, handler);
    };
  }

  // ---- lifecycle -----------------------------------------------------------

  connect(options: ConnectOptions = {}): Promise<void> {
    const reconnected = options.reconnected ?? false;
    const notifyAuthFailed = options.notifyAuthFailed ?? reconnected;

    this.manualClose = false;
    this.authFailed = false;
    this.detach();

    if (!this.ssid) {
      const err = new AuthenticationError('authentication failed: no ssid');
      this.authFailed = true;
      if (notifyAuthFailed) this.events.emit('authFailed', err);
      return Promise.reject(err);
    }

    return new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(this.url, this.wsOptions);
      this.ws = ws;

      let settled = false;
      const settle = (fn: () => void) => {
        if (settled) return;
        settled = true;
        if (this.cancelConnect === cancel) this.cancelConnect = null;
        fn();
      };
      const cancel = (err: Error) => settle(() => reject(err));
      this.cancelConnect = cancel;

      ws.once('open', async () => {
        this.isOpen = true;
        this.reconnectAttempt = 0;
        this.log.info(`connected ${this.url}`);
        try {
          await this.authenticate();
          this.events.emit('ready', { reconnected });
          settle(resolve);
        } catch (err) {
          if (notifyAuthFailed) this.events.emit('authFailed', err as Error);
          settle(() => reject(err));
        }
      });

      ws.on('message', (raw) => this.onMessage(raw));

      ws.on('close', (code) => {
        this.isOpen = false;
        this.isAuthenticated = false;
        this.stopHeartbeat();

        const authPending = this.authRequestId !== null && this.tracker.has(this.authRequestId);
        if (authPending) {
          const err =
            code === 1000
              ? new AuthenticationError(`authentication failed: ssid rejected (socket closed ${code})`)
              : new TransportError(`socket closed during authentication (${code})`);
          this.tracker.reject(this.authRequestId as string, err);
        } else {
          this.tracker.rejectAll(new TransportError(`socket closed (${code})`));
        }

        if (code === 1006) this.log.debug('socket connection dropped (1006)');
        else this.log.warn(`closed ${code}`);

        this.events.emit('disconnected', code);
        if (this.authFailed || this.manualClose) return;
        this.scheduleReconnect();
      });

      ws.on('error', (err) => {
        this.log.error(`socket error ${err.message}`);
        this.events.emit('socketError', err);
        if (!this.isOpen) settle(() => reject(new TransportError(err.message, { cause: err })));
      });
    });
  }

  close(): void {
    this.manualClose = true;
    this.detach();
  }

  // ---- outbound ------------------------------------------------------------

  send(envelope: Envelope): Envelope {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) throw new TransportError('socket not open');
    const frame = { local_time: Date.now() >>> 0, ...envelope };
    ws.send(JSON.stringify(frame));
    return frame;
  }

  call<T = any>(name: string, body: unknown = {}, options: CallOptions = {}): Promise<T> {
    const { version = '1.0', raw = false, timeoutMs = this.requestTimeoutMs, awaitPush } = options;
    const id = this.tracker.nextId();
    const envelope: Envelope = raw
      ? { name, msg: body, request_id: id }
      : { name: 'sendMessage', request_id: id, msg: { name, version, body } };
    return this.tracker.track<T>(id, name, timeoutMs, () => void this.send(envelope), { awaitPush });
  }

  subscribe(streamName: string, params: Record<string, unknown> = {}, options: SubscribeOptions = {}): string {
    const sub = this.subscriptions.add(streamName, params, options);
    const requestId = `s_${++this.subCounter}`;
    this.send(this.subscribeEnvelope('subscribeMessage', requestId, sub.streamName, sub.params, sub.version));
    return requestId;
  }

  unsubscribe(streamName: string, params: Record<string, unknown> = {}, options: SubscribeOptions = {}): void {
    const removed = this.subscriptions.remove(streamName, params);
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const version = removed ? removed.version : options.version === undefined ? '1.0' : options.version;
    const requestId = `u_${++this.subCounter}`;
    this.send(this.subscribeEnvelope('unsubscribeMessage', requestId, streamName, params, version));
  }

  // ---- internals -----------------------------------------------------------

  private subscribeEnvelope(
    kind: 'subscribeMessage' | 'unsubscribeMessage',
    requestId: string,
    streamName: string,
    params: Record<string, unknown>,
    version: string | null,
  ): Envelope {
    const msg: Record<string, unknown> = { name: streamName, params };
    if (version !== null) msg.version = version;
    return { name: kind, request_id: requestId, msg };
  }

  private async authenticate(): Promise<void> {
    const id = this.tracker.nextId();
    this.authRequestId = id;
    try {
      const reply = await this.tracker.track<unknown>(
        id,
        'authenticate',
        this.requestTimeoutMs,
        () => void this.send({ name: 'authenticate', msg: { ssid: this.ssid, protocol: 3 }, request_id: id }),
      );
      if (!isAuthSuccess(reply)) throw new AuthenticationError();
    } catch (err) {
      if (isAuthenticationError(err)) {
        this.authFailed = true;
        this.log.warn(err.message);
      }
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.close();
        } catch {
          /* already closing */
        }
      }
      throw err;
    } finally {
      this.authRequestId = null;
    }

    this.isAuthenticated = true;
    this.send({ name: 'setOptions', msg: { sendResults: true } });
    this.send({ name: 'setLang', msg: { lang: 'en_US' } });
    this.startHeartbeat();
    this.resubscribeAll();
  }

  private onMessage(raw: RawData): void {
    let frame: Frame;
    try {
      frame = JSON.parse(raw.toString()) as Frame;
    } catch {
      this.log.warn(`failed to parse frame: ${raw.toString().slice(0, 200)}`);
      return;
    }

    this.events.emit('frame', frame);

    const name = frame.name;
    const id = frame.request_id != null && frame.request_id !== '' ? String(frame.request_id) : undefined;

    if (name === 'authenticated') {
      this.onAuthenticated(frame, id);
      return;
    }

    if (id && this.tracker.has(id)) {
      this.tracker.handleReply(id, frame);
      return;
    }

    if (name) {
      // A push may complete an order that is waiting on it; it is still broadcast.
      this.tracker.offerPush(name, frame);
      this.pushEvents.emit(name, frame.msg, frame);
    }
  }

  private onAuthenticated(frame: Frame, id: string | undefined): void {
    const pendingId =
      id && this.tracker.has(id)
        ? id
        : this.authRequestId && this.tracker.has(this.authRequestId)
          ? this.authRequestId
          : null;

    if (!isAuthSuccess(frame.msg)) {
      this.authFailed = true;
      if (pendingId) this.tracker.reject(pendingId, new AuthenticationError());
      return;
    }
    if (pendingId) this.tracker.resolve(pendingId, frame.msg);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      const ws = this.ws;
      if (!this.isOpen || !ws || ws.readyState !== WebSocket.OPEN) return;
      try {
        ws.ping();
      } catch (err) {
        this.log.debug(`heartbeat failed: ${(err as Error).message}`);
      }
    }, HEARTBEAT_MS);
    this.heartbeatTimer.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private resubscribeAll(): void {
    for (const sub of this.subscriptions.all()) {
      try {
        const requestId = `s_${++this.subCounter}`;
        this.send(this.subscribeEnvelope('subscribeMessage', requestId, sub.streamName, sub.params, sub.version));
        this.log.debug(`re-subscribed ${sub.streamName}`);
      } catch (err) {
        this.log.warn(`re-subscribe failed for ${sub.streamName}: ${(err as Error).message}`);
      }
    }
  }

  private scheduleReconnect(): void {
    if (this.authFailed || this.manualClose) return;
    this.reconnectAttempt += 1;
    const delay = Math.min(RECONNECT_BASE_MS * 2 ** (this.reconnectAttempt - 1), RECONNECT_MAX_MS);
    this.log.info(`reconnecting in ${delay}ms (attempt ${this.reconnectAttempt})`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect({ reconnected: true }).catch((err: unknown) => {
        if (isAuthenticationError(err)) this.log.warn(err.message);
        else this.log.error(`reconnect failed: ${(err as Error).message}`);
      });
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private detach(): void {
    this.stopHeartbeat();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;

    const ws = this.ws;
    this.ws = null;
    this.isOpen = false;
    this.isAuthenticated = false;
    if (!ws) return;

    if (this.cancelConnect) {
      const cancel = this.cancelConnect;
      this.cancelConnect = null;
      cancel(new TransportError('socket connection replaced'));
    }
    ws.removeAllListeners();
    ws.on('error', () => {});
    try {
      if (ws.readyState === WebSocket.CONNECTING) ws.terminate();
      else if (ws.readyState === WebSocket.OPEN) ws.close();
    } catch {
      /* already closed */
    }
  }
}

/** The server replies `{ name: "authenticated", msg: true | false }`. */
export function isAuthSuccess(msg: unknown): boolean {
  if (msg === true) return true;
  if (msg === false || msg == null) return false;
  if (typeof msg === 'object') {
    const m = msg as { authenticated?: unknown; success?: unknown };
    if (m.authenticated === true || m.success === true) return true;
  }
  return false;
}
