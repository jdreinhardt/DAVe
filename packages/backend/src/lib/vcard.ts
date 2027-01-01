import { createHash } from 'node:crypto';
import type {
  ContactJson,
  VCardAddress,
  VCardCustomField,
  VCardEmail,
  VCardName,
  VCardPhone,
} from '@dave/shared';

// re-export for callers that import from this module
export type { ContactJson };

// Standard properties we handle explicitly; everything else → customFields.
const STANDARD_PROPS = new Set([
  'BEGIN', 'END', 'VERSION', 'FN', 'N', 'NICKNAME', 'PHOTO', 'BDAY',
  'ANNIVERSARY', 'GENDER', 'ADR', 'TEL', 'EMAIL', 'IMPP', 'LANG', 'TZ',
  'GEO', 'TITLE', 'ROLE', 'LOGO', 'ORG', 'MEMBER', 'RELATED', 'CATEGORIES',
  'NOTE', 'PRODID', 'REV', 'SOUND', 'UID', 'CLIENTPIDMAP', 'URL', 'KEY',
  'FBURL', 'CALADRURI', 'CALURI', 'SOURCE', 'KIND', 'XML', 'BIRTHPLACE',
  'DEATHPLACE', 'DEATHDATE', 'EXPERTISE', 'HOBBY', 'INTEREST', 'CONTACTURI',
  'ORGDIRECTORY', 'LABEL',
]);

// Standard properties the app has no field of its own for, but offers as "other
// fields": read into customFields alongside the X- properties, each edited on its
// own line like them. The rest of STANDARD_PROPS stays out of the JSON, kept as
// stored.
const OTHER_FIELD_PROPS = new Set(['GENDER', 'LANG', 'TZ', 'RELATED', 'IMPP', 'ROLE', 'EXPERTISE']);

// Lines that only label the item of their group (item1.X-ABLabel:Spouse). A
// removed item takes its group's other X- lines with it; a removed label doesn't.
const GROUP_LABEL_PROPS = new Set(['X-ABLABEL']);

const isOtherField = (property: string) => {
  const p = property.toUpperCase();
  return !STANDARD_PROPS.has(p) || OTHER_FIELD_PROPS.has(p);
};

type Params = Record<string, string | string[]>;
// `line` is the property as stored (unfolded): an unchanged property is written back
// as it was, and its hash is the `key` an item read from it carries.
type PropEntry = {
  group: string;
  property: string;
  parameters: Params;
  value: string;
  line: string;
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function getParam(params: Params, key: string): string | string[] | undefined {
  return params[key] ?? params[key.toUpperCase()] ?? params[key.toLowerCase()];
}

// Normalize TYPE parameter to an uppercase string array.
function getTypes(params: Params): string[] {
  const raw = getParam(params, 'TYPE');
  if (!raw) return [];
  const arr = Array.isArray(raw) ? raw : [raw];
  return arr.flatMap((t) => t.split(',')).map((t) => t.toUpperCase().trim()).filter(Boolean);
}

// PREF=1 (vCard 4.0) or TYPE=PREF (vCard 3.0).
function isPref(params: Params, types: string[]): boolean {
  const pref = getParam(params, 'PREF');
  if (pref === '1') return true;
  return types.includes('PREF');
}

// Split a structured vCard value on unescaped semicolons, unescaping as we go.
function splitStructured(value: string): string[] {
  const parts: string[] = [];
  let cur = '';
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '\\' && i + 1 < value.length) {
      const nx = value[++i];
      if (nx === ';') cur += ';';
      else if (nx === ',') cur += ',';
      else if (nx === 'n' || nx === 'N') cur += '\n';
      else if (nx === '\\') cur += '\\';
      else cur += `\\${nx}`;
    } else if (value[i] === ';') {
      parts.push(cur);
      cur = '';
    } else {
      cur += value[i];
    }
  }
  parts.push(cur);
  return parts;
}

/** A CATEGORIES value: its comma-separated text values, unescaped and trimmed. */
function splitCategories(value: string): string[] {
  const parts: string[] = [];
  let cur = '';
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '\\' && i + 1 < value.length) {
      cur += value[i]! + value[++i]!;
    } else if (value[i] === ',') {
      parts.push(cur);
      cur = '';
    } else {
      cur += value[i];
    }
  }
  parts.push(cur);
  return parts.map((p) => unescapeValue(p).trim()).filter(Boolean);
}

