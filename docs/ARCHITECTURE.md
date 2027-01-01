# Architecture

## Monorepo layout

```
packages/
  shared/       TypeScript types shared by frontend and backend
  backend/      Fastify server — DAV proxy, session management, REST API
  frontend/     React 19 SPA (Vite + Tailwind v4)
scripts/
  seed.sh                Populate dev Baikal with a test user + collections
  demo-seed.mjs          Fake-but-believable demo data for README screenshots
  screenshots.mjs        Playwright capture of docs/images (see file headers)
test/
  e2e/                   Playwright specs; auth.setup.ts signs in once and specs share the session
  compose/               Test stacks: baikal (8801), radicale (8802), and the OIDC
                         variants baikal-oidc (8804) and radicale-oidc (8803), seeded automatically
  stack/                 Seed scripts, OIDC cert generator and fixtures for those stacks
docker-compose.yml               Production (app only)
docker-compose.dev.yml           Dev stack (source bind-mounted)
playwright.config.ts        E2E test config
```

## Request flow

```
Browser (React SPA)
   │  JSON REST  /api/*
   ▼
Backend (Fastify)
   │  CalDAV/CardDAV  HTTP+XML
   ▼
DAV server (Baikal / Radicale)
```

The frontend never contacts the DAV server directly. All DAV traffic goes through the backend proxy. This removes the CORS problem and keeps credentials server-side.

## Backend layers

```
routes/              HTTP handlers — parse/validate input, call lib/services, return JSON
  auth, me           login/logout, current user
  collections        address books + calendars (list/create/update/delete, colors)
  contacts, events   live-proxied CardDAV/CalDAV reads and writes
  tasks, notes,      cache-backed reads; DAV-first writes (see "Two data paths")
  journals
  settings           per-user settings persisted in sessions.sqlite
  search             global search — cache for tasks/notes/journals, ranged DAV query for events
  sync               client-driven delta sync + initial cache seeding endpoints
  health             liveness probe
services/
  session.ts         CRUD for encrypted server-side sessions
  cacheSync.ts       initial + incremental collection sync into the cache
workers/
  syncWorker.ts      background poller (SYNC_INTERVAL_SECONDS) — runs cacheSync for
                     every collection already known to the cache, for each live session
lib/
  dav.ts             tsdav wrappers — all CalDAV/CardDAV operations
  davErrorReply.ts   replyDavError — a failed DAV write → the route's HTTP reply
  secureFetch.ts     global fetch guard against https→http downgrades (first import in server.ts)
  vcard.ts           vCard 3.0/4.0 parser + serializer (hand-rolled; no vCard library)
  icaljs.ts          loads ical.js once (ICAL) and overrides its DST offset lookups
  ical.ts            iCalendar parser + serializer + mutation helpers (ical.js)
  vtimezone.ts       VTIMEZONE text for an IANA zone, from Intl (no tz database bundled)
  timeZone.ts        days and wall times in the user's zone (from the client's `tz`)
  entryParser.ts     raw ICS → cache-row shape for tasks/notes/journals
  routeUtils.ts      cache-row → API JSON helpers shared by task/note/journal routes
  crypto.ts          AES-256-GCM encrypt/decrypt for credential storage
  oidc.ts            OIDC relying party (openid-client)
db/
  index.ts           sessions.sqlite — sessions, user_settings, address_book_colors
  cache.ts           cache.db schema — entries, entry_categories, entry_relations,
                     collection_sync (per-collection sync tokens)
  cacheOps.ts        prepared-statement helpers over cache.db
plugins/
  session.ts         Fastify plugin — authenticate request, attach session to context
config.ts            Zod-validated environment variables
```

## Two data paths

**Contacts and calendar events are proxied live.** Route handlers call `lib/dav.ts` directly; nothing is stored locally. The frontend drives freshness via `POST /api/sync` (below).

