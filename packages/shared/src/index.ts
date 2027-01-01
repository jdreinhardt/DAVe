// Shared types between frontend and backend.
// All shapes here are what the JSON API returns — not raw vCard/iCal.

// ── Auth ──────────────────────────────────────────────────────────────────────

export interface LoginRequest {
  username: string;
  password: string;
}

export interface LoginResponse {
  ok: true;
}

export interface AuthConfigResponse {
  // 'oidc': sign-in goes through the identity provider and there is no
  // password form.
  mode: 'password' | 'oidc';
}

// Returned (200) by logout only in OIDC mode; password mode answers 204.
export interface LogoutResponse {
  // Provider end-session URL, so the provider session ends too. Null when the
  // provider doesn't support it.
  redirectUrl: string | null;
}

// Values of the `error` query parameter the OIDC callback appends to /login.
export type OidcLoginError =
  | 'oidc_failed'
  | 'oidc_identity'
  | 'dav_denied'
  | 'dav_no_account'
  | 'dav_unavailable';

export interface MeResponse {
  username: string;
  displayName: string;
  principalUrl: string;
}

// ── User-settings value sets ───────────────────────────────────────────────────
// Single source of truth for the allowed values of each user setting. The union
// types are derived from these arrays, and both the frontend (type + runtime
// validation) and the backend (PUT /api/settings JSON-schema enums) consume them,
// so the two can't drift. Add a new value here once and both sides pick it up.

// How the contact list sorts: by a name, or by any list column but tags (a contact
// can have several, so it has no one place in an order).
export const SORT_BY = [
  'first', 'last', 'organization', 'email', 'phone', 'title', 'nickname', 'city', 'birthday',
  'addressBook',
] as const;
export const SORT_DIR = ['asc', 'desc'] as const;
export const CONTACT_SUBTITLE_FIELDS = ['nickname', 'email', 'phone', 'organization', 'title', ''] as const;
// Fields the contact list can show as columns. The setting is an ordered,
// comma-separated list of these (see CONTACT_COLUMNS_PATTERN); the first ones
// stay visible longest as the list narrows.
export const CONTACT_COLUMNS = [
  'email', 'phone', 'organization', 'title', 'nickname', 'city', 'birthday', 'addressBook',
  'categories',
] as const;
export const DEFAULT_CONTACT_COLUMNS = 'email,phone,organization';
const CONTACT_COLUMN_ALT = CONTACT_COLUMNS.join('|');
export const CONTACT_COLUMNS_PATTERN = `^(?:(?:${CONTACT_COLUMN_ALT})(?:,(?:${CONTACT_COLUMN_ALT}))*)?$`;
export const MAP_SERVICES = ['osm', 'google', 'apple'] as const;
export const DARK_MODES = ['light', 'dark', 'system'] as const;
export const TASK_LAYOUTS = ['list', 'compact', 'kanban', 'gantt'] as const;
export const NOTES_VIEWS = ['list', 'grid'] as const;
export const JOURNALS_VIEWS = ['timeline', 'list', 'calendar'] as const;
// Which task date positions a task on the Calendar view's tasks layer.
export const CALENDAR_TASK_DATES = ['due', 'dtstart', 'span'] as const;
// Whether the Calendar view shows the tasks / journals overlay layer at all.
export const CALENDAR_LAYER_TOGGLE = ['on', 'off'] as const;
// Whether a contact row offers Email and Call on hover.
export const CONTACT_QUICK_ACTIONS = ['on', 'off'] as const;
// FullCalendar view names the Calendar page opens in. Must stay in sync with the
// views CalendarPage registers in its toolbar. 'listAgenda' is a custom view
// (frontend lib/calendarViews.ts): a two-week list starting today.
export const CALENDAR_DEFAULT_VIEWS = ['dayGridMonth', 'timeGridWeek', 'timeGridDay', 'listAgenda'] as const;
// First column of the calendar grids, and the clock used in the calendar views.
// 'auto' follows the browser's language, like date formatting does everywhere
// in the app.
export const WEEK_STARTS = ['auto', 'sunday', 'monday', 'saturday'] as const;
export const TIME_FORMATS = ['auto', '12h', '24h'] as const;
// The time zone times are shown in: 'auto' (the browser's zone) or an IANA name
// such as 'Europe/Berlin'. Not an enum: the zone list comes from the runtime's
// Intl data, so the backend validates names with Intl rather than a fixed list.
export type TimeZoneSetting = 'auto' | (string & {});
// Which top-level view "/" redirects to after login. Values are route paths
// without the leading slash.
export const HOME_VIEWS = ['contacts', 'calendar', 'tasks', 'notes', 'journals'] as const;