function unescapeValue(s: string): string {
  return s
    .replace(/\\n/gi, '\n')
    .replace(/\\;/g, ';')
    .replace(/\\,/g, ',')
    .replace(/\\\\/g, '\\');
}

// ── Field parsers ─────────────────────────────────────────────────────────────

function parseName(value: string): VCardName {
  const p = splitStructured(value);
  return {
    family: p[0] ?? '',
    given:  p[1] ?? '',
    middle: p[2] ?? '',
    prefix: p[3] ?? '',
    suffix: p[4] ?? '',
  };
}

function parseAddress(value: string, params: Params): VCardAddress {
  const p = splitStructured(value);
  const types = getTypes(params);
  return {
    types: types.filter((t) => t !== 'PREF'),
    // ADR: POBox;ExtAddr;Street;City;Region;PostalCode;Country
    street:     p[2] ?? '',
    city:       p[3] ?? '',
    region:     p[4] ?? '',
    postalCode: p[5] ?? '',
    country:    p[6] ?? '',
    preferred: isPref(params, types),
  };
}

function parsePhoto(value: string, params: Params): string | null {
  if (!value) return null;
  // vCard 4.0 data URI or external URL
  if (value.startsWith('data:') || value.startsWith('http://') || value.startsWith('https://')) {
    return value;
  }
  // vCard 3.0: PHOTO;ENCODING=b;TYPE=JPEG:<base64>
  const enc = getParam(params, 'ENCODING');
  if (enc && String(enc).toUpperCase() !== 'NONE') {
    const type = String(getParam(params, 'TYPE') ?? 'JPEG').toLowerCase();
    const mimeMap: Record<string, string> = {
      jpeg: 'image/jpeg', jpg: 'image/jpeg', png: 'image/png',
      gif: 'image/gif', webp: 'image/webp',
    };
    const mime = mimeMap[type] ?? 'image/jpeg';
    return `data:${mime};base64,${value.replace(/\s/g, '')}`;
  }
  // Heuristic: long string without spaces → raw base64
  if (value.length > 100 && !/\s/.test(value.slice(0, 50))) {
    return `data:image/jpeg;base64,${value}`;
  }
  return value;
}

function normalizeDateStr(value: string): string {
  const v = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  if (/^\d{8}$/.test(v)) return `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`;
  // --MMDD (no year) → keep as-is; callers can handle it
  return v;
}

// Apple Contacts stores a date without a year as a full date in a placeholder year
// (1604) that X-APPLE-OMIT-YEAR names; read that as the date without a year.
function yearlyDate(p: PropEntry): string {
  const v = normalizeDateStr(p.value);
  const omit = getParam(p.parameters, 'X-APPLE-OMIT-YEAR');
  const omitYear = Array.isArray(omit) ? omit[0] : omit;
  return omitYear && /^\d{4}-\d{2}-\d{2}$/.test(v) && v.startsWith(`${omitYear}-`)
    ? `--${v.slice(5)}`
    : v;
}

// ── Main export ───────────────────────────────────────────────────────────────

function emptyContact(): ContactJson {
  return {
    uid: '', version: '4.0',
    name: { prefix: '', given: '', middle: '', family: '', suffix: '' },
    fullName: '', nickname: '', organization: '', title: '',
    phones: [], emails: [], addresses: [], urls: [],
    birthday: null, anniversary: null, note: '', photo: null, customFields: [], categories: [],
  };
}

// ── Tokenizer (vCard 3.0 + 4.0) ──────────────────────────────────────────────

