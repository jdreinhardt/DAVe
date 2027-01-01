import { describe, it, expect } from 'vitest';
import type { Contact } from '@dave/shared';
import {
  anniversaryNote,
  birthdayNote,
  callablePhone,
  clampWidth,
  parseColumnWidths,
  columnValue,
  formatBirthday,
  groupContacts,
  groupLabel,
  highlightParts,
  moveColumn,
  railEntries,
  searchContact,
  searchTerms,
  nextYearly,
  parseYearlyDate,
  nextYearlyDate,
  sortContacts,
  sortHasRail,
} from '../lib/contactList';
import { parseContactColumns } from '../contexts/Settings';

function contact(
  id: string,
  given: string,
  family: string,
  extra: Partial<Contact['data']> = {},
): Contact {
  return {
    id,
    url: '',
    etag: '',
    addressBookId: 'ab',
    data: {
      version: '4.0',
      uid: id,
      fullName: [given, family].filter(Boolean).join(' '),
      name: { prefix: '', given, middle: '', family, suffix: '' },
      nickname: '',
      organization: '',
      title: '',
      phones: [],
      emails: [],
      addresses: [],
      urls: [],
      birthday: null,
      anniversary: null,
      note: '',
      photo: null,
      customFields: [],
      categories: [],
      ...extra,
    },
  };
}

const ids = (cs: Contact[]) => cs.map((c) => c.id);

describe('sortContacts', () => {
  it('sorts a shorter family name before a longer one it begins', () => {
    // A joined "family\0given" key let the given names decide, since collation
    // ignores the separator: "Leeann Amy" came before "Lee Zed".
    const cs = [contact('leeann', 'Amy', 'Leeann'), contact('lee', 'Zed', 'Lee')];
    expect(ids(sortContacts(cs, 'last', 'asc'))).toEqual(['lee', 'leeann']);
    expect(ids(sortContacts(cs, 'last', 'desc'))).toEqual(['leeann', 'lee']);
  });

  it('ignores case and accents', () => {
    const cs = [
      contact('f', 'Frank', 'zane'),
      contact('e', 'Émile', 'Young'),
      contact('a', 'adam', 'X'),
    ];
    expect(ids(sortContacts(cs, 'first', 'asc'))).toEqual(['a', 'e', 'f']);
  });

  it('falls back to the full name when the sorted-by part is missing', () => {
    const cs = [contact('b', '', 'Brown'), contact('a', 'Alice', '')];
    expect(ids(sortContacts(cs, 'first', 'asc'))).toEqual(['a', 'b']);
  });

  it('by organization, orders people within one by family name', () => {
    const cs = [
      contact('z', 'Zoe', 'Adams', { organization: 'Zeta' }),
      contact('b', 'Bob', 'Young', { organization: 'Acme' }),
      contact('a', 'Al', 'Baker', { organization: 'acme' }),
    ];
    expect(ids(sortContacts(cs, 'organization', 'asc'))).toEqual(['a', 'b', 'z']);
  });
});

describe('groupContacts', () => {
  it('files accented initials under their letter, and non-letters under #', () => {
    expect(groupLabel(contact('e', 'Émile', 'Zola'), 'first')).toBe('E');
    expect(groupLabel(contact('d', 'Дмитрий', ''), 'first')).toBe('Д');
    expect(groupLabel(contact('n', '3M', ''), 'first')).toBe('#');
  });

  it('keeps the catch-all groups last in either direction', () => {
    const cs = [
      contact('n', '', '', { fullName: '42 Club' }),
      contact('a', 'Ann', 'Able'),
      contact('z', 'Zed', 'Zulu'),
    ];
    for (const dir of ['asc', 'desc'] as const) {
      const groups = groupContacts(sortContacts(cs, 'last', dir), 'last');
      expect(groups.at(-1)![0]).toBe('#');
    }
    expect(groupContacts(sortContacts(cs, 'last', 'desc'), 'last').map(([l]) => l)).toEqual([
      'Z',
      'A',
      '#',
    ]);
  });

  it('by organization, groups under the name, ignoring case, with no organization last', () => {
    const cs = [
      contact('x', 'Xi', 'None'),
      contact('b', 'Bob', 'Young', { organization: 'ACME' }),
      contact('a', 'Al', 'Baker', { organization: 'Acme' }),
    ];
    const groups = groupContacts(sortContacts(cs, 'organization', 'asc'), 'organization');
    expect(groups.map(([label, members]) => [label, ids(members)])).toEqual([
      ['Acme', ['a', 'b']],
      ['No organization', ['x']],
    ]);
  });
});