export type SortBy = (typeof SORT_BY)[number];
export type SortDir = (typeof SORT_DIR)[number];
export type ContactSubtitleField = (typeof CONTACT_SUBTITLE_FIELDS)[number];
export type ContactColumn = (typeof CONTACT_COLUMNS)[number];
export type MapService = (typeof MAP_SERVICES)[number];
export type DarkMode = (typeof DARK_MODES)[number];
export type TaskLayout = (typeof TASK_LAYOUTS)[number];
export type NotesView = (typeof NOTES_VIEWS)[number];
export type JournalsView = (typeof JOURNALS_VIEWS)[number];
export type CalendarTaskDate = (typeof CALENDAR_TASK_DATES)[number];
export type CalendarLayerToggle = (typeof CALENDAR_LAYER_TOGGLE)[number];
export type ContactQuickActions = (typeof CONTACT_QUICK_ACTIONS)[number];
export type CalendarDefaultView = (typeof CALENDAR_DEFAULT_VIEWS)[number];
export type WeekStart = (typeof WEEK_STARTS)[number];
export type TimeFormat = (typeof TIME_FORMATS)[number];
export type HomeView = (typeof HOME_VIEWS)[number];

// ── Collections ───────────────────────────────────────────────────────────────

export interface AddressBook {
  id: string;
  url: string;
  displayName: string;
  description: string;
  /** Resolved display color. null = no color preference (gray/default styling). */
  color: string | null;
  /** true = color was auto-generated from the address book ID; false = user-set or user-removed. */
  colorIsAuto: boolean;
  ctag: string;
  syncToken: string;
}

export interface Calendar {
  id: string;
  url: string;
  displayName: string;
  description: string;
  color: string;
  ctag: string;
  syncToken: string;
  components: string[]; // ['VEVENT', 'VTODO', …]
  timezone: string;
}

export interface CreateAddressBookRequest {
  displayName: string;
  description?: string;
}

export interface UpdateAddressBookRequest {
  displayName: string;
  description?: string;
  /** null = reset to auto; 'none' = remove color (gray); '#RRGGBB' = custom color. Absent = no change. */
  color?: string | null;
}

export interface CreateCalendarRequest {
  displayName: string;
  description?: string;
  color: string;
  components: string[];
}

export interface UpdateCalendarRequest {
  displayName: string;
  description?: string;
  color: string;
}

// ── Contacts ──────────────────────────────────────────────────────────────────

export interface VCardPhone {
  value: string;
  types: string[];
  preferred: boolean;
  // Opaque id of the stored vCard line this was read from (set by the server on
  // read). Send it back unchanged so a save edits that line in place and keeps what
  // isn't modeled here (its group, other parameters). Absent on a new item.
  key?: string;
}

export interface VCardEmail {
  value: string;
  types: string[];
  preferred: boolean;
  key?: string; // see VCardPhone.key
}

export interface VCardAddress {
  types: string[];
  street: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
  preferred: boolean;
  key?: string; // see VCardPhone.key
}

export interface VCardName {
  prefix: string;
  given: string;
  middle: string;
  family: string;
  suffix: string;
}

export interface VCardCustomField {
  property: string; // raw property name, e.g. "X-SIGNAL"
  value: string;
  parameters: Record<string, string>;
  key?: string; // see VCardPhone.key
}

