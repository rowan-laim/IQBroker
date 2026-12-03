import { IQError } from '../../errors.js';
import {
  digitalMinRemainingSec,
  digitalPeriodSeconds,
  instrumentPeriodSeconds,
  selectDigitalInstrument,
  selectDigitalStrike,
  type DigitalInstrument,
} from '../../timing/expiry.js';
import { assertValidExpiry } from '../guards/durationGuard.js';
import type { PlacementContext, Placer, Prepared } from '../types.js';

function instrumentRows(reply: any): DigitalInstrument[] {
  const rows = reply?.instruments ?? reply?.result?.instruments ?? reply;
  return Array.isArray(rows) ? rows : [];
}

function sameWindow(row: DigitalInstrument, selected: DigitalInstrument): boolean {
  return (
    String(row.index) === String(selected.index) &&
    instrumentPeriodSeconds(row.period) === instrumentPeriodSeconds(selected.period) &&
    Number(row.expiration) === Number(selected.expiration)
  );
}

/**
 * Digital: the broker's instrument list is authoritative. Picks a 1m/5m/15m
 * instrument with enough time left, then its at-the-money spot strike.
 */
export const digitalPlacer: Placer = {
  product: 'digital',

  async prepare(ctx: PlacementContext): Promise<Prepared> {
    const { asset, timeframeSeconds, direction, client } = ctx;
    const periodSec = digitalPeriodSeconds(timeframeSeconds);
    const load = () => client.digital.getInstruments({ assetId: asset.activeId });

    let instrument = selectDigitalInstrument(instrumentRows(await load()), periodSec);
    if (!instrument) {
      throw new IQError(`no digital instrument found for asset ${asset.activeId} with period ${periodSec / 60}m`);
    }

    let strike = selectDigitalStrike(instrument, direction);

    // Instrument rows can arrive before their strikes are filled in. Re-read
    // once, accepting only the same window so the order cannot drift to another contract.
    if (!strike?.symbol) {
      const refreshed = instrumentRows(await load()).find((row) => sameWindow(row, instrument as DigitalInstrument));
      const refreshedStrike = refreshed ? selectDigitalStrike(refreshed, direction) : null;
      if (refreshed && refreshedStrike?.symbol) {
        instrument = refreshed;
        strike = refreshedStrike;
      }
    }
    if (!strike?.symbol) {
      throw new IQError(
        `digital SPT ${direction} strike unavailable (asset=${asset.activeId}, index=${instrument.index}, ` +
          `period=${instrument.period}, expiration=${instrument.expiration})`,
      );
    }

    const expired = Number(instrument.expiration);
    const expirationSize = instrumentPeriodSeconds(instrument.period) || periodSec;
    assertValidExpiry(expired, {
      minDurationMs: digitalMinRemainingSec(expirationSize) * 1000,
      label: 'digital',
    });

    return { expired, expirationSize, instrumentId: strike.symbol, instrumentIndex: instrument.index };
  },

  place(ctx, prepared) {
    return ctx.client.digital.buy({
      userBalanceId: ctx.userBalanceId,
      instrumentId: String(prepared.instrumentId),
      amount: ctx.stake,
      instrumentIndex: Number(prepared.instrumentIndex),
      assetId: ctx.asset.activeId,
    });
  },
};
