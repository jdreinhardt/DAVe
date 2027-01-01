# AGENTS.md

Operational context for AI coding agents working on this project (Claude Code, Cursor, Codex, etc.). `CLAUDE.md` just imports this file. Read the "Codebase map" below before grepping around — it answers most "where does X live" questions without opening files.

## Project at a glance

**DAVe** is a self-hosted web client for CalDAV/CardDAV servers — contacts, calendar, tasks, notes, and journals in one SPA. It replaces InfCloud. It targets *standard* CalDAV/CardDAV and is tested against both **Baikal** and **Radicale**; server-specific behavior is a bug, not a feature.

Project docs:

- `docs/ARCHITECTURE.md` — how the pieces connect (request flow, session model, cache/sync model, data pipelines). Read it before any non-trivial backend work.
- `docs/ROADMAP.md` — planned features by release. The "what's next" list. Deliberately high-level: no implementation detail. When you finish a roadmap item, mark it done here.
- `docs/CONTRIBUTING.md` — human-facing setup and test instructions.
- `docs/examples/` — deployable reference configs. The test stacks mount these directly rather than keeping their own copies, so the suites test what the README tells users to deploy; only test secrets live in `test/stack/`.
- `README.md` — user-facing configuration and deployment, including reverse proxies and the optional OIDC sign-in setup.
- `SECURITY.md` — vulnerability reporting, the security-sensitive areas, and trade-offs accepted by design.
- `.env.example` — the authoritative list of env vars, with comments.

## Codebase map

```
packages/shared/src/index.ts   All API/domain types + settings enums. Both sides import from here.
packages/backend/src/
  server.ts                    Fastify bootstrap; registers all routes; serves frontend dist in prod
  config.ts                    Zod-validated env vars
  routes/                      One file per API area: auth, oidc, me, collections, contacts, events,
                               tasks, notes, journals, settings, search, sync, health
  lib/dav.ts                   ALL tsdav/DAV operations (large; search by function name);
                               assertDavTarget, authHeadersFor; writeFailure (one status per
                               failed write on every server); createThen (two-write operations)
  lib/davErrorReply.ts         replyDavError: a failed DAV write → the route's reply (403/404/
                               409/412 with a message, 5xx → 502 logged, 401 ends the session)
  lib/secureFetch.ts           Global fetch guard: no https→http downgrade of DAV requests
  lib/icaljs.ts                The one place ical.js is loaded (`ICAL`), with its DST offset
                               lookups made to follow RFC 5545 §3.3.5
  lib/ical.ts                  iCalendar parse/serialize/mutation; edits the stored component
                               in place, never rebuilds it
  lib/vtimezone.ts             VTIMEZONE text for an IANA zone, built from Intl (no tz database)
  lib/vcard.ts                 Hand-rolled vCard 3.0/4.0 parser + serializer
  lib/entryParser.ts           Raw ICS → cache-row shape for tasks/notes/journals
  lib/routeUtils.ts            Cache-row → API JSON helpers shared by task/note/journal routes
  lib/crypto.ts                AES-256-GCM credential encryption
  lib/timeZone.ts              Days and wall times in a user's zone (the client's `tz`): task
                               filters, recurring due fill-in, roll-forward
  lib/oidc.ts                  OIDC relying party (openid-client); routes/oidc.ts = login + callback
  db/index.ts                  sessions.sqlite: sessions, user_settings, address_book_colors
  db/cache.ts + cacheOps.ts    cache.db: entries, entry_categories, entry_relations, collection_sync
  services/session.ts          Session CRUD
  services/collectionResolver.ts  Maps a client-supplied collection URL to one this session owns
  services/cacheSync.ts        Initial + incremental collection sync into the cache
  workers/syncWorker.ts        Background poller (SYNC_INTERVAL_SECONDS) driving cacheSync
  plugins/session.ts           Auth plugin — decrypts creds, attaches session to request
packages/frontend/src/
  App.tsx                      react-router routes
  api/                         Typed fetch wrappers, one file per API area (client.ts = base,
                               plus isConflict / writeErrorMessage / bulkFailureNote for
                               showing why a write failed)
  pages/                       One page per view: Contacts, Calendar, Tasks, Notes, Journals,
                               Login, AppLayout (shell: sidebar, topbar, bottom nav)
  components/                  Modals, forms, detail panes; TaskGantt.tsx = gantt view;
                               HomeRedirect.tsx honors the default-page setting;
                               DatePicker.tsx = DateInput/DateTimeInput/TimeInput (desktop
                               picker, native on phones);
                               TimeZonePicker.tsx = searchable zone field; floating.ts =
                               shared popover positioning; Toast.tsx = shared toast (useToast;
                               Contacts uses it, the other views still have their own copy); SettingsModal.tsx + AboutPane.tsx
                               = settings (opens on the current view's section) and About
  contexts/                    Settings (server-persisted), CollectionVisibility, MobileHeader,
                               ContactDrag, NoteDrag
  hooks/                       useIsMobile, useHotkey, useSyncCollections, useViewNavItems,
                               useDateFormat (week-start, clock + time zone settings, resolved)
  lib/                         gantt.ts (gantt layout math, quick-add helpers), calendarLayers.ts
                               (task/journal overlay on FullCalendar; shownDue, taskDropData),
                               dateFormat.ts (date/time formatting and parsing), timeZone.ts
                               (display zone, luxon; rruleUntilDate), calendarViews.ts (custom
                               FullCalendar views: the Agenda),
                               alarms.ts (reminder drafts, defaults and labels for both the
                               event and task forms), contactList.ts (contact list sorting,
                               grouping and column values), utils.ts
packages/frontend/vite-plugins/ Vite plugins run at build time: thirdPartyLicenses.ts writes
                               third-party-licenses.{json,txt} from the modules actually bundled,
                               plus LICENSE.txt (the root LICENSE; the build fails without it)
packages/frontend/public/      favicons, home-screen icons, manifest.webmanifest (generated
                               from assets/dave-logo.svg by `npm run gen:icons`; outputs committed)
assets/                        Master logo SVG
test/                          Test stacks + the e2e suite (unit and integration specs live
                               in packages/*/src/__tests__; integration needs these stacks)
  e2e/                         Playwright specs; auth.setup.ts logs in once, specs share the session
  compose/                     Test stacks: baikal, radicale, baikal-oidc, radicale-oidc (.yml)
  stack/                       Their seed scripts, OIDC cert generator, mock-provider users,
                               Baikal OIDC test secret, e2e-oidc-app.sh
scripts/                       seed.sh (dev), gen-icons.sh, demo/screenshot capture,
                               diagnose/timing helpers (see package.json "diagnose:*")
.github/workflows/             ci.yml (PR checks), docker-publish.yml (gated image publish),
                               codeql.yml (code scanning, fork PRs included)
```

