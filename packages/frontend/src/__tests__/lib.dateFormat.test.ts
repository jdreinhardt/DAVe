import { describe, it, expect } from 'vitest';
import {
  resolveDateFormat,
  fcTimeFormats,
  formatEventTime,
  formatShortDate,
  formatTime,
  formatDateTime,
  formatDate,
  weekStartForDay,
  startOfWeek,
  addMonthsToDateStr,
  monthGrid,
  weekdayLabels,
  formatDateText,
  dateTextPlaceholder,
  parseDateText,
  formatTimeText,
  parseTimeText,
  timeOptions,
} from '../lib/dateFormat';

describe('resolveDateFormat', () => {
  it('maps the week start to a first day', () => {
    expect(resolveDateFormat('sunday', 'auto', 'en-US').firstDay).toBe(0);
    expect(resolveDateFormat('monday', 'auto', 'en-US').firstDay).toBe(1);
    expect(resolveDateFormat('saturday', 'auto', 'en-US').firstDay).toBe(6);
  });

  it('takes the week start from the locale on auto', () => {
    expect(resolveDateFormat('auto', 'auto', 'en-US').firstDay).toBe(0);
    expect(resolveDateFormat('auto', 'auto', 'en-GB').firstDay).toBe(1);
    expect(resolveDateFormat('auto', 'auto', 'cs-CZ').firstDay).toBe(1);
    expect(resolveDateFormat('auto', 'auto', 'ar-EG').firstDay).toBe(6);
  });

  it('lets an explicit week start override the locale', () => {
    expect(resolveDateFormat('sunday', 'auto', 'en-GB').firstDay).toBe(0);
    expect(resolveDateFormat('monday', 'auto', 'en-US').firstDay).toBe(1);
  });

  it("defaults to the browser's language", () => {
    expect(resolveDateFormat('sunday', 'auto').locale).toBe(navigator.language);
  });

  it('takes the clock from the locale unless one is chosen', () => {
    expect(resolveDateFormat('sunday', 'auto', 'en-US').hour12).toBe(true);
    expect(resolveDateFormat('sunday', 'auto', 'en-GB').hour12).toBe(false);
    expect(resolveDateFormat('sunday', '24h', 'en-US').hour12).toBe(false);
    expect(resolveDateFormat('sunday', '12h', 'en-GB').hour12).toBe(true);
  });
});

describe('weekStartForDay', () => {
  it('seeds the explicit choice from what auto resolved to', () => {
    expect(weekStartForDay(0)).toBe('sunday');
    expect(weekStartForDay(1)).toBe('monday');
    expect(weekStartForDay(6)).toBe('saturday');
    // A locale starting on a day we don't offer falls back to Monday.
    expect(weekStartForDay(5)).toBe('monday');
  });
});

describe('formatEventTime', () => {
  it('orders day and month the way the locale does', () => {
    expect(formatEventTime('2026-12-31', true, resolveDateFormat('sunday', 'auto', 'en-US'))).toBe(
      'Thursday, December 31, 2026',
    );
    expect(
      formatEventTime('2026-12-31', true, resolveDateFormat('sunday', 'auto', 'en-GB')),
    ).toMatch(/^Thursday,? 31 December 2026$/);
  });

  it('uses the locale clock on auto', () => {
    const us = formatEventTime(
      '2026-12-31T15:30:00',
      false,
      resolveDateFormat('sunday', 'auto', 'en-US'),
    );
    expect(us).toMatch(/\b3:30\s?PM/);
    const gb = formatEventTime(
      '2026-12-31T15:30:00',
      false,
      resolveDateFormat('sunday', 'auto', 'en-GB'),
    );
    expect(gb).toMatch(/15:30/);
  });

  it('lets the time format override the locale clock in both directions', () => {
    const gb12 = formatEventTime(
      '2026-12-31T15:30:00',
      false,
      resolveDateFormat('monday', '12h', 'en-GB'),
    );
    expect(gb12).toMatch(/31 Dec 2026/);
    expect(gb12).toMatch(/\b3:30\s?pm/i);

    const us24 = formatEventTime(
      '2026-12-31T15:30:00',
      false,
      resolveDateFormat('sunday', '24h', 'en-US'),
    );
    expect(us24).toMatch(/Dec 31, 2026/);
    expect(us24).toMatch(/15:30/);
    expect(us24).not.toMatch(/pm/i);
  });

  it('renders midnight as 00:xx on the 24-hour clock', () => {
    const us24 = resolveDateFormat('sunday', '24h', 'en-US');
    expect(formatEventTime('2026-12-31T00:05:00', false, us24)).toMatch(/00:05/);
  });
});

