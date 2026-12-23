import { describe, it, expect } from 'vitest';
import {
  isValidTimeZone,
  zoneOrUtc,
  dateInZone,
  addDays,
  startOfDayInZone,
  wallTimeToMs,
  dueFilterWindow,
} from '../lib/timeZone.js';

describe('isValidTimeZone', () => {
  it('accepts IANA names and rejects anything else', () => {
    expect(isValidTimeZone('Europe/Berlin')).toBe(true);
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus_Mons')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
  });

  it('falls back to UTC for a missing or unknown zone', () => {
    expect(zoneOrUtc(undefined)).toBe('UTC');
    expect(zoneOrUtc('nope')).toBe('UTC');
    expect(zoneOrUtc('Asia/Tokyo')).toBe('Asia/Tokyo');
  });
});

describe('day arithmetic', () => {
  it('dates an instant in the given zone', () => {
    const ms = Date.parse('2026-12-22T20:00:00Z');
    expect(dateInZone(ms, 'UTC')).toBe('2026-12-22');
    expect(dateInZone(ms, 'Asia/Tokyo')).toBe('2026-12-23');
    expect(dateInZone(ms, 'Pacific/Honolulu')).toBe('2026-12-22');
  });

  it('adds days across month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
  });

  it('finds local midnight', () => {
    expect(startOfDayInZone('2026-12-22', 'Asia/Tokyo')).toBe(Date.parse('2026-12-21T15:00:00Z'));
    expect(startOfDayInZone('2026-12-22', 'America/New_York')).toBe(
      Date.parse('2026-12-22T05:00:00Z'),
    );
  });

  it('finds midnight on the days DST starts and ends', () => {
    // New York springs forward at 02:00, so midnight still exists (EST).
    expect(startOfDayInZone('2027-03-14', 'America/New_York')).toBe(
      Date.parse('2027-03-14T05:00:00Z'),
    );
    expect(startOfDayInZone('2027-11-07', 'America/New_York')).toBe(
      Date.parse('2027-11-07T04:00:00Z'),
    );
  });

  it('turns a wall-clock time into an instant, either side of DST', () => {
    const at = (month: number, hour: number) => ({
      year: 2026,
      month,
      day: 15,
      hour,
      minute: 30,
      second: 0,
    });
    expect(wallTimeToMs(at(7, 13), 'Europe/Berlin')).toBe(Date.parse('2026-07-15T11:30:00Z'));
    expect(wallTimeToMs(at(1, 13), 'Europe/Berlin')).toBe(Date.parse('2026-01-15T12:30:00Z'));
    expect(wallTimeToMs(at(7, 13), 'UTC')).toBe(Date.parse('2026-07-15T13:30:00Z'));
  });

  it('starts the day at the transition when DST skips midnight', () => {
    // Santiago jumps from 24:00 to 01:00 on the first Sunday of September.
    const ms = startOfDayInZone('2026-09-06', 'America/Santiago');
    expect(dateInZone(ms, 'America/Santiago')).toBe('2026-09-06');
    expect(dateInZone(ms - 1, 'America/Santiago')).toBe('2026-09-05');
  });
});

describe('dueFilterWindow', () => {
  // 20:00 UTC on Dec 22 is already Dec 23 in Tokyo.
  const now = Date.parse('2026-12-22T20:00:00Z');

  it('measures "today" in the user zone for timed DUEs', () => {
    const { match } = dueFilterWindow('today', now, 'Asia/Tokyo');
    expect(match('2026-12-23T01:00:00.000Z')).toBe(true); // 10:00 on the 23rd in Tokyo
    expect(match('2026-12-22T14:00:00.000Z')).toBe(false); // 23:00 on the 22nd in Tokyo
    expect(match('2026-12-23T15:00:00.000Z')).toBe(false); // midnight on the 24th
  });

  it('compares date-only DUEs as calendar dates', () => {
    const tokyo = dueFilterWindow('today', now, 'Asia/Tokyo');
    expect(tokyo.match('2026-12-23')).toBe(true);
    expect(tokyo.match('2026-12-22')).toBe(false);
    const honolulu = dueFilterWindow('today', now, 'Pacific/Honolulu');
    expect(honolulu.match('2026-12-22')).toBe(true);
  });

  it('marks a date-only DUE overdue only once its day has passed', () => {
    const { match } = dueFilterWindow('overdue', now, 'Pacific/Honolulu');
    expect(match('2026-12-22')).toBe(false); // today in Honolulu
    expect(match('2026-12-21')).toBe(true);
    expect(match('2026-12-22T19:00:00.000Z')).toBe(true);
    expect(match('2026-12-22T21:00:00.000Z')).toBe(false);
    expect(match(null)).toBe(false);
  });

  it('runs "this week" from now through the seventh day after today', () => {
    const { match } = dueFilterWindow('this_week', now, 'Asia/Tokyo');
    expect(match('2026-12-23')).toBe(true);
    expect(match('2026-12-30')).toBe(true);
    expect(match('2026-12-31')).toBe(false);
    expect(match('2026-12-22T19:00:00.000Z')).toBe(false); // already past
    expect(match('2026-12-30T14:59:00.000Z')).toBe(true); // 23:59 on the 30th in Tokyo
    expect(match('2026-12-30T15:00:00.000Z')).toBe(false);
  });

  it('keeps every match inside the coarse SQL bounds', () => {
    for (const filter of ['overdue', 'today', 'this_week'] as const) {
      for (const zone of ['Asia/Tokyo', 'Pacific/Honolulu', 'UTC']) {
        const w = dueFilterWindow(filter, now, zone);
        for (let h = -24 * 10; h <= 24 * 10; h++) {
          const ms = now + h * 3_600_000;
          const iso = new Date(ms).toISOString();
          const dateOnly = iso.substring(0, 10);
          for (const [due, cached] of [
            [iso, ms],
            [dateOnly, Date.parse(`${dateOnly}T00:00:00Z`)],
          ] as const) {
            if (!w.match(due)) continue;
            expect(cached).toBeLessThan(w.to);
            if (w.from !== null) expect(cached).toBeGreaterThanOrEqual(w.from);
          }
        }
      }
    }
  });
});