**Tasks, notes, and journals are served from a local SQLite cache** (`cache.db`). The DAV model (one HTTP round-trip per object) is too slow for list views, so:

- Reads query the `entries` table (filter/sort/search happens in SQL).
- Writes go **DAV-first**: the route PUTs/DELETEs on the server, then upserts the cache row from the server's response. A failed cache upsert is logged and tolerated — the worker will repair it.
- The background `SyncWorker` polls every `SYNC_INTERVAL_SECONDS`, running an incremental `sync-collection` REPORT per known collection. Initial seeding happens on first navigation to Tasks/Notes/Journals (via `/api/sync/tasks` and `/api/sync/notes`), not in the worker — so idle sessions generate no PROPFIND traffic.
- If the server rejects a stored sync token (`SyncTokenInvalidError` — Radicale prunes tokens after ~30 days), `cacheSync` clears that collection's rows and re-syncs from an empty token. This is the only correct rebuild path: a full REPORT lists current members but reports no deletions, so clearing first is what keeps gap-deleted objects out of the cache.
- Eviction: completed tasks older than `COMPLETED_TASK_RETENTION_DAYS` leave the cache (not the server); `MAX_CACHED_ENTRIES_PER_USER` hard-caps growth. The "Search Archived" toggle in Tasks reaches past the cache with a ranged DAV query (`DAV_ARCHIVE_SEARCH_MAX_AGE_DAYS`).
- The date columns (`entries.dtstart`, `due`) are for SQL filtering and sorting only. They hold a DATE as UTC-midnight ms, the same as a DATE-TIME at that instant, so they can't say whether a value was all-day. API responses take dates from the row's ICS instead (`parseDateStringsFromIcs`, `parseDtstartFromVJournalIcs`): `YYYY-MM-DD` for a DATE, an ISO instant for a DATE-TIME. Tasks, journals and search all do this.
- Sync re-parses an object only when its ETag changes, so a change to how `parseEntry` derives a column would leave old rows with old values. Bump `CACHE_VERSION` in `db/cache.ts` with such a change: on startup a `cache.db` below that version (SQLite `user_version`) is emptied, sync state included, and re-seeds on the next visit to Tasks/Notes/Journals.

The cache is disposable by design — deleting `cache.db` loses nothing; it rebuilds from the server.

**Notes vs journals:** both are VJOURNAL components living in the same collections. A journal has a `DTSTART`; a note does not (`dtstart_present` in the cache schema). That single bit is the entire distinction — the two route files differ only in that filter plus journal-specific date sorting.

## Session model

Sessions are stored in a local SQLite database (not on the DAV server). On login:

1. The backend makes a PROPFIND to the DAV server with the supplied credentials to verify they work.
2. If successful, the credentials are encrypted with AES-256-GCM (key derived from `SESSION_SECRET` via HKDF-SHA256 with a random per-record salt) and stored in the `sessions` table alongside a random session ID.
3. The session ID is set as an `HttpOnly; SameSite=Lax` cookie (also `Secure` when `TRUST_PROXY=1`).

On each authenticated request, the session plugin decrypts the stored credentials and creates a fresh `tsdav` client scoped to that request. Sessions use a sliding TTL (`SESSION_TTL_HOURS`, default 7 days) updated on every authenticated request.

**OIDC sessions.** With `OIDC_ISSUER_URL` set, step 1 is replaced by an authorization code flow (`routes/oidc.ts`, `lib/oidc.ts`): `/api/auth/oidc/login` stores state, nonce and the PKCE verifier in an encrypted, path-scoped, 10-minute cookie and redirects to the provider; `/api/auth/oidc/callback` exchanges the code, verifies the ID token and reads the username claim. The session is stored with `authMode: 'remote-user'` and no password, and `authHeadersFor` in `lib/dav.ts` then sends `DAV_REMOTE_USER_HEADER: <username>` instead of Basic auth on every DAV request, including the sync worker's — plus `DAV_REMOTE_USER_SECRET` in `DAV_REMOTE_USER_SECRET_HEADER` when configured, for a proxy in front of the DAV server to check. A discovery failure where the principal exists but has no home set (`cannot find homeUrl`) is reported as a missing account (`dav_no_account`), since servers that don't auto-provision principals — Baikal — fail that way for a provider user nobody created. Sessions without `authMode` predate OIDC support and are Basic.

