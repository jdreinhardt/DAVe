import { describe, it, expect } from 'vitest';
import type { ContactJson } from '@dave/shared';
import { parseVCard, serializeVCard } from '../lib/vcard.js';

// A contact save edits the stored vCard in place: what ContactJson doesn't model
// (other properties, groups, parameters) is written back as stored, and only what
// changed is rewritten.

const lines = (vcf: string) =>
  vcf
    .replace(/\r\n[ \t]/g, '')
    .split('\r\n')
    .filter(Boolean);

const APPLE = [
  'BEGIN:VCARD',
  'VERSION:3.0',
  'PRODID:-//Apple Inc.//iOS 17.0//EN',
  'UID:apple-1',
  'N:Lee;Sam;;;',
  'FN:Sam Lee',
  'ORG:Acme Inc;Engineering;Platform',
  'TITLE:CEO',
  'item1.TEL;type=pref:+1 555 0100',
  'item1.X-ABLabel:_$!<Mobile>!$_',
  'TEL;type=WORK;type=VOICE:+1 555 0199',
  'item2.EMAIL;type=INTERNET:sam@acme.test',
  'item2.X-ABLabel:Billing',
  'item3.ADR;type=HOME;LABEL="10 Elm St\\nPortland":PO 7;Apt 2;10 Elm St;Portland;OR;97201;USA',
  'item4.URL:https://sam.example',
  'item4.X-ABLabel:_$!<HomePage>!$_',
  'CATEGORIES:Friends,Climbing',
  'IMPP;X-SERVICE-TYPE=Signal:signal:+15550100',
  'X-SOCIALPROFILE;type=mastodon:https://social.example/@sam',
  'NOTE:Line one\\nLine two',
  'END:VCARD',
].join('\r\n');

