import { describe, it, expect, afterEach } from 'vitest';
import {
  BROWSER_ZONE,
  resolveTimeZone,
  setDisplayZone,
  displayZone,
  dateInZone,
  todayInZone,
  hasZoneDesignator,
  wallTimeInZone,
  wallTimeToIso,
  moveToDateInZone,
  zoneOffsetLabel,
  listTimeZones,
  zoneLabel,
  rruleUntilDate,
} from '../lib/timeZone';
import { dateOnly, applyNewDate, taskToFcEvent } from '../lib/calendarLayers';
import type { Task } from '@dave/shared';

// The suite's browser runs in America/New_York (vitest.config.ts); these tests
// pick other zones to show the setting, not the browser, decides.

afterEach(() => setDisplayZone('auto'));

describe('display zone', () => {
  it("resolves 'auto' and unknown names to the browser's zone", () => {
    expect(BROWSER_ZONE).toBe('America/New_York');
    expect(resolveTimeZone('auto')).toBe('America/New_York');
    expect(resolveTimeZone('Asia/Tokyo')).toBe('Asia/Tokyo');
    expect(resolveTimeZone('Mars/Olympus_Mons')).toBe('America/New_York');
  });

  it('is what the helpers default to', () => {
    const instant = '2026-12-22T20:00:00Z'; // 15:00 in New York, 05:00 the 23rd in Tokyo
    expect(dateInZone(instant)).toBe('2026-12-22');
    setDisplayZone('Asia/Tokyo');
    expect(displayZone()).toBe('Asia/Tokyo');
    expect(dateInZone(instant)).toBe('2026-12-23');
    expect(todayInZone(undefined, new Date(instant))).toBe('2026-12-23');
  });
});

describe('wall time conversion', () => {
  it('round-trips an instant through a zone', () => {
    expect(wallTimeInZone('2026-12-22T20:00:00.000Z', 'Asia/Tokyo')).toBe('2026-12-23T05:00');
    expect(wallTimeToIso('2026-12-23T05:00', 'Asia/Tokyo')).toBe('2026-12-22T20:00:00.000Z');
  });

  it('keeps the digits of a floating time', () => {
    expect(hasZoneDesignator('2026-12-22T09:00:00')).toBe(false);
    expect(hasZoneDesignator('2026-12-22T09:00:00+09:00')).toBe(true);
    expect(wallTimeInZone('2026-12-22T09:00:00', 'Asia/Tokyo')).toBe('2026-12-22T09:00');
  });

  it('moves a wall time skipped by DST forward, as clocks do', () => {
    // 02:30 doesn't exist in New York on 2027-03-14; it becomes 03:30 EDT.
    expect(wallTimeToIso('2027-03-14T02:30', 'America/New_York')).toBe('2027-03-14T07:30:00.000Z');
  });

  it('moves an instant to another day at the same wall time in the zone', () => {
    // 20:00 in Tokyo on the 22nd, moved to the 25th: still 20:00 in Tokyo.
    expect(moveToDateInZone('2026-12-22T11:00:00.000Z', '2026-12-25', 'Asia/Tokyo')).toBe(
      '2026-12-25T11:00:00.000Z',
    );
    // Across a DST change in Berlin the UTC hour shifts so the wall time holds.
    expect(moveToDateInZone('2027-03-20T08:00:00.000Z', '2027-04-03', 'Europe/Berlin')).toBe(
      '2027-04-03T07:00:00.000Z',
    );
  });
});

describe('zone list and labels', () => {
  it('always offers UTC and the browser zone', () => {
    const zones = listTimeZones();
    expect(zones).toContain('UTC');
    expect(zones).toContain(BROWSER_ZONE);
    expect(zones).toContain('Asia/Tokyo');
    expect([...zones].sort()).toEqual(zones);
  });

  it('labels offsets and names for people', () => {
    const winter = new Date('2026-01-15T12:00:00Z');
    expect(zoneOffsetLabel('Asia/Tokyo', winter)).toBe('UTC+09:00');
    expect(zoneOffsetLabel('America/New_York', winter)).toBe('UTC\u221205:00');
    expect(zoneOffsetLabel('Asia/Kolkata', winter)).toBe('UTC+05:30');
    expect(zoneOffsetLabel('UTC', winter)).toBe('UTC');
    expect(zoneLabel('America/Argentina/Buenos_Aires')).toBe('America/Argentina/Buenos Aires');
  });
});

describe('calendar layers in a chosen zone', () => {
  it('dates a timed value in the display zone, and a floating one by its digits', () => {
    setDisplayZone('Asia/Tokyo');
    expect(dateOnly('2026-12-22T20:00:00.000Z')).toBe('2026-12-23');
    expect(dateOnly('2026-12-22T20:00:00')).toBe('2026-12-22');
    expect(dateOnly('2026-12-22')).toBe('2026-12-22');
  });

  it('reschedules keeping the wall time of the display zone', () => {
    setDisplayZone('Asia/Tokyo');
    // 05:00 on the 23rd in Tokyo, dropped on the 30th: 05:00 on the 30th in Tokyo.
    expect(applyNewDate('2026-12-22T20:00:00.000Z', '2026-12-30')).toBe('2026-12-29T20:00:00.000Z');
  });

  it('places a task tile on its day in the zone passed in', () => {
    const task = {
      uid: 't',
      etag: '',
      collectionUrl: '',
      collectionId: '',
      data: {
        uid: 't',
        summary: 'x',
        status: 'NEEDS-ACTION',
        due: '2026-12-22T20:00:00.000Z',
        dtstart: null,
      },
    } as unknown as Task;
    expect(taskToFcEvent(task, '#000', 'due', 'America/New_York')?.start).toBe('2026-12-22');
    expect(taskToFcEvent(task, '#000', 'due', 'Asia/Tokyo')?.start).toBe('2026-12-23');
  });
});

describe('rruleUntilDate', () => {
  it('reads a UTC UNTIL as its day in the zone (#85)', () => {
    // The end of Jan 10 in Chicago is 05:59:59 on the 11th in UTC.
    const rule = 'FREQ=DAILY;UNTIL=20260111T055959Z';
    expect(rruleUntilDate(rule, 'America/Chicago')).toBe('2026-01-10');
    expect(rruleUntilDate(rule, 'UTC')).toBe('2026-01-11');
  });

  it('reads a DATE or floating UNTIL as its own day', () => {
    expect(rruleUntilDate('FREQ=WEEKLY;UNTIL=20260126', 'Asia/Tokyo')).toBe('2026-01-26');
    expect(rruleUntilDate('FREQ=WEEKLY;UNTIL=20260126T235959', 'Asia/Tokyo')).toBe('2026-01-26');
  });

  it('is null without an UNTIL', () => {
    expect(rruleUntilDate('FREQ=DAILY;COUNT=3', 'UTC')).toBeNull();
  });
});
