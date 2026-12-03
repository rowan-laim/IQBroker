import { AuthenticationError } from '../errors.js';
import { silentLogger, type Logger } from '../logging/Logger.js';
import { loginWithPassword, type LoginOptions } from './login.js';
import type { SessionProvider } from './types.js';

/** Uses a fixed ssid you already have. It cannot refresh. */
export class StaticSession implements SessionProvider {
  constructor(private readonly ssid: string) {}

  getSsid(): string {
    return this.ssid;
  }
}

export interface PasswordSessionOptions extends Omit<LoginOptions, 'email' | 'password'> {
  email: string;
  password: string;
  /** Start from a previously saved ssid to skip the first login. */
  ssid?: string;
  /** Called with every new ssid, so you can persist it wherever you like. */
  onRefresh?: (ssid: string) => void | Promise<void>;
  logger?: Logger;
}

/** Logs in with email and password, and logs in again whenever the ssid is rejected. */
export class PasswordSession implements SessionProvider {
  private ssid: string;
  private readonly options: PasswordSessionOptions;
  private readonly log: Logger;

  constructor(options: PasswordSessionOptions) {
    if (!options.email || !options.password) {
      throw new AuthenticationError('PasswordSession requires email and password');
    }
    this.options = options;
    this.ssid = options.ssid ?? '';
    this.log = options.logger ?? silentLogger;
  }

  getSsid(): string {
    return this.ssid;
  }

  async refresh(info: { reason: string; previousSsid: string }): Promise<string> {
    this.log.info(`${info.reason}: requesting a fresh ssid over HTTP`);
    const { onRefresh, ssid: _ignored, logger: _logger, ...login } = this.options;
    this.ssid = await loginWithPassword(login);
    await onRefresh?.(this.ssid);
    return this.ssid;
  }
}

/**
 * Build a session provider from environment variables:
 * `IQ_SSID`, and/or `IQ_EMAIL` + `IQ_PASSWORD` (optionally `IQ_LOGIN_URL`).
 *
 * This is the only place the library reads `process.env` for credentials.
 * It does not load `.env` files; use `node --env-file=.env` or your own loader.
 */
export function sessionFromEnv(env: NodeJS.ProcessEnv = process.env, extras: Partial<PasswordSessionOptions> = {}): SessionProvider {
  const { IQ_SSID: ssid = '', IQ_EMAIL: email, IQ_PASSWORD: password, IQ_LOGIN_URL: url } = env;
  if (email && password) return new PasswordSession({ email, password, ssid, url, ...extras });
  if (ssid) return new StaticSession(ssid);
  throw new AuthenticationError('set IQ_SSID, or IQ_EMAIL and IQ_PASSWORD, to authenticate');
}