describe('editing a stored vCard in place', () => {
  it('writes an unchanged contact back as stored', () => {
    const out = serializeVCard(parseVCard(APPLE), APPLE);
    expect(lines(out)).toEqual(lines(APPLE + '\r\n'));
  });

  it('keeps properties ContactJson does not model through an edit', () => {
    const data = parseVCard(APPLE);
    const out = serializeVCard({ ...data, title: 'CTO', note: 'Changed' }, APPLE);
    const l = lines(out);
    expect(l).toContain('CATEGORIES:Friends,Climbing');
    expect(l).toContain('IMPP;X-SERVICE-TYPE=Signal:signal:+15550100');
    expect(l).toContain('PRODID:-//Apple Inc.//iOS 17.0//EN');
    expect(l).toContain('TITLE:CTO');
    expect(l).toContain('NOTE:Changed');
    expect(l).not.toContain('TITLE:CEO');
  });

  it('keeps the organization units when the name changes', () => {
    const data = parseVCard(APPLE);
    const out = serializeVCard({ ...data, organization: 'Acme, Ltd' }, APPLE);
    expect(lines(out)).toContain('ORG:Acme\\, Ltd;Engineering;Platform');
  });

  it("keeps an edited phone's group and label", () => {
    const data = parseVCard(APPLE);
    const phones = data.phones.map((p, i) => (i === 0 ? { ...p, value: '+1 555 0111' } : p));
    const l = lines(serializeVCard({ ...data, phones }, APPLE));
    expect(l).toContain('item1.TEL;TYPE=PREF:+1 555 0111');
    expect(l).toContain('item1.X-ABLabel:_$!<Mobile>!$_');
    expect(l).toContain('TEL;type=WORK;type=VOICE:+1 555 0199');
  });

  it('finds an edited item by key, not by position', () => {
    const data = parseVCard(APPLE);
    // The form dropped the first phone and edited the second.
    const phones = [{ ...data.phones[1]!, value: '+1 555 0177' }];
    const l = lines(serializeVCard({ ...data, phones }, APPLE));
    expect(l).toContain('TEL;TYPE=WORK,VOICE:+1 555 0177');
    expect(l.some((x) => x.startsWith('item1.'))).toBe(false);
  });

  it("removes a deleted item's label with it", () => {
    const data = parseVCard(APPLE);
    const l = lines(serializeVCard({ ...data, emails: [] }, APPLE));
    expect(l.some((x) => x.startsWith('item2.'))).toBe(false);
    expect(l).toContain('item1.X-ABLabel:_$!<Mobile>!$_');
  });

  it("keeps an edited address's unmodeled parts and drops its stale LABEL", () => {
    const data = parseVCard(APPLE);
    const addresses = [{ ...data.addresses[0]!, street: '12 Oak Ave' }];
    const l = lines(serializeVCard({ ...data, addresses }, APPLE));
    expect(l).toContain('item3.ADR;TYPE=HOME:PO 7;Apt 2;12 Oak Ave;Portland;OR;97201;USA');
  });

  it("keeps an edited URL's group", () => {
    const data = parseVCard(APPLE);
    const l = lines(serializeVCard({ ...data, urls: ['https://new.example'] }, APPLE));
    expect(l).toContain('item4.URL:https://new.example');
    expect(l).toContain('item4.X-ABLabel:_$!<HomePage>!$_');
  });

  it('adds a new item after the last of its kind', () => {
    const data = parseVCard(APPLE);
    const phones = [...data.phones, { value: '+1 555 0123', types: ['HOME'], preferred: false }];
    const l = lines(serializeVCard({ ...data, phones }, APPLE));
    const work = l.indexOf('TEL;type=WORK;type=VOICE:+1 555 0199');
    expect(l[work + 1]).toBe('TEL;TYPE=HOME:+1 555 0123');
  });

  it('still matches unchanged items sent without keys', () => {
    const data = parseVCard(APPLE);
    const phones = data.phones.map(({ key: _key, ...p }) => p);
    const out = serializeVCard({ ...data, phones }, APPLE);
    expect(lines(out)).toEqual(lines(APPLE + '\r\n'));
  });

  it('keeps vCard 4.0 PREF and tel: URIs the way the line had them', () => {
    const v4 = [
      'BEGIN:VCARD',
      'VERSION:4.0',
      'UID:v4-1',
      'FN:Ada',
      'TEL;VALUE=uri;TYPE=cell;PREF=1:tel:+15550100',
      'END:VCARD',
    ].join('\r\n');
    const data = parseVCard(v4);
    const phones = [{ ...data.phones[0]!, value: '+15550111' }];
    expect(lines(serializeVCard({ ...data, phones }, v4))).toContain(
      'TEL;VALUE=uri;TYPE=CELL;PREF=1:tel:+15550111',
    );
  });

  it('rewrites a changed text value without its old transfer encoding', () => {
    const qp = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'UID:qp-1',
      'FN:Ada',
      'NOTE;ENCODING=QUOTED-PRINTABLE;CHARSET=UTF-8:caf=C3=A9',
      'END:VCARD',
    ].join('\r\n');
    const data = parseVCard(qp);
    expect(lines(serializeVCard({ ...data, note: 'tea' }, qp))).toContain('NOTE:tea');
  });

  it('removes a cleared field and adds a new one', () => {
    const data = parseVCard(APPLE);
    const l = lines(serializeVCard({ ...data, title: '', birthday: '1980-04-01' }, APPLE));
    expect(l.some((x) => x.startsWith('TITLE'))).toBe(false);
    expect(l).toContain('BDAY:19800401');
  });

  it('adds a UID a stored card lacks', () => {
    const noUid = ['BEGIN:VCARD', 'VERSION:3.0', 'FN:Ada', 'N:;Ada;;;', 'END:VCARD'].join('\r\n');
    const data = parseVCard(noUid);
    const l = lines(serializeVCard({ ...data, uid: 'new-uid' }, noUid));
    expect(l).toContain('UID:new-uid');
    expect(l).toContain('FN:Ada');
  });

  it('builds a new vCard from ContactJson when there is no stored one', () => {
    const data = parseVCard(APPLE);
    const out = serializeVCard(data);
    expect(lines(out)).toContain('FN:Sam Lee');
    // Only what ContactJson models: the tags and the IMPP (an other field), but
    // not an unmodeled PRODID.
    expect(lines(out)).toContain('CATEGORIES:Friends,Climbing');
    expect(lines(out)).toContain('IMPP;X-SERVICE-TYPE=Signal:signal:+15550100');
    expect(lines(out).some((x) => x.startsWith('PRODID'))).toBe(false);
  });
});

