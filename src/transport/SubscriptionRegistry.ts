import type { SubscribeOptions } from '../protocol/messages.js';

export interface ActiveSubscription {
  streamName: string;
  params: Record<string, unknown>;
  /** The exact version sent originally; `null` means the field was omitted. */
  version: string | null;
}

/**
 * Remembers live subscriptions so they can be replayed after a reconnect
 * with exactly the arguments they were created with.
 */
export class SubscriptionRegistry {
  private readonly subs = new Map<string, ActiveSubscription>();

  static keyOf(streamName: string, params: Record<string, unknown>): string {
    return `${streamName}:${JSON.stringify(params)}`;
  }

  add(streamName: string, params: Record<string, unknown>, options: SubscribeOptions = {}): ActiveSubscription {
    const version = options.version === undefined ? '1.0' : options.version;
    const sub: ActiveSubscription = { streamName, params, version };
    this.subs.set(SubscriptionRegistry.keyOf(streamName, params), sub);
    return sub;
  }

  remove(streamName: string, params: Record<string, unknown>): ActiveSubscription | undefined {
    const key = SubscriptionRegistry.keyOf(streamName, params);
    const sub = this.subs.get(key);
    this.subs.delete(key);
    return sub;
  }

  all(): ActiveSubscription[] {
    return [...this.subs.values()];
  }

  clear(): void {
    this.subs.clear();
  }
}
