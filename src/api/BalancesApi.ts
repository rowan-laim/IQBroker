import { IQError, InvalidArgumentError, TransportError, RequestTimeoutError } from '../errors.js';
import { BALANCE_TYPE, METHOD, STREAM } from '../protocol/constants.js';
import type { Subscription } from '../protocol/messages.js';
import type { Transport } from '../transport/WebSocketTransport.js';
import { extractBalancePayload, pickBalance, unwrapBalances } from './mappers/balances.js';
import type { Balance } from './types.js';

const BALANCE_REQUEST_TIMEOUT_MS = 3_000;
const BALANCE_RETRY_DELAY_MS = 150;
const BALANCE_STREAMS = [STREAM.BALANCE_CHANGED, STREAM.INTERNAL_BILLING_BALANCE_CHANGED] as const;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const isTransient = (err: unknown) => err instanceof RequestTimeoutError || err instanceof TransportError;

/** Account balances (real, practice, tournament) and the "selected" balance used for orders. */
export class BalancesApi {
  private selectedBalance: Balance | null = null;

  constructor(private readonly transport: Transport) {}

  /** All balances for the account. */
  async list(options: { timeoutMs?: number } = {}): Promise<Balance[]> {
    const reply = await this.transport.call(
      METHOD.GET_BALANCES,
      { types_ids: [BALANCE_TYPE.REAL, BALANCE_TYPE.PRACTICE, BALANCE_TYPE.TOURNAMENT], tournaments_statuses_ids: [3, 2] },
      { timeoutMs: options.timeoutMs ?? BALANCE_REQUEST_TIMEOUT_MS },
    );
    return unwrapBalances(reply);
  }

  /**
   * Pick the balance later orders are placed against, by `id` or `type`
   * (see `BALANCE_TYPE`). Retries once on a transient failure.
   */
  async select(selector: { id?: number; type?: number; timeoutMs?: number; retries?: number }): Promise<Balance> {
    const { id, type, timeoutMs, retries = 1 } = selector;
    if (id == null && type == null) throw new InvalidArgumentError('select() requires id or type');

    let balances: Balance[] | undefined;
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        balances = await this.list({ timeoutMs });
        break;
      } catch (err) {
        lastError = err;
        if (attempt >= retries || !isTransient(err)) throw err;
        await sleep(BALANCE_RETRY_DELAY_MS);
      }
    }
    if (!balances) throw lastError instanceof Error ? lastError : new IQError('could not load balances');

    const balance = pickBalance(balances, { id, type });
    if (!balance) throw new IQError(`requested balance was not found (${id != null ? `id=${id}` : `type=${type}`})`);
    this.selectedBalance = balance;
    return balance;
  }

  /** The balance chosen with {@link select}, if any. */
  get selected(): Balance | null {
    return this.selectedBalance;
  }

  /** Listen for balance pushes without subscribing to the stream. */
  onChanged(handler: (balance: Partial<Balance>) => void): Subscription {
    const listener = (msg: unknown) => handler(extractBalancePayload(msg) ?? (msg as Partial<Balance>));
    const offs = BALANCE_STREAMS.map((name) => this.transport.onPush(name, listener));
    return { unsubscribe: () => offs.forEach((off) => off()) };
  }

  /** Subscribe to live balance changes and listen for them. */
  subscribeChanged(handler: (balance: Partial<Balance>) => void): Subscription {
    for (const name of BALANCE_STREAMS) this.transport.subscribe(name, {}, { version: '1.0' });
    const listening = this.onChanged(handler);
    return {
      unsubscribe: () => {
        listening.unsubscribe();
        for (const name of BALANCE_STREAMS) {
          try {
            this.transport.unsubscribe(name, {}, { version: '1.0' });
          } catch {
            /* socket already closed */
          }
        }
      },
    };
  }
}