function tokenize(raw: string): { parsedVcard: PropEntry[]; getProperty(p: string): PropEntry[] } {
  // Unfold continuation lines (RFC 6350 §3.2)
  const unfolded = raw.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '');
  const lines = unfolded.split(/\r\n|\n|\r/);
  const entries: PropEntry[] = [];

  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon < 0) continue;

    const head = line.slice(0, colon);
    const value = line.slice(colon + 1);

    // head is GROUP.PROPERTY;PARAM=VAL;...
    const parts = head.split(';');
    let namePart = parts[0]!;

    let group = '';
    const dot = namePart.indexOf('.');
    if (dot >= 0) { group = namePart.slice(0, dot); namePart = namePart.slice(dot + 1); }

    const property = namePart.toUpperCase();
    if (!property || property === 'BEGIN' || property === 'END') continue;

    const parameters: Params = {};
    for (let i = 1; i < parts.length; i++) {
      const p = parts[i]!;
      const eq = p.indexOf('=');
      if (eq >= 0) {
        const k = p.slice(0, eq).toUpperCase();
        const v = p.slice(eq + 1);
        const cur = parameters[k];
        parameters[k] = cur === undefined ? v : Array.isArray(cur) ? [...cur, v] : [cur, v];
      } else if (p) {
        // vCard 3.0 bare type value (e.g. INTERNET, HOME, PREF)
        const cur = parameters['TYPE'];
        parameters['TYPE'] = cur === undefined ? p.toUpperCase()
          : Array.isArray(cur) ? [...cur, p.toUpperCase()] : [cur, p.toUpperCase()];
      }
    }

    entries.push({ group, property, parameters, value, line });
  }

  return {
    parsedVcard: entries,
    getProperty(prop: string) { return entries.filter((e) => e.property === prop.toUpperCase()); },
  };
}

/**
 * The `key` of an item read from `entry`: a hash of its stored line. The read and
 * the save work from the same stored copy (the save's If-Match refuses one that
 * changed in between), so the hash finds the line again.
 */
function lineKey(entry: PropEntry): string {
  return createHash('sha256').update(entry.line).digest('base64url').slice(0, 22);
}

export function parseVCard(raw: string): ContactJson {
  let parsed: ReturnType<typeof tokenize>;
  try {
    parsed = tokenize(raw);
  } catch {
    return emptyContact();
  }
  if (!parsed.parsedVcard.length) return emptyContact();

  const get = (prop: string): PropEntry[] => parsed.getProperty(prop);

  const uid      = get('UID')[0]?.value ?? '';
  const version  = (get('VERSION')[0]?.value ?? '4.0') as '3.0' | '4.0';
  const fullName = unescapeValue(get('FN')[0]?.value ?? '');
  const name     = get('N')[0] ? parseName(get('N')[0]!.value) : emptyContact().name;
  const nickname = unescapeValue(get('NICKNAME')[0]?.value ?? '');

  const orgProp    = get('ORG')[0];
  const organization = orgProp ? unescapeValue(splitStructured(orgProp.value)[0] ?? '') : '';
  const title      = unescapeValue(get('TITLE')[0]?.value ?? '');

  const phones: VCardPhone[] = get('TEL').map((p) => {
    const types = getTypes(p.parameters);
    // vCard 4.0 TEL values may be tel: URIs
    const value = p.value.replace(/^tel:/i, '');
    return {
      value,
      types: types.filter((t) => t !== 'PREF'),
      preferred: isPref(p.parameters, types),
      key: lineKey(p),
    };
  });

  const emails: VCardEmail[] = get('EMAIL').map((p) => {
    const types = getTypes(p.parameters);
    return {
      value: p.value,
      types: types.filter((t) => t !== 'PREF'),
      preferred: isPref(p.parameters, types),
      key: lineKey(p),
    };
  });

  const addresses: VCardAddress[] = get('ADR').map((p) => ({
    ...parseAddress(p.value, p.parameters),
    key: lineKey(p),
  }));

  const urls: string[] = get('URL').map((p) => p.value);

  const bdayProp  = get('BDAY')[0];
  const birthday  = bdayProp ? yearlyDate(bdayProp) : null;

  const annProp      = get('ANNIVERSARY')[0];
  const anniversary  = annProp ? yearlyDate(annProp) : null;

  const note  = unescapeValue(get('NOTE')[0]?.value ?? '');

  const photoProp = get('PHOTO')[0];
  const photo     = photoProp ? parsePhoto(photoProp.value, photoProp.parameters) : null;

  // Every CATEGORIES line (a card may carry several), each value once.
  const categories = [...new Set(get('CATEGORIES').flatMap((p) => splitCategories(p.value)))];

  // Custom fields: any property not in STANDARD_PROPS, and the other fields
  const customFields: VCardCustomField[] = (parsed.parsedVcard as PropEntry[])
    .filter((p) => isOtherField(p.property))
    .map((p) => ({
      property: p.property,
      value: p.value,
      parameters: Object.fromEntries(
        Object.entries(p.parameters).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : v]),
      ),
      key: lineKey(p),
    }));

  return {
    uid, version, name, fullName, nickname, organization, title,
    phones, emails, addresses, urls, birthday, anniversary, note, photo, customFields,
    categories,
  };
}

