import { CONTACT_COLUMNS } from '@dave/shared';
import type { Contact, ContactColumn, ContactSubtitleField, SortBy, SortDir } from '@dave/shared';

// Sorting, grouping and column values for the contact list.

export function displayName(c: Contact): string {
  return (
    c.data.fullName ||
    [c.data.name.given, c.data.name.family].filter(Boolean).join(' ') ||
    '(No name)'
  );
}

/** The preferred item of a list, else its first. */
export function preferredValue<T extends { value: string; preferred: boolean }>(
  items: T[],
): string {
  return (items.find((i) => i.preferred) ?? items[0])?.value ?? '';
}

/** The number a Call button dials: the preferred one that isn't a fax, else the first such. */
export function callablePhone(c: Contact): string {
  return preferredValue(c.data.phones.filter((p) => !p.types.includes('FAX')));
}

// Base sensitivity: case and accents don't separate names ("émile" sits with "emile"),
// and numbers compare as numbers.
const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/**
 * The parts a contact sorts by, most significant first. Compared part by part, so a
 * shorter family name sorts before a longer one it begins ("Lee" before "Leeann"),
 * whatever the given names are.
 */
function sortParts(c: Contact, sortBy: SortBy): string[] {
  const { family, given } = c.data.name;
  const name = displayName(c);
  switch (sortBy) {
    case 'last':
      return family ? [family, given, name] : [name];
    case 'first':
      return given ? [given, family, name] : [name];
    case 'organization':
      return [c.data.organization, ...(family ? [family, given] : []), name];
  }
}

const NO_ORGANIZATION = 'No organization';

const stripAccents = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '');

/**
 * The heading a contact is listed under: the initial of what it sorts by, '#' for
 * anything that doesn't start with a letter. By organization, the whole name.
 */
export function groupLabel(c: Contact, sortBy: SortBy): string {
  if (sortBy === 'organization') return c.data.organization.trim() || NO_ORGANIZATION;
  const first = sortParts(c, sortBy)[0]!.trim();
  // Strip accents so "Émile" files under E; other scripts keep their own letters.
  const ch = [...stripAccents(first)][0] ?? '';
  return /\p{L}/u.test(ch) ? ch.toLocaleUpperCase() : '#';
}

/** The contacts in list order. */
export function sortContacts(contacts: Contact[], sortBy: SortBy, sortDir: SortDir): Contact[] {
  const sign = sortDir === 'asc' ? 1 : -1;
  const keyed = contacts.map((c) => ({ c, parts: sortParts(c, sortBy) }));
  keyed.sort((a, b) => {
    const n = Math.max(a.parts.length, b.parts.length);
    for (let i = 0; i < n; i++) {
      const cmp = collator.compare(a.parts[i] ?? '', b.parts[i] ?? '');
      if (cmp !== 0) return sign * cmp;
    }
    return 0;
  });
  return keyed.map(({ c }) => c);
}

/**
 * Already-sorted contacts under their headings. '#' and "No organization" go last
 * in either direction, as an index's catch-all does.
 */
export function groupContacts(sorted: Contact[], sortBy: SortBy): [string, Contact[]][] {
  // Keyed as the collator compares (no case or accents), so "Acme" and "ACME" share
  // one heading, the first one seen.
  const groups = new Map<string, [string, Contact[]]>();
  for (const c of sorted) {
    const label = groupLabel(c, sortBy);
    const key = stripAccents(label).toLocaleLowerCase();
    if (!groups.has(key)) groups.set(key, [label, []]);
    groups.get(key)![1].push(c);
  }
  const last = ([label]: [string, Contact[]]) => label === '#' || label === NO_ORGANIZATION;
  const entries = [...groups.values()];
  return [...entries.filter((e) => !last(e)), ...entries.filter(last)];
}

export function contactField(c: Contact, field: ContactSubtitleField): string {
  switch (field) {
    case 'nickname':
      return c.data.nickname;
    case 'email':
      return preferredValue(c.data.emails);
    case 'phone':
      return preferredValue(c.data.phones);
    case 'organization':
      return c.data.organization;
    case 'title':
      return c.data.title;
    default:
      return '';
  }
}

/**
 * A birthday or anniversary as stored: 'YYYY-MM-DD' (or 'YYYYMMDD'), or '--MM-DD'
 * (or '--MMDD') without a year. A vCard 4.0 date may carry a time; the date is
 * taken as written, never moved through a zone. Anything else, such as free text,
 * is null.
 */