describe('other fields (standard properties without a field of their own)', () => {
  const STORED = [
    'BEGIN:VCARD',
    'VERSION:4.0',
    'UID:other-1',
    'FN:Robin Park',
    'GENDER:F;she/her',
    'LANG;PREF=1:en-GB',
    'TZ:Europe/London',
    'item1.RELATED;TYPE=spouse;VALUE=text:Alex Park',
    'item1.X-ABLabel:_$!<Spouse>!$_',
    'IMPP;TYPE=work:xmpp:robin@example.org',
    'ROLE:Project lead',
    'EXPERTISE;LEVEL=expert:Bridges',
    'GEO:geo:51.5,-0.1',
    'X-SOCIALPROFILE;TYPE=mastodon:https://social.example/@robin',
    'END:VCARD',
  ].join('\r\n');

  it('reads them as custom fields, raw, with their parameters', () => {
    const fields = parseVCard(STORED).customFields.map(({ property, value, parameters }) => ({
      property,
      value,
      parameters,
    }));
    expect(fields).toEqual([
      { property: 'GENDER', value: 'F;she/her', parameters: {} },
      { property: 'LANG', value: 'en-GB', parameters: { PREF: '1' } },
      { property: 'TZ', value: 'Europe/London', parameters: {} },
      { property: 'RELATED', value: 'Alex Park', parameters: { TYPE: 'spouse', VALUE: 'text' } },
      { property: 'X-ABLABEL', value: '_$!<Spouse>!$_', parameters: {} },
      { property: 'IMPP', value: 'xmpp:robin@example.org', parameters: { TYPE: 'work' } },
      { property: 'ROLE', value: 'Project lead', parameters: {} },
      { property: 'EXPERTISE', value: 'Bridges', parameters: { LEVEL: 'expert' } },
      {
        property: 'X-SOCIALPROFILE',
        value: 'https://social.example/@robin',
        parameters: { TYPE: 'mastodon' },
      },
    ]);
  });

  it('edits one on its own line and leaves the rest as stored', () => {
    const data = parseVCard(STORED);
    const customFields = data.customFields.map((f) =>
      f.property === 'GENDER' ? { ...f, value: 'O;they/them' } : f,
    );
    const out = lines(serializeVCard({ ...data, customFields }, STORED));
    expect(out).toContain('GENDER:O;they/them');
    for (const line of lines(STORED).filter((l) => !l.startsWith('GENDER'))) {
      expect(out).toContain(line);
    }
  });

  it("removes one with its group's label, and never touches an unmodeled GEO", () => {
    const data = parseVCard(STORED);
    const customFields = data.customFields.filter((f) => f.property !== 'RELATED');
    const out = lines(serializeVCard({ ...data, customFields }, STORED));
    expect(out.some((l) => l.includes('RELATED'))).toBe(false);
    expect(out.some((l) => l.includes('X-ABLabel'))).toBe(false);
    expect(out).toContain('GEO:geo:51.5,-0.1');
    expect(out).toContain('IMPP;TYPE=work:xmpp:robin@example.org');
  });

  it('removes only the label when the label is what was removed', () => {
    // Apple writes some items as X- lines of their own: removing the label of a
    // related name mustn't take the name with it.
    const apple = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'UID:other-2',
      'FN:Robin Park',
      'item3.X-ABRELATEDNAMES:Jane Park',
      'item3.X-ABLabel:_$!<Sister>!$_',
      'item4.X-ABDATE:2010-06-01',
      'item4.X-ABLabel:_$!<Anniversary>!$_',
      'END:VCARD',
    ].join('\r\n');
    const data = parseVCard(apple);
    const withoutLabel = data.customFields.filter((f) => f.value !== '_$!<Sister>!$_');
    const out = lines(serializeVCard({ ...data, customFields: withoutLabel }, apple));
    expect(out).toContain('item3.X-ABRELATEDNAMES:Jane Park');
    expect(out).not.toContain('item3.X-ABLabel:_$!<Sister>!$_');
    expect(out).toContain('item4.X-ABLabel:_$!<Anniversary>!$_');

    // Removing the item itself still takes its label.
    const withoutDate = data.customFields.filter((f) => f.property !== 'X-ABDATE');
    const out2 = lines(serializeVCard({ ...data, customFields: withoutDate }, apple));
    expect(out2.some((l) => l.startsWith('item4.'))).toBe(false);
    expect(out2).toContain('item3.X-ABLabel:_$!<Sister>!$_');
  });

  it('adds a new one at the end', () => {
    const data = parseVCard(STORED);
    const customFields = [
      ...data.customFields,
      { property: 'IMPP', value: 'sip:robin@example.org', parameters: {} },
    ];
    const out = lines(serializeVCard({ ...data, customFields }, STORED));
    expect(out).toContain('IMPP:sip:robin@example.org');
    expect(out).toContain('IMPP;TYPE=work:xmpp:robin@example.org');
  });
});

