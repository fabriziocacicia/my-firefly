import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import {
  allocateCents,
  formatEurCents,
  formatPriceInput,
  parseArtistTitleFromTrackName,
  parseEurToCents,
} from './musicOrderUtils';

describe('musicOrderUtils properties', () => {
  test('allocateCents satisfies Hamilton cent conservation, uniformity fallback, and monotonicity', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.array(fc.integer({ min: 0, max: 10_000 }), { maxLength: 25 }),
        (totalCents, weights) => {
          const allocated = allocateCents(totalCents, weights);
          expect(allocated.length).toBe(weights.length);
          if (weights.length === 0) return;

          const sum = allocated.reduce((acc, v) => acc + v, 0);
          expect(sum).toBe(totalCents);
          for (const v of allocated) {
            expect(Number.isInteger(v)).toBe(true);
            expect(v).toBeGreaterThanOrEqual(0);
          }

          const weightSum = weights.reduce((acc, w) => acc + w, 0);
          if (weightSum === 0) {
            expect(Math.max(...allocated) - Math.min(...allocated)).toBeLessThanOrEqual(1);
            return;
          }

          for (let i = 0; i < weights.length; i += 1) {
            for (let j = 0; j < weights.length; j += 1) {
              if (weights[i] > weights[j]) {
                expect(allocated[i]).toBeGreaterThanOrEqual(allocated[j]);
              } else if (weights[i] === weights[j]) {
                expect(Math.abs(allocated[i] - allocated[j])).toBeLessThanOrEqual(1);
              }
            }
          }
        }
      )
    );
  });

  test('allocateCents returns empty array for negative totals or empty weights', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -10_000, max: -1 }),
        fc.array(fc.integer({ min: 1, max: 100 }), { minLength: 1, maxLength: 5 }),
        (negTotal, weights) => {
          expect(allocateCents(negTotal, weights)).toEqual([]);
          expect(allocateCents(100, [])).toEqual([]);
        }
      )
    );
  });

  test('parseEurToCents round-trips with formatPriceInput and formatEurCents', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.string({ unit: fc.constantFrom(' ', '\t'), maxLength: 3 }),
        fc.string({ unit: fc.constantFrom(' ', '\t'), maxLength: 3 }),
        (cents, padL, padR) => {
          const formatted = formatPriceInput(cents);
          expect(parseEurToCents(`${padL}${formatted}${padR}`)).toBe(cents);
          expect(parseEurToCents(`${padL}${formatted.replace('.', ',')}${padR}`)).toBe(cents);
          expect(parseEurToCents(formatEurCents(cents))).toBe(cents);
        }
      )
    );
  });

  test('parseEurToCents rejects negative and non-numeric strings', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1_000_000 }), (posCents) => {
        expect(parseEurToCents(`-${formatPriceInput(posCents)}`)).toBeNull();
        expect(parseEurToCents('not-a-price')).toBeNull();
        expect(parseEurToCents('')).toBeNull();
      })
    );
  });

  test('parseArtistTitleFromTrackName returns paired non-empty strings or nulls and round-trips', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 60 }), (raw) => {
        const res = parseArtistTitleFromTrackName(raw);
        if (res.artist === null) {
          expect(res.title).toBeNull();
        } else {
          expect(res.title).not.toBeNull();
          expect(res.artist).toBe(res.artist.trim());
          expect(res.artist.length).toBeGreaterThan(0);
          expect(res.title).toBe(res.title!.trim());
          expect(res.title!.length).toBeGreaterThan(0);
        }
      })
    );

    const tokenArb = fc
      .string({ minLength: 1, maxLength: 20 })
      .map((s) => s.replace(/ - /g, ' ').trim())
      .filter((s) => s.length > 0 && !s.includes(' - ') && !s.endsWith(' -'));

    fc.assert(
      fc.property(tokenArb, tokenArb, (artist, title) => {
        expect(parseArtistTitleFromTrackName(`${artist} - ${title}`)).toEqual({
          artist,
          title,
        });
      })
    );
  });
});