export function parseYearlyDate(
  value: string,
): { year: number | null; month: number; day: number } | null {
  const m = value.trim().match(/^(?:(\d{4})|--)-?(\d{2})-?(\d{2})(?:T[\d:.]*(?:Z|[+-][\d:]+)?)?$/);
  if (!m) return null;
  const year = m[1] ? Number(m[1]) : null;
  const month = Number(m[2]);
  const day = Number(m[3]);
  // A leap year stands in for a missing one, so --02-29 is a date.
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year ?? 2000, month)) return null;
  return { year, month, day };
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** A stored birthday or anniversary as a date, without the year when it has none. */
export function formatBirthday(
  value: string,
  locale: string,
  month: 'short' | 'long' = 'short',
): string {
  const d = parseYearlyDate(value);
  if (!d) return value;
  const date = new Date(Date.UTC(d.year ?? 2000, d.month - 1, d.day));
  return new Intl.DateTimeFormat(locale, {
    month,
    day: 'numeric',
    ...(d.year !== null ? { year: 'numeric' } : {}),
    timeZone: 'UTC',
  }).format(date);
}

/**
 * When a yearly date next comes round, counted from `today` ('YYYY-MM-DD', in the
 * display zone): the days until then (0 on the day itself) and, with a year, the
 * number of years it marks. A 29 February falls on the 28th in other years. Null
 * for a value that isn't a date, or a date that hasn't happened yet.
 */
export function nextYearly(
  value: string,
  today: string,
): { daysUntil: number; years: number | null } | null {
  const d = parseYearlyDate(value);
  const t = parseYearlyDate(today);
  if (!d || !t || t.year === null) return null;
  const on = (year: number) =>
    Date.UTC(year, d.month - 1, Math.min(d.day, daysInMonth(year, d.month)));
  const now = Date.UTC(t.year, t.month - 1, t.day);
  if (d.year !== null && on(d.year) > now) return null;
  const year = on(t.year) >= now ? t.year : t.year + 1;
  return {
    daysUntil: Math.round((on(year) - now) / 86_400_000),
    years: d.year === null ? null : year - d.year,
  };
}

/**
 * A yearly date's day in `today`'s year ('YYYY-MM-DD'), for showing it on the
 * calendar; a 29 February is the 28th in other years. Null for a non-date.
 */
