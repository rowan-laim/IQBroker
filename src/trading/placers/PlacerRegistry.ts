import { InvalidArgumentError } from '../../errors.js';
import type { Placer } from '../types.js';
import { digitalPlacer } from './digitalPlacer.js';
import { binaryPlacer, blitzPlacer, turboPlacer } from './simplePlacers.js';

/**
 * Maps a product name to its {@link Placer}. It is an instance, not a global,
 * so two registries never affect each other and importing the library
 * changes nothing.
 */
export class PlacerRegistry {
  private readonly placers = new Map<string, Placer>();

  register(placer: Placer): this {
    if (!placer?.product || typeof placer.product !== 'string') {
      throw new InvalidArgumentError('placer.product must be a non-empty string');
    }
    if (typeof placer.prepare !== 'function' || typeof placer.place !== 'function') {
      throw new InvalidArgumentError(`placer "${placer.product}" must implement prepare(ctx) and place(ctx, prepared)`);
    }
    this.placers.set(placer.product, placer);
    return this;
  }

  get(product: string): Placer {
    const placer = this.placers.get(product);
    if (!placer) {
      throw new InvalidArgumentError(`no placer registered for product "${product}". Registered: [${this.list().join(', ')}]`);
    }
    return placer;
  }

  list(): string[] {
    return [...this.placers.keys()];
  }
}

/** A registry with turbo, binary, blitz and digital already registered. */
export function createDefaultRegistry(): PlacerRegistry {
  return new PlacerRegistry().register(turboPlacer).register(binaryPlacer).register(blitzPlacer).register(digitalPlacer);
}
