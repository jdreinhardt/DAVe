import { describe, it, expect } from 'vitest';
import type { Contact } from '@dave/shared';
import {
  columnValue,
  formatBirthday,
  groupContacts,
  groupLabel,
  moveColumn,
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
      ...extra,
    } as Contact['data'],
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