export function yearlyDateThisYear(value: string, today: string): string | null {
  const d = parseYearlyDate(value);
  const t = parseYearlyDate(today);
  if (!d || !t || t.year === null) return null;
  const day = Math.min(d.day, daysInMonth(t.year, d.month));
  return `${t.year}-${String(d.month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function untilText(days: number): string {
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days <= 31) return `in ${days} days`;
  const months = Math.round(days / 30.44);
  return `in ${months} month${months === 1 ? '' : 's'}`;
}

function ordinal(n: number): string {
  const suffix = { one: 'st', two: 'nd', few: 'rd', other: 'th' } as Record<string, string>;
  return `${n}${suffix[new Intl.PluralRules('en', { type: 'ordinal' }).select(n)] ?? 'th'}`;
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "Age 36 · turns 37 in 2 months", "Turns 37 today"; without a year, "In 9 days". */
export function birthdayNote(value: string, today: string): string | null {
  const next = nextYearly(value, today);
  if (!next) return null;
  const until = untilText(next.daysUntil);
  if (next.years === null) return capitalize(until);
  if (next.daysUntil === 0) return `Turns ${next.years} ${until}`;
  const age = next.years - 1;
  return age > 0 ? `Age ${age} · turns ${next.years} ${until}` : `Turns 1 ${until}`;
}

/** "12 years · 13th in 2 months", "13th today"; without a year, "In 9 days". */
export function anniversaryNote(value: string, today: string): string | null {
  const next = nextYearly(value, today);
  if (!next) return null;
  const until = untilText(next.daysUntil);
  if (next.years === null) return capitalize(until);
  if (next.daysUntil === 0) return `${ordinal(next.years)} ${until}`;
  const years = next.years - 1;
  const so = years > 0 ? `${years} year${years === 1 ? '' : 's'} · ` : '';
  return `${so}${ordinal(next.years)} ${until}`;
}

export interface ColumnContext {
  locale: string;
  addressBookName: (id: string) => string;
}

export function columnValue(c: Contact, col: ContactColumn, ctx: ColumnContext): string {
  switch (col) {
    case 'city': {
      const adr = c.data.addresses.find((a) => a.preferred) ?? c.data.addresses[0];
      return adr ? adr.city || adr.region || adr.country : '';
    }
    case 'birthday':
      return c.data.birthday ? formatBirthday(c.data.birthday, ctx.locale) : '';
    case 'addressBook':
      return ctx.addressBookName(c.addressBookId);
    case 'categories':
      return c.data.categories.join(', ');
    default:
      return contactField(c, col);
  }
}

export const COLUMN_LABELS: Record<ContactColumn, string> = {
  email: 'Email',
  phone: 'Phone',
  organization: 'Organization',
  title: 'Title',
  nickname: 'Nickname',
  city: 'City',
  birthday: 'Birthday',
  addressBook: 'Address book',
  categories: 'Tags',
};

export const COLUMN_WIDTHS: Record<ContactColumn, string> = {
  email: 'w-56',
  phone: 'w-40',
  organization: 'w-44',
  title: 'w-40',
  nickname: 'w-32',
  city: 'w-32',
  birthday: 'w-28',
  addressBook: 'w-36',
  categories: 'w-40',
};

/** Widths set by dragging a header's edge, in px; a missing key keeps the default. */
export type ColumnWidths = Partial<Record<ContactColumn | 'name', number>>;

export const WIDTH_LIMITS = { name: [120, 640], column: [64, 640] } as const;

export function clampWidth(key: ContactColumn | 'name', px: number): number {
  const [min, max] = key === 'name' ? WIDTH_LIMITS.name : WIDTH_LIMITS.column;
  return Math.round(Math.min(max, Math.max(min, px)));
}

/** Stored widths, keeping only known keys with finite numbers, clamped. */
export function parseColumnWidths(raw: string | null): ColumnWidths {
  let parsed: unknown;
  try {
    parsed = raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const keys = new Set<string>(['name', ...CONTACT_COLUMNS]);
  const out: ColumnWidths = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (keys.has(k) && typeof v === 'number' && Number.isFinite(v)) {
      out[k as ContactColumn | 'name'] = clampWidth(k as ContactColumn | 'name', v);
    }
  }
  return out;
}

// Container breakpoints at which the 1st, 2nd, … column appears; later ones need
// a wider list. Written out in full so Tailwind sees each class.
export const COLUMN_BREAKPOINTS = [
  'hidden @2xl:block',
  'hidden @3xl:block',
  'hidden @4xl:block',
  'hidden @5xl:block',
  'hidden @6xl:block',
  'hidden @7xl:block',
  'hidden @[88rem]:block',
  'hidden @[96rem]:block',
  'hidden @[104rem]:block',
];

/**
 * `columns` with `col` moved to sit just before `before`, or at the end when it's
 * null. The columns are the stored list, which may hold one the list leaves out
 * (the subtitle's); it keeps its place.
 */
export function moveColumn(
  columns: ContactColumn[],
  col: ContactColumn,
  before: ContactColumn | null,
): ContactColumn[] {
  if (col === before) return columns;
  const rest = columns.filter((c) => c !== col);
  const at = before === null ? rest.length : rest.indexOf(before);
  if (at < 0) return columns;
  return [...rest.slice(0, at), col, ...rest.slice(at)];
}

/** The rail letter a group heading files under: its initial, '#' for the catch-alls. */
function railInitial(label: string): string {
  if (label === '#' || label === NO_ORGANIZATION) return '#';
  const ch = [...stripAccents(label)][0] ?? '';
  return /\p{L}/u.test(ch) ? ch.toLocaleUpperCase() : '#';
}

const LATIN = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];

export interface RailEntry {
  letter: string;
  /** Whether a group starts with it. */
  present: boolean;
  /** The group heading to jump to: its own first group, else the next letter's. */
  target: string;
}

/**
 * The A–Z rail beside the list, for groups as `groupContacts` returns them: every
 * Latin letter (so the rail doesn't shift as contacts come and go), any other
 * letters in use, then '#'. It runs the way the list does, Z–A when sorted
 * descending, and names by organization file under their initial.
 */
export function railEntries(groups: [string, Contact[]][], sortDir: SortDir): RailEntry[] {
  const firstGroup = new Map<string, string>();
  for (const [label] of groups) {
    const initial = railInitial(label);
    if (!firstGroup.has(initial)) firstGroup.set(initial, label);
  }
  const others = [...firstGroup.keys()]
    .filter((l) => l !== '#' && !LATIN.includes(l))
    .sort((a, b) => a.localeCompare(b));
  const letters = [...LATIN, ...others];
  if (sortDir === 'desc') letters.reverse();
  letters.push('#');

  // Walk backwards so each absent letter points at the next present one; past the
  // last group, at the last group.
  const entries: RailEntry[] = [];
  let next = groups.at(-1)?.[0] ?? '';
  for (let i = letters.length - 1; i >= 0; i--) {
    const letter = letters[i]!;
    const own = firstGroup.get(letter);
    if (own) next = own;
    entries.unshift({ letter, present: !!own, target: next });
  }
  return entries;
}

// ── Search ────────────────────────────────────────────────────────────────────

/** Folded for matching: no case, no accents ("Émile" → "emile"). */
function fold(s: string): string {
  return stripAccents(s).toLocaleLowerCase();
}

const digitsOf = (s: string) => s.replace(/\D/g, '');

/** A field search looks in, with the words shown in the row's "matched" line. */
export type SearchField =
  | 'name'
  | 'nickname'
  | 'organization'
  | 'title'
  | 'email'
  | 'phone'
  | 'address'
  | 'url'
  | 'tags'
  | 'note';

const SEARCH_LABELS: Record<SearchField, string> = {
  name: 'Name',
  nickname: 'Nickname',
  organization: 'Organization',
  title: 'Title',
  email: 'Email',
  phone: 'Phone',
  address: 'Address',
  url: 'Website',
  tags: 'Tags',
  note: 'Note',
};

function searchValues(c: Contact): [SearchField, string[]][] {
  const d = c.data;
  const n = d.name;
  return [
    ['name', [d.fullName, n.prefix, n.given, n.middle, n.family, n.suffix]],
    ['nickname', [d.nickname]],
    ['organization', [d.organization]],
    ['title', [d.title]],
    ['email', d.emails.map((e) => e.value)],
    ['phone', d.phones.map((p) => p.value)],
    [
      'address',
      d.addresses.map((a) =>
        [a.street, a.city, a.region, a.postalCode, a.country].filter(Boolean).join(', '),
      ),
    ],
    ['url', d.urls],
    ['tags', d.categories],
    ['note', [d.note]],
  ];
}

/** The search's words, each folded; empty for a blank query. */
export function searchTerms(query: string): string[] {
  return query.trim().split(/\s+/).filter(Boolean).map(fold);
}

function valueMatches(field: SearchField, value: string, term: string): boolean {
  if (!value) return false;
  if (fold(value).includes(term)) return true;
  // Phone numbers match on their digits, however either side is punctuated.
  const digits = digitsOf(term);
  return field === 'phone' && digits.length >= 3 && digits === term.replace(/[\s()+.-]/g, '')
    ? digitsOf(value).includes(digits)
    : false;
}

export interface SearchHit {
  /** The first field that matched, other than those listed as shown, for the row. */
  field?: SearchField;
  label?: string;
  text?: string;
}

/**
 * Whether a contact matches every word of the search, each in any field. On a match,
 * the first field that matched which the row doesn't already show (`shown`), with the
 * text to show from it: a note is cut to the part around the match.
 */
export function searchContact(
  c: Contact,
  terms: string[],
  shown: ReadonlySet<SearchField> = new Set(),
): SearchHit | null {
  const values = searchValues(c);
  let hit: SearchHit | undefined;
  for (const term of terms) {
    let found = false;
    for (const [field, vals] of values) {
      const value = vals.find((v) => valueMatches(field, v, term));
      if (value === undefined) continue;
      found = true;
      if (!hit && !shown.has(field)) {
        hit = { field, label: SEARCH_LABELS[field], text: excerpt(value, term) };
      }
    }
    if (!found) return null;
  }
  return hit ?? {};
}

/** One line of `value` around the first match of `term` (folded), for a long note. */
function excerpt(value: string, term: string, around = 40): string {
  const line = value.replace(/\s+/g, ' ').trim();
  const at = fold(line).indexOf(term);
  if (at < 0 || line.length <= around * 2) return line;
  const start = Math.max(0, at - around);
  const end = Math.min(line.length, at + term.length + around);
  return `${start > 0 ? '…' : ''}${line.slice(start, end)}${end < line.length ? '…' : ''}`;
}

/**
 * `text` cut into plain and matching parts, for highlighting. Matches are found on
 * the folded text and mapped back, so "emile" marks the "Émile" as written.
 */
export function highlightParts(text: string, terms: string[]): { text: string; match: boolean }[] {
  if (!text || !terms.length) return [{ text, match: false }];
  // Fold character by character, remembering where each folded one came from.
  const chars = [...text];
  let folded = '';
  const from: number[] = [];
  chars.forEach((ch, i) => {
    for (const f of fold(ch)) {
      folded += f;
      from.push(i);
    }
  });
  const marked = new Array<boolean>(chars.length).fill(false);
  for (const term of terms) {
    for (let i = folded.indexOf(term); i >= 0 && term; i = folded.indexOf(term, i + 1)) {
      for (let j = i; j < i + term.length; j++) marked[from[j]!] = true;
    }
  }
  const parts: { text: string; match: boolean }[] = [];
  chars.forEach((ch, i) => {
    const last = parts.at(-1);
    if (last && last.match === marked[i]) last.text += ch;
    else parts.push({ text: ch, match: marked[i]! });
  });
  return parts;
}
