import type { VCardCustomField } from '@dave/shared';
import { zoneLabel } from './timeZone';

// "Other fields": the standard vCard properties the app has no field of its own
// for (the backend's OTHER_FIELD_PROPS), plus X-SOCIALPROFILE, each with a form
// suited to its value. They travel in ContactJson.customFields as the raw value
// (still escaped, as stored) and parameters, like any X- property, so a field is
// read and written here and the backend leaves the rest of the line alone.

export type OtherFieldKind =
  | 'gender'
  | 'language'
  | 'timeZone'
  | 'related'
  | 'impp'
  | 'social'
  | 'role'
  | 'expertise'
  | 'custom';

export interface OtherFieldDef {
  kind: Exclude<OtherFieldKind, 'custom'>;
  property: string;
  label: string;
  /** At most one per card (RFC 6350 cardinality *1). */
  single?: boolean;
}

/** What the form's "Add field" offers, in that order. */
export const OTHER_FIELDS: OtherFieldDef[] = [
  { kind: 'gender', property: 'GENDER', label: 'Gender', single: true },
  { kind: 'language', property: 'LANG', label: 'Language' },
  { kind: 'timeZone', property: 'TZ', label: 'Time zone' },
  { kind: 'related', property: 'RELATED', label: 'Related person' },
  { kind: 'impp', property: 'IMPP', label: 'Instant messaging' },
  { kind: 'social', property: 'X-SOCIALPROFILE', label: 'Social profile' },
  { kind: 'role', property: 'ROLE', label: 'Role' },
  { kind: 'expertise', property: 'EXPERTISE', label: 'Expertise' },
];

const BY_PROPERTY = new Map(OTHER_FIELDS.map((d) => [d.property, d]));

export function otherFieldDef(property: string): OtherFieldDef | undefined {
  return BY_PROPERTY.get(property.toUpperCase());
}

export function fieldKind(property: string): OtherFieldKind {
  return otherFieldDef(property)?.kind ?? 'custom';
}

/** A parameter's value, whatever case its name was stored in. */
export function param(field: VCardCustomField, name: string): string | undefined {
  const key = Object.keys(field.parameters).find((k) => k.toUpperCase() === name);
  return key === undefined ? undefined : field.parameters[key];
}

/** `parameters` with `name` set (or removed, for ''), keeping the stored key's case. */
export function withParam(
  parameters: Record<string, string>,
  name: string,
  value: string,
): Record<string, string> {
  const out = { ...parameters };
  const key = Object.keys(out).find((k) => k.toUpperCase() === name) ?? name;
  if (value) out[key] = value;
  else delete out[key];
  return out;
}

// ── Text values (RFC 6350 §3.4) ─────────────────────────────────────────────

export function escapeText(s: string): string {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/([,;])/g, '\\$1');
}