describe('sorting by a column', () => {
  const ctx = {
    locale: 'en-US',
    addressBookName: (id: string) => ({ w: 'Work', p: 'Personal' })[id] ?? '',
  };
  const email = (value: string) => ({ emails: [{ value, types: [], preferred: false }] });
  const labels = (cs: Contact[], by: Parameters<typeof groupContacts>[1]) =>
    groupContacts(sortContacts(cs, by, 'asc', ctx), by, ctx).map(([l, m]) => [l, ids(m)]);

  it('by email, groups under the domain, people at one in address order', () => {
    const cs = [
      contact('z', 'Zed', 'Z', email('zed@acme.com')),
      contact('b', 'Bo', 'B', email('bo@beta.org')),
      contact('a', 'Al', 'A', email('al@ACME.com')),
      contact('n', 'No', 'Mail'),
    ];
    expect(labels(cs, 'email')).toEqual([
      ['acme.com', ['a', 'z']],
      ['beta.org', ['b']],
      ['No email', ['n']],
    ]);
  });

  it('by birthday, runs Jan to Dec by month and day, whatever the year', () => {
    const cs = [
      contact('dec', 'D', 'D', { birthday: '1990-12-01' }),
      contact('mar', 'M', 'M', { birthday: '--03-10' }),
      contact('jan', 'J', 'J', { birthday: '2001-01-20' }),
      contact('jan0', 'K', 'K', { birthday: '1950-01-05' }),
      contact('none', 'N', 'N'),
      // Not a date the list can place: not filed as missing.
      contact('text', 'T', 'T', { birthday: '1985-04' }),
    ];
    expect(labels(cs, 'birthday')).toEqual([
      ['January', ['jan0', 'jan']],
      ['March', ['mar']],
      ['December', ['dec']],
      ['Other dates', ['text']],
      ['No birthday', ['none']],
    ]);
    expect(ids(sortContacts(cs, 'birthday', 'desc', ctx))).toEqual([
      'text',
      'dec',
      'mar',
      'jan',
      'jan0',
      'none',
    ]);
  });

  it('by phone, orders by the digits with no headings but "No phone"', () => {
    const phone = (value: string) => ({ phones: [{ value, types: [], preferred: false }] });
    const cs = [
      contact('b', 'B', 'B', phone('+1 (555) 020-0000')),
      contact('a', 'A', 'A', phone('+1 555 010 0000')),
      contact('n', 'N', 'N'),
    ];
    expect(labels(cs, 'phone')).toEqual([
      ['', ['a', 'b']],
      ['No phone', ['n']],
    ]);
  });

  it('by title or nickname, files under the initial', () => {
    const cs = [
      contact('e', 'E', 'E', { title: 'Engineer' }),
      contact('a', 'A', 'A', { title: 'Architect' }),
      contact('x', 'X', 'X'),
    ];
    expect(labels(cs, 'title')).toEqual([
      ['A', ['a']],
      ['E', ['e']],
      ['No title', ['x']],
    ]);
  });

  it('by city and address book, groups under the whole name', () => {
    const at = (city: string) => ({
      addresses: [
        {
          street: '',
          city,
          region: '',
          postalCode: '',
          country: '',
          poBox: '',
          extended: '',
          types: [],
          preferred: false,
        },
      ],
    });
    const cs = [contact('o', 'O', 'O', at('Oslo')), contact('b', 'B', 'B', at('Bergen'))];
    expect(labels(cs, 'city')).toEqual([
      ['Bergen', ['b']],
      ['Oslo', ['o']],
    ]);
    const books = [
      { ...contact('w', 'W', 'W'), addressBookId: 'w' },
      { ...contact('p', 'P', 'P'), addressBookId: 'p' },
    ];
    expect(labels(books, 'addressBook')).toEqual([
      ['Personal', ['p']],
      ['Work', ['w']],
    ]);
  });

  it('keeps contacts without the value last, and ties in name order, either way', () => {
    const cs = [
      contact('none', 'Aaron', 'Aardvark'),
      contact('zb', 'Zed', 'Brown', { title: 'Chef' }),
      contact('za', 'Amy', 'Adams', { title: 'Chef' }),
      contact('dev', 'Dee', 'Dev', { title: 'Developer' }),
    ];
    expect(ids(sortContacts(cs, 'title', 'asc', ctx))).toEqual(['za', 'zb', 'dev', 'none']);
    expect(ids(sortContacts(cs, 'title', 'desc', ctx))).toEqual(['dev', 'za', 'zb', 'none']);
  });

  it('shows the rail only for headings that are letters or names', () => {
    expect(sortHasRail('last')).toBe(true);
    expect(sortHasRail('email')).toBe(true);
    expect(sortHasRail('birthday')).toBe(false);
    expect(sortHasRail('phone')).toBe(false);
  });
});

