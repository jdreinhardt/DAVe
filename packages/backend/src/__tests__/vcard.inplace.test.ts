import { describe, it, expect } from 'vitest';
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
    expect(lines(out).some((x) => x.startsWith('CATEGORIES'))).toBe(false);
  });
});