export interface ContactJson {
  uid: string;
  version: string; // '3.0' | '4.0'
  name: VCardName;
  fullName: string;
  nickname: string;
  organization: string;
  title: string;
  phones: VCardPhone[];
  emails: VCardEmail[];
  addresses: VCardAddress[];
  urls: string[];
  birthday: string | null; // ISO date string
  anniversary: string | null;
  note: string;
  photo: string | null; // base64 data URI or external URL
  customFields: VCardCustomField[];
  /** CATEGORIES, shown as tags. Stored lines are edited in place on save. */
  categories: string[];
}

export interface Contact {
  id: string; // url-safe identifier derived from the DAV URL
  url: string;
  etag: string;
  addressBookId: string;
  data: ContactJson;
}

// ── Events ────────────────────────────────────────────────────────────────────

// AUDIO and NONE are only ever read from other clients and written back as they
// came; the forms create DISPLAY and EMAIL. NONE (RFC 9074) is a placeholder that
// means "no alert": Apple Calendar writes one to suppress its default alerts.
export type AlarmAction = 'DISPLAY' | 'EMAIL' | 'AUDIO' | 'NONE';

export interface AlarmJson {
  action: AlarmAction;
  trigger: string; // ISO 8601 duration (e.g. "-PT15M") or absolute UTC instant (ISO 8601)
  description: string;
  // What a relative trigger counts from: the start (DTSTART) or the end (DTEND/DUE).
  // Absent means START, the RFC 5545 default; ignored for absolute triggers.
  related?: 'START' | 'END';
  // Opaque id of the stored VALARM this alarm was read from (set by the server on
  // read). Send it back unchanged so a save edits that VALARM in place and keeps
  // what AlarmJson doesn't model (UID, ACKNOWLEDGED, ATTACH, X- properties, …).
  // Absent on a new alarm.
  key?: string;
}

export interface AttendeeJson {
  email: string;
  name: string;   // CN parameter; empty string if absent
  partstat: string; // ACCEPTED | DECLINED | TENTATIVE | NEEDS-ACTION | DELEGATED | …
  role: string;   // CHAIR | REQ-PARTICIPANT | OPT-PARTICIPANT | NON-PARTICIPANT | …
}

export interface RecurrenceRule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval?: number;
  count?: number;
  until?: string; // ISO date
  byDay?: string[];
  byMonthDay?: number[];
  byMonth?: number[];
  raw: string; // full RRULE string for round-tripping
}

export interface EventJson {
  uid: string;
  summary: string;
  description: string;
  location: string;
  start: string; // ISO datetime
  end: string;
  allDay: boolean;
  tzid: string | null; // original TZID from DTSTART
  recurrenceRule: RecurrenceRule | null;
  recurrenceId: string | null; // set on exception instances
  alarms: AlarmJson[];
  attendees: AttendeeJson[];
  calendarId: string;
  color: string | null; // per-event color override if present
}

export interface CalendarEvent {
  id: string;
  url: string;
  etag: string;
  calendarId: string;
  data: EventJson;
}

// ── Contact write request/response shapes ─────────────────────────────────────

export interface CreateContactRequest {
  addressBookId: string;
  data: ContactJson;
}

export interface UpdateContactRequest {
  data: ContactJson;
  etag: string;
  // Move the contact to this address book as part of the save. Absent or the
  // contact's own address book: an ordinary update.
  addressBookId?: string;
}

export interface ContactWriteResponse {
  id: string;
  url: string;
  etag: string;
  addressBookId: string;
  data: ContactJson;
}

export interface ImportContactsRequest {
  vcf: string; // raw .vcf file content
}

export interface ImportContactsResponse {
  imported: number;
  failed: number;
}

// ── Event write request/response shapes ───────────────────────────────────────

export interface CreateEventRequest {
  data: EventJson;
}

export type RecurrenceScope = 'this' | 'following' | 'all';