// ── Serializer ────────────────────────────────────────────────────────────────

// Fold a vCard line per RFC 6350: lines over 75 octets get wrapped with CRLF + space.
function foldLine(line: string): string {
  if (line.length <= 75) return line;
  const parts: string[] = [line.slice(0, 75)];
  let i = 75;
  while (i < line.length) {
    parts.push(' ' + line.slice(i, i + 74));
    i += 74;
  }
  return parts.join('\r\n');
}

/** Tags as sent: trimmed, without blanks or repeats. */
function cleanCategories(categories: string[] | undefined): string[] {
  return [...new Set((categories ?? []).map((c) => c.trim()).filter(Boolean))];
}

function escapeText(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
}

// In structured fields (N, ADR) only backslash, newline, and semicolons need escaping.
function escapeStructured(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/;/g, '\\;');
}

// Serialize a date back to YYYYMMDD (or --MMDD for no-year).
function serializeDate(iso: string | null): string | null {
  if (!iso) return null;
  // --MMDD or --MM-DD (no-year)
  if (iso.startsWith('--')) return '--' + iso.slice(2).replace(/-/g, '');
  // YYYY-MM-DD → YYYYMMDD
  return iso.replace(/-/g, '');
}

// ── Property values ───────────────────────────────────────────────────────────
// Shared by a new vCard and an edit of a stored one, so both write a field alike.

function fnValue(data: ContactJson): string {
  return escapeText(
    data.fullName || [data.name.given, data.name.family].filter(Boolean).join(' ') || data.uid,
  );
}

function nValue(n: VCardName): string {
  return [n.family, n.given, n.middle, n.prefix, n.suffix].map(escapeStructured).join(';');
}

// ADR: POBox;ExtAddr;Street;City;Region;PostalCode;Country. The first two aren't
// modeled; an edit passes the stored ones through, already escaped.
function adrValue(addr: VCardAddress, poBox = '', extended = ''): string {
  return [
    poBox,
    extended,
    escapeStructured(addr.street),
    escapeStructured(addr.city),
    escapeStructured(addr.region),
    escapeStructured(addr.postalCode),
    escapeStructured(addr.country),
  ].join(';');
}

/** PHOTO's parameters and value: inline data in the version's own form, or a URI. */
function photoParts(photo: string, version: string): { params: Params; value: string } | null {
  if (!photo.startsWith('data:')) return { params: {}, value: photo };
  const m = photo.match(/^data:(image\/(\w+));base64,(.+)$/s);
  if (!m) return null;
  const b64 = m[3]!.replace(/\s/g, '');
  if ((version || '3.0') === '3.0') {
    return { params: { ENCODING: 'b', TYPE: m[2]!.toUpperCase() }, value: b64 };
  }
  return { params: {}, value: `data:${m[1]!};base64,${b64}` };
}

function formatLine(group: string, property: string, params: Params, value: string): string {
  const paramPart = Object.entries(params)
    .map(([k, v]) => `;${k}=${Array.isArray(v) ? v.join(',') : v}`)
    .join('');
  return `${group ? `${group}.` : ''}${property}${paramPart}:${value}`;
}

/** TYPE (and PREF) parameters for an item, with PREF as a type, the vCard 3.0 way. */
function typeParams(types: string[], preferred: boolean): Params {
  const all = preferred ? [...types, 'PREF'] : types;
  return all.length ? { TYPE: all.join(',') } : {};
}

