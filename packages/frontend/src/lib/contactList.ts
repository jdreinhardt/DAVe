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

const digitsOf = (s: string) => s.replace(/\D/g, '');

/**
 * The parts a contact sorts by name, most significant first. Compared part by part,
 * so a shorter family name sorts before a longer one it begins ("Lee" before
 * "Leeann"), whatever the given names are.
 */
function nameParts(c: Contact, sortBy: 'first' | 'last'): string[] {
  const { family, given } = c.data.name;
  const name = displayName(c);
  return sortBy === 'last'
    ? family
      ? [family, given, name]
      : [name]
    : given
      ? [given, family, name]
      : [name];
}

/**
 * How a sort's headings are made: the initial of the value (as names are), the
 * whole value, the birthday's month, or none at all (a phone number's digits
 * make no useful heading).
 */
type Grouping = 'initial' | 'whole' | 'month' | 'none';

const GROUPING: Record<SortBy, Grouping> = {
  first: 'initial',
  last: 'initial',
  title: 'initial',
  nickname: 'initial',
  organization: 'whole',
  city: 'whole',
  addressBook: 'whole',
  email: 'whole',
  birthday: 'month',
  phone: 'none',
};

/** The heading of contacts without the sorted-by value; listed last either way. */
const EMPTY_LABELS: Record<Exclude<SortBy, 'first' | 'last'>, string> = {
  organization: 'No organization',
  email: 'No email',
  phone: 'No phone',
  title: 'No title',
  nickname: 'No nickname',
  city: 'No city',
  birthday: 'No birthday',
  addressBook: 'No address book',
};
/** By birthday, those that aren't a date the list can place: after December. */
const OTHER_MONTH = 13;
const OTHER_DATES = 'Other dates';
const CATCH_ALLS = new Set<string>(['#', OTHER_DATES, ...Object.values(EMPTY_LABELS)]);

/** Whether a sort's headings make sense as letters on the A–Z rail. */
export function sortHasRail(sortBy: SortBy): boolean {
  return GROUPING[sortBy] === 'initial' || GROUPING[sortBy] === 'whole';
}

/** Whether a sort runs by number (Jan → Dec, 0 → 9) rather than by letter. */
export function sortIsNumeric(sortBy: SortBy): boolean {
  return sortBy === 'birthday' || sortBy === 'phone';
}

const NO_CONTEXT: ColumnContext = { locale: 'en', addressBookName: () => '' };

/** An email address's domain, which by-email headings and ordering go by. */
function emailDomain(email: string): string {
  const at = email.lastIndexOf('@');
  return (at >= 0 ? email.slice(at + 1) : email).trim().toLowerCase();
}

/**
 * What a contact sorts by for a field, most significant first, or null when it
 * has no value there.
 */
function fieldParts(
  c: Contact,
  sortBy: Exclude<SortBy, 'first' | 'last'>,
  ctx: ColumnContext,
): (string | number)[] | null {
  switch (sortBy) {
    case 'email': {
      const email = preferredValue(c.data.emails).trim();
      // By domain first, so the people at one sit together under its heading.
      return email ? [emailDomain(email), email] : null;
    }
    case 'phone': {
      const digits = digitsOf(preferredValue(c.data.phones));
      return digits ? [digits] : null;
    }
    case 'birthday': {
      // Month and day: the calendar order of the year, whoever is older. One that
      // isn't a date (text another client wrote, or only a month) goes after December.
      if (!c.data.birthday) return null;
      const date = parseYearlyDate(c.data.birthday);
      return date ? [date.month, date.day] : [OTHER_MONTH, c.data.birthday];
    }
    default: {
      const value = columnValue(c, sortBy, ctx).trim();
      return value ? [value] : null;
    }
  }
}

function compareParts(a: (string | number)[], b: (string | number)[]): number {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i] ?? '';
    const y = b[i] ?? '';
    const cmp =
      typeof x === 'number' && typeof y === 'number'
        ? x - y
        : collator.compare(String(x), String(y));
    if (cmp !== 0) return cmp;
  }
  return 0;
}

const stripAccents = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '');

/** The initial a heading files under: accents stripped, '#' for anything but a letter. */
function initialOf(value: string): string {
  // Strip accents so "Émile" files under E; other scripts keep their own letters.
  const ch = [...stripAccents(value.trim())][0] ?? '';
  return /\p{L}/u.test(ch) ? ch.toLocaleUpperCase() : '#';
}

function monthName(month: number, locale: string): string {
  const name = new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(
    Date.UTC(2000, month - 1, 1),
  );
  return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
}

/**
 * The heading a contact is listed under: the initial of what it sorts by ('#' for
 * anything that doesn't start with a letter), the whole value (organization, city,
 * address book, an email's domain), the birthday's month, or '' for none. Contacts
 * without the value go under "No …".
 */
