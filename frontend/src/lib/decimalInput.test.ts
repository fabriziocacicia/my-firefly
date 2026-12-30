import { describe, expect, it } from 'bun:test';
import * as fc from 'fast-check';
import { parseDecimalInput } from './decimalInput';

describe('parseDecimalInput', () => {
  it('parses both comma and dot decimal separators including intermediate trailing separators', () => {
    expect(parseDecimalInput('15,50')).toBe(15.5);
    expect(parseDecimalInput('15.50')).toBe(15.5);
    expect(parseDecimalInput('0,850')).toBe(0.85);
    expect(parseDecimalInput('15,')).toBe(15);
    expect(parseDecimalInput('15.')).toBe(15);
    expect(parseDecimalInput(',50')).toBe(0.5);
    expect(parseDecimalInput('.50')).toBe(0.5);
    expect(parseDecimalInput(' 23,80 ')).toBe(23.8);
    expect(parseDecimalInput('0')).toBe(0);
    expect(parseDecimalInput('0,00')).toBe(0);
  });

  it('rejects empty, bare separators, multiple separators, and non-numeric strings', () => {
    expect(parseDecimalInput('')).toBeNull();
    expect(parseDecimalInput('   ')).toBeNull();
    expect(parseDecimalInput(',')).toBeNull();
    expect(parseDecimalInput('.')).toBeNull();
    expect(parseDecimalInput('-')).toBeNull();
    expect(parseDecimalInput('15,5,2')).toBeNull();
    expect(parseDecimalInput('15.5.2')).toBeNull();
    expect(parseDecimalInput('1.234,56')).toBeNull();
    expect(parseDecimalInput('15,,5')).toBeNull();
    expect(parseDecimalInput('12abc')).toBeNull();
    expect(parseDecimalInput('€15,50')).toBeNull();
  });

  it('respects allowNegative option and normalizes -0 to 0', () => {
    expect(parseDecimalInput('-5,25')).toBeNull();
    expect(parseDecimalInput('-5,25', { allowNegative: true })).toBe(-5.25);
    expect(Object.is(parseDecimalInput('-0', { allowNegative: true }), 0)).toBe(true);
    expect(Object.is(parseDecimalInput('-0,00', { allowNegative: true }), 0)).toBe(true);
  });

  it('produces identical results for dot and comma decimal strings', () => {
    fc.assert(
      fc.property(
        fc.nat({ max: 1_000_000 }),
        fc.stringMatching(/^\d{1,3}$/),
        (whole, frac) => {
          const withDot = parseDecimalInput(`${whole}.${frac}`);
          const withComma = parseDecimalInput(`${whole},${frac}`);
          expect(withDot).not.toBeNull();
          expect(withComma).toBe(withDot);
        }
      )
    );
  });

  it('parses intermediate trailing-separator states to the integer value', () => {
    fc.assert(
      fc.property(fc.nat({ max: 1_000_000 }), (n) => {
        expect(parseDecimalInput(`${n},`)).toBe(n);
        expect(parseDecimalInput(`${n}.`)).toBe(n);
      })
    );
  });

  it('rejects any input containing two or more separators', () => {
    fc.assert(
      fc.property(
        fc.array(fc.stringMatching(/^\d{0,4}$/), { minLength: 3, maxLength: 5 }),
        fc.array(fc.constantFrom('.', ','), { minLength: 2, maxLength: 4 }),
        (parts, seps) => {
          let built = parts[0];
          for (let i = 1; i < parts.length; i += 1) {
            built += (seps[i - 1] ?? ',') + parts[i];
          }
          expect(parseDecimalInput(built)).toBeNull();
          expect(parseDecimalInput(built, { allowNegative: true })).toBeNull();
        }
      )
    );
  });
});
