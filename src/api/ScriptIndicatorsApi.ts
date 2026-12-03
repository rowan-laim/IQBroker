import { METHOD, STREAM } from '../protocol/constants.js';
import type { Subscription } from '../protocol/messages.js';
import type { Transport } from '../transport/WebSocketTransport.js';

/** Indicator scripts stored on the broker side (not local indicator math). */
export class ScriptIndicatorsApi {
  constructor(private readonly transport: Transport) {}

  /** The account's saved indicator scripts. */
  async list(params: { locale?: string } = {}): Promise<any> {
    return this.transport.call(METHOD.GET_SCRIPT_INDICATORS, { locale: params.locale ?? 'en_US' }, { version: '1.0' });
  }

  /** Notified when the platform's standard indicator library changes. */
  subscribeLibraryChanges(onChange: (msg: any) => void): Subscription {
    this.transport.subscribe(STREAM.STANDARD_LIBRARY_CHANGED, {}, { version: '1.0' });
    const off = this.transport.onPush(STREAM.STANDARD_LIBRARY_CHANGED, onChange);
    return {
      unsubscribe: () => {
        off();
        this.transport.unsubscribe(STREAM.STANDARD_LIBRARY_CHANGED, {}, { version: '1.0' });
      },
    };
  }
}
