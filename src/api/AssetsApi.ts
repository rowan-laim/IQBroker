import { InvalidArgumentError } from '../errors.js';
import { METHOD } from '../protocol/constants.js';
import type { Transport } from '../transport/WebSocketTransport.js';

/** Instrument metadata: single assets, the full initialization bundle, payouts and rankings. */
export class AssetsApi {
  constructor(private readonly transport: Transport) {}

  /** One instrument. Best source for display names (`name`, `description`). */
  async get(id: number): Promise<Record<string, any>> {
    if (id == null) throw new InvalidArgumentError('assets.get requires id');
    return this.transport.call(METHOD.GET_ACTIVE, { id }, { version: '5.0' });
  }

  /** Grouped lists of instrument ids (forex, crypto, commodity, ...). */
  async getIndex(params: { lang?: string } = {}): Promise<any> {
    return this.transport.call(METHOD.GET_ACTIVES_INDEX, { lang: params.lang ?? 'en_US' }, { version: '2.0' });
  }

  /**
   * Turbo/binary/blitz initialization bundle: per-instrument expiry grid,
   * minimum bet, commission and precision.
   */
  async getInitializationData(params: { timeoutMs?: number } = {}): Promise<any> {
    return this.transport.call(METHOD.GET_INITIALIZATION_DATA, {}, { version: '4.0', timeoutMs: params.timeoutMs ?? 20_000 });
  }

  /** Same payload family as {@link getInitializationData}, binary-options namespace. */
  async getBinaryInitializationData(): Promise<any> {
    return this.transport.call(METHOD.GET_BINARY_INITIALIZATION_DATA, {}, { version: '4.0' });
  }

  /** Ranked instruments for a product line. */
  async getTop(params: { instrumentType: string; regionId?: number }): Promise<any> {
    if (!params.instrumentType) throw new InvalidArgumentError('assets.getTop requires instrumentType');
    return this.transport.call(
      METHOD.GET_TOP_ASSETS,
      { instrument_type: params.instrumentType, region_id: params.regionId ?? -1 },
      { version: '3.0' },
    );
  }

  /** Per-instrument commission table. An order's profit percent is about `100 - commission`. */
  async getTradingGroupParams(params: { instrumentType: string }): Promise<any> {
    if (!params.instrumentType) throw new InvalidArgumentError('assets.getTradingGroupParams requires instrumentType');
    return this.transport.call(
      METHOD.GET_TRADING_GROUP_PARAMS,
      { instrument_type: params.instrumentType },
      { version: '2.0' },
    );
  }
}
