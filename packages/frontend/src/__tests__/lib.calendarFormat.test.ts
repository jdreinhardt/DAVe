import { describe, it, expect } from 'vitest';
import {
  calendarFormat,
  fcTimeFormats,
  formatEventTime,
  formatShortDate,
} from '../lib/calendarFormat';

describe('calendarFormat', () => {
  it('maps the week start to FullCalendar firstDay', () => {
    expect(calendarFormat('sunday', 'auto', 'en-US').firstDay).toBe(0);
    expect(calendarFormat('monday', 'auto', 'en-US').firstDay).toBe(1);
    expect(calendarFormat('saturday', 'auto', 'en-US').firstDay).toBe(6);
  });

  it('takes the week start from the locale on auto', () => {
    expect(calendarFormat('auto', 'auto', 'en-US').firstDay).toBe(0);
    expect(calendarFormat('auto', 'auto', 'en-GB').firstDay).toBe(1);
    expect(calendarFormat('auto', 'auto', 'cs-CZ').firstDay).toBe(1);
    expect(calendarFormat('auto', 'auto', 'ar-EG').firstDay).toBe(6);
  });

  it('lets an explicit week start override the locale', () => {
    expect(calendarFormat('sunday', 'auto', 'en-GB').firstDay).toBe(0);
    expect(calendarFormat('monday', 'auto', 'en-US').firstDay).toBe(1);
  });

  it("defaults to the browser's language", () => {
    expect(calendarFormat('sunday', 'auto').locale).toBe(navigator.language);
  });

  it('takes the clock from the locale unless one is chosen', () => {
    expect(calendarFormat('sunday', 'auto', 'en-US').hour12).toBe(true);
    expect(calendarFormat('sunday', 'auto', 'en-GB').hour12).toBe(false);
    expect(calendarFormat('sunday', '24h', 'en-US').hour12).toBe(false);
    expect(calendarFormat('sunday', '12h', 'en-GB').hour12).toBe(true);
  });
});

describe('formatEventTime', () => {
  it('orders day and month the way the locale does', () => {
    expect(formatEventTime('2026-12-31', true, calendarFormat('sunday', 'auto', 'en-US'))).toBe(
      'Thursday, December 31, 2026',
    );
    expect(formatEventTime('2026-12-31', true, calendarFormat('sunday', 'auto', 'en-GB'))).toMatch(
      /^Thursday,? 31 December 2026$/,
    );
  });

  it('uses the locale clock on auto', () => {
    const us = formatEventTime('2026-12-31T15:30:00', false, calendarFormat('sunday', 'auto', 'en-US'));
    expect(us).toMatch(/03:30\s?PM/);
    const gb = formatEventTime('2026-12-31T15:30:00', false, calendarFormat('sunday', 'auto', 'en-GB'));
    expect(gb).toMatch(/15:30/);
  });

  it('lets the time format override the locale clock in both directions', () => {
    const gb12 = formatEventTime('2026-12-31T15:30:00', false, calendarFormat('monday', '12h', 'en-GB'));
    expect(gb12).toMatch(/31 Dec 2026/);
    expect(gb12).toMatch(/03:30\s?pm/i);

    const us24 = formatEventTime('2026-12-31T15:30:00', false, calendarFormat('sunday', '24h', 'en-US'));
    expect(us24).toMatch(/Dec 31, 2026/);
    expect(us24).toMatch(/15:30/);
    expect(us24).not.toMatch(/pm/i);
  });

  it('renders midnight as 00:xx on the 24-hour clock', () => {
    const us24 = calendarFormat('sunday', '24h', 'en-US');
    expect(formatEventTime('2026-12-31T00:05:00', false, us24)).toMatch(/00:05/);
  });
});

describe('formatShortDate', () => {
  it('follows the locale', () => {
    expect(formatShortDate('2026-03-04', calendarFormat('sunday', 'auto', 'en-US'))).toBe('Mar 4, 2026');
    expect(formatShortDate('2026-03-04', calendarFormat('sunday', 'auto', 'en-GB'))).toBe('4 Mar 2026');
  });
});

describe('fcTimeFormats', () => {
  it('pins hour12 so the locale cannot override the setting', () => {
    for (const hour12 of [true, false]) {
      const { eventTimeFormat, slotLabelFormat } = fcTimeFormats(hour12);
      expect(eventTimeFormat).toMatchObject({ hour12 });
      expect(slotLabelFormat).toMatchObject({ hour12 });
    }
  });
});