describe('columns', () => {
  it('reads the stored list, dropping unknown and repeated fields', () => {
    expect(parseContactColumns('birthday,email,shoeSize,email')).toEqual(['birthday', 'email']);
    expect(parseContactColumns('')).toEqual([]);
    expect(parseContactColumns(null)).toEqual(['email', 'phone', 'organization']);
  });

  it('formats a birthday with or without its year, without a day shift', () => {
    expect(formatBirthday('1990-03-04', 'en-US')).toBe('Mar 4, 1990');
    expect(formatBirthday('--02-29', 'en-US')).toBe('Feb 29');
    expect(formatBirthday('--0229', 'en-US')).toBe('Feb 29');
  });

  it('shows the preferred address city and the address book name', () => {
    const c = contact('a', 'Ann', 'Able', {
      addresses: [
        {
          types: [],
          street: '',
          city: 'Oslo',
          region: '',
          postalCode: '',
          country: '',
          preferred: false,
        },
        {
          types: [],
          street: '',
          city: 'Bergen',
          region: '',
          postalCode: '',
          country: '',
          preferred: true,
        },
      ],
    });
    const ctx = { locale: 'en-US', addressBookName: () => 'Friends' };
    expect(columnValue(c, 'city', ctx)).toBe('Bergen');
    expect(columnValue(c, 'addressBook', ctx)).toBe('Friends');
  });

  it('moves a column before another, or to the end', () => {
    const cols = ['email', 'phone', 'organization', 'birthday'] as const;
    expect(moveColumn([...cols], 'birthday', 'email')).toEqual([
      'birthday',
      'email',
      'phone',
      'organization',
    ]);
    expect(moveColumn([...cols], 'email', 'organization')).toEqual([
      'phone',
      'email',
      'organization',
      'birthday',
    ]);
    expect(moveColumn([...cols], 'email', null)).toEqual([
      'phone',
      'organization',
      'birthday',
      'email',
    ]);
    expect(moveColumn([...cols], 'phone', 'phone')).toEqual([...cols]);
  });
});