## vCard pipeline

```
DAV server (vCard text)
  └─ parseVCard()      → ContactJson   (normalised TypeScript object)
        │
        │  edit in UI
        ▼
  serializeVCard(data, stored) → vCard text  (the stored vCard, edited in place)
  └─ PUT to the DAV server
  └─ GET it back → parseVCard() → ContactJson + ETag returned to the client
```

The parser handles vCard 3.0 and 4.0, line unfolding, escaped characters, grouped properties, and ENCODING=b (base64) photos. Non-standard properties (`X-…`) are exposed as `customFields`, and so are the standard ones offered as "other fields" (`OTHER_FIELD_PROPS`: GENDER, LANG, TZ, RELATED, IMPP, ROLE, EXPERTISE), each as its raw value and parameters; the frontend gives each a form of its own. Other standard properties the app doesn't model (GEO, KIND, MEMBER, …) aren't exposed at all. CATEGORIES is exposed as `categories` (shown as tags), merged from every CATEGORIES line the card has.

A save never rebuilds the vCard from `ContactJson`. `updateContact` fetches the stored copy, and `serializeVCard` changes only the fields `ContactJson` models that actually changed; every other line, its group (Apple's `item1.` labels) and its parameters are written back as stored. List items (phones, emails, addresses, custom fields) carry a `key`, a hash of the stored line they were read from, so an edited item replaces its own line and keeps that line's group and other parameters; items sent without one are matched by content. A removed item takes the `X-` lines of its group with it; removing only an Apple label (`X-ABLabel`) keeps the item it labels. Tags are edited line by line too: a CATEGORIES line keeps the tags still wanted and is rewritten only if it lost one, a line left with none is removed, and new tags join the first line kept; a save without `categories` (an older client) leaves them alone. A move (`moveContact`, a PUT carrying another `addressBookId`) writes the edited stored copy to the new address book and then deletes the original through `createThen`, and an import writes each card as given. Only a contact created in the app is built from `ContactJson`.

Every create, save and move then reads the card back from the server, and that copy, not the one sent, goes back to the client with its ETag. A server may rewrite a card as it stores it (Radicale re-serializes every one, changing parameter case and line order), and the list item keys must be hashes of the lines as stored, or the next save can't find its lines and edits them as new items, dropping their groups and labels. Not every server returns an ETag on PUT either, so the read-back is also where the ETag for the next `If-Match` comes from. It costs one GET per write. If the read fails, the response falls back to the card as sent.

## iCalendar pipeline

```
DAV server (iCal text)
  └─ parseIcalEvents()      → EventJson[]  (one entry per expanded occurrence)
        │
        │  edit in UI (the client keeps the event's ETag)
        ▼
  GET the stored copy       (404/410 here → 412: deleted elsewhere)
  serializeIcalEvent(event, storedIcs)
                            → the stored VCALENDAR, edited in place
  └─ PUT with If-Match: the client's ETag
```

Saves never rebuild a component from JSON. `serializeIcalEvent`, `serializeIcalTask` and `serializeIcalJournal` take the stored ICS and change only the properties the JSON carries whose values differ; everything else (ATTENDEE, ORGANIZER, X- properties, parameters, EXDATE/RDATE, the VTIMEZONEs) is left as it was. Tasks and journals edit the raw ICS from the cache, so they need no extra GET. A changed date keeps its form: wall time in its TZID, floating, or UTC; `DTEND` vs `DURATION` is kept.

**Time zones.** ical.js resolves a TZID only through a VTIMEZONE in the same file, and RFC 7809 lets servers leave standard zones out. `addMissingTimezones` runs right after every parse (events, tasks, journals, the cache's `parseEntry`) and before every write, adding a VTIMEZONE built by `lib/vtimezone.ts` for each IANA TZID that has none. New zoned events get one the same way. The VTIMEZONE carries the zone's current DST rules, with earlier transitions listed as RDATEs, so a series is right on both sides of a DST change in other clients too. It opens with the offset in force on 1 January of its first year, so a date before the zone's first change in range still has its own offset in the file; a zone with no change at all gets only that.

**Alarms.** `parseValarm` gives each VALARM an opaque `key` (`u:<UID>`, or a hash of its text). `applyAlarms`, used by events and tasks, keeps a VALARM the client sends back unchanged exactly as stored, changes only `ACTION`/`TRIGGER`/`DESCRIPTION` on an edited one (dropping `ATTACH`, and EMAIL's `ATTENDEE`/`SUMMARY`, if the action changed), builds new ones fresh and removes missing ones. Other alarm rules:
- An absolute trigger is returned as a UTC instant. A TZID is read in the item's zone, while a floating time or an unknown TZID is read as UTC.
- Every action is kept as read (`DISPLAY`, `EMAIL`, `AUDIO`, `NONE`). Apple's `ACTION:NONE` placeholders are hidden in the UI but saved back.
- A VALARM with no `TRIGGER` is invalid and is dropped on read. An unparseable trigger on write is a 400, never garbage.
- An alarm whose text is the item's old title is sent with empty text, so the server writes the new title and DAVe's own alarms follow a rename. Text another client wrote is kept.
- The forms show absolute triggers and compound durations (`-PT1H30M`) read-only and save them back unchanged.

Recurring event mutations use helpers in `lib/ical.ts`:
- `addExdate` — adds an EXDATE to exclude a single occurrence (scope=this delete)
- `injectException` — inserts or replaces a VEVENT RECURRENCE-ID override; RECURRENCE-ID takes the master DTSTART's form (zone, DATE vs DATE-TIME)
- `truncateRrule` — rewrites RRULE with an UNTIL before the cut and drops the EXDATEs, RDATEs and exceptions at or after it (scope=following delete/edit)
- `updateMasterVevent` — edits the master VEVENT in place, then keeps the series' references to its occurrences (EXDATE, RDATE, exception RECURRENCE-IDs, RRULE UNTIL) pointing at the same occurrences, so deleted ones stay deleted and edited ones stay attached. If the RRULE itself changed, exceptions are dropped instead.
  - Same value type (`rebaseOccurrenceRefs`): each reference is read as wall time in the original DTSTART's zone, moved by the change in DTSTART's wall time, and written in the new DTSTART's form (its TZID, UTC or floating). That's how the RRULE places occurrences, so a zone change that keeps 10:00 still rewrites every reference into the new zone. RDATEs move with the series; a PERIOD moves its start and end, and a duration stays.
  - All-day ↔ timed (`convertOccurrenceRefs`): RFC 5545 requires every reference to have DTSTART's value type. Each is taken to its day (in the original zone for a timed one), moved by the days DTSTART moved, and written as a DATE or as that day at the series' new time in its zone. A timed series' new start is anchored in wall time, never through the server process's zone.
  - An exception's own DTSTART/DTEND are the user's edit and stay as written, even in another zone or value type.
- `continuationIcs` — the new series of a "this and following" split: an "edit all" of the original with DTSTART at the split occurrence and a new UID. It carries the exceptions and EXDATEs after the split (rewritten like `updateMasterVevent`, including a zone or all-day/timed change), and lowers a `COUNT` by the occurrences left in the original.

**RRULE UNTIL.** The recurrence editor sends an end date as a DATE. On a timed series RFC 5545 §3.3.10 requires a DATE-TIME, and ical.js reads a DATE UNTIL as that day's midnight, which drops the last day's occurrences. So:
- On write, `untilForStart` makes a DATE UNTIL on a timed series 23:59:59 on that day in the series' zone, written in UTC (floating for a floating series). A series in UTC has no zone of its own, so a task's day is taken in the user's zone (`?tz=`) and an event's in UTC. An all-day series keeps a DATE.
- On read, rules saved before this (a DATE UNTIL on a timed series) are expanded through their last day by `readUntilAsEndOfDay`, for events and for task roll-forward. Only the expansion sees the adjusted rule. The rule sent to the client stays as stored, because a save that sends back a different rule counts as a rule change and drops the series' exceptions.
- An "edit all" moves UNTIL with the series (above): an end-of-day UNTIL stays at the end of its day, and any other one shifts by the whole change.
- A task's RRULE is rewritten only when the client changed it, so another client's exact UNTIL survives a save and doesn't move as the task rolls forward.
- The frontend shows a UTC UNTIL as its day in the display zone (`rruleUntilDate` in `lib/timeZone.ts`).

**Multi-write operations.** CalDAV can't make two writes atomic, so `lib/dav.ts` orders them to fail safe:
- A "this and following" split (`splitSeries`, for both edits and moves) checks the client's ETag, creates the continuation, then truncates the original with `If-Match`.
- A move (`relocateEvent`) checks the client's ETag, PUTs the new copy, then DELETEs the old one with `If-Match`.
- Both go through `createThen`: if the second write is refused (4xx) the original is provably unchanged, so the new object is deleted again; after a 5xx or a network error it's kept, because the write may have landed. The worst case is a duplicate, never a lost event. Truncating first and restoring on failure was rejected: a server that returns no ETag after a PUT (Baikal sometimes does) can't be restored safely.
- The ETag check (`assertEtagCurrent`) runs before the first write because that write goes to a new URL, where `If-Match` protects nothing. It compares weakly: a compressing proxy may mark a GET's ETag `W/` while the listing's stays strong.

**Write errors.** Servers answer the same refusal with different statuses (see "Server portability"). `writeFailure` in `lib/dav.ts` builds the error for every object write: a `no-uid-conflict` precondition → 409; a 404, 409, 410 or 412 → one Depth-0 PROPFIND on the parent collection, then 404 if it's gone, otherwise 412 (changed or deleted since the client loaded it); anything else passes through, so a refusal stays a 4xx for `createThen`. Routes reply with `replyDavError` (`lib/davErrorReply.ts`): 403/404/409/412 with a message the frontend shows (`writeErrorMessage` in `api/client.ts`), a 401 ends the session, and 5xx and network errors become a logged 502.

**DST changes.** RFC 5545 §3.3.5 reads a wall time in the repeated hour of a fall-back change as the first occurrence, and one in the skipped hour of a spring-forward change with the offset from before the gap. ical.js 2.2.1 reads both the other way, and its `convertToZone` picks the wrong side of a change when writing. `lib/icaljs.ts` fixes both without patching the library:
- It replaces `ICAL.Timezone.prototype.utcOffset`, the lookup every zoned read goes through (`toJSDate`, `compare`, recurrence expansion), with the RFC's rule.
- Writers (`timedProperty`, `setDateOrDatetime`, `apiValueToTime`) put an instant into a zone with `instantInZone` instead of `convertToZone`.
- Both work from the zone's change list in the file's own VTIMEZONE (an ical.js internal; `ical.dst.test.ts` fails if it changes), so non-IANA TZIDs work and the result matches what other clients read.
- An absolute alarm trigger with a TZID is read in the item's zone the same way.
- Before a VTIMEZONE's first change both lookups use that change's TZOFFSETFROM, as other clients do; ical.js uses 0. A VTIMEZONE DAVe generates starts a year before the event, and files from other clients may start late too (Apple's US zones start in 2007), so moving an event far back reaches that range. The stored VTIMEZONE isn't extended, so a summer date there, or one in a zone whose offset has since changed, is off from the zone's real history, the same way in DAVe and in other clients.

The write-side bug is fixed upstream (kewisch/ical.js@6c3534089) but not yet released. When an ical.js release has it, `instantInZone` can go back to `convertToZone`; the tests will confirm it. The read-side rule isn't fixed upstream, so that override stays. One trade-off: an instant in the *second* repeated hour can't be written as a TZID wall time, because the RFC gives that wall time to the first.

`ical.js` (Mozilla) is the underlying parser. Do not add a second iCal parser. Import `ICAL` from `lib/icaljs.ts` so the override is always installed first.

## Task dates

The rules for a task's DTSTART and DUE, and where they're enforced:

- **The user's zone.** Every task request sends the display zone as `?tz=`. The backend uses it (via `zoneOrUtc`, UTC when missing or invalid) for the `due` filters, the due it fills in, roll-forward, and the end of an RRULE's last day (see "RRULE UNTIL"). The server process's zone never matters.
- **RFC 5545 §3.8.2.3.** DTSTART and DUE have the same value type; the task form has one "All day" switch for both. DUE is later than DTSTART, so DAVe never writes a due equal to the start.
- **Recurring tasks always have a date.** A save never leaves a recurring task with neither DTSTART nor DUE: create and update fill in today in the user's zone, the form refuses the save, and the gantt won't unschedule one. A DUE is added only when a recurring task has no dates, or when it's created with a start in the past (today, at the start's time of day if it's timed).
- **The fallback due is display only.** An active recurring task without a DUE gets `Task.fallbackDue` in the API: its start, or today in the user's zone when it has none. `data.due` stays the real DUE, so writes never save the fallback. The list, filters and sorting, detail pane, calendar overlay and gantt show it (`recurringFallbackDue` on the backend, `shownDue` on the frontend). Search shows only the start: "today" next to a search result would read as a real due date. A drag is the user picking a date, so the gantt (`chartedData`) and calendar drops (`taskDropData`) may write it.
- **Roll-forward.** Completing a recurring task moves it to the first occurrence that hasn't started at the moment of completion (`computeNextOccurrence` with a `CompletionMoment`); an all-day occurrence starts at midnight in the user's zone. It must also come after the current occurrence. The completed occurrence is kept as a copy built from the raw ICS without RRULE/RDATE/EXDATE and VALARMs (`completedCopyBaseIcs`).
- Tasks another client stored against these rules are left as they are until the user changes the dates.

## Client sync model

`POST /api/sync` accepts per-collection sync tokens and returns a delta (changed + deleted items) using CalDAV `sync-collection` REPORT via tsdav. The frontend calls this on mount and after mutations to keep its contact/event state current. (Task/note/journal freshness is the backend cache's job — see "Two data paths".)

## Frontend structure

```
src/
  App.tsx          react-router route table; HomeRedirect resolves "/" to the
                   user's configured default page
  api/             typed fetch wrappers, one module per API area (client.ts = base fetch)
  pages/           one component per view — Contacts, Calendar, Tasks, Notes, Journals,
                   Login, and AppLayout (shell: sidebar, topbar, mobile bottom nav)
  components/      modals, forms, detail panes; TaskGantt.tsx renders the gantt view
  contexts/        Settings (server-persisted via /api/settings), CollectionVisibility,
                   MobileHeader, ContactDrag, NoteDrag
  hooks/           useIsMobile, useHotkey, useSyncCollections, useViewNavItems,
                   useDateFormat (week start, clock and time zone settings, resolved)
  lib/             gantt.ts (pure gantt layout math and quick-add helpers — unit-tested), calendarLayers.ts
                   (maps tasks/journals onto FullCalendar event inputs), dateFormat.ts,
                   timeZone.ts (display zone, `rruleUntilDate`), calendarViews.ts (the Agenda view),
                   alarms.ts (reminder drafts, defaults and labels), utils.ts
```

Server state is owned by `@tanstack/react-query`; UI state lives in contexts. The calendar view is FullCalendar; tasks and journals appear on it as derived event inputs (`lib/calendarLayers.ts`) styled with CSS classes rather than custom `eventContent` DOM. The gantt view is deliberately *not* FullCalendar — `lib/gantt.ts` computes the layout and `TaskGantt.tsx` renders it.

Settings are persisted per-user in the backend (`user_settings` table) and hydrated into the `Settings` context on login. Adding a setting touches three places: the enum/type in `packages/shared`, the settings route's validation, and the context.

In dev, Vite serves the frontend on :5173 and proxies `/api` to the backend on :3000. In production the backend serves the built frontend via `@fastify/static`, so the app is a single origin.

## Auth note

The server **must** be configured for **Basic auth** (not Digest). tsdav's auth layer uses Basic; Digest causes 401 failures.

- **Baikal** — the test seed script writes `dav_auth_type: 'Basic'` into `baikal.yaml`. A manual install requires switching this in the admin UI under Settings → WebDAV auth type.
- **Radicale** — `[auth] type = htpasswd` is Basic already; nothing to switch.

The exception is OIDC mode, where the DAV server authenticates by a trusted user header instead
(Radicale: `[auth] type = http_x_remote_user`; Baikal: `dav_auth_type: Apache` behind
`docs/examples/baikal-oidc/nginx.conf`). That server must be reachable only by DAVe — see
README "OIDC sign-in".

## Server portability

The runtime speaks standard CalDAV/CardDAV (RFC 4791 / 6352 / 6578) through tsdav and holds no
server-specific behavior. The integration and e2e suites run unchanged against both Baikal and
Radicale; if a test ever needs to branch on the server, treat that as a portability regression.

The servers do differ in what they answer, and the code absorbs each difference without
knowing which server it's on:

| Behavior | Baikal | Radicale | Handled by |
|---|---|---|---|
| New object in a collection that doesn't exist | 404 | 409, bare body | `writeFailure` |
| New object with a UID another object in the collection has | 201 (allowed) | 409 with `no-uid-conflict` | `writeFailure` |
| DELETE with `If-Match` of an object deleted elsewhere | 412 | 404 | `writeFailure` |
| A TZID whose VTIMEZONE isn't in the file | served as stored | VTIMEZONE added on GET | `addMissingTimezones` |
| GENDER on a vCard 3.0 card (not a 3.0 property) | stored as sent: `F;she/her` | stored as text: `F\;she/her` | `parseGender` (frontend) reads both |
| An event PUT into a tasks-only calendar | 403 | 201 (accepted) | — |
| Time-range REPORT on a series with both RRULE and RDATE | skips the series | returns it | — (server bug; seeds use RRULE + EXDATE) |

The last two rows matter for tests: a read-only collection can't be set up the same way on both
servers, so the 403 paths are unit-tested only, and integration seeds avoid RRULE + RDATE.

Two things are worth knowing when adding a third server:

- **Collection URLs are rebuilt, not remembered.** `listCalendars`/`listAddressBooks` return the
  hrefs PROPFIND gave us, but the read and write paths discard them and reconstruct
  `homeUrl + '/' + id + '/'` (see `collectionId` and the URL builders in `lib/dav.ts`). This holds
  for Baikal and Radicale, where collections are direct children of the home set, but it would break
  for shared or delegated collections living elsewhere. The task/journal paths already do the right
  thing by carrying absolute collection URLs.
- **Home sets are not necessarily distinct.** Radicale returns the same URL (`/<user>/`) for both
  `calendar-home-set` and `addressbook-home-set`, so calendars and address books are siblings in one
  collection. The listing code separates them by `resourcetype`, which is the only reliable
  discriminator — do not assume the two homes differ.