**Two data paths — know which one you're on:**

1. **Contacts + calendar events** are proxied live: route → `lib/dav.ts` → DAV server. No local storage.
2. **Tasks + notes + journals** are served from the local SQLite cache (`cache.db`), kept current by the background sync worker. Writes go DAV-first, then upsert the cache. The cache is disposable — it can always be rebuilt from the server.

Notes and journals are both VJOURNAL components in the same collections; a **journal has a DTSTART, a note does not** (`dtstart_present` in the cache). That one bit is the entire distinction.

Settings are persisted server-side (`user_settings` table) via `/api/settings` and hydrated into the frontend `Settings` context; add new settings in `packages/shared` (enum + type), the settings route, and the context.

## Common commands

Requires Node 26 (the project uses the built-in `node:sqlite`). CI and the Docker images use Node 26, and `engines` in the root `package.json` says so; it's the only version the suites run on. Integration and e2e suites also need Docker + Docker Compose.

```
npm ci                            # install all workspaces exactly as locked (use this to verify)
npm install                       # only when you intend to change dependencies / the lockfile
npm run dev                       # backend :3000 (tsx watch) + Vite :5173 (proxies /api)
npm run build                     # backend tsup + frontend tsc + vite build
npm start                         # production run of the build (requires .env; reads it via --env-file)
npm test                          # all unit tests (backend + frontend)
npm run lint                      # eslint (packages/*/src only)
npm run typecheck                 # tsc --noEmit, per workspace

npm run stack:baikal              # Baikal test stack on :8801 (seeded testuser/testpass)
npm run stack:radicale            # Radicale test stack on :8802 (seeded)
npm run stack:oidc                # trusted-header Radicale :8803 + Baikal :8804 (generates a test cert)
npm run test:integration:all      # integration suite against both servers, plus OIDC/remote-user
npm run test:integration:oidc     # remote-user integration only (needs stack:oidc)
npm run test:e2e                  # Playwright (app must be running, with RATE_LIMIT_MAX=10000);
                                  # test:e2e:all for both servers
npm run stack:down                # tear down all test stacks
```