export function serializeVCard(data: ContactJson, stored?: string): string {
  if (stored) {
    const edited = editVCard(stored, data);
    if (edited) return edited;
  }

  const lines: string[] = ['BEGIN:VCARD', `VERSION:${data.version || '3.0'}`];

  // UID and FN are required by RFC
  lines.push(`UID:${data.uid}`);
  lines.push(`FN:${fnValue(data)}`);
  lines.push(`N:${nValue(data.name)}`);

  if (data.nickname) lines.push(`NICKNAME:${escapeText(data.nickname)}`);
  if (data.organization) lines.push(`ORG:${escapeText(data.organization)}`);
  if (data.title) lines.push(`TITLE:${escapeText(data.title)}`);

  for (const phone of data.phones) {
    lines.push(formatLine('', 'TEL', typeParams(phone.types, phone.preferred), phone.value));
  }
  for (const email of data.emails) {
    lines.push(formatLine('', 'EMAIL', typeParams(email.types, email.preferred), email.value));
  }
  for (const addr of data.addresses) {
    lines.push(formatLine('', 'ADR', typeParams(addr.types, addr.preferred), adrValue(addr)));
  }
  for (const url of data.urls) lines.push(`URL:${url}`);

  const bday = serializeDate(data.birthday);
  if (bday) lines.push(`BDAY:${bday}`);

  const ann = serializeDate(data.anniversary);
  if (ann) lines.push(`ANNIVERSARY:${ann}`);

  if (data.note) lines.push(`NOTE:${escapeText(data.note)}`);

  const categories = cleanCategories(data.categories);
  if (categories.length) lines.push(`CATEGORIES:${categories.map(escapeText).join(',')}`);

  const photo = data.photo ? photoParts(data.photo, data.version) : null;
  if (photo) lines.push(formatLine('', 'PHOTO', photo.params, photo.value));

  for (const cf of data.customFields)
    lines.push(formatLine('', cf.property, cf.parameters, cf.value));

  lines.push('END:VCARD');
  return lines.map(foldLine).join('\r\n') + '\r\n';
}

// ── In-place edit of a stored vCard ───────────────────────────────────────────

type UrlItem = { value: string; key?: string };

/** A structured value split on unescaped semicolons, each part left escaped. */
function splitEscaped(value: string): string[] {
  const parts: string[] = [];
  let cur = '';
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '\\' && i + 1 < value.length) {
      cur += value[i]! + value[++i]!;
    } else if (value[i] === ';') {
      parts.push(cur);
      cur = '';
    } else {
      cur += value[i];
    }
  }
  parts.push(cur);
  return parts;
}

function without(params: Params, drop: string[]): Params {
  return Object.fromEntries(Object.entries(params).filter(([k]) => !drop.includes(k)));
}

// Parameters that describe the old value and are wrong for a rewritten one: a
// 2.1-style transfer encoding, a VALUE type (BDAY;VALUE=text), ADR's formatted LABEL.
const VALUE_BOUND_PARAMS = ['ENCODING', 'CHARSET', 'VALUE'];

const sameName = (a: VCardName, b: VCardName) =>
  a.prefix === b.prefix &&
  a.given === b.given &&
  a.middle === b.middle &&
  a.family === b.family &&
  a.suffix === b.suffix;
const sameList = (a: string[], b: string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);
const samePhone = (a: VCardPhone | VCardEmail, b: VCardPhone | VCardEmail) =>
  a.value === b.value && a.preferred === b.preferred && sameList(a.types, b.types);
const sameAddress = (a: VCardAddress, b: VCardAddress) =>
  a.street === b.street &&
  a.city === b.city &&
  a.region === b.region &&
  a.postalCode === b.postalCode &&
  a.country === b.country &&
  a.preferred === b.preferred &&
  sameList(a.types, b.types);
const sameCustom = (a: VCardCustomField, b: VCardCustomField) => {
  const pa = Object.entries(a.parameters);
  return (
    a.property.toUpperCase() === b.property.toUpperCase() &&
    a.value === b.value &&
    pa.length === Object.keys(b.parameters).length &&
    pa.every(([k, v]) => b.parameters[k] === v)
  );
};

/**
 * `stored` with `data` applied, changing only what `data` models and what actually
 * changed. Every other property (CATEGORIES, IMPP, GENDER, RELATED, X- properties,
 * an Apple `item1.` label's group, a parameter this app doesn't read) is written
 * back as stored, and so is an unchanged field. A list item (phone, email, address,
 * custom field) finds its stored line by `key`, or failing that by being
 * unchanged; an edited one keeps its line's group and other parameters, a new one
 * is added after the last of its kind, and a stored one the list no longer has is
 * removed, with the X- lines of its group. Null when `stored` has no properties.
 */