export interface UpdateEventRequest {
  data: EventJson;
  etag: string;
  scope?: RecurrenceScope;
  oldCalendarId?: string;
}

export interface DeleteEventRequest {
  etag: string;
  calendarId: string;
  scope?: RecurrenceScope;
  recurrenceId?: string;
  allDay?: boolean;
}

export interface EventWriteResponse {
  id: string;
  url: string;
  etag: string;
  calendarId: string;
  data: EventJson;
  // Populated for scope="following": the newly-created continuation event
  continuation?: EventWriteResponse;
}

// ── Sync request / response shapes ───────────────────────────────────────────

export interface SyncAddressBookRequest {
  id: string;
  syncToken: string;
}

export interface SyncCalendarRequest {
  id: string;
  syncToken: string;
}

export interface CollectionSyncRequest {
  addressbooks: SyncAddressBookRequest[];
  calendars: SyncCalendarRequest[];
}

export interface AddressBookSyncResult {
  id: string;
  syncToken: string;
  changed: Contact[];  // added + modified contacts
  deleted: string[];   // IDs of deleted contacts
  // True when the server rejected our sync token and `changed` is therefore the
  // whole collection rather than a delta. Clients must replace, not merge.
  full: boolean;
}

export interface CalendarSyncResult {
  id: string;
  syncToken: string;
  dirty: boolean;  // true if any events were added, modified, or deleted
}

export interface CollectionSyncResponse {
  addressbooks: AddressBookSyncResult[];
  calendars: CalendarSyncResult[];
}

// ── Sync cache ────────────────────────────────────────────────────────────────

export interface SyncWorkerHealth {
  running: boolean;
  lastRunAt: string | null; // ISO timestamp or null
  consecutiveErrors: number;
}

// ── Tasks ─────────────────────────────────────────────────────────────────────

export interface TaskRelation {
  relatedUid: string;
  reltype: string; // 'PARENT' | 'CHILD' | 'UNKNOWN'
}

export interface TaskJson {
  uid: string;
  summary: string;
  description: string;
  status: string | null;        // NEEDS-ACTION | IN-PROCESS | COMPLETED | CANCELLED
  priority: number | null;      // 1–9 per RFC 5545; null = no priority
  dtstart: string | null;       // ISO datetime
  due: string | null;
  completed: string | null;
  percentComplete: number | null;
  lastModified: string | null;  // ISO datetime from LAST-MODIFIED
  categories: string[];
  relations: TaskRelation[];
  collectionUrl: string;
  alarms: AlarmJson[];          // VALARM components, in list responses too; [] on a write removes them all
  rrule: string | null;         // raw RRULE string; editable via the recurrence editor
  recurringInstance?: boolean;  // true when this task is a completed history copy of a recurring task
}

export interface Task {
  uid: string;
  etag: string;
  collectionUrl: string;
  collectionId: string;  // last path segment of collectionUrl; matches Calendar.id
  data: TaskJson;
  /**
   * The due date an active recurring task without a DUE is shown with: its start,
   * or today in the request's zone when it has none; null for any other task.
   * Display only. data.due stays the task's real DUE, so a write never saves this.
   */
  fallbackDue: string | null;
}

export interface TasksResponse {
  tasks: Task[];
  total: number;
}

export interface TasksQueryParams {
  status?: string;                                              // NEEDS-ACTION | IN-PROCESS | COMPLETED | CANCELLED | active
  category?: string;
  due?: 'overdue' | 'today' | 'this_week' | 'no_due_date';
  priority?: 'high' | 'medium' | 'low' | 'none';
  q?: string;
  sort?: 'summary' | 'due' | 'priority' | 'category' | 'modified';
  order?: 'asc' | 'desc';
  collections?: string;  // comma-separated collection URLs
  tz?: string;           // IANA zone that "today" / "this week" are measured in (default UTC)
}

// ── Task write request/response shapes ───────────────────────────────────────

export interface CreateTaskRequest {
  data: TaskJson;
}