describe('formatTime / formatDateTime', () => {
  const at = new Date(2026, 11, 31, 9, 5);

  it('follows the clock setting rather than the locale', () => {
    expect(formatTime(at, resolveDateFormat('auto', '24h', 'en-US'))).toBe('09:05');
    expect(formatTime(at, resolveDateFormat('auto', '12h', 'de-DE'))).toMatch(/^9:05\s?AM$/);
  });

  it('pads the 24-hour clock the same way in every locale', () => {
    // Engines pad `hour: 'numeric'` for en-US but not en-GB on a 24-hour clock.
    expect(formatTime(at, resolveDateFormat('auto', '24h', 'en-GB'))).toBe('09:05');
  });

  it('formats in another zone when asked', () => {
    const utcNoon = new Date(Date.UTC(2026, 5, 1, 12, 0));
    expect(formatTime(utcNoon, resolveDateFormat('auto', '24h', 'en-US'), 'Asia/Tokyo')).toBe(
      '21:00',
    );
  });

  it('puts the date before the time', () => {
    expect(formatDateTime(at, resolveDateFormat('auto', '24h', 'en-US'))).toBe(
      'Dec 31, 2026, 09:05',
    );
  });
});

describe('formatShortDate', () => {
  it('follows the locale', () => {
    expect(formatShortDate('2026-03-04', resolveDateFormat('sunday', 'auto', 'en-US'))).toBe(
      'Mar 4, 2026',
    );
    expect(formatShortDate('2026-03-04', resolveDateFormat('sunday', 'auto', 'en-GB'))).toBe(
      '4 Mar 2026',
    );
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

// ── Date picker support ───────────────────────────────────────────────────────

describe('week and month arithmetic', () => {
  it('finds the start of the week for any first day', () => {
    // 2026-12-23 is a Wednesday.
    expect(startOfWeek('2026-12-23', 0)).toBe('2026-12-20');
    expect(startOfWeek('2026-12-23', 1)).toBe('2026-12-21');
    expect(startOfWeek('2026-12-23', 6)).toBe('2026-12-19');
    expect(startOfWeek('2026-12-21', 1)).toBe('2026-12-21');
  });

  it('clamps the day when shifting months', () => {
    expect(addMonthsToDateStr('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonthsToDateStr('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonthsToDateStr('2026-12-15', 1)).toBe('2027-01-15');
    expect(addMonthsToDateStr('2027-01-15', -1)).toBe('2026-12-15');
    expect(addMonthsToDateStr('2026-12-15', 12)).toBe('2027-12-15');
  });

  it('lays out six full weeks starting on the chosen day', () => {
    const sun = monthGrid('2026-12-22', 0);
    expect(sun).toHaveLength(6);
    expect(sun.every((w) => w.length === 7)).toBe(true);
    expect(sun[0]![0]).toBe('2026-11-29'); // the Sunday before Dec 1 (a Tuesday)
    expect(sun[0]![2]).toBe('2026-12-01');

    const mon = monthGrid('2026-12-22', 1);
    expect(mon[0]![0]).toBe('2026-11-30');
    expect(mon[0]![1]).toBe('2026-12-01');
  });

  it('labels the columns in grid order', () => {
    expect(weekdayLabels('en-US', 1).map((d) => d.short)).toEqual([
      'Mon',
      'Tue',
      'Wed',
      'Thu',
      'Fri',
      'Sat',
      'Sun',
    ]);
    expect(weekdayLabels('en-US', 6)[0]).toEqual({ short: 'Sat', long: 'Saturday' });
  });

  it('does not shift a day west of UTC', () => {
    // The suite runs in America/New_York; a local-zone format of UTC midnight
    // would print the previous day.
    expect(formatDateText('2026-03-01', 'en-US')).toBe('03/01/2026');
  });
});

describe('typed dates', () => {
  it('formats and hints in the locale order', () => {
    expect(formatDateText('2026-12-22', 'en-US')).toBe('12/22/2026');
    expect(formatDateText('2026-12-22', 'de-DE')).toBe('22.12.2026');
    expect(formatDateText('', 'en-US')).toBe('');
    expect(dateTextPlaceholder('en-US')).toBe('mm/dd/yyyy');
    expect(dateTextPlaceholder('de-DE')).toBe('dd.mm.yyyy');
  });

  it('reads dates in the locale order', () => {
    expect(parseDateText('12/22/2026', 'en-US', 2026)).toBe('2026-12-22');
    expect(parseDateText('22/12/2026', 'en-GB', 2026)).toBe('2026-12-22');
    expect(parseDateText('22.12.2026', 'de-DE', 2026)).toBe('2026-12-22');
    expect(parseDateText('1-5-2026', 'en-US', 2026)).toBe('2026-01-05');
  });

  it('reads ISO dates in any locale', () => {
    expect(parseDateText('2026-12-22', 'en-US', 2026)).toBe('2026-12-22');
    expect(parseDateText('2026-12-22', 'de-DE', 2026)).toBe('2026-12-22');
  });

  it('fills in a missing or two-digit year', () => {
    expect(parseDateText('3/4', 'en-US', 2027)).toBe('2027-03-04');
    expect(parseDateText('4.3.', 'de-DE', 2027)).toBe('2027-03-04');
    expect(parseDateText('3/4/27', 'en-US', 2026)).toBe('2027-03-04');
  });

  it('rejects text that is not a real date', () => {
    expect(parseDateText('', 'en-US', 2026)).toBeNull();
    expect(parseDateText('tomorrow', 'en-US', 2026)).toBeNull();
    expect(parseDateText('2/30/2026', 'en-US', 2026)).toBeNull();
    expect(parseDateText('13/01/2026', 'en-US', 2026)).toBeNull();
    expect(parseDateText('1/2/3/4', 'en-US', 2026)).toBeNull();
  });
});

describe('typed times', () => {
  const h12 = resolveDateFormat('auto', '12h', 'en-US');
  const h24 = resolveDateFormat('auto', '24h', 'en-US');

  it('shows the time on the chosen clock', () => {
    expect(formatTimeText('15:30', h12)).toMatch(/^3:30\s?PM$/);
    expect(formatTimeText('00:15', h12)).toMatch(/^12:15\s?AM$/);
    expect(formatTimeText('15:30', h24)).toBe('15:30');
    expect(formatTimeText('00:15', h24)).toBe('00:15');
    expect(formatTimeText('', h24)).toBe('');
  });

  it('reads the usual ways of writing a time', () => {
    expect(parseTimeText('15:30', true)).toBe('15:30');
    expect(parseTimeText('3:30 pm', true)).toBe('15:30');
    expect(parseTimeText('3:30PM', false)).toBe('15:30');
    expect(parseTimeText('3pm', true)).toBe('15:00');
    expect(parseTimeText('3:30 p.m.', true)).toBe('15:30');
    expect(parseTimeText('12am', true)).toBe('00:00');
    expect(parseTimeText('12:15 pm', true)).toBe('12:15');
    expect(parseTimeText('1530', false)).toBe('15:30');
    expect(parseTimeText('930', false)).toBe('09:30');
    expect(parseTimeText('9.15', false)).toBe('09:15');
    expect(parseTimeText('15h30', false)).toBe('15:30');
    expect(parseTimeText(' 7 ', false)).toBe('07:00');
  });

  it('keeps the half of the day on the 12-hour clock when am/pm is left off', () => {
    expect(parseTimeText('4:00', true, '15:30')).toBe('16:00');
    expect(parseTimeText('12:00', true, '15:30')).toBe('12:00');
    expect(parseTimeText('4:00', true, '09:00')).toBe('04:00');
    expect(parseTimeText('12:00', true, '09:00')).toBe('00:00');
    // Nothing to go on: read as 24-hour.
    expect(parseTimeText('4:00', true)).toBe('04:00');
    expect(parseTimeText('12:30', true)).toBe('12:30');
    // An hour past 12 is unambiguous.
    expect(parseTimeText('16:00', true, '09:00')).toBe('16:00');
    // The 24-hour clock never guesses.
    expect(parseTimeText('4:00', false, '15:30')).toBe('04:00');
  });

  it('rejects text that is not a time', () => {
    expect(parseTimeText('', true)).toBeNull();
    expect(parseTimeText('25:00', false)).toBeNull();
    expect(parseTimeText('10:75', false)).toBeNull();
    expect(parseTimeText('13pm', true)).toBeNull();
    expect(parseTimeText('noon', true)).toBeNull();
  });

  it('lists the day in even steps', () => {
    const half = timeOptions(30);
    expect(half).toHaveLength(48);
    expect(half[0]).toBe('00:00');
    expect(half[1]).toBe('00:30');
    expect(half[47]).toBe('23:30');
  });
});

describe('time zone', () => {
  it('resolves the setting, falling back to the browser zone', () => {
    expect(resolveDateFormat('auto', 'auto', 'en-US').timeZone).toBe('America/New_York');
    expect(resolveDateFormat('auto', 'auto', 'en-US', 'Asia/Tokyo').timeZone).toBe('Asia/Tokyo');
    expect(resolveDateFormat('auto', 'auto', 'en-US', 'Nowhere/Special').timeZone).toBe(
      'America/New_York',
    );
  });

  const tokyo = resolveDateFormat('auto', '24h', 'en-US', 'Asia/Tokyo');
  const instant = '2026-12-22T20:00:00.000Z';

  it('shows instants in the chosen zone', () => {
    expect(formatTime(new Date(instant), tokyo)).toBe('05:00');
    expect(formatDateTime(new Date(instant), tokyo)).toBe('Dec 23, 2026, 05:00');
    expect(formatEventTime(instant, false, tokyo)).toMatch(/^Wed, Dec 23, 2026.*05:00$/);
    expect(formatDate(instant, tokyo)).toBe('Dec 23, 2026');
  });

  it('leaves floating times and plain dates as written', () => {
    expect(formatEventTime('2026-12-22T09:30:00', false, tokyo)).toMatch(/Dec 22, 2026.*09:30$/);
    expect(formatEventTime('2026-12-22', true, tokyo)).toBe('Tuesday, December 22, 2026');
    expect(formatDate('2026-12-22', tokyo)).toBe('Dec 22, 2026');
    expect(formatShortDate('2026-12-22', tokyo)).toBe('Dec 22, 2026');
  });
});
