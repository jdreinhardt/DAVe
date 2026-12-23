import { describe, it, expect } from 'vitest';
import { AGENDA_VIEW, agendaDaySide, restoredCalendarDate } from '../lib/calendarViews';

// 10:00 on Dec 22 in New York.
const now = new Date('2026-12-22T15:00:00Z');
const zone = 'America/New_York';

describe('restoredCalendarDate', () => {
  it('reopens the grid views where the user left them, past or not', () => {
    expect(restoredCalendarDate('dayGridMonth', '2026-11-03T05:00:00.000Z', zone, now)).toBe(
      '2026-11-03T05:00:00.000Z',
    );
    expect(restoredCalendarDate('timeGridWeek', '2027-01-10T05:00:00.000Z', zone, now)).toBe(
      '2027-01-10T05:00:00.000Z',
    );
  });

  it('starts the agenda on today once its remembered start has passed', () => {
    expect(
      restoredCalendarDate(AGENDA_VIEW, '2026-12-20T05:00:00.000Z', zone, now),
    ).toBeUndefined();
  });

  it('keeps an agenda start of today or later', () => {
    // Midnight today in New York, and a page the user had moved ahead to.
    expect(restoredCalendarDate(AGENDA_VIEW, '2026-12-22T05:00:00.000Z', zone, now)).toBe(
      '2026-12-22T05:00:00.000Z',
    );
    expect(restoredCalendarDate(AGENDA_VIEW, '2027-01-05T05:00:00.000Z', zone, now)).toBe(
      '2027-01-05T05:00:00.000Z',
    );
  });

  it('judges "passed" by the display zone', () => {
    // At 04:00 UTC on the 22nd it is still the 21st in New York, but the 22nd in
    // Tokyo. 14:00 UTC on the 21st is that morning in New York, and the evening
    // before in Tokyo.
    const early = new Date('2026-12-22T04:00:00Z');
    const saved = '2026-12-21T14:00:00.000Z';
    expect(restoredCalendarDate(AGENDA_VIEW, saved, zone, early)).toBe(saved);
    expect(restoredCalendarDate(AGENDA_VIEW, saved, 'Asia/Tokyo', early)).toBeUndefined();
  });

  it('ignores a missing or unreadable date', () => {
    expect(restoredCalendarDate('dayGridMonth', '', zone, now)).toBeUndefined();
    expect(restoredCalendarDate('dayGridMonth', 'not a date', zone, now)).toBeUndefined();
  });
});

describe('agendaDaySide', () => {
  // FullCalendar counts months from 0.
  it('names today and tomorrow, and nothing else', () => {
    expect(agendaDaySide({ year: 2026, month: 11, day: 31 }, '2026-12-31')).toBe('Today');
    expect(agendaDaySide({ year: 2027, month: 0, day: 1 }, '2026-12-31')).toBe('Tomorrow');
    expect(agendaDaySide({ year: 2027, month: 0, day: 2 }, '2026-12-31')).toBe('');
    expect(agendaDaySide({ year: 2026, month: 11, day: 30 }, '2026-12-31')).toBe('');
  });
});