export interface UpdateTaskRequest {
  data: TaskJson;
  etag: string;
}

export interface TaskWriteResponse {
  uid: string;
  url: string;
  etag: string;
  collectionId: string;
  collectionUrl: string;
  data: TaskJson;
  childMoveErrors?: Array<{ uid: string; error: string }>;
}

export interface DeleteTaskResponse {
  childErrors?: Array<{ uid: string; error: string }>;
}

/** A completed task found via server-side archive search (not in the local cache). */
export interface ArchivedTask {
  uid: string;
  etag: string;
  url: string;           // full DAV object URL — required for the restore PUT
  collectionUrl: string;
  collectionId: string;
  data: TaskJson;
}

export interface ArchivedTasksResponse {
  tasks: ArchivedTask[];
}

export interface RestoreArchivedTaskRequest {
  url: string;
  etag: string;
  collectionUrl: string;
}

// ── Notes and Journals ────────────────────────────────────────────────────────

// Both Notes (undated VJOURNAL) and Journals (dated VJOURNAL) share this type.
// The presence of dtstart is the sole discriminator: null = note, non-null = journal.
export interface NoteJson {
  uid: string;
  summary: string;
  description: string;
  dtstart: string | null;        // null → note; ISO date string → journal
  lastModified: string | null;
  categories: string[];
  relations: TaskRelation[];     // RELATED-TO entries; preserved on round-trip
  collectionUrl: string;
}

export interface Note {
  uid: string;
  etag: string;
  collectionUrl: string;
  collectionId: string;          // last path segment of collectionUrl
  data: NoteJson;
}

export interface NotesResponse {
  notes: Note[];
  total: number;
}

export interface NotesQueryParams {
  category?: string;
  q?: string;
  sort?: 'summary' | 'created' | 'modified' | 'category';
  order?: 'asc' | 'desc';
  collections?: string;          // comma-separated collection URLs
}

// ── Note write request/response shapes ────────────────────────────────────────

export interface CreateNoteRequest {
  data: NoteJson;
}

export interface UpdateNoteRequest {
  data: NoteJson;
  etag: string;
}

export interface NoteWriteResponse {
  uid: string;
  url: string;
  etag: string;
  collectionId: string;
  collectionUrl: string;
  data: NoteJson;
}

// ── Journals query / response shapes ─────────────────────────────────────────

// Journals are dated VJOURNAL entries (dtstart present).
// They share the Note / NoteJson data shape — dtstart is always non-null here.
export interface JournalsQueryParams {
  category?: string;
  q?: string;
  sort?: 'summary' | 'created' | 'modified' | 'journal_date' | 'category';
  order?: 'asc' | 'desc';
  collections?: string;       // comma-separated collection URLs
  from?: string;              // YYYY-MM-DD — inclusive lower bound on DTSTART (calendar view, milestone 9)
  to?: string;                // YYYY-MM-DD — inclusive upper bound on DTSTART (calendar view, milestone 9)
}

export interface JournalsResponse {
  journals: Note[];
  total: number;
}

// ── Global search ─────────────────────────────────────────────────────────────

export type SearchResultType = 'task' | 'note' | 'journal' | 'event';

export interface GlobalSearchResult {
  type: SearchResultType;
  uid: string;
  summary: string;
  /** First ~120 chars of description; empty string if none. */
  snippet: string;
  categories: string[];
  /** due for tasks, dtstart for journals/events, null for notes */
  date: string | null;
  collectionId: string;
  collectionUrl: string;
  /** ISO datetime of event start — only set when type='event', for CalendarPage navigation. */
  eventStart?: string;
}

export interface GlobalSearchResponse {
  tasks: GlobalSearchResult[];
  notes: GlobalSearchResult[];
  journals: GlobalSearchResult[];
  events: GlobalSearchResult[];
}

// ── API error shape ───────────────────────────────────────────────────────────

export interface ApiError {
  error: string;
  statusCode: number;
  details?: string;
}