export function groupLabel(c: Contact, sortBy: SortBy, ctx: ColumnContext = NO_CONTEXT): string {
  if (sortBy === 'first' || sortBy === 'last') return initialOf(nameParts(c, sortBy)[0]!);
  const parts = fieldParts(c, sortBy, ctx);
  if (!parts) return EMPTY_LABELS[sortBy];
  switch (GROUPING[sortBy]) {
    case 'initial':
      return initialOf(String(parts[0]));
    case 'month':
      return parts[0] === OTHER_MONTH ? OTHER_DATES : monthName(Number(parts[0]), ctx.locale);
    case 'none':
      return '';
    default:
      return String(parts[0]);
  }
}

/**
 * The contacts in list order. By a field, contacts without it come last in either
 * direction, and those that tie are in name order.
 */
export function sortContacts(
  contacts: Contact[],
  sortBy: SortBy,
  sortDir: SortDir,
  ctx: ColumnContext = NO_CONTEXT,
): Contact[] {
  const sign = sortDir === 'asc' ? 1 : -1;
  if (sortBy === 'first' || sortBy === 'last') {
    const keyed = contacts.map((c) => ({ c, parts: nameParts(c, sortBy) }));
    keyed.sort((a, b) => sign * compareParts(a.parts, b.parts));
    return keyed.map(({ c }) => c);
  }
  const keyed = contacts.map((c) => ({
    c,
    parts: fieldParts(c, sortBy, ctx),
    name: nameParts(c, 'last'),
  }));
  keyed.sort((a, b) => {
    if (!a.parts || !b.parts) {
      if (a.parts) return -1;
      if (b.parts) return 1;
    } else {
      const cmp = compareParts(a.parts, b.parts);
      if (cmp !== 0) return sign * cmp;
    }
    return compareParts(a.name, b.name);
  });
  return keyed.map(({ c }) => c);
}

/**
 * Already-sorted contacts under their headings. '#' and the "No …" groups go last
 * in either direction, as an index's catch-all does.
 */
export function groupContacts(
  sorted: Contact[],
  sortBy: SortBy,
  ctx: ColumnContext = NO_CONTEXT,
): [string, Contact[]][] {
  // Keyed as the collator compares (no case or accents), so "Acme" and "ACME" share
  // one heading, the first one seen.
  const groups = new Map<string, [string, Contact[]]>();
  for (const c of sorted) {
    const label = groupLabel(c, sortBy, ctx);
    const key = stripAccents(label).toLocaleLowerCase();
    if (!groups.has(key)) groups.set(key, [label, []]);
    groups.get(key)![1].push(c);
  }
  const last = ([label]: [string, Contact[]]) => CATCH_ALLS.has(label);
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
 * The day a yearly date next falls on ('YYYY-MM-DD'), today included, for showing
 * it on the calendar: the day `nextYearly` counts to, so a 29 February is the 28th
 * in other years. A date still to come (most likely a typo) has no next one, so it
 * gives its day this year. Null for a non-date.
 */
export function nextYearlyDate(value: string, today: string): string | null {
  const d = parseYearlyDate(value);
  const t = parseYearlyDate(today);
  if (!d || !t || t.year === null) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  const inYear = (year: number) =>
    `${year}-${pad(d.month)}-${pad(Math.min(d.day, daysInMonth(year, d.month)))}`;
  const thisYear = inYear(t.year);
  if (!nextYearly(value, today)) return thisYear;
  return thisYear >= `${t.year}-${pad(t.month)}-${pad(t.day)}` ? thisYear : inYear(t.year + 1);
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

// Every column but tags can be sorted by, whether or not it's shown: on a phone
// there are no columns, and a sort shouldn't change when its column is hidden.
export const CONTACT_SORT_OPTIONS: [SortBy, string][] = [
  ['last', 'Last name'],
  ['first', 'First name'],
  ...(
    [
      'organization',
      'email',
      'phone',
      'title',
      'nickname',
      'city',
      'birthday',
      'addressBook',
    ] as const
  ).map((col): [SortBy, string] => [col, COLUMN_LABELS[col]]),
];

/** The two directions, as the list runs: A → Z for text, Jan → Dec or 0 → 9 for numbers. */
export function sortDirLabels(sortBy: SortBy): { asc: string; desc: string } {
  if (sortBy === 'birthday') return { asc: 'Jan → Dec', desc: 'Dec → Jan' };
  if (sortIsNumeric(sortBy)) return { asc: '0 → 9', desc: '9 → 0' };
  return { asc: 'A → Z', desc: 'Z → A' };
}

/** A direction label as words, for a screen reader: "A to Z". */
export const spokenDir = (label: string) => label.replace(' → ', ' to ');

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
  return CATCH_ALLS.has(label) ? '#' : initialOf(label);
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