describe('railEntries', () => {
  const people = [
    contact('a', 'Ann', 'Able'),
    contact('d', 'Dan', 'Dune'),
    contact('e', 'Eve', 'Élan'),
    contact('y', 'Yuri', 'Дмитриев'),
    contact('n', '', '', { fullName: '42 Club' }),
  ];

  it('lists every Latin letter, other letters in use, then #, and where each jumps', () => {
    const groups = groupContacts(sortContacts(people, 'last', 'asc'), 'last');
    const rail = railEntries(groups, 'asc');
    expect(rail.map((e) => e.letter)).toEqual([...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'Д', '#']);
    const at = (l: string) => rail.find((e) => e.letter === l)!;
    expect(at('A')).toEqual({ letter: 'A', present: true, target: 'A' });
    // An empty letter jumps to the next one in use.
    expect(at('B')).toEqual({ letter: 'B', present: false, target: 'D' });
    expect(at('E').present).toBe(true);
    expect(at('F').target).toBe('Д');
    expect(at('#')).toEqual({ letter: '#', present: true, target: '#' });
  });

  it('runs Z–A when the list does, # still last', () => {
    const groups = groupContacts(sortContacts(people, 'last', 'desc'), 'last');
    const rail = railEntries(groups, 'desc');
    expect(rail.map((e) => e.letter).slice(0, 3)).toEqual(['Д', 'Z', 'Y']);
    expect(rail.at(-1)!.letter).toBe('#');
    expect(rail.find((e) => e.letter === 'C')!.target).toBe('A');
  });

  it('files organizations under their initial, and no organization under #', () => {
    const cs = [
      contact('b', 'Bo', 'X', { organization: 'Acme' }),
      contact('c', 'Cy', 'Y', { organization: 'Apex' }),
      contact('z', 'Zed', 'Z'),
    ];
    const groups = groupContacts(sortContacts(cs, 'organization', 'asc'), 'organization');
    const rail = railEntries(groups, 'asc');
    expect(rail.find((e) => e.letter === 'A')).toEqual({
      letter: 'A',
      present: true,
      target: 'Acme',
    });
    expect(rail.find((e) => e.letter === 'B')!.target).toBe('No organization');
    expect(rail.at(-1)).toEqual({ letter: '#', present: true, target: 'No organization' });
  });
});

describe('search', () => {
  const ada = contact('ada', 'Ada', 'Lovelace', {
    nickname: 'Enchantress',
    organization: 'Analytical Engines',
    title: 'Analyst',
    phones: [{ value: '+1 (555) 010-0199', types: [], preferred: false }],
    emails: [{ value: 'ada@engines.test', types: [], preferred: false }],
    addresses: [
      {
        types: [],
        street: '12 St James Sq',
        city: 'London',
        region: '',
        postalCode: 'SW1',
        country: 'UK',
        preferred: false,
      },
    ],
    categories: ['Mathematics'],
    note: 'Wrote the first published algorithm, intended for the Analytical Engine, in 1843.',
  });
  const emile = contact('emile', 'Émile', 'Zola');
  const find = (q: string, c = ada) => searchContact(c, searchTerms(q));

  it('looks in nickname, title, address, tags and note too', () => {
    for (const q of ['enchant', 'analyst', 'london', 'sw1', 'mathem', 'algorithm']) {
      expect(find(q), q).not.toBeNull();
    }
  });

  it('needs every word to match, each anywhere', () => {
    expect(find('ada london')).not.toBeNull();
    expect(find('ada paris')).toBeNull();
  });

  it('ignores case and accents', () => {
    expect(find('emile', emile)).not.toBeNull();
    expect(find('ÉMILE', emile)).not.toBeNull();
  });

  it('matches a phone number by its digits, however it is written', () => {
    expect(find('5550100199')).not.toBeNull();
    expect(find('555-010')).not.toBeNull();
    expect(find('999')).toBeNull();
  });

  it('names the first matching field the row does not show, with a short excerpt', () => {
    expect(searchContact(ada, searchTerms('london'), new Set(['name']))).toMatchObject({
      field: 'address',
      label: 'Address',
      text: '12 St James Sq, London, SW1, UK',
    });
    const note = searchContact(ada, searchTerms('1843'), new Set(['name']))!;
    expect(note.field).toBe('note');
    expect(note.text!.startsWith('…')).toBe(true);
    expect(note.text).toContain('1843');
    // A match in the name needs no extra line.
    expect(searchContact(ada, searchTerms('ada'), new Set(['name', 'email']))).toEqual({});
  });

  it('marks matches as written, accents and all', () => {
    expect(highlightParts('Émile Zola', searchTerms('emi zo'))).toEqual([
      { text: 'Émi', match: true },
      { text: 'le ', match: false },
      { text: 'Zo', match: true },
      { text: 'la', match: false },
    ]);
    expect(highlightParts('plain', [])).toEqual([{ text: 'plain', match: false }]);
  });
});

