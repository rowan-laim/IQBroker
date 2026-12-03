import { InvalidArgumentError } from '../errors.js';
import { INSTRUMENT_TYPE, METHOD, STREAM, type InstrumentType } from '../protocol/constants.js';
import type { Subscription } from '../protocol/messages.js';
import type { Transport } from '../transport/WebSocketTransport.js';
import type { GetOrdersParams, GetPositionsParams } from './types.js';

const DEFAULT_POSITION_TYPES: readonly InstrumentType[] = [
  INSTRUMENT_TYPE.BINARY,
  INSTRUMENT_TYPE.TURBO,
  INSTRUMENT_TYPE.BLITZ,
  INSTRUMENT_TYPE.DIGITAL,
];

/** Open and closed positions, pending orders, and their live updates. */
export class PositionsApi {
  private statesCounter = 0;

  constructor(private readonly transport: Transport) {}

  /** A page of positions for a balance. */
  async get(params: GetPositionsParams): Promise<any> {
    const { userBalanceId, instrumentTypes, offset = 0, limit = 30, timeoutMs } = params;
    if (!userBalanceId || !instrumentTypes?.length) {
      throw new InvalidArgumentError('positions.get requires userBalanceId and instrumentTypes');
    }
    return this.transport.call(
      METHOD.GET_POSITIONS,
      { offset, limit, user_balance_id: userBalanceId, instrument_types: instrumentTypes },
      { version: '4.0', ...(timeoutMs != null && { timeoutMs }) },
    );
  }

  /** Deferred or pending orders for a balance. */
  async getOrders(params: GetOrdersParams): Promise<any> {
    const { userBalanceId, kind = 'deferred', instrumentTypes, timeoutMs } = params;
    if (!userBalanceId) throw new InvalidArgumentError('positions.getOrders requires userBalanceId');
    const body: Record<string, unknown> = { user_balance_id: userBalanceId, kind };
    if (instrumentTypes?.length) body.instrument_types = instrumentTypes;
    return this.transport.call(METHOD.GET_ORDERS, body, { version: '2.0', ...(timeoutMs != null && { timeoutMs }) });
  }

  /**
   * Live profit/loss updates for specific open positions.
   * This request is not replayed after a reconnect; subscribe again if the socket drops.
   */
  subscribeStates(ids: readonly (number | string)[], onUpdate: (msg: any) => void): Subscription {
    this.transport.send({
      name: 'sendMessage',
      request_id: `pos_${++this.statesCounter}_${Date.now()}`,
      msg: { name: METHOD.SUBSCRIBE_POSITIONS, version: '1.0', body: { frequency: 'frequent', ids } },
    });
    return { unsubscribe: this.transport.onPush(STREAM.POSITIONS_STATE, onUpdate) };
  }

  /** Subscribe to position changes (opens and settlements) for a balance. */
  subscribeChanges(
    params: { userId: number; userBalanceId: number; instrumentTypes?: readonly InstrumentType[] },
    onChange: (msg: any) => void,
  ): Subscription {
    const { userId, userBalanceId } = params;
    if (!userId || !userBalanceId) throw new InvalidArgumentError('positions.subscribeChanges requires userId and userBalanceId');
    const types = params.instrumentTypes?.length ? params.instrumentTypes : DEFAULT_POSITION_TYPES;

    const filtersFor = (instrumentType: InstrumentType) => ({
      routingFilters: { user_id: userId, user_balance_id: userBalanceId, instrument_type: instrumentType },
    });
    for (const type of types) this.transport.subscribe(STREAM.POSITION_CHANGED, filtersFor(type), { version: '3.0' });

    const off = this.transport.onPush(STREAM.POSITION_CHANGED_PUSH, onChange);
    return {
      unsubscribe: () => {
        off();
        for (const type of types) this.transport.unsubscribe(STREAM.POSITION_CHANGED, filtersFor(type), { version: '3.0' });
      },
    };
  }

  /** Listen for position pushes without subscribing. */
  onPositionChanged(handler: (msg: any) => void): Subscription {
    return { unsubscribe: this.transport.onPush(STREAM.POSITION_CHANGED_PUSH, handler) };
  }

  /** Listen for order pushes without subscribing. */
  onOrderChanged(handler: (msg: any) => void): Subscription {
    return { unsubscribe: this.transport.onPush(STREAM.ORDER_CHANGED_PUSH, handler) };
  }
}
