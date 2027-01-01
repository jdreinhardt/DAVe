import { describe, it, expect } from 'vitest';
import type { VCardCustomField } from '@dave/shared';
import { emptyContactJson } from '../components/ContactEditForm';
import { mergeContactData } from '../components/MergeContactsModal';
import {
  describeOtherField,
  escapeText,
  fieldKind,
  formatGender,
  formatImpp,
  isBlankOtherField,
  newOtherField,
  param,
  parseGender,
  parseImpp,
  relatedText,
  unescapeText,
  withParam,
} from '../lib/otherFields';

const field = (
  property: string,
  value: string,
  parameters: Record<string, string> = {},
): VCardCustomField => ({ property, value, parameters });

describe('other fields', () => {
  it('escapes and unescapes text values (RFC 6350 §3.4)', () => {
    const text = 'Lead, bridges; and tunnels\\ \nnext line';
    expect(escapeText(text)).toBe('Lead\\, bridges\\; and tunnels\\\\ \\nnext line');
    expect(unescapeText(escapeText(text))).toBe(text);
    expect(unescapeText('a\\Nb')).toBe('a\nb');
  });

  it('reads GENDER with its separator escaped or not', () => {
    expect(parseGender('F;she/her')).toEqual({ sex: 'F', identity: 'she/her' });
    // As a server that doesn't know GENDER on a vCard 3.0 card stores it.
    expect(parseGender('F\\;she/her')).toEqual({ sex: 'F', identity: 'she/her' });
    expect(parseGender(';non-binary')).toEqual({ sex: '', identity: 'non-binary' });
    expect(parseGender('m')).toEqual({ sex: 'M', identity: '' });
    expect(parseGender('woman')).toEqual({ sex: '', identity: 'woman' });
    expect(parseGender('O;a\\, b')).toEqual({ sex: 'O', identity: 'a, b' });
  });

  it('writes GENDER as a code and an escaped identity', () => {
    expect(formatGender('F', '')).toBe('F');
    expect(formatGender('O', 'they/them; mostly')).toBe('O;they/them\\; mostly');
    expect(formatGender('', 'non-binary')).toBe(';non-binary');
    expect(parseGender(formatGender('O', 'a; b'))).toEqual({ sex: 'O', identity: 'a; b' });
  });

  it('splits an IMPP URI into scheme and handle', () => {
    expect(parseImpp('xmpp:robin@example.org')).toEqual({
      scheme: 'xmpp',
      handle: 'robin@example.org',
    });
    expect(parseImpp('SIP:robin@example.org').scheme).toBe('sip');
    expect(parseImpp('robin')).toEqual({ scheme: '', handle: 'robin' });
    expect(formatImpp('matrix', 'u/robin:example.org')).toBe('matrix:u/robin:example.org');
    expect(formatImpp('', 'robin')).toBe('robin');
  });

  it('reads and sets parameters whatever case they were stored in', () => {
    const f = field('RELATED', 'x', { type: 'spouse', VALUE: 'text' });
    expect(param(f, 'TYPE')).toBe('spouse');
    expect(withParam(f.parameters, 'TYPE', 'child')).toEqual({ type: 'child', VALUE: 'text' });
    expect(withParam(f.parameters, 'TYPE', '')).toEqual({ VALUE: 'text' });
    expect(withParam({}, 'LEVEL', 'expert')).toEqual({ LEVEL: 'expert' });
  });

  it('shows a related person as a name, or the URI as stored', () => {
    expect(relatedText(field('RELATED', 'Alex\\, Jr.', { VALUE: 'text' }))).toBe('Alex, Jr.');
    expect(relatedText(field('RELATED', 'urn:uuid:1234'))).toBe('urn:uuid:1234');
  });

  it('labels each field for the detail', () => {
    const d = (f: VCardCustomField) => describeOtherField(f, 'en-US');
    expect(d(field('GENDER', 'F;she/her'))).toEqual({ label: 'Gender', value: 'Female · she/her' });
    expect(d(field('GENDER', ';non-binary')).value).toBe('non-binary');
    expect(d(field('LANG', 'fr-CA')).value).toBe('Canadian French');
    expect(d(field('LANG', 'not a tag!')).value).toBe('not a tag!');
    expect(d(field('TZ', 'America/New_York')).value).toBe('America/New York');
    expect(d(field('RELATED', 'Alex', { TYPE: 'spouse', VALUE: 'text' }))).toEqual({
      label: 'Spouse',
      value: 'Alex',
      href: undefined,
    });
    expect(d(field('IMPP', 'xmpp:robin@example.org'))).toEqual({
      label: 'XMPP',
      value: 'robin@example.org',
      href: 'xmpp:robin@example.org',
    });
    expect(d(field('IMPP', 'signal:+15550100', { 'X-SERVICE-TYPE': 'Signal' })).label).toBe(
      'Signal',
    );
    expect(d(field('IMPP', 'tox:abc123'))).toEqual({
      label: 'Messaging',
      value: 'tox:abc123',
      href: undefined,
    });
    expect(d(field('X-SOCIALPROFILE', 'https://social.example/@r', { TYPE: 'mastodon' }))).toEqual({
      label: 'Mastodon',
      value: 'https://social.example/@r',
      href: 'https://social.example/@r',
    });
    expect(d(field('ROLE', 'Lead\\, bridges')).value).toBe('Lead, bridges');
    expect(d(field('EXPERTISE', 'Bridges', { LEVEL: 'expert' })).value).toBe('Bridges (expert)');
    expect(d(field('X-PHONETIC-FIRST-NAME', 'Ro\\,bin'))).toEqual({
      label: 'X-PHONETIC-FIRST-NAME',
      value: 'Ro,bin',
    });
  });

  it('never makes a link of a value outside http(s) and the known IM schemes', () => {
    const d = (f: VCardCustomField) => describeOtherField(f, 'en-US').href;
    expect(d(field('IMPP', 'javascript:alert(1)'))).toBeUndefined();
    expect(d(field('IMPP', 'data:text/html,hi'))).toBeUndefined();
    expect(d(field('X-SOCIALPROFILE', 'javascript:alert(1)', { TYPE: 'github' }))).toBeUndefined();
    expect(d(field('RELATED', 'javascript:alert(1)'))).toBeUndefined();
    expect(d(field('X-URL', 'https://example.org'))).toBeUndefined();
  });

  it('knows each offered property, and calls the rest custom', () => {
    expect(fieldKind('gender')).toBe('gender');
    expect(fieldKind('X-SOCIALPROFILE')).toBe('social');
    expect(fieldKind('X-SIGNAL')).toBe('custom');
  });

  it('starts a new field with the parameters its value needs', () => {
    // TZ's default value type is a UTC offset in vCard 3.0, text in 4.0.
    expect(newOtherField('timeZone', '3.0', 'Europe/Paris')).toEqual({
      property: 'TZ',
      value: 'Europe/Paris',
      parameters: { VALUE: 'text' },
    });
    expect(newOtherField('timeZone', '4.0', 'Europe/Paris').parameters).toEqual({});
    // RELATED's default is a URI; the form takes a name.
    expect(newOtherField('related', '3.0', 'UTC').parameters).toEqual({ VALUE: 'text' });
    expect(newOtherField('impp', '3.0', 'UTC').value).toBe('xmpp:');
    expect(newOtherField('gender', '3.0', 'UTC').property).toBe('GENDER');
    expect(newOtherField('custom', '3.0', 'UTC').property).toBe('X-');
  });

  it('counts a field left empty as blank', () => {
    expect(isBlankOtherField(field('GENDER', ''))).toBe(true);
    expect(isBlankOtherField(field('IMPP', 'xmpp:'))).toBe(true);
    expect(isBlankOtherField(field('IMPP', 'xmpp:robin@example.org'))).toBe(false);
    expect(isBlankOtherField(field('X-', 'value'))).toBe(true);
    expect(isBlankOtherField(field('X-FOO', ' '))).toBe(true);
    expect(isBlankOtherField(field('X-FOO', 'bar'))).toBe(false);
    expect(isBlankOtherField(field('ROLE', 'Lead'))).toBe(false);
  });

  it('keeps one GENDER when merging, and the rest of both', () => {
    const contact = (...customFields: VCardCustomField[]) => ({
      ...emptyContactJson(),
      customFields,
    });
    const merged = mergeContactData(
      [
        contact(field('GENDER', 'F'), field('LANG', 'en')),
        contact(field('gender', 'M'), field('LANG', 'en'), field('LANG', 'fr')),
      ],
      0,
      {},
    );
    expect(merged.customFields.map((f) => `${f.property}:${f.value}`)).toEqual([
      'GENDER:F',
      'LANG:en',
      'LANG:fr',
    ]);
  });
});