// vitest runs these in America/New_York, west of UTC, where a date read as UTC
// midnight shows the day before.
describe('birthdays and anniversaries', () => {
  it('reads every stored form, and rejects dates that would roll over', () => {
    expect(parseYearlyDate('1985-04-15')).toEqual({ year: 1985, month: 4, day: 15 });
    expect(parseYearlyDate('19850415')).toEqual({ year: 1985, month: 4, day: 15 });
    expect(parseYearlyDate('  1985-04-15  ')).toEqual({ year: 1985, month: 4, day: 15 });
    for (const v of ['--0415', '--04-15']) {
      expect(parseYearlyDate(v), v).toEqual({ year: null, month: 4, day: 15 });
    }
    expect(parseYearlyDate('--0229')).toEqual({ year: null, month: 2, day: 29 });
    expect(parseYearlyDate('2024-02-29')).toEqual({ year: 2024, month: 2, day: 29 });
    for (const v of [
      '2023-02-29',
      '2024-13-01',
      '2024-00-10',
      '2024-04-00',
      '2024-04-31',
      '--1345',
      '',
      'circa 1900',
    ]) {
      expect(parseYearlyDate(v), v).toBeNull();
    }
  });

  it('takes the date of a value with a time as written, not moved through a zone', () => {
    expect(parseYearlyDate('1985-04-15T00:00:00Z')).toEqual({ year: 1985, month: 4, day: 15 });
    expect(parseYearlyDate('19531015T231000Z')).toEqual({ year: 1953, month: 10, day: 15 });
    expect(formatBirthday('1985-04-15T00:00:00Z', 'en-US', 'long')).toBe('April 15, 1985');
  });

  it('formats long, and without a year when there is none', () => {
    expect(formatBirthday('1985-04-15', 'en-US', 'long')).toBe('April 15, 1985');
    expect(formatBirthday('--04-15', 'en-US', 'long')).toBe('April 15');
    expect(formatBirthday('circa 1900', 'en-US', 'long')).toBe('circa 1900');
  });

  it('counts the days to the next one, across the new year', () => {
    expect(nextYearly('1990-03-10', '2026-12-31')).toEqual({ daysUntil: 69, years: 37 });
    expect(nextYearly('1990-12-31', '2026-12-31')).toEqual({ daysUntil: 0, years: 36 });
    expect(nextYearly('1990-12-30', '2026-12-31')).toEqual({ daysUntil: 364, years: 37 });
    expect(nextYearly('--01-01', '2026-12-31')).toEqual({ daysUntil: 1, years: null });
  });

  it('keeps a 29 February on the 28th in other years', () => {
    expect(nextYearly('2000-02-29', '2027-01-01')).toEqual({ daysUntil: 58, years: 27 });
    expect(nextYearly('2000-02-29', '2027-02-28')).toEqual({ daysUntil: 0, years: 27 });
    expect(nextYearly('2000-02-29', '2028-02-28')).toEqual({ daysUntil: 1, years: 28 });
  });

  it('gives the next day for the calendar, today on the day, 29 February on the 28th', () => {
    // Passed this year: next year's.
    expect(nextYearlyDate('1990-03-10', '2026-12-31')).toBe('2027-03-10');
    expect(nextYearlyDate('--12-09', '2026-12-31')).toBe('2027-12-09');
    // Still to come this year, or today: this year's.
    expect(nextYearlyDate('1990-03-10', '2026-03-09')).toBe('2026-03-10');
    expect(nextYearlyDate('1990-03-10', '2026-03-10')).toBe('2026-03-10');
    expect(nextYearlyDate('2000-02-29', '2027-01-01')).toBe('2027-02-28');
    expect(nextYearlyDate('2000-02-29', '2027-03-01')).toBe('2028-02-29');
    expect(nextYearlyDate('2000-02-29', '2028-03-01')).toBe('2029-02-28');
    // The same day the note counts to.
    const today = '2026-12-31';
    for (const v of ['1990-03-10', '--12-31', '2000-02-29', '1980-01-01']) {
      const days = nextYearly(v, today)!.daysUntil;
      expect(nextYearlyDate(v, today)).toBe(
        new Date(Date.UTC(2026, 11, 31 + days)).toISOString().slice(0, 10),
      );
    }
    // A date still to come has no next one: this year's day.
    expect(nextYearlyDate('2027-05-01', '2026-12-31')).toBe('2026-05-01');
    expect(nextYearlyDate('circa 1900', '2026-12-31')).toBeNull();
  });

  it('has nothing to count for a date still to come, or one that is not a date', () => {
    expect(nextYearly('2027-05-01', '2026-12-31')).toBeNull();
    expect(nextYearly('circa 1900', '2026-12-31')).toBeNull();
  });

  it('describes a birthday', () => {
    expect(birthdayNote('1990-03-10', '2026-12-31')).toBe('Age 36 · turns 37 in 2 months');
    expect(birthdayNote('1990-01-09', '2026-12-31')).toBe('Age 36 · turns 37 in 9 days');
    expect(birthdayNote('1990-01-01', '2026-12-31')).toBe('Age 36 · turns 37 tomorrow');
    expect(birthdayNote('1990-12-31', '2026-12-31')).toBe('Turns 36 today');
    expect(birthdayNote('2026-06-01', '2026-12-31')).toBe('Turns 1 in 5 months');
    expect(birthdayNote('--01-09', '2026-12-31')).toBe('In 9 days');
    expect(birthdayNote('--12-31', '2026-12-31')).toBe('Today');
    expect(birthdayNote('1990-01-31', '2026-12-31')).toBe('Age 36 · turns 37 in 31 days');
    expect(birthdayNote('1990-02-01', '2026-12-31')).toBe('Age 36 · turns 37 in 1 month');
  });

  it('describes an anniversary with ordinals', () => {
    expect(anniversaryNote('2014-03-10', '2026-12-31')).toBe('12 years · 13th in 2 months');
    expect(anniversaryNote('2014-12-31', '2026-12-31')).toBe('12th today');
    expect(anniversaryNote('2025-06-01', '2026-12-31')).toBe('1 year · 2nd in 5 months');
    expect(anniversaryNote('2026-06-01', '2026-12-31')).toBe('1st in 5 months');
    expect(anniversaryNote('2005-01-01', '2026-12-31')).toBe('21 years · 22nd tomorrow');
    expect(anniversaryNote('2003-01-01', '2026-12-31')).toBe('23 years · 24th tomorrow');
    expect(anniversaryNote('2015-01-01', '2026-12-31')).toBe('11 years · 12th tomorrow');
  });
});