export function unescapeText(s: string): string {
  return s.replace(/\\([\\,;nN])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
}

// ── Gender ───────────────────────────────────────────────────────────────────

export const GENDER_SEXES: { value: string; label: string }[] = [
  { value: '', label: 'Not set' },
  { value: 'M', label: 'Male' },
  { value: 'F', label: 'Female' },
  { value: 'O', label: 'Other' },
  { value: 'N', label: 'Not applicable' },
  { value: 'U', label: 'Unknown' },
];

/**
 * GENDER is a sex code and a free-text identity, separated by ";". A server that
 * doesn't know GENDER (it isn't a vCard 3.0 property) may store the value as
 * text, with that separator escaped, so after a code it counts either way.
 */
export function parseGender(value: string): { sex: string; identity: string } {
  const m = value.match(/^([MFONU]?)\\?;([\s\S]*)$/i);
  if (m) return { sex: m[1]!.toUpperCase(), identity: unescapeText(m[2]!) };
  if (/^[MFONU]$/i.test(value)) return { sex: value.toUpperCase(), identity: '' };
  return { sex: '', identity: unescapeText(value) };
}

export function formatGender(sex: string, identity: string): string {
  return identity ? `${sex};${escapeText(identity)}` : sex;
}

// ── Related person ───────────────────────────────────────────────────────────

/** RFC 6350 §6.6.6 relation types, most used first. */
export const RELATED_TYPES = [
  'spouse',
  'child',
  'parent',
  'sibling',
  'kin',
  'friend',
  'colleague',
  'co-worker',
  'neighbor',
  'acquaintance',
  'emergency',
  'agent',
  'contact',
] as const;

export const isTextValue = (f: VCardCustomField) => param(f, 'VALUE')?.toLowerCase() === 'text';

/** The related person as shown: a name (VALUE=text), else the URI as stored. */
export function relatedText(field: VCardCustomField): string {
  return isTextValue(field) ? unescapeText(field.value) : field.value;
}

// ── Instant messaging ────────────────────────────────────────────────────────

/** IMPP URI schemes the form offers, and the only ones a value links to. */
export const IMPP_SCHEMES: { value: string; label: string }[] = [
  { value: 'xmpp', label: 'XMPP' },
  { value: 'matrix', label: 'Matrix' },
  { value: 'sip', label: 'SIP' },
  { value: 'skype', label: 'Skype' },
  { value: 'irc', label: 'IRC' },
];
const IMPP_LINKABLE = new Set(IMPP_SCHEMES.map((s) => s.value));

/** An IMPP URI as scheme and handle; a value without a scheme is all handle. */
export function parseImpp(value: string): { scheme: string; handle: string } {
  const m = value.match(/^([a-z][a-z0-9+.-]*):([\s\S]*)$/i);
  return m ? { scheme: m[1]!.toLowerCase(), handle: m[2]! } : { scheme: '', handle: value };
}

export function formatImpp(scheme: string, handle: string): string {
  return scheme ? `${scheme}:${handle}` : handle;
}

// ── Social profile (X-SOCIALPROFILE, as Apple and others write it) ───────────

export const SOCIAL_SERVICES: { value: string; label: string }[] = [
  { value: 'mastodon', label: 'Mastodon' },
  { value: 'bluesky', label: 'Bluesky' },
  { value: 'github', label: 'GitHub' },
  { value: 'linkedin', label: 'LinkedIn' },
  { value: 'twitter', label: 'X (Twitter)' },
  { value: 'facebook', label: 'Facebook' },
  { value: 'instagram', label: 'Instagram' },
];

// ── Expertise ────────────────────────────────────────────────────────────────

export const EXPERTISE_LEVELS: { value: string; label: string }[] = [
  { value: '', label: 'Any level' },
  { value: 'beginner', label: 'Beginner' },
  { value: 'average', label: 'Average' },
  { value: 'expert', label: 'Expert' },
];

// ── Added in the form ────────────────────────────────────────────────────────

/**
 * A new field of `kind`, with the parameters its value needs. A time zone name is
 * TZ's default value type in vCard 4.0 but not in 3.0 (a UTC offset there), and a
 * related person's name isn't RELATED's default (a URI), so both say VALUE=text.
 */
export function newOtherField(
  kind: OtherFieldKind,
  version: string,
  zone: string,
): VCardCustomField {
  switch (kind) {
    case 'custom':
      return { property: 'X-', value: '', parameters: {} };
    case 'timeZone':
      return {
        property: 'TZ',
        value: zone,
        parameters: version === '4.0' ? {} : { VALUE: 'text' },
      };
    case 'related':
      return { property: 'RELATED', value: '', parameters: { VALUE: 'text' } };
    case 'impp':
      return { property: 'IMPP', value: 'xmpp:', parameters: {} };
    default:
      return {
        property: OTHER_FIELDS.find((d) => d.kind === kind)!.property,
        value: '',
        parameters: {},
      };
  }
}

/** A field added in the form and left empty, which isn't worth a line on the card. */
export function isBlankOtherField(field: VCardCustomField): boolean {
  const kind = fieldKind(field.property);
  if (kind === 'custom' && /^(X-?)?$/i.test(field.property.trim())) return true;
  const value = kind === 'impp' ? parseImpp(field.value).handle : field.value;
  return value.trim() === '';
}

// ── Shown in the detail ──────────────────────────────────────────────────────

const labelOf = (list: { value: string; label: string }[], v: string | undefined) =>
  list.find((x) => x.value === v?.toLowerCase())?.label;

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function languageName(tag: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(tag) ?? tag;
  } catch {
    return tag; // not a language tag
  }
}

/**
 * A field as the detail shows it: a label, its value in words, and a link when the
 * value is one a click can safely open (an http(s) URL, or an IM URI of a scheme
 * in IMPP_SCHEMES). A stored value never becomes a link otherwise.
 */
export function describeOtherField(
  field: VCardCustomField,
  locale: string,
): { label: string; value: string; href?: string } {
  const value = field.value;
  const web = /^https?:\/\//i.test(value) ? value : undefined;
  switch (fieldKind(field.property)) {
    case 'gender': {
      const { sex, identity } = parseGender(value);
      const sexLabel = sex ? GENDER_SEXES.find((g) => g.value === sex)?.label : undefined;
      return { label: 'Gender', value: [sexLabel, identity].filter(Boolean).join(' · ') };
    }
    case 'language':
      return { label: 'Language', value: languageName(value, locale) };
    case 'timeZone':
      return { label: 'Time zone', value: zoneLabel(value) };
    case 'related': {
      const type = param(field, 'TYPE')?.split(',')[0];
      return {
        label: type ? capitalize(type) : 'Related',
        value: relatedText(field),
        href: web,
      };
    }
    case 'impp': {
      const { scheme, handle } = parseImpp(value);
      const service = param(field, 'X-SERVICE-TYPE');
      const known = labelOf(IMPP_SCHEMES, scheme);
      // Only a known scheme or a named service is split off; anything else shows the whole URI.
      return {
        label: service ?? known ?? 'Messaging',
        value: service || known ? handle : value,
        href: IMPP_LINKABLE.has(scheme) ? value : undefined,
      };
    }
    case 'social': {
      const type = param(field, 'TYPE');
      return {
        label: labelOf(SOCIAL_SERVICES, type) ?? (type ? capitalize(type) : 'Social profile'),
        value,
        href: web,
      };
    }
    case 'role':
      return { label: 'Role', value: unescapeText(value) };
    case 'expertise': {
      const level = labelOf(EXPERTISE_LEVELS, param(field, 'LEVEL'));
      return {
        label: 'Expertise',
        value: unescapeText(value) + (level ? ` (${level.toLowerCase()})` : ''),
      };
    }
    default:
      return { label: field.property, value: unescapeText(value) };
  }
}