describe('a birthday with an Apple placeholder year', () => {
  const STORED = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    'FN:Iris',
    'UID:uid-bday-apple',
    'BDAY;X-APPLE-OMIT-YEAR=1604;VALUE=date:1604-03-15',
    'END:VCARD',
  ].join('\r\n');

  it('is written back as stored when the birthday is unchanged', () => {
    const data = parseVCard(STORED);
    const out = serializeVCard({ ...data, note: 'Changed' }, STORED);
    expect(out).toContain('BDAY;X-APPLE-OMIT-YEAR=1604;VALUE=date:1604-03-15');
  });

  it('takes a changed birthday, year and all', () => {
    const data = parseVCard(STORED);
    const out = serializeVCard({ ...data, birthday: '1990-03-15' }, STORED);
    expect(parseVCard(out).birthday).toBe('1990-03-15');
  });
});

describe('contact tags (CATEGORIES)', () => {
  const TAGGED = [
    'BEGIN:VCARD',
    'VERSION:4.0',
    'UID:tags-1',
    'FN:Tess Tag',
    'N:Tag;Tess;;;',
    'CATEGORIES;PID=1.1:Friends, Climbing\\, bouldering ,Friends',
    'item1.CATEGORIES:Work',
    'NOTE:hi',
    'END:VCARD',
  ].join('\r\n');

  it('reads every CATEGORIES line, unescaped, trimmed and each tag once', () => {
    expect(parseVCard(TAGGED).categories).toEqual(['Friends', 'Climbing, bouldering', 'Work']);
    expect(parseVCard(APPLE).categories).toEqual(['Friends', 'Climbing']);
  });

  it('leaves the lines as stored when the tags are unchanged, in any order', () => {
    const data = parseVCard(TAGGED);
    const out = serializeVCard(
      { ...data, note: 'changed', categories: [...data.categories].reverse() },
      TAGGED,
    );
    const l = lines(out);
    expect(l).toContain('CATEGORIES;PID=1.1:Friends, Climbing\\, bouldering ,Friends');
    expect(l).toContain('item1.CATEGORIES:Work');
  });

  it('rewrites only a line that lost a tag, and drops a line left with none', () => {
    const data = parseVCard(TAGGED);
    const out = serializeVCard({ ...data, categories: ['Climbing, bouldering'] }, TAGGED);
    const l = lines(out);
    expect(l).toContain('CATEGORIES;PID=1.1:Climbing\\, bouldering');
    expect(l.some((x) => /CATEGORIES:Work/.test(x))).toBe(false);
    expect(l).toContain('NOTE:hi');
  });

  it('adds new tags to the first line kept, or to a new line', () => {
    const data = parseVCard(TAGGED);
    const out = serializeVCard({ ...data, categories: ['Work', 'Family'] }, TAGGED);
    const l = lines(out);
    expect(l.filter((x) => /CATEGORIES/.test(x))).toEqual(['item1.CATEGORIES:Work,Family']);

    const plain = parseVCard(TAGGED.replace(/^.*CATEGORIES.*\r\n/gm, ''));
    expect(plain.categories).toEqual([]);
    const added = serializeVCard(
      { ...plain, categories: ['A;B', 'C'] },
      TAGGED.replace(/^.*CATEGORIES.*\r\n/gm, ''),
    );
    expect(lines(added)).toContain('CATEGORIES:A\\;B,C');
  });

  it('removes every line when all tags go', () => {
    const out = serializeVCard({ ...parseVCard(TAGGED), categories: [] }, TAGGED);
    expect(out).not.toMatch(/CATEGORIES/);
  });

  it('keeps the stored tags when a save leaves them out (an older client)', () => {
    const older: Partial<ContactJson> = { ...parseVCard(TAGGED), note: 'changed' };
    delete older.categories;
    const out = serializeVCard(older as ContactJson, TAGGED);
    expect(lines(out)).toContain('item1.CATEGORIES:Work');
    expect(parseVCard(out).categories).toEqual(['Friends', 'Climbing, bouldering', 'Work']);
  });

  it('writes tags on a new contact, escaped', () => {
    const data = { ...parseVCard(TAGGED), categories: [' Family ', 'A,B', 'Family', ''] };
    const out = serializeVCard(data);
    expect(lines(out)).toContain('CATEGORIES:Family,A\\,B');
    expect(parseVCard(out).categories).toEqual(['Family', 'A,B']);
  });
});
