import { InvalidArgumentError } from '../errors.js';
import { INSTRUMENT_TYPE, METHOD, STREAM } from '../protocol/constants.js';
import type { Subscription } from '../protocol/messages.js';
import type { Transport } from '../transport/WebSocketTransport.js';
import type { BuyDigitalParams, PlaceReply } from './types.js';

const OPEN_PUSH_GRACE_MS = 150;

/** Digital options: instrument lookup, live prices and order placement. */
export class DigitalApi {
  constructor(private readonly transport: Transport) {}

  /** Buy a digital option on an exact strike symbol. */
  async buy(params: BuyDigitalParams): Promise<PlaceReply> {
    const { userBalanceId, instrumentId, amount, instrumentIndex, assetId } = params;
    if (!userBalanceId || !instrumentId || amount == null || instrumentIndex == null || !assetId) {
      throw new InvalidArgumentError('digital.buy is missing required field(s)');
    }
    if (typeof instrumentId !== 'string' || !instrumentId.startsWith('do')) {
      throw new InvalidArgumentError(
        `digital.buy instrumentId must be a strike symbol like "do76A...T1MCSPT", got ${JSON.stringify(instrumentId)}`,
      );
    }
    return this.transport.call<PlaceReply>(
      METHOD.PLACE_DIGITAL_OPTION,
      {
        user_balance_id: userBalanceId,
        instrument_id: instrumentId,
        amount: String(amount),
        instrument_index: instrumentIndex,
        asset_id: assetId,
      },
      {
        version: '3.0',
        awaitPush: { names: ['digital-option-placed'], graceMs: OPEN_PUSH_GRACE_MS },
      },
    );
  }

  /** Digital instruments (expiry windows and strikes) for an asset. */
  async getInstruments(params: { assetId: number; instrumentType?: string }): Promise<any> {
    if (!params.assetId) throw new InvalidArgumentError('digital.getInstruments requires assetId');
    return this.transport.call(
      METHOD.GET_DIGITAL_INSTRUMENTS,
      { instrument_type: params.instrumentType ?? INSTRUMENT_TYPE.DIGITAL, asset_id: params.assetId },
      { version: '3.0' },
    );
  }

  /** All assets that can be traded as digital options. */
  async getUnderlyings(params: { filterSuspended?: boolean } = {}): Promise<any> {
    const body: Record<string, unknown> = {};
    if (params.filterSuspended !== undefined) body.filter_suspended = params.filterSuspended;
    return this.transport.call(METHOD.GET_DIGITAL_UNDERLYINGS, body, { version: '3.0' });
  }

  /** Live prices for one digital instrument window. */
  subscribePrice(params: { assetId: number; instrumentIndex: number }, onPrice: (msg: any) => void): Subscription {
    const { assetId, instrumentIndex } = params;
    if (!assetId || instrumentIndex == null) {
      throw new InvalidArgumentError('digital.subscribePrice requires assetId and instrumentIndex');
    }
    const subParams = {
      routingFilters: { instrument_type: INSTRUMENT_TYPE.DIGITAL, asset_id: assetId, instrument_index: instrumentIndex },
    };
    this.transport.subscribe(STREAM.DIGITAL_CLIENT_PRICE_SUBSCRIBE, subParams, { version: '1.0' });
    const off = this.transport.onPush(STREAM.DIGITAL_CLIENT_PRICE, (msg) => {
      if (msg?.asset_id === assetId && msg?.instrument_index === instrumentIndex) onPrice(msg);
    });
    return {
      unsubscribe: () => {
        off();
        this.transport.unsubscribe(STREAM.DIGITAL_CLIENT_PRICE_SUBSCRIBE, subParams, { version: '1.0' });
      },
    };
  }
}