describe('callablePhone', () => {
  const phone = (value: string, types: string[], preferred = false) => ({
    value,
    types,
    preferred,
  });

  it('dials the preferred number, else the first, and never a fax', () => {
    const c = (phones: ReturnType<typeof phone>[]) => contact('1', 'A', 'B', { phones });
    expect(callablePhone(c([phone('1', ['HOME']), phone('2', ['CELL'], true)]))).toBe('2');
    expect(callablePhone(c([phone('1', ['HOME']), phone('2', ['CELL'])]))).toBe('1');
    expect(callablePhone(c([phone('1', ['FAX'], true), phone('2', ['WORK'])]))).toBe('2');
    expect(callablePhone(c([phone('1', ['FAX', 'WORK'])]))).toBe('');
    expect(callablePhone(c([]))).toBe('');
  });
});

describe('column widths', () => {
  it('keeps known columns with numbers, clamped to their limits', () => {
    expect(
      parseColumnWidths(
        JSON.stringify({ name: 80, email: 300.4, phone: 9999, shoeSize: 100, title: 'wide' }),
      ),
    ).toEqual({ name: 120, email: 300, phone: 640 });
  });

  it('starts over from anything that is not an object of widths', () => {
    for (const raw of [null, '', 'not json', '[1,2]', 'null', '42']) {
      expect(parseColumnWidths(raw), String(raw)).toEqual({});
    }
  });

  it('clamps a dragged width', () => {
    expect(clampWidth('email', 10)).toBe(64);
    expect(clampWidth('name', 10)).toBe(120);
    expect(clampWidth('name', 250.6)).toBe(251);
  });
});
