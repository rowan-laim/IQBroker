import { InvalidArgumentError } from '../errors.js';
import { METHOD, STREAM } from '../protocol/constants.js';
import type { Subscription } from '../protocol/messages.js';
import type { Transport } from '../transport/WebSocketTransport.js';
import { normalizeCandle, normalizeCandles } from './mappers/candles.js';
import type { Candle, GetCandlesParams } from './types.js';

/** Historical candles, live candle streams and tick quotes. */
export class CandlesApi {
  constructor(private readonly transport: Transport) {}

  /**
   * Historical candles, normalized and sorted oldest first.
   * With `count` and no `to`/`toId`, the window ends now.
   */
  async get(params: GetCandlesParams): Promise<Candle[]> {
    const { activeId, size, fromId, toId, count, to, from, onlyClosed = true } = params;
    if (!activeId || !size) throw new InvalidArgumentError('candles.get requires activeId and size');

    const body: Record<string, unknown> = {
      active_id: activeId,
      size,
      split_normalization: true,
      only_closed: onlyClosed,
    };
    if (fromId !== undefined) body.from_id = fromId;
    if (toId !== undefined) body.to_id = toId;
    if (count !== undefined) body.count = count;
    if (from !== undefined) body.from = from;

    const effectiveTo = to ?? (count !== undefined && toId === undefined ? Math.floor(Date.now() / 1000) : undefined);
    if (effectiveTo !== undefined) body.to = effectiveTo;

    const reply = await this.transport.call(METHOD.GET_CANDLES, body, { version: '2.0' });
    return normalizeCandles(reply, size);
  }

  /** The first known candle id per size for an instrument. */
  async getFirst(params: { activeId: number; splitNormalization?: boolean }): Promise<unknown> {
    if (!params.activeId) throw new InvalidArgumentError('candles.getFirst requires activeId');
    return this.transport.call(
      METHOD.GET_FIRST_CANDLES,
      { active_id: params.activeId, split_normalization: params.splitNormalization ?? true },
      { version: '1.0' },
    );
  }

  /** Live candle stream for one instrument and size. */
  subscribe(params: { activeId: number; size: number }, onCandle: (candle: Candle) => void): Subscription {
    const { activeId, size } = params;
    if (!activeId || !size) throw new InvalidArgumentError('candles.subscribe requires activeId and size');

    const subParams = { routingFilters: { active_id: activeId, size } };
    this.transport.subscribe(STREAM.CANDLE_GENERATED, subParams, { version: null });

    const off = this.transport.onPush(STREAM.CANDLE_GENERATED, (msg) => {
      if (!msg || Number(msg.active_id) !== Number(activeId) || Number(msg.size) !== Number(size)) return;
      const candle = normalizeCandle(msg, size);
      if (candle) onCandle(candle);
    });

    return {
      unsubscribe: () => {
        off();
        this.transport.unsubscribe(STREAM.CANDLE_GENERATED, subParams, { version: null });
      },
    };
  }

  /**
   * Live tick stream. Ticks carry `value`, `ask` and `bid`; scale `value`
   * with `toWireValue` to get an order's integer quote.
   */
  subscribeQuotes(params: { activeId: number }, onTick: (tick: Record<string, any>) => void): Subscription {
    if (!params.activeId) throw new InvalidArgumentError('candles.subscribeQuotes requires activeId');
    const activeId = Number(params.activeId);

    const subParams = { routingFilters: { active_id: activeId } };
    this.transport.subscribe(STREAM.CANDLES_GENERATED, subParams, { version: null });

    const off = this.transport.onPush(STREAM.CANDLES_GENERATED, (msg) => {
      if (!msg || Number(msg.active_id) !== activeId) return;
      onTick(msg);
    });

    return {
      unsubscribe: () => {
        off();
        this.transport.unsubscribe(STREAM.CANDLES_GENERATED, subParams, { version: null });
      },
    };
  }
}
