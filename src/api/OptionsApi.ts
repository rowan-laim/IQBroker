import { InvalidArgumentError } from '../errors.js';
import { DIRECTION, METHOD, OPTION_TYPE_ID } from '../protocol/constants.js';
import type { Transport } from '../transport/WebSocketTransport.js';
import type { BlitzOptionParams, OpenOptionParams, PlaceReply } from './types.js';

/** After a bare ack, wait this long for the pushed "option opened" frame. */
const OPEN_PUSH_GRACE_MS = 150;

/** Binary, turbo and blitz options. Every method returns a promise, including on bad input. */
export class OptionsApi {
  constructor(private readonly transport: Transport) {}

  /** Open a turbo option. */
  async turbo(params: OpenOptionParams): Promise<PlaceReply> {
    return this.open(OPTION_TYPE_ID.TURBO, params);
  }

  /** Open a binary option. */
  async binary(params: OpenOptionParams): Promise<PlaceReply> {
    return this.open(OPTION_TYPE_ID.BINARY, params);
  }

  /** Open a blitz option. `expirationSize` is its length in seconds. */
  async blitz(params: BlitzOptionParams): Promise<PlaceReply> {
    if (!params.expirationSize) throw new InvalidArgumentError('options.blitz requires expirationSize');
    return this.open(OPTION_TYPE_ID.BLITZ, params, params.expirationSize);
  }

  /** Close open options early (buyback). */
  async sell(optionIds: readonly number[]): Promise<any> {
    if (!optionIds?.length) throw new InvalidArgumentError('options.sell requires optionIds');
    return this.transport.call(METHOD.SELL_OPTIONS, { options_ids: optionIds }, { version: '4.0' });
  }

  /** Extend an open blitz option to a new expiry (Unix seconds). */
  async rollover(params: { optionId: number; expirationTime: number }): Promise<any> {
    if (!params.optionId || !params.expirationTime) {
      throw new InvalidArgumentError('options.rollover requires optionId and expirationTime');
    }
    return this.transport.call(
      METHOD.ROLLOVER_OPTION,
      { option_id: params.optionId, expiration_time: params.expirationTime },
      { version: '1.0' },
    );
  }

  private async open(optionTypeId: number, p: OpenOptionParams, expirationSize?: number): Promise<PlaceReply> {
    if (p.direction !== DIRECTION.CALL && p.direction !== DIRECTION.PUT) {
      throw new InvalidArgumentError(`direction must be "call" or "put", got "${String(p.direction)}"`);
    }
    if (!p.userBalanceId || !p.activeId || !p.expired || p.price == null || p.value == null) {
      throw new InvalidArgumentError('open option is missing required field(s)');
    }
    if (!(p.price > 0)) throw new InvalidArgumentError(`price must be > 0, got ${p.price}`);

    const body: Record<string, unknown> = {
      user_balance_id: p.userBalanceId,
      active_id: p.activeId,
      option_type_id: optionTypeId,
      direction: p.direction,
      expired: p.expired,
      refund_value: p.refundValue ?? 0,
      price: p.price,
      value: p.value,
      profit_percent: p.profitPercent ?? 0,
    };
    if (expirationSize !== undefined) body.expiration_size = expirationSize;

    return this.transport.call<PlaceReply>(METHOD.OPEN_OPTION, body, {
      version: '2.0',
      awaitPush: { names: ['option', 'option-opened'], graceMs: OPEN_PUSH_GRACE_MS },
    });
  }
}
