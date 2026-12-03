import { blitzExpiryForDuration, binaryExpiryForDuration, selectBlitzDuration, selectTurboExpiry } from '../../timing/expiry.js';
import type { PlacementContext, Placer, Prepared } from '../types.js';

/** Turbo: expiry comes from the instrument's live expiry grid. */
export const turboPlacer: Placer = {
  product: 'turbo',

  prepare(ctx: PlacementContext): Prepared {
    if (ctx.expired) return { expired: ctx.expired, expirationSize: null };
    return { expired: selectTurboExpiry(ctx.asset.raw, ctx.timeframeSeconds), expirationSize: null };
  },

  place(ctx, prepared) {
    return ctx.client.options.turbo({
      userBalanceId: ctx.userBalanceId,
      activeId: ctx.asset.activeId,
      direction: ctx.direction,
      expired: prepared.expired,
      price: ctx.stake,
      value: ctx.wireValue,
    });
  },
};

/** Binary: expiry is the next duration boundary plus one full duration. */
export const binaryPlacer: Placer = {
  product: 'binary',

  prepare(ctx: PlacementContext): Prepared {
    if (ctx.expired) return { expired: ctx.expired, expirationSize: null };
    return { expired: binaryExpiryForDuration(ctx.timeframeSeconds), expirationSize: null };
  },

  place(ctx, prepared) {
    return ctx.client.options.binary({
      userBalanceId: ctx.userBalanceId,
      activeId: ctx.asset.activeId,
      direction: ctx.direction,
      expired: prepared.expired,
      price: ctx.stake,
      value: ctx.wireValue,
    });
  },
};

/** Blitz: a free-running length in seconds, chosen from what the broker advertises. */
export const blitzPlacer: Placer = {
  product: 'blitz',

  prepare(ctx: PlacementContext): Prepared {
    if (ctx.expired && ctx.expirationSize) return { expired: ctx.expired, expirationSize: ctx.expirationSize };
    const expirationSize = ctx.expirationSize || selectBlitzDuration(ctx.asset.availableDurations, ctx.timeframeSeconds);
    return { expired: ctx.expired || blitzExpiryForDuration(expirationSize), expirationSize };
  },

  place(ctx, prepared) {
    return ctx.client.options.blitz({
      userBalanceId: ctx.userBalanceId,
      activeId: ctx.asset.activeId,
      direction: ctx.direction,
      expired: prepared.expired,
      price: ctx.stake,
      value: ctx.wireValue,
      expirationSize: Number(prepared.expirationSize),
    });
  },
};