function editVCard(stored: string, data: ContactJson): string | null {
  const entries = tokenize(stored).parsedVcard;
  if (!entries.length) return null;
  const old = parseVCard(stored);
  const version = entries.find((e) => e.property === 'VERSION')?.value ?? data.version;

  // One slot per stored property: its line (null once removed) and lines added after it.
  const slots = entries.map((e) => ({
    line: e.line as string | null,
    after: [] as string[],
  }));
  const tail: string[] = [];
  const removedGroups = new Set<string>();
  const indicesOf = (pred: (e: PropEntry) => boolean) =>
    entries.flatMap((e, i) => (pred(e) ? [i] : []));
  const add = (property: string, line: string) => {
    const last = indicesOf((e) => e.property === property).pop();
    if (last === undefined) tail.push(line);
    else slots[last]!.after.push(line);
  };
  const remove = (i: number) => {
    slots[i]!.line = null;
    // Removing only a group's label (Apple's X-ABLabel) leaves the item it labels.
    const e = entries[i]!;
    if (e.group && !GROUP_LABEL_PROPS.has(e.property)) removedGroups.add(e.group.toUpperCase());
  };

  // A single-valued field: the first of its property, which is the one parsed.
  const scalar = (property: string, changed: boolean, value: string | null, params?: Params) => {
    if (!changed) return;
    const i = entries.findIndex((e) => e.property === property);
    if (value === null) {
      if (i >= 0) remove(i);
      return;
    }
    if (i < 0) {
      add(property, formatLine('', property, params ?? {}, value));
      return;
    }
    const e = entries[i]!;
    slots[i]!.line = formatLine(
      e.group,
      property,
      params ?? without(e.parameters, VALUE_BOUND_PARAMS),
      value,
    );
  };
  const text = (s: string) => (s ? escapeText(s) : null);

  // A UID is never removed: one sent empty leaves the stored one.
  scalar('UID', !!data.uid && data.uid !== old.uid, data.uid);
  scalar('FN', data.fullName !== old.fullName, fnValue(data));
  scalar('N', !sameName(data.name, old.name), nValue(data.name));
  scalar('NICKNAME', data.nickname !== old.nickname, text(data.nickname));
  scalar('TITLE', data.title !== old.title, text(data.title));
  scalar('NOTE', data.note !== old.note, text(data.note));
  scalar('BDAY', data.birthday !== old.birthday, serializeDate(data.birthday));
  scalar('ANNIVERSARY', data.anniversary !== old.anniversary, serializeDate(data.anniversary));
  {
    // Only the organization's name is modeled; its units stay as stored.
    const org = entries.find((e) => e.property === 'ORG');
    const units = org ? splitEscaped(org.value).slice(1) : [];
    scalar(
      'ORG',
      data.organization !== old.organization,
      data.organization ? [escapeText(data.organization), ...units].join(';') : null,
    );
  }
  {
    const photo = data.photo ? photoParts(data.photo, version) : null;
    scalar('PHOTO', data.photo !== old.photo, photo?.value ?? null, photo?.params);
  }
  // CATEGORIES may be spread over several lines. Each keeps the tags still wanted and
  // is rewritten only if it lost some; one left with none goes. New tags join the
  // first line kept, or a new one. Absent (a client that predates tags) keeps them all.
  if (data.categories !== undefined) {
    const want = cleanCategories(data.categories);
    const wanted = new Set(want);
    const placed = new Set<string>();
    const kept: { i: number; values: string[]; changed: boolean }[] = [];
    for (const i of indicesOf((e) => e.property === 'CATEGORIES')) {
      const values = splitCategories(entries[i]!.value);
      const keep = values.filter((v) => wanted.has(v) && !placed.has(v));
      keep.forEach((v) => placed.add(v));
      if (keep.length) kept.push({ i, values: keep, changed: keep.length !== values.length });
      else remove(i);
    }
    const added = want.filter((c) => !placed.has(c));
    if (added.length && kept[0]) {
      kept[0].values.push(...added);
      kept[0].changed = true;
    } else if (added.length) {
      add('CATEGORIES', formatLine('', 'CATEGORIES', {}, added.map(escapeText).join(',')));
    }
    for (const { i, values, changed } of kept) {
      if (!changed) continue;
      const e = entries[i]!;
      slots[i]!.line = formatLine(
        e.group,
        'CATEGORIES',
        without(e.parameters, VALUE_BOUND_PARAMS),
        values.map(escapeText).join(','),
      );
    }
  }

  /**
   * A list field against its stored lines (`indices`, in the order parsed into
   * `stored`). `line` builds an item's line, from the stored one it replaces if any.
   */
  function list<T extends { key?: string }>(
    indices: number[],
    storedItems: T[],
    items: T[],
    same: (a: T, b: T) => boolean,
    line: (item: T, base?: PropEntry) => string,
    property: string | null,
    pairLeftovers = false,
  ) {
    const used = storedItems.map(() => false);
    const claim = (pred: (s: T) => boolean) => {
      const i = storedItems.findIndex((s, j) => !used[j] && pred(s));
      if (i >= 0) used[i] = true;
      return i;
    };
    // Keys first, so an item matched by content can't take another item's line.
    const matched = items.map((item) => (item.key ? claim((s) => s.key === item.key) : -1));
    items.forEach((item, j) => {
      if (matched[j]! < 0) matched[j] = claim((s) => same(s, item));
    });
    if (pairLeftovers) {
      // Items without keys (URLs): an edited one takes the next unmatched stored line.
      items.forEach((_, j) => {
        if (matched[j]! < 0) matched[j] = claim(() => true);
      });
    }

    items.forEach((item, j) => {
      const i = matched[j]!;
      if (i < 0) {
        const newLine = line(item);
        if (property) add(property, newLine);
        else tail.push(newLine);
      } else if (!same(storedItems[i]!, item)) {
        const e = entries[indices[i]!]!;
        slots[indices[i]!]!.line = line(item, e);
      }
    });
    used.forEach((u, i) => {
      if (!u) remove(indices[i]!);
    });
  }

  // An edited item keeps its line's group and parameters, with TYPE and PREF set
  // the way the line had them: PREF=1 (vCard 4.0) or a PREF type (3.0).
  const itemParams = (
    base: PropEntry | undefined,
    types: string[],
    preferred: boolean,
    drop: string[] = [],
  ) => {
    if (!base) return typeParams(types, preferred);
    const params = without(base.parameters, ['TYPE', 'PREF', ...drop]);
    if (getParam(base.parameters, 'PREF') !== undefined) {
      if (types.length) params.TYPE = types.join(',');
      if (preferred) params.PREF = '1';
      return params;
    }
    return { ...params, ...typeParams(types, preferred) };
  };

  list(
    indicesOf((e) => e.property === 'TEL'),
    old.phones,
    data.phones,
    samePhone,
    (p, base) => {
      const value = base && /^tel:/i.test(base.value) ? `tel:${p.value}` : p.value;
      return formatLine(base?.group ?? '', 'TEL', itemParams(base, p.types, p.preferred), value);
    },
    'TEL',
  );
  list(
    indicesOf((e) => e.property === 'EMAIL'),
    old.emails,
    data.emails,
    samePhone,
    (m, base) =>
      formatLine(base?.group ?? '', 'EMAIL', itemParams(base, m.types, m.preferred), m.value),
    'EMAIL',
  );
  list(
    indicesOf((e) => e.property === 'ADR'),
    old.addresses,
    data.addresses,
    sameAddress,
    (a, base) => {
      const [poBox = '', extended = ''] = base ? splitEscaped(base.value) : [];
      return formatLine(
        base?.group ?? '',
        'ADR',
        itemParams(base, a.types, a.preferred, ['LABEL']),
        adrValue(a, poBox, extended),
      );
    },
    'ADR',
  );
  list(
    indicesOf((e) => e.property === 'URL'),
    old.urls.map((value): UrlItem => ({ value })),
    data.urls.map((value): UrlItem => ({ value })),
    (a, b) => a.value === b.value,
    (u, base) => formatLine(base?.group ?? '', 'URL', base?.parameters ?? {}, u.value),
    'URL',
    true,
  );
  list(
    indicesOf((e) => isOtherField(e.property)),
    old.customFields,
    data.customFields,
    sameCustom,
    (f, base) => formatLine(base?.group ?? '', f.property, f.parameters, f.value),
    null,
  );

  // A removed item takes its group's X- lines (Apple's X-ABLabel) with it, unless
  // something else still in the group needs them.
  for (const group of removedGroups) {
    const inGroup = indicesOf((e) => e.group.toUpperCase() === group);
    const kept = inGroup.some(
      (i) => slots[i]!.line !== null && STANDARD_PROPS.has(entries[i]!.property),
    );
    if (!kept)
      for (const i of inGroup) if (!STANDARD_PROPS.has(entries[i]!.property)) slots[i]!.line = null;
  }

  const lines = [
    'BEGIN:VCARD',
    ...slots.flatMap((s) => (s.line === null ? s.after : [s.line, ...s.after])),
    ...tail,
    'END:VCARD',
  ];
  return lines.map(foldLine).join('\r\n') + '\r\n';
}
