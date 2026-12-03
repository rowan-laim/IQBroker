import type { ClientOptions } from 'ws';
import { AssetsApi } from '../api/AssetsApi.js';
import { BalancesApi } from '../api/BalancesApi.js';
import { CandlesApi } from '../api/CandlesApi.js';
import { DigitalApi } from '../api/DigitalApi.js';
import { OptionsApi } from '../api/OptionsApi.js';
import { PositionsApi } from '../api/PositionsApi.js';
import { ProfileApi } from '../api/ProfileApi.js';
import { ScriptIndicatorsApi } from '../api/ScriptIndicatorsApi.js';
import type { SessionProvider } from '../auth/types.js';
import { AuthenticationError, isAuthenticationError } from '../errors.js';
import { silentLogger, type Logger } from '../logging/Logger.js';
import { WebSocketTransport } from '../transport/WebSocketTransport.js';

export interface IQClientOptions {
  /** Where the session id comes from. See `StaticSession`, `PasswordSession`, `sessionFromEnv`. */
  session: SessionProvider;
  /** WebSocket URL. Defaults to the official endpoint. */
  url?: string;
  /** Defaults to a silent logger. See `createConsoleLogger`. */
  logger?: Logger;
  /** Passed to `ws`. TLS verification is on unless you turn it off here. */
  wsOptions?: ClientOptions;
  requestTimeoutMs?: number;
}

/**
 * The client. Each domain is a property:
 *
 * ```ts
 * const client = new IQClient({ session: sessionFromEnv() });
 * await client.connect();
 * const candles = await client.candles.get({ activeId: 1, size: 60, count: 100 });
 * ```
 */
export class IQClient {
  readonly profile: ProfileApi;
  readonly balances: BalancesApi;
  readonly candles: CandlesApi;
  readonly positions: PositionsApi;
  readonly options: OptionsApi;
  readonly digital: DigitalApi;
  readonly assets: AssetsApi;
  readonly indicators: ScriptIndicatorsApi;

  /** The underlying transport, for advanced use (custom requests, raw frames). */
  readonly transport: WebSocketTransport;

  private readonly session: SessionProvider;
  private readonly log: Logger;
  private everReady = false;
  private reauthInFlight: Promise<void> | null = null;

  constructor(options: IQClientOptions) {
    this.session = options.session;
    this.log = options.logger ?? silentLogger;
    this.transport = new WebSocketTransport({
      url: options.url,
      logger: this.log,
      wsOptions: options.wsOptions,
      requestTimeoutMs: options.requestTimeoutMs,
    });

    this.profile = new ProfileApi(this.transport);
    this.balances = new BalancesApi(this.transport);
    this.candles = new CandlesApi(this.transport);
    this.positions = new PositionsApi(this.transport);
    this.options = new OptionsApi(this.transport);
    this.digital = new DigitalApi(this.transport);
    this.assets = new AssetsApi(this.transport);
    this.indicators = new ScriptIndicatorsApi(this.transport);

    this.transport.on('ready', () => {
      this.everReady = true;
    });
    this.transport.on('authFailed', (err) => {
      this.reauthenticate(err).catch((e: Error) => this.log.error(`reauthentication failed: ${e.message}`));
    });
  }

  /** Connect and authenticate. Gets a fresh session first if none is known or the saved one is rejected. */
  async connect(): Promise<this> {
    const ssid = await this.session.getSsid();
    if (!ssid) {
      await this.reauthenticate(new AuthenticationError('authentication failed: no ssid'));
    } else {
      this.transport.setSsid(ssid);
      try {
        await this.transport.connect();
      } catch (err) {
        if (!isAuthenticationError(err)) throw err;
        await this.reauthenticate(err);
      }
    }
    this.log.info('authenticated and ready');
    return this;
  }

  /** Close the connection and stop reconnecting. */
  disconnect(): void {
    this.transport.close();
  }

  /** True while the socket is open and authenticated. */
  get connected(): boolean {
    return this.transport.connected && this.transport.authenticated;
  }

  /** Subscribe to connection events: `ready`, `disconnected`, `authFailed`, `socketError`. */
  on: WebSocketTransport['on'] = (event, listener) => {
    this.transport.on(event, listener);
    return this.transport;
  };

  private reauthenticate(cause: Error): Promise<void> {
    this.reauthInFlight ??= this.reauthenticateOnce(cause).finally(() => {
      this.reauthInFlight = null;
    });
    return this.reauthInFlight;
  }

  private async reauthenticateOnce(cause: Error): Promise<void> {
    if (!this.session.refresh) {
      throw new AuthenticationError(
        `${cause.message}. Use a session provider that can refresh (e.g. PasswordSession), or supply a new ssid.`,
        { cause },
      );
    }
    const previousSsid = this.transport.currentSsid;
    this.log.warn(previousSsid ? 'ssid rejected by server; logging in for a fresh session' : 'no ssid yet; logging in');

    const next = await this.session.refresh({ previousSsid, reason: cause.message });
    if (!next) throw new AuthenticationError('authentication failed: session refresh returned no ssid', { cause });

    this.transport.setSsid(next);
    await this.transport.connect({ reconnected: this.everReady, notifyAuthFailed: false });
  }
}