## Verifying a change

**Before declaring any task done**, run what CI's gate runs, in this order:

```
npm ci && npm run lint && npm run typecheck && npm test && npm run build
```

`npm ci` catches a `package.json`/`package-lock.json` mismatch; `build` catches a broken frontend build, which the unit tests don't. All of it must pass; never skip, delete or weaken a test to get there.

CI does **not** run the integration or e2e suites, and `npm run lint`/`typecheck` don't cover `test/` or `scripts/`. When a change touches DAV interaction, sync, auth, or a user-visible flow, run the relevant suites locally against **both** Baikal and Radicale, and say which ones you ran.

When a change touches backend imports from `@dave/shared` or `packages/backend/tsup.config.ts`, also check that `from "@dave/shared"` is absent from `packages/backend/dist/server.js` (see Gotchas).

## Conventions

- **Language:** TypeScript everywhere, `strict: true`. No `any` without a comment justifying it (eslint enforces `no-explicit-any`).
- **Style:** prettier, configured in `.prettierrc` (single quotes, width 100, trailing commas); eslint config is `eslint.config.js`. Formatting isn't checked in CI, so format the code you touch. Markdown docs aren't prettier-formatted; don't reformat them wholesale.
- **Commits:** Conventional Commits (`feat:`, `fix:`, `chore:`, `refactor:`, `test:`, `docs:`). Subject in imperative mood, under 72 chars. Body explains *why*, not *what*. Don't knowingly commit code in a broken state: lint, typecheck and tests should pass at every commit.
- **Branches:** `main` is stable and releasable; `next` is the long-lived integration/testing branch. `feat/short-description` branches come off `next` and PR back into it. `fix/short-description` branches come off `next` and PR into `next` too, and ship with the next release. Only a fix that can't wait for the release comes off `main` and PRs into `main`; then `main` is merged back into `next` immediately so the fix isn't lost (a fast-forward of `next` when it has nothing of its own). Making existing, partial behavior consistent across the app is a `feat`, not a `fix`. `chore/short-description` is for work that is neither a feature nor a fix — file moves, version bumps, dependency batches, tooling and docs housekeeping; it comes off `next` and PRs into `next` like a feature. Every change into `main` or `next` goes through a PR, including version bumps, back-merges and small docs fixes; the one exception is that fast-forward. Don't merge to either branch with failing lint/tests.
- **Releases:** version bumps and release prep happen on `next`, in a `chore/` branch. When `next` is ready, merge it into `main` with a merge commit (never squash — it makes the branches diverge) and tag `vX.Y.Z` on `main`. Pre-release testing builds are tagged `vX.Y.Z-rc.N` from `next`.
- **Images:** `docker-publish.yml` publishes `:latest` from `main`, `:next` from `next`, and `:vX.Y.Z` / `:vX.Y.Z-rc.N` from tags of exactly that shape. `:latest` stays on `main` — existing deployments pull it. A version tag also gets a **draft** GitHub release (pre-release for rc tags) with generated notes once its image is published; a person adds the highlights and publishes it. Never have it publish automatically.
- **Tests:** anything load-bearing gets a test — vCard/iCal conversion, ETag handling, RRULE expansion, timezone round-tripping, session lifecycle, sync-token handling, and every security guard (a guard without a test is one refactor from gone). Don't pad coverage with trivial tests.
- **Comments:** explain non-obvious *intent*. Don't restate the code in prose.

## License constraints

The project is **AGPL-3.0-only**. This shapes dependency choices:

- Every new runtime dependency must be AGPL-compatible: MIT/ISC/BSD/Apache-2.0/MPL-2.0 are fine; proprietary or commercially-licensed packages are not. Check the license before adding, not after.
- **FullCalendar premium plugins are off the table** (resource timeline, scheduler, etc. are commercial). If a feature needs premium-plugin behavior, build it custom — the gantt view (`TaskGantt.tsx` + `lib/gantt.ts`) is the precedent.
- `ical.js` is MPL-2.0: fine as a dependency, but if its source files are ever vendored and modified, those files stay MPL. That's one reason `lib/icaljs.ts` fixes its DST lookups with a runtime override instead of a patch.
- The login page and Settings → About link to the source repo; AGPL §13 requires that offer to network users. Don't remove either.
- Bundled third-party licenses are listed in Settings → About from `third-party-licenses.json`, which the build generates (`packages/frontend/vite-plugins/thirdPartyLicenses.ts`). Nothing to maintain by hand; a new dependency shows up on the next build. The same plugin ships the root `LICENSE` as `/LICENSE.txt`, which is why `.dockerignore` and the Dockerfile let that one file in.

## Library hard rules

These decisions are made; don't relitigate them mid-task.

- **`tsdav`** owns CalDAV/CardDAV transport. Don't hand-roll PROPFIND/REPORT XML. If you hit a tsdav bug, wrap around it; don't replace it.
- **`ical.js`** is the iCalendar parser. One parser, not two. Import `ICAL` from `lib/icaljs.ts`, never `require('ical.js')` directly: that module loads it (via `createRequire`; it has no ESM build) and installs the DST override before anything reads a time. A test fails if any other module loads ical.js.
- **vCard parsing is hand-rolled** in `lib/vcard.ts` (the `vcard4` library couldn't handle the vCard 3.0 that real servers emit). Extend the existing parser; don't add a vCard library.
- **FullCalendar** owns the calendar view. Don't render events with custom DOM — task/journal overlays are done with CSS classes (see `lib/calendarLayers.ts` and `.dave-task-tile` in `index.css`).
- **FullCalendar is not used for the gantt view** — `TaskGantt.tsx` + `lib/gantt.ts` are custom, deliberately.
- **`pica`** does photo resizing. Canvas-native scaling is too soft for photos.
- **`@tanstack/react-query`** owns server state on the frontend. No hand-rolled fetch-and-setState for API data.

## Gotchas

- **ETags everywhere.** Every PUT/DELETE must honor `If-Match` with the ETag **the client loaded**. Treat 412 Precondition Failed as an expected case to handle, not an edge case. A write that re-reads the stored copy to edit it must not send the ETag it just read: that silently overwrites whatever another client changed in between. When the first write goes to a new URL (a move, a "this and following" split), `If-Match` can't protect the original, so `assertEtagCurrent` compares the client's ETag with the stored copy's before anything is written (ignoring the `W/` a compressing proxy adds).
- **Two writes are never atomic.** An operation that creates one object and changes another goes through `createThen` in `lib/dav.ts`: create the new object first, then change the original. If the server refuses the second write (4xx), the new object is deleted again; after a 5xx or network error it's kept, because the write may have landed. The worst case is a duplicate, never a loss.
- **Failed DAV writes.** `writeFailure` in `lib/dav.ts` gives every failed write one status whatever the server said (see "No server-specific branches"), and routes answer with `replyDavError` (`lib/davErrorReply.ts`). Don't map DAV statuses in a route. The frontend shows the server's message with `writeErrorMessage` / `isConflict` from `api/client.ts`.
- **Round-trip fidelity.** Both vCard and iCalendar carry properties this app doesn't render. Read → mutate → write must preserve unknown fields and parameters. Don't drop what you don't recognize. Saves edit the stored component in place and change only what the JSON carries and what actually changed: events fetch the stored ICS before every save, tasks and journals edit the cached raw ICS, and contacts fetch the stored vCard (`serializeVCard(data, stored)`; list items are matched by their `key`). Moves and a recurring task's completed copy start from the raw ICS too, never from JSON. Alarms are matched by `AlarmJson.key`: an unchanged VALARM is kept as stored, and an edited one changes only `ACTION`/`TRIGGER`/`DESCRIPTION` (`applyAlarms`). On a task save an absent `alarms` keeps the stored VALARMs; `[]` removes them all.
- **Timezones.** Store original `TZID` + `VTIMEZONE` unchanged. An unchanged date isn't rewritten at all, and a changed one keeps its form: a TZID value is written as wall time in that zone, floating stays floating, UTC stays UTC. Display in the user's zone: the time zone setting, which defaults to the browser's. If you find yourself rewriting timezone data on save, stop — that's the wrong path. The one thing DAVe adds is a missing VTIMEZONE: RFC 7809 lets a server leave out standard zones, and ical.js resolves a TZID only through the file's own VTIMEZONE, so `addMissingTimezones` builds one (`lib/vtimezone.ts`, from Intl) right after every parse and before every write. Without it a bare TZID is read in the server process's zone. New zoned events get one the same way. A generated one opens with the offset in force on 1 January of its first year, so dates before the zone's first change have an offset in the file. Only IANA names can be built; any other TZID without its VTIMEZONE still falls back to UTC.
- **DST changes follow RFC 5545 §3.3.5, not ical.js.** A wall time in the repeated hour of a fall-back change is the first one, and one in the skipped hour of a spring-forward change takes the offset from before the gap. ical.js 2.2.1 gets both wrong on read and converts instants into a zone wrongly near a change on write, so `lib/icaljs.ts` overrides `Timezone#utcOffset` and writers put instants into a zone with `instantInZone`, never `convertToZone`. Both use the file's own VTIMEZONE; before its first change, that change's TZOFFSETFROM (ical.js uses 0). Clients built on ical.js (Thunderbird) show items in those hours an hour apart from DAVe. Changing how a cached column is read needs a `CACHE_VERSION` bump (see below).
- **"Today" and day boundaries come from the display zone, not the browser.** Use `lib/timeZone.ts` (`todayInZone`, `dateInZone`, `wallTimeInZone`/`wallTimeToIso`) or `calendarLayers.ts` (`dateOnly`, `applyNewDate`), never `new Date().toISOString().slice(0, 10)` (UTC's today) or `getDate()`/`getHours()` (the browser's zone). FullCalendar gets the zone through its `timeZone` prop and the `@fullcalendar/luxon3` plugin; without the plugin it shows a named zone's times as UTC. The backend has no zone of its own for a user: every task request (create, update, list, single-task GET) sends the display zone as `?tz=` (`tzQuery` in `api/tasks.ts`), read with `zoneOrUtc`. It drives the `due` filters, the due filled in for a recurring task, and where a completed one rolls forward. Keep `tz` in a page's task-list query params: it's part of the React Query key, and without it changing the time zone setting doesn't refetch.
- **A series' references follow its DTSTART.** EXDATE, RDATE, exception RECURRENCE-IDs and RRULE UNTIL name occurrences by DTSTART's wall time, zone and value type (RFC 5545 §3.3.10, §3.8.4.4). An "edit all" or a split that changes the time, the zone, or all-day/timed rewrites them to match (`rebaseOccurrenceRefs`, `convertOccurrenceRefs` in `lib/ical.ts`); otherwise deleted occurrences come back and edited ones are lost. An exception's own DTSTART/DTEND are the user's edit and stay as written. An end date on a timed series is a UTC DATE-TIME at 23:59:59 on that day in the series' zone (`untilForStart`), never a DATE, which ical.js reads as that day's midnight. Older rules with a DATE UNTIL are read through their last day for expansion only; don't send the adjusted rule to the client, or the next save looks like a rule change and drops the exceptions.
- **Dates in the cache aren't API dates.** `entries.dtstart`/`due` store a DATE as UTC-midnight ms, indistinguishable from a DATE-TIME. API dates come from the ICS (`parseDateStringsFromIcs`, `parseDtstartFromVJournalIcs`): `YYYY-MM-DD` for a DATE, an ISO instant for a DATE-TIME. `msToIso(row.due)` is only a fallback; sent as an instant, an all-day date shows as the previous day west of UTC. Changing how `parseEntry` derives a column needs a `CACHE_VERSION` bump in `db/cache.ts` (see `docs/ARCHITECTURE.md`).
- **Task dates follow RFC 5545.** DTSTART and DUE have the same value type, and DUE is later than DTSTART (§3.8.2.3). A recurring task always keeps a date: DAVe never saves one with neither (create and update fill in today, the form refuses, the gantt won't unschedule it), and it adds a DUE only when the task has no dates or is created with a start in the past. An active recurring task without a DUE is shown by `Task.fallbackDue` (its start, or today). That's display only: `data.due` stays the real DUE and is never written back with the fallback. The frontend shows `shownDue`; drags use `chartedData` (gantt) and `taskDropData` (calendar); every other write sends `task.data`. Completing a recurring task rolls it to the first occurrence that hasn't started yet, where an all-day occurrence starts at midnight in the user's zone. Tasks another client stored differently are left as they are.
- **Reminders on all-day dates.** A relative trigger on a DATE counts from that day's midnight, so "15 minutes before" fires at 23:45 the night before. New reminders on all-day tasks and events default to 09:00 on the day (`PT9H`), and the forms show such triggers as a time on a day (`lib/alarms.ts`). A new task reminder counts from the due date (`RELATED=END`), or from the start when there's none; with neither date the form offers no reminder. Reminders another client wrote are labelled by when they fire and saved back unchanged.
- **Week start, clock and time zone are user settings.** Show times through `lib/dateFormat.ts` with the format from `useDateFormat()`, never `toLocaleString()`/`toLocaleTimeString()`, which ignore the 12/24-hour and zone choices; lay out weeks from its `firstDay`. Take dates and times with `DateInput`/`DateTimeInput`/`TimeInput` from `components/DatePicker.tsx`, not a raw `<input type="date">`: native pickers follow the OS and can't be told otherwise. Phones keep the native inputs, by design.
- **CORS / proxy.** All DAV traffic goes through the backend. The browser never talks to the DAV server directly. If you're tempted to add a CORS workaround, reconsider; the architecture exists specifically to avoid that.
- **No server-specific branches.** The integration and e2e suites run unchanged against Baikal and Radicale. If a test (or the app) needs to know which server it's talking to, that's a portability regression to fix, not accommodate. The known shape differences (path-served vs root-served base URL, shared vs distinct home sets, sync-token pruning, redirect/trailing-slash behavior, different statuses for the same refused write, a bare TZID served as stored or with a VTIMEZONE added) are handled generically in `lib/dav.ts`, `lib/ical.ts` and `services/cacheSync.ts`. `docs/ARCHITECTURE.md` "Server portability" lists them with what each server does.
- **Sync tokens expire.** Radicale prunes tokens after ~30 days; `cacheSync` handles `SyncTokenInvalidError` by clearing the collection's cache rows and re-syncing from scratch. Preserve that rebuild path when touching sync.
- **Basic auth only.** tsdav does not speak Digest — the DAV server must be configured for Basic auth or every request 401s. The one exception is OIDC mode (`OIDC_ISSUER_URL`), where sessions have `authMode: 'remote-user'` and DAV requests carry a trusted user header instead. OIDC never requires changes to a user's existing DAV server: the trusted-header endpoint is a second instance (see README "OIDC sign-in").
- **Value imports from `@dave/shared` in the backend.** `@dave/shared` has no build step (its exports point at raw `./src/index.ts`) and isn't installed in the pruned Docker runtime image. Type-only imports are erased at compile, but any runtime import (a `const`, function, enum) would stay a live `import ... from "@dave/shared"` in `dist/server.js` and the container would die at startup with `ERR_MODULE_NOT_FOUND`. `noExternal: ['@dave/shared']` in `packages/backend/tsup.config.ts` prevents that; keep it. Tests, typecheck and `npm run build` all pass without it because they resolve workspace source, so only the container reproduces the failure. To verify a bundle, check that `from "@dave/shared"` is **absent** from `dist/server.js` (don't grep for value strings, they collide with unrelated literals), and rebuild the image (`docker compose up --build`) to pick up config changes.

## Security invariants

These are enforced in code, and some fail silently if broken. `SECURITY.md` lists the areas where a regression is a vulnerability: credential handling, session lifecycle, the DAV proxy (SSRF / reaching another user's data), cross-user isolation, login rate limiting, and OIDC.

- **Credentials.** Encrypted with a key derived from `SESSION_SECRET` before storage (`lib/crypto.ts`). Never log them, never include them in error responses, never surface them in API output.
- **DAV auth headers come only from `authHeadersFor` in `lib/dav.ts`**, including the optional `DAV_REMOTE_USER_SECRET`. Never build them elsewhere, and never pass a browser-supplied header through — in OIDC mode the trusted user header is the whole identity.
- **Every DAV target goes through `assertDavTarget`**, which pins it to the configured server's origin and scheme.
- **Never hand a client-supplied collection URL to the DAV layer.** Resolve it with `services/collectionResolver.ts`, which returns a URL read back from this session's own collections. `assertDavTarget` alone proves only "somewhere on the server", and another user's collection is too.
- **`lib/secureFetch.ts` must stay the first import in `server.ts`.** tsdav captures `globalThis.fetch` when its module loads, so the downgrade guard only works if it is installed before anything reaches tsdav. Moving or lazy-loading that import disables it with no error; `secureFetch.test.ts` pins the ordering.
- **Production refuses unsafe OIDC config** (e.g. `OIDC_ISSUER_URL` without `TRUST_PROXY`). Keep startup checks like that fatal rather than downgrading them to warnings.
- **Data at rest.** `sessions.sqlite` holds encrypted credentials; `cache.db` holds calendar/contact content in plaintext. Neither, nor `.env`, `.dev-data/`, `data/` or `test/.oidc-certs/`, is ever committed or copied into an image.
- **Test secrets** committed in `package.json`, compose files or seed scripts must be obviously fake and say so (e.g. `…-not-for-production`). Never reuse one as a default in app code.

## Security posture

The project is pre-1.0 with a small user base. When weighing a hardening change, take the most secure option even if it breaks compatibility; don't hold back for migration cost. Breaking changes are acceptable before v1.0, but each one must be documented in the release notes or come with a clear path forward, even if that path is "delete the database and start fresh". From v1.0 on, stability matters more: breaking changes need a real migration path. Precedent: session-credential encryption moved from unsalted `SHA-256(SESSION_SECRET)` to HKDF-SHA256 with a per-record salt, and legacy ciphertexts are simply dropped on read, which just logs users out.

## Build and supply chain

- **Lockfile.** `package-lock.json` is the source of truth for what gets built. Commit it with every dependency change, never hand-edit it, and verify with `npm ci`, not `npm install`.
- **Docker build context is an allowlist** (`.dockerignore`): only the root manifests, `tsconfig.json` and `packages/` reach the builder, minus host `node_modules`/`dist`. If the image needs a new file, re-include it there deliberately; don't widen the allowlist to `.`.
- **CI workflows.** Keep `permissions:` least-privilege per job. Use `npm ci`. Never use `pull_request_target`, and never interpolate `${{ }}` expressions holding user-controlled values (branch/tag names, PR titles) directly into `run:` scripts; pass them through `env:`. No image is published without the `check` job passing. Pin any newly added action to a full commit SHA. Code scanning runs from `codeql.yml`, so GitHub's CodeQL default setup stays off (it skips fork PRs, and while on it rejects the workflow's results).
- **Vulnerable dependencies** are handled in manual, verified batches, one PR per batch. Don't add Dependabot auto-update config (`.github/dependabot.yml`); unreviewed PRs stacking up is the failure mode to avoid.
- **Prefer an in-range lockfile refresh or bumping the direct parent over npm `overrides`.** Overrides have broken `npm ci` here before. There are none today (the old `tsup > esbuild` one went when tsup 9 started depending on a patched esbuild itself); if one becomes unavoidable, verify it with a clean `npm ci`.
- **No upstream fix?** Flag it as accepted risk (and record it in `SECURITY.md`) instead of overriding it.

## Docs and optional modes

- **Default DAVe needs nothing beyond Basic auth against the user's existing DAV server.** When documenting OIDC/SSO or any other optional mode, say up front that its server-side changes apply only to that mode. Lead with a "you don't need this" callout, present the options with their tradeoffs (a comparison table works well), and prefer setups that leave the existing server untouched.
- **SSO direction.** The generic harness is trusted-header ("remote-user") mode, proven against Radicale and Baikal. Extend that path before inventing new auth modes. Rejected: storing per-user DAV passwords mapped to OIDC identities (a password vault) and DAVe auto-provisioning Baikal users. Deferred until there's a target server to test against: bearer-token "direct" mode (e.g. Stalwart, Nextcloud `user_oidc`), whose hard part is refresh tokens for the background sync worker.

## When to ask before acting

- The request adds scope beyond `docs/ROADMAP.md` or contradicts an architecture decision in `docs/ARCHITECTURE.md`. Surface the conflict first; don't silently pick a side.
- The change touches the auth/session layer, or any area listed under "Security invariants", in a non-trivial way.
- The change touches `.github/workflows/`, the `Dockerfile`, `.dockerignore`, or how images are tagged and published.
- A library swap is involved (see "Library hard rules").
- Tests would need to be deleted or weakened for a change to pass.

Anything else: proceed.
