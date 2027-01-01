import { describe, it, expect } from 'vitest';
import type { Contact } from '@dave/shared';
import {
  columnValue,
  formatBirthday,
  groupContacts,
  groupLabel,
  highlightParts,
  moveColumn,
  railEntries,
  searchContact,
  searchTerms,
  sortContacts,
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
