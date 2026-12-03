import { RequestRejectedError, RequestTimeoutError } from '../errors.js';
import type { Frame } from '../protocol/messages.js';

interface Pending {
  name: string;
  resolve: (value: any) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  ack: Frame | null;
  awaitPush?: { names: string[]; graceMs: number };
  graceTimer?: ReturnType<typeof setTimeout>;
  /** Set once the ack arrived and the entry is waiting for a pushed frame. */
  waitingForPush: boolean;
}

export interface TrackOptions {
  awaitPush?: { names: string[]; graceMs: number };
}

/**
 * Correlates replies with requests by `request_id`.
 *
 * Reply rules:
 * - a `result` frame with `success: false` rejects the request;
 * - a `result` frame carrying data resolves it;
 * - a bare `{ success: true }` ack keeps the request open for the named
 *   payload frame that follows (two-frame protocol);
 * - on timeout, a stored successful ack resolves instead of rejecting.
 */
export class RequestTracker {
  private readonly pending = new Map<string, Pending>();
  private counter = 0;

  nextId(): string {
    return String(++this.counter);
  }

  has(id: string): boolean {
    return this.pending.has(id);
  }

  get size(): number {
    return this.pending.size;
  }

  track<T>(id: string, name: string, timeoutMs: number, send: () => void, options: TrackOptions = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const entry = this.pending.get(id);
        if (!entry) return;
        this.drop(id);
        const ack = entry.ack?.msg;
        if (ack && ack.success !== false) resolve(ack);
        else reject(new RequestTimeoutError(name, id));
      }, timeoutMs);

      this.pending.set(id, {
        name,
        resolve,
        reject,
        timer,
        ack: null,
        awaitPush: options.awaitPush,
        waitingForPush: false,
      });

      try {
        send();
      } catch (err) {
        this.drop(id);
        reject(err as Error);
      }
    });
  }

  resolve(id: string, value: unknown): void {
    const entry = this.drop(id);
    entry?.resolve(value);
  }

  reject(id: string, err: Error): void {
    const entry = this.drop(id);
    entry?.reject(err);
  }

  rejectAll(err: Error): void {
    for (const id of [...this.pending.keys()]) this.reject(id, err);
  }

  /**
   * Handle a frame that carries a `request_id` known to this tracker.
   * Returns true when the frame was consumed.
   */
  handleReply(id: string, frame: Frame): boolean {
    const entry = this.pending.get(id);
    if (!entry) return false;

    if (frame.name === 'result') {
      entry.ack = frame;
      const msg = frame.msg;
      if (msg && msg.success === false) {
        const reason = msg.reason || msg.message || msg.error || JSON.stringify(msg);
        this.reject(id, new RequestRejectedError(`request ${id} (${entry.name}) failed: ${reason}`, msg));
        return true;
      }

      if (entry.awaitPush) {
        const hasId = msg?.id != null || msg?.position_id != null || msg?.order_id != null;
        if (hasId) {
          this.resolve(id, msg);
        } else {
          // Bare ack: give the matching push a short window to arrive.
          entry.waitingForPush = true;
          entry.graceTimer = setTimeout(() => this.resolve(id, msg), entry.awaitPush.graceMs);
        }
        return true;
      }

      const keys = Object.keys(msg ?? {});
      const isBareAck = keys.length === 0 || (keys.length === 1 && keys[0] === 'success');
      if (!isBareAck) this.resolve(id, msg);
      return true;
    }

    this.resolve(id, frame.msg);
    return true;
  }

  /**
   * Offer a pushed frame (no matching `request_id`) to requests that are
   * waiting for one after a bare ack. Each push settles at most one request:
   * the one whose id matches, otherwise the oldest waiter. Returns true when
   * the frame was consumed.
   */
  offerPush(name: string, frame: Frame): boolean {
    const wantedId = frame.request_id != null ? String(frame.request_id) : null;
    let target: string | null = null;
    for (const [id, entry] of this.pending) {
      if (!entry.waitingForPush || !entry.awaitPush?.names.includes(name)) continue;
      if (wantedId === id) {
        target = id;
        break;
      }
      target ??= id; // Map preserves insertion order: first waiter is the oldest.
    }
    if (target === null) return false;
    this.resolve(target, frame.msg);
    return true;
  }

  private drop(id: string): Pending | undefined {
    const entry = this.pending.get(id);
    if (!entry) return undefined;
    clearTimeout(entry.timer);
    if (entry.graceTimer) clearTimeout(entry.graceTimer);
    this.pending.delete(id);
    return entry;
  }
}
