import { describe, it, expect } from 'vitest';
import { parseFloatingDate } from '../lib/utils';

/**
 * These tests only mean anything in a timezone west of UTC — that is where
 * UTC-midnight parsing shows the previous day. vitest.config sets TZ, and the
 * guard below fails loudly if that ever stops being true, so this file can't
 * silently degrade into a no-op.
 */
describe('parseFloatingDate', () => {
  it('runs in a negative-offset timezone, or these assertions prove nothing', () => {
    expect(new Date(2024, 0, 15).getTimezoneOffset()).toBeGreaterThan(0);
  });

  it('keeps a date-only value on its own calendar day', () => {
    const parsed = parseFloatingDate('1985-04-15');
    expect(parsed).not.toBeNull();
    expect(parsed!.hasYear).toBe(true);
    expect(parsed!.date.getFullYear()).toBe(1985);
    expect(parsed!.date.getMonth()).toBe(3);
    expect(parsed!.date.getDate()).toBe(15);
  });

  it('does not shift the day when formatted for display', () => {
    const parsed = parseFloatingDate('1985-04-15')!;
    expect(
      parsed.date.toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      }),
    ).toBe('April 15, 1985');
  });

  // The regression itself: the native parser treats date-only as UTC midnight.
  it('differs from naive parsing, which loses a day', () => {
    expect(new Date('1985-04-15').getDate()).toBe(14);
    expect(parseFloatingDate('1985-04-15')!.date.getDate()).toBe(15);
  });

  it('handles both vCard no-year forms', () => {
    for (const value of ['--0415', '--04-15']) {
      const parsed = parseFloatingDate(value);
      expect(parsed, value).not.toBeNull();
      expect(parsed!.hasYear, value).toBe(false);
      expect(parsed!.date.getMonth(), value).toBe(3);
      expect(parsed!.date.getDate(), value).toBe(15);
    }
  });

  it('accepts Feb 29 without a year', () => {
    const parsed = parseFloatingDate('--0229');
    expect(parsed).not.toBeNull();
    expect(parsed!.date.getMonth()).toBe(1);
    expect(parsed!.date.getDate()).toBe(29);
  });

  it('preserves a leap day that carries its own year', () => {
    const parsed = parseFloatingDate('2024-02-29')!;
    expect(parsed.date.getMonth()).toBe(1);
    expect(parsed.date.getDate()).toBe(29);
  });

  it('rejects dates that would silently roll over', () => {
    // new Date(2023, 1, 29) rolls to March 1; the guard must catch that.
    expect(parseFloatingDate('2023-02-29')).toBeNull();
    expect(parseFloatingDate('2024-13-01')).toBeNull();
    expect(parseFloatingDate('2024-00-10')).toBeNull();
    expect(parseFloatingDate('2024-04-00')).toBeNull();
    expect(parseFloatingDate('2024-04-31')).toBeNull();
    expect(parseFloatingDate('--1345')).toBeNull();
  });

  it('returns null for non-dates so callers can show the raw value', () => {
    expect(parseFloatingDate('')).toBeNull();
    expect(parseFloatingDate('not a date')).toBeNull();
  });

  it('defers to the native parser when a time component is present', () => {
    // An explicit offset is real information; this must stay UTC-correct.
    const parsed = parseFloatingDate('2024-04-15T12:30:00Z');
    expect(parsed).not.toBeNull();
    expect(parsed!.hasYear).toBe(true);
    expect(parsed!.date.toISOString()).toBe('2024-04-15T12:30:00.000Z');
  });

  it('tolerates surrounding whitespace', () => {
    expect(parseFloatingDate('  1985-04-15  ')!.date.getDate()).toBe(15);
  });
});
