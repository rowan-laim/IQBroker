/** Minimal logger contract. Pino, winston, `console` and similar all fit. */
export interface Logger {
  debug(message: string, ...meta: unknown[]): void;
  info(message: string, ...meta: unknown[]): void;
  warn(message: string, ...meta: unknown[]): void;
  error(message: string, ...meta: unknown[]): void;
}

export type LogLevel = 'silent' | 'error' | 'warn' | 'info' | 'debug';

const ORDER: Record<LogLevel, number> = { silent: 0, error: 1, warn: 2, info: 3, debug: 4 };

/** A logger that discards everything. This is the library default. */
export const silentLogger: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

/**
 * Plain-text console logger. Opt in explicitly:
 *
 * ```ts
 * new IQClient({ session, logger: createConsoleLogger({ level: 'debug' }) });
 * ```
 */
export function createConsoleLogger(options: { level?: LogLevel; scope?: string } = {}): Logger {
  const threshold = ORDER[options.level ?? 'info'];
  const prefix = options.scope ? `[${options.scope}]` : '[iqbroker]';
  const emit =
    (level: Exclude<LogLevel, 'silent'>, sink: (...a: unknown[]) => void) =>
    (message: string, ...meta: unknown[]) => {
      if (ORDER[level] > threshold) return;
      sink(`${new Date().toISOString()} ${level.toUpperCase()} ${prefix} ${message}`, ...meta);
    };
  return {
    debug: emit('debug', console.debug),
    info: emit('info', console.info),
    warn: emit('warn', console.warn),
    error: emit('error', console.error),
  };
}
