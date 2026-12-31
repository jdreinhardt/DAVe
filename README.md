# DAVe — CalDAV/CardDAV Web Client

A self-hosted web client for CalDAV + CardDAV servers.
Tested against [Baikal](https://sabre.io/baikal/) and [Radicale](https://radicale.org/); it speaks
standard DAV and holds no server-specific behavior, so other servers may work but are unverified.

---

## Screenshots

All screenshots use seeded demo data (regenerate with `scripts/demo-seed.mjs` + `scripts/screenshots.mjs`).

| | | |
|---|---|---|
| **Calendar** ![calendar](docs/images/calendar.png) | **Contacts** ![contacts](docs/images/contacts.png) | **Tasks — list** ![tasks list](docs/images/tasks-list.png) |
| **Tasks — kanban** ![tasks kanban](docs/images/tasks-kanban.png) | **Tasks — gantt** ![tasks gantt](docs/images/tasks-gantt.png) | **Notes** ![notes](docs/images/notes.png) |
| **Journals** ![journals](docs/images/journals.png) | **Global search** ![search](docs/images/search.png) | **Mobile** ![mobile calendar](docs/images/mobile-calendar.png) |

---

## Quick start

You need an existing CalDAV/CardDAV server. Point `DAV_BASE_URL` at its DAV endpoint:

- **Baikal** — `https://baikal.example.com/dav.php`. Set **Basic auth** in Settings → WebDAV auth type.
  tsdav authenticates with Basic; leaving it on Digest fails every login with 401.
- **Radicale** — `http://radicale.example.com:5232` (served from the root, no path).
  Use `[auth] type = htpasswd`; Radicale speaks Basic out of the box.

Basic auth is a hard requirement. Digest is not supported. That one setting is the only change
DAVe needs on your server — nothing else in this README is required to get started.
[OIDC sign-in](#oidc-sign-in-optional) is an optional alternative with its own server setup.

```bash
git clone https://github.com/jdreinhardt/DAVe && cd DAVe

cp .env.example .env

# Update .env with correct DAV_BASE_URL and other
# adjustments for your environment
nano .env
```

### Docker

```bash
docker compose up -d
# Login at http://localhost:3000
```

### Node

Requires Node 26 or later.

```bash
npm install
npm run build
DATA_DIR="$PWD/data" npm start
# Login at http://localhost:3000
```

`npm start` reads `.env` via Node's `--env-file` and **fails to launch if `.env` does not exist** —
create it first (see above). `DATA_DIR` overrides the `/data` default, which a bare host usually
can't write to; alternatively set it in `.env`. The built frontend is found automatically
(`packages/frontend/dist`); set `FRONTEND_DIST` only to serve it from somewhere else.

For development setup (hot reload, dev Docker stack), see [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md).

---

## Features

### Contacts
- Alphabetized list with letter groupings, live search, and avatar display
- Full vCard detail view: name, phone, email, address, URL, birthday, anniversary, notes, custom `X-` fields
- Create, edit, and delete with ETag conflict detection
- Photo upload with mandatory crop step, high-quality resize via `pica`, stored as inline base64
- Import `.vcf` files (batch); export all or selected contacts
- Drag-and-drop contacts between address books
- Multi-select with bulk edit and bulk delete
- Merge duplicate contacts
- Per-address-book color customization (stored locally)

### Calendar
- Month, week, and day views via [FullCalendar](https://fullcalendar.io/)
- Create, edit, and delete events. An edit changes only what you changed, so what other clients wrote survives it: attendees, organizer, categories, `X-` properties, and alarm details such as sounds and dismissals
- Recurring events with a full RRULE editor; edit "this / this and following / all instances". Splitting a series ("this and following") keeps the occurrences you edited or deleted after the split, and if the split fails partway, the series is left whole. Changing a whole series' time, time zone, or all-day setting keeps its deleted and edited occurrences and its end date with it. A series runs through the end date you pick, including that day's occurrences
- Drag-to-move and drag-to-resize
- Multiple `VALARM` reminders per event (written as standards-compliant iCal so other clients fire them); on an all-day event a reminder is set as a time of day, 09:00 on the day by default
- Timezone handling: events display in your time zone (the browser's, unless you pick another in Settings → General); the original timezone is shown as a secondary line when it differs. A new event in a named zone carries that zone's full daylight-saving rules, so other clients show every occurrence at the right time on both sides of a clock change
- Calendar color swatches and visibility toggles in the sidebar

### Tasks
- Based on VTODO; requires at least one calendar collection advertising VTODO support
- Four layouts: list, compact list, kanban by status, and gantt
- Add tasks in a row from the gantt's task list: type a title, press Enter, and the next one is ready. They're created undated, to schedule afterwards by dragging, sweeping a range on the timeline, or in the detail pane
- Subtask support via `RELATED-TO` with indented tree rendering
- Start and due dates share one "All day" switch, and a start date is optional ("Specify start"). The form won't save a due date before the start, or a repeating task with no date at all
- Dates keep their original time zone when a task is edited, moved, or completed
- Recurring tasks roll forward on completion (advances DTSTART/DUE to the next occurrence that hasn't started yet, resets status — no RECURRENCE-ID overrides). A repeating task with no due date is listed, filtered, and sorted by its start (or today), without that date being written to the server. A repeat's end date includes that day
- Reminders count from the due date or the start, your choice per reminder (the due date by default); on an all-day task they're set as a time of day, 09:00 on the day by default
- Sort by due date, priority, alphabetical, creation/modification date, or category
- Filter by status, category, calendar, due date range, and priority
- Full-text search across summary, description, and categories (debounced, runs against local cache)
- Completed tasks older than `COMPLETED_TASK_RETENTION_DAYS` are evicted from the local cache but remain on the server; a "Search Archived" toggle in the search bar queries them directly and allows restoring individual tasks
- Multi-select with bulk status, priority, category, calendar, and delete operations

### Notes
- Based on VJOURNAL (without `DTSTART`); requires at least one calendar collection advertising VJOURNAL support
- List and grid views with sort, category filters, and full-text search
- Markdown rendering via `react-markdown` + `remark-gfm` (stored as plain text in `DESCRIPTION` for interop)
- Split-pane editor (raw markdown + rendered preview) on desktop; tab-between-panes on mobile
- Multi-select with bulk edit and delete
- "Convert to Journal" button adds `DTSTART` and moves the entry to the Journals tab

### Journals
- Based on VJOURNAL (with `DTSTART`); shares collections with Notes
- Three views: Timeline (reverse-chronological, default), Calendar (month grid, desktop only), and List
- Timeline groups entries by month and day with a date-jump widget
- An entry with a start time (as jtx Board writes) shows that time in the timeline, the detail view, and search
- Calendar view built on FullCalendar's month grid; click an empty day to create a new journal entry
- Full-text search and category filters across all three views
- Multi-select with bulk edit and delete
- "Convert to Note" button removes `DTSTART` and moves the entry to the Notes tab

### Global search
- **Cmd+K** (or **Ctrl+K**) opens a modal that searches across all data types simultaneously
- Tasks, notes, and journals are searched via SQLite FTS against the local cache; calendar events are queried from the DAV server (±60 days from today); contacts are searched client-side from the in-memory cache
- Keyboard navigation (↑↓ to move, Enter to open, Esc to close)
- Navigates to the correct tab and selects and scrolls to the item in the list

### General
- Dark mode with system-preference default, toggleable in settings
- Sidebar collection visibility toggles with color swatches
- Mobile-responsive layout; sidebar collapses on small screens
- Optimistic UI for edits with rollback on failure
- Never overwrites another client's changes: if an item changed on the server since you opened it, the save is refused and you're asked to reload
- When the server refuses a change, the message says why: no permission to change that calendar, list, or address book, or it no longer exists
- Multi-user: each user authenticates with their own DAV credentials and sees only their own collections
- Optional single sign-on via OIDC, against a DAV server that trusts a user header (see [OIDC sign-in](#oidc-sign-in-optional))


### Collection setup for Tasks, Notes, and Journals

DAVe reads `supported-calendar-component-set` from each collection on discovery and shows a
collection only in the tabs its components allow. No manual URL configuration is needed — but what
you have to do first depends on the server:

- **Baikal** — collections default to VEVENT only. In the admin UI go to
  **Users → [username] → Calendars**, then edit (or create) a calendar and check **VTODO** for
  tasks, **VJOURNAL** for notes and journals. Without this, those tabs show an empty state.
- **Radicale** — nothing to do. Radicale advertises `VEVENT,VJOURNAL,VTODO` on every calendar by
  default, so every calendar appears in all three tabs. The flip side is that the first visit to
  Tasks or Notes syncs *every* calendar rather than a chosen few; set
  `supported-calendar-component-set` explicitly on a collection to narrow that.

---

## Configuration

All configuration is via environment variables. Copy `.env.example` to `.env` and fill in:

| Variable | Required | Default | Description |
|---|---|---|---|
| `DAV_BASE_URL` | Yes | — | Root URL of the DAV endpoint, e.g. `https://baikal.example.com/dav.php` or `http://radicale.example.com:5232`. A trailing slash is stripped; a query or fragment is rejected at startup. |
| `SESSION_SECRET` | Yes | — | Random secret ≥ 32 chars for encrypting session credentials. Generate: `openssl rand -hex 32` |
| `SESSION_TTL_HOURS` | No | `168` | Session inactivity timeout in hours (sliding window). Default = 7 days. |
| `PORT` | No | `3000` | Port to listen on |
| `BIND_ADDRESS` | No | `0.0.0.0` | Address to bind |
| `TRUST_PROXY` | No | `0` | Set to `1` when running behind a reverse proxy — enables `Secure` cookies and reads the client IP from `X-Forwarded-For` (used for login rate limiting). A startup warning is logged if this is unset in production; **required** when `OIDC_ISSUER_URL` is set in production. |
| `TRUST_PROXY_IPS` | No | `loopback,uniquelocal` | Which proxies may set `X-Forwarded-For` — comma-separated IPs, CIDRs, or `loopback` / `linklocal` / `uniquelocal`. Ignored unless `TRUST_PROXY=1`. Only needs setting if your proxy arrives from a public address, or to tighten the default. See [Reverse proxies and client IPs](#reverse-proxies-and-client-ips). |
| `RATE_LIMIT_MAX` | No | `1000` | Requests per minute per client IP across the app, a backstop against floods. Raise it if many users share one address (e.g. behind a proxy without `TRUST_PROXY=1`, where every request appears to come from the proxy). The login limit (10 attempts per 15 minutes per IP) is separate and fixed. |
| `DATA_DIR` | No | `/data` | Directory for the SQLite session and cache databases |
| `SYNC_INTERVAL_SECONDS` | No | `60` | How often the background worker polls the server for changes to tasks, notes, and journals |
| `MAX_CACHED_ENTRIES_PER_USER` | No | `10000` | Safety cap on cached task/note/journal entries per user |
| `COMPLETED_TASK_RETENTION_DAYS` | No | `7` | Days a completed task stays in the local cache after its `COMPLETED` timestamp (1–90). Older completions remain on the server and are reachable via "Search Archived." |
| `DAV_ARCHIVE_SEARCH_MAX_AGE_DAYS` | No | `365` | How far back the "Search Archived" task search queries for old completed tasks |
| `EVENT_SEARCH_RANGE_DAYS` | No | `60` | Days in each direction from today that global search queries the server for calendar events |
| `CACHE_DB_PATH` | No | `$DATA_DIR/cache.db` | Override path for the sync cache SQLite file |
| `OIDC_ISSUER_URL` | No | — | Enables [OIDC sign-in](#oidc-sign-in-optional) and disables password login. Issuer URL of the provider (its `/.well-known/openid-configuration` must be served under it). |
| `OIDC_CLIENT_ID` | With OIDC | — | Client ID registered at the provider |
| `OIDC_CLIENT_SECRET` | No | — | Client secret for a confidential client; omit for a public client. PKCE is used either way. |
| `OIDC_REDIRECT_URI` | With OIDC | — | `https://<dave-host>/api/auth/oidc/callback`, registered at the provider exactly as written |
| `OIDC_SCOPES` | No | `openid profile email` | Scopes to request; must include `openid` |
| `OIDC_USERNAME_CLAIM` | No | `preferred_username` | Claim holding the DAV username. Read from the ID token, falling back to userinfo. |
| `OIDC_POST_LOGOUT_REDIRECT_URI` | No | — | Where the provider sends the browser after sign-out, e.g. `https://<dave-host>/login?signedOut`. Must be registered at the provider. |
| `DAV_REMOTE_USER_HEADER` | No | `X-Remote-User` | Header that carries the username to the DAV server in OIDC mode |
| `DAV_REMOTE_USER_SECRET` | No | — | OIDC mode only. Shared secret (≥ 32 printable characters, e.g. `openssl rand -hex 32`) sent with every DAV request from an OIDC session, for a proxy in front of the DAV server to check. See [Securing the header-trusting endpoint](#securing-the-header-trusting-endpoint). |
| `DAV_REMOTE_USER_SECRET_HEADER` | No | `X-Dave-Proxy-Secret` | Header that carries `DAV_REMOTE_USER_SECRET` |

---

## Production deployment

Run commands live in [Quick start](#quick-start). Production-specific notes:

The production image is a multi-stage build. Session data and the sync cache are stored in a named Docker volume (`data`) mounted at `/data`. Both persist across container restarts.

The container listens on HTTP only. Terminate TLS at a reverse proxy and set `TRUST_PROXY=1` in `.env`.

### Data at rest

Two things live in the `/data` volume, with deliberately different protection:

- **DAV credentials** (`sessions.sqlite`) are **encrypted** at the app layer (AES-256-GCM, key derived from `SESSION_SECRET` via HKDF-SHA256 with a per-record salt). This is the high-value secret, so it's never stored in the clear.
- **Cached content** (`cache.db` — your calendar events, contacts, tasks, and notes, including full vCard/iCalendar bodies) is stored **unencrypted**. This is a mirror of data the DAV server already holds in plaintext, and it's kept queryable so SQLite FTS5 can power global search. Encrypting it would disable full-text search for little real gain, since the running app needs the key in memory on every request anyway.

If the contents of `/data` are sensitive in your environment, protect them at the deployment layer rather than the app layer: **encrypt the underlying volume/disk** (LUKS, encrypted EBS/PD, etc.) and **encrypt your backups**. Volume encryption transparently covers both SQLite files and keeps search working. Note that if you run DAVe on a different host than the DAV server, `cache.db` becomes a second plaintext copy of that data — factor that into where you place the volume.

### OIDC sign-in (optional)

> **You don't need this to use DAVe.** By default DAVe signs users in with their existing DAV
> username and password, and the only server requirement is Basic auth (see
> [Quick start](#quick-start)). Everything in this section — extra containers, nginx configs,
> header-trusting endpoints — applies **only** if you want users to sign in through an identity
> provider instead. If that isn't you, skip to [Nginx](#nginx).

If you already run an identity provider (Authentik, Keycloak, Authelia, …), DAVe can sign users in
with OIDC. After an OIDC login DAVe has no DAV password to send, so the DAV server has to take
DAVe's word for who the user is: DAVe sends the username in a header (`X-Remote-User`), and a
dedicated DAV endpoint — reachable only by DAVe — is configured to trust it.

#### Should you use it?

| | Password sign-in (default) | OIDC sign-in |
|---|---|---|
| Users sign in with | Their DAV username and password | Their identity-provider account (SSO, the provider's MFA) |
| DAV server setup | Basic auth, nothing else | A second, header-trusting DAV endpoint that only DAVe can reach |
| What DAVe stores | Each session's DAV password, encrypted | No password |
| Phone and desktop clients | Unaffected | Unaffected with the setups below — they keep using DAV passwords on your existing endpoint |
| Accounts | Exist on the DAV server | Must **still** exist on the DAV server, under the username the provider reports. Radicale creates them on first sign-in; Baikal does not, so you create them in its admin UI |
| What goes wrong if misconfigured | Little — the DAV server still checks every password | Anyone who reaches the header-trusting endpoint can act as any user |

OIDC replaces the password for DAVe only. The DAV server keeps its own accounts, and every other
client keeps using them.

#### How it behaves

With `OIDC_ISSUER_URL` set:

- There is no login form. Opening DAVe without a session redirects straight to the provider.
  Failed sign-ins and explicit sign-outs land on a page with a "Sign in" button rather than
  redirecting again, so a broken setup can't loop.
- DAVe runs the authorization code flow with PKCE, state and nonce, verifies the ID token, and
  takes the DAV username from `OIDC_USERNAME_CLAIM`. Every DAV request then carries
  `X-Remote-User: <username>` (see `DAV_REMOTE_USER_HEADER`) instead of an `Authorization` header.
- Password login (`POST /api/auth/login`) is refused: the DAV server trusts the header, so a
  password would prove nothing.
- Sign-out also ends the provider session when the provider advertises an `end_session_endpoint`;
  otherwise only the DAVe session ends.
- Who may use DAVe is decided at the provider — restrict the client to the right users or groups
  there. A provider user with no account on the DAV server gets "You signed in, but you have no
  account on the DAV server yet" rather than a session.

#### Securing the header-trusting endpoint

The header carries the user's identity with no proof attached, so that endpoint believes anyone who
can reach it. Protect it in two layers:

1. **Network isolation — required.** The header-trusting endpoint must be reachable **only from
   DAVe**: a private Docker network or a firewall rule, never the internet, and never the reverse
   proxy that serves your clients. The examples below use an `internal: true` Docker network.
2. **Shared secret — optional, recommended where a proxy already exists.** Set
   `DAV_REMOTE_USER_SECRET` (`openssl rand -hex 32`) and DAVe adds it as `X-Dave-Proxy-Secret` to
   every DAV request from an OIDC session. A proxy in front of the DAV server refuses any request
   without it, so a network mistake no longer means open access. DAV servers can't check it
   themselves: the [Baikal](#baikal) setup already has nginx in front and checks it; for
   [Radicale](#radicale) you would add a proxy. The secret is never sent with password sessions.

And regardless of server:

- DAVe never forwards a header from the browser; the value always comes from the verified ID token.
- `OIDC_USERNAME_CLAIM` decides *who the DAV user is*, so point it at a claim the provider
  verifies and does not let users set for themselves. `preferred_username` (the default) is safe
  on most providers. `email` is only safe where the provider verifies addresses — an unverified
  one lets a user claim someone else's collections by changing their own address.

#### Server support

Both supported servers follow the same pattern: **leave your existing server as it is** and add a
second instance that shares its data and trusts DAVe's header. Phones and desktop clients keep
talking to the original with their passwords; only DAVe talks to the second one.

| Server | How the second instance trusts DAVe | Changes to your existing server | Accounts |
|---|---|---|---|
| Radicale | Native: `[auth] type = http_x_remote_user` | None | Created automatically on first sign-in |
| Baikal | Auth type `Apache`, with nginx setting `REMOTE_USER` from DAVe's header | None | Create each user in Baikal's admin UI |

Both are covered by DAVe's integration and browser test suites (`npm run stack:oidc`). Other
servers work if they can take the username from a trusted header (or from a proxy's `REMOTE_USER`)
on an endpoint you can isolate.

Plain `http://` from DAVe to the second instance is fine in both setups: the hop stays on the
private network and carries no password, only the username and (if set) the shared secret. DAVe
only refuses plaintext when `DAV_BASE_URL` itself is `https://`.

#### Radicale

Run a **second Radicale instance sharing the first one's storage folder** — Radicale locks its
storage, so concurrent instances are safe:

```ini
# radicale-dave: only reachable by DAVe
[auth]
type = http_x_remote_user

[rights]
type = owner_only

[storage]
filesystem_folder = /data/collections
```

```yaml
services:
  radicale:           # existing instance, unchanged: htpasswd auth, published for clients
    image: tomsquest/docker-radicale
    volumes: [./radicale/data:/data, ./radicale/config:/config:ro]
    networks: [frontend]

  radicale-dave:      # header auth, private to DAVe
    image: tomsquest/docker-radicale
    volumes: [./radicale/data:/data, ./radicale-dave/config:/config:ro]
    networks: [dave-radicale]

  dave:
    image: ghcr.io/jdreinhardt/dave
    environment:
      DAV_BASE_URL: http://radicale-dave:5232
      OIDC_ISSUER_URL: https://auth.example.com/application/o/dave/
      OIDC_CLIENT_ID: dave
      OIDC_CLIENT_SECRET: ${OIDC_CLIENT_SECRET}
      OIDC_REDIRECT_URI: https://dave.example.com/api/auth/oidc/callback
      OIDC_POST_LOGOUT_REDIRECT_URI: https://dave.example.com/login?signedOut
    networks: [frontend, dave-radicale]

networks:
  frontend: {}
  dave-radicale:
    internal: true    # no other container, and no route out
```

Radicale has no way to check the shared secret, so this setup relies on network isolation alone. To
add the secret, put an nginx in front of `radicale-dave` that refuses requests without it — a copy of
[`dave-proxy-secret.conf.example`](docs/examples/baikal-oidc/dave-proxy-secret.conf.example),
included in a `proxy_pass` server, works unchanged. (DAVe's test suite covers this Radicale setup without the
secret, and the Baikal one with it.)

Radicale uses the username as the principal path and creates an empty principal for any new name
it sees, so there is nothing to provision.

#### Baikal

Baikal has no header option of its own, but its **`Apache`** auth type makes it trust the web
server's `REMOTE_USER` variable, and the `ckulka/baikal:*-nginx` image already runs nginx. So the
DAVe-facing instance is the stock image with one config value changed and an nginx config mounted
over the default.

The auth type applies to a whole Baikal instance, so **don't change it on your existing Baikal** —
its clients would stop having their passwords checked. Run a second container instead that shares
the first one's database:

```yaml
services:
  baikal:             # existing instance, unchanged: Basic auth, published for clients
    image: ckulka/baikal:nginx
    volumes:
      - ./baikal/config:/var/www/baikal/config
      - ./baikal/Specific:/var/www/baikal/Specific
    networks: [frontend]

  baikal-dave:        # Apache auth behind a locked-down nginx, private to DAVe
    image: ckulka/baikal:nginx       # keep the same tag as `baikal`
    volumes:
      - ./baikal-dave/config:/var/www/baikal/config               # its own config (step 1)
      - ./baikal/Specific:/var/www/baikal/Specific                # shared: the database lives here
      - ./baikal-dave/nginx.conf:/etc/nginx/conf.d/default.conf:ro          # step 2
      - ./baikal-dave/dave-proxy-secret.conf:/etc/nginx/dave-proxy-secret.conf:ro  # step 2
    networks: [dave-baikal]

  dave:
    image: ghcr.io/jdreinhardt/dave
    environment:
      DAV_BASE_URL: http://baikal-dave/dav.php
      DAV_REMOTE_USER_SECRET: ${DAV_REMOTE_USER_SECRET}
      OIDC_ISSUER_URL: https://auth.example.com/application/o/dave/
      OIDC_CLIENT_ID: dave
      OIDC_CLIENT_SECRET: ${OIDC_CLIENT_SECRET}
      OIDC_REDIRECT_URI: https://dave.example.com/api/auth/oidc/callback
      OIDC_POST_LOGOUT_REDIRECT_URI: https://dave.example.com/login?signedOut
    networks: [frontend, dave-baikal]

networks:
  frontend: {}
  dave-baikal:
    internal: true    # no other container, and no route out
```

1. **Config.** Copy `baikal/config` to `baikal-dave/config` and in the copy's `baikal.yaml` set
   `dav_auth_type: 'Apache'`. The copy already points at the same database (SQLite file or MySQL).
   Re-copy it after upgrading Baikal — both containers must run the same version.
2. **nginx.** Copy both files from [`docs/examples/baikal-oidc/`](docs/examples/baikal-oidc/):
   `nginx.conf` as is, and `dave-proxy-secret.conf.example` as `dave-proxy-secret.conf` with
   `CHANGE_ME` replaced by your `DAV_REMOTE_USER_SECRET`. Keep the secret file out of version
   control. `nginx.conf` is the exact file DAVe's integration suite runs against; if the secret file
   isn't mounted, nginx refuses to start rather than run without the check. The config serves only
   `/dav.php`; the admin UI stays on your existing instance.
3. **Accounts.** Create each user in Baikal's admin UI (on the existing instance) with exactly the
   username the provider reports in `OIDC_USERNAME_CLAIM`. The password you set is what their
   phones use; DAVe never needs it.
4. **Verify the lock before using it.** If the nginx file isn't actually mounted (a typo in a
   path), `baikal-dave` runs the image's stock config, which is wide open in `Apache` mode. These
   two requests must **not** return `207`:

   ```bash
   # No secret: expect 403
   docker compose exec baikal-dave curl -s -o /dev/null -w '%{http_code}\n' \
     -X PROPFIND -u someuser:wrong-password http://localhost/dav.php/
   # Secret but no user header: expect 401
   docker compose exec baikal-dave curl -s -o /dev/null -w '%{http_code}\n' \
     -X PROPFIND -u someuser:wrong-password -H "X-Dave-Proxy-Secret: $DAV_REMOTE_USER_SECRET" \
     http://localhost/dav.php/
   ```

   A `207` on either means the guards aren't in place — stop `baikal-dave` until they are.

> [!WARNING]
> **Don't simplify the nginx config.** In `Apache` mode Baikal checks no passwords at all, and when
> `REMOTE_USER` is missing it falls back to the username in the client's Basic auth header —
> *without checking the password*. With the image's stock nginx config and `Apache` auth,
> `curl -u alice:anything` reads alice's calendars. The provided config prevents this by refusing
> requests that have no user header and by stripping `Authorization` before PHP sees it. Keep both,
> and never put an `Apache`-mode Baikal on a network clients can reach.

With SQLite, the two containers share the database file the same way Baikal's own PHP workers
already do, which is safe on a local disk. Don't put the shared `Specific` folder on a network
filesystem (NFS, SMB): SQLite's locking is unreliable there.

**Alternative: one Baikal instance.** You can instead switch your only Baikal to `Apache` and have
the client-facing proxy authenticate clients itself — nginx `auth_basic`, or an Authentik proxy
outpost that accepts app passwords — and set `REMOTE_USER` from the result. That moves client
passwords out of Baikal and into the proxy or identity provider, which some setups want, but every
client then depends on that proxy, and DAVe's tests don't cover it. The two-container setup above
is the recommended one.

#### Troubleshooting

**If sign-in fails with a redirect-URI error,** the provider is comparing `OIDC_REDIRECT_URI`
against its registered list as an exact string. `localhost` and `127.0.0.1` are different values,
as are a differing port and a trailing slash — authentik, for one, has matched strictly by default
since CVE-2024-52289. DAVe sends the variable verbatim rather than deriving it from the request's
`Host`, so what it sends is exactly what you configured; print it and compare:

```bash
curl -sD - -o /dev/null http://localhost:3000/api/auth/oidc/login | grep -i '^location:'
```

Note also that the provider only ever hands this URL to the *browser* as a redirect target — it
never connects to it — so a `localhost` callback works fine against a remote provider.

### Nginx

```nginx
server {
    listen 443 ssl;
    server_name dave.example.com;

    ssl_certificate     /etc/ssl/certs/dave.crt;
    ssl_certificate_key /etc/ssl/private/dave.key;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

### Reverse proxies and client IPs

`$proxy_add_x_forwarded_for` above — and its equivalent in every other proxy — keeps
whatever `X-Forwarded-For` the client sent and appends the address it connected from.
The header is therefore partly attacker-controlled, and only the right-hand end of it
is trustworthy.

So DAVe never trusts the whole chain. With `TRUST_PROXY=1` it believes only hops
matching `TRUST_PROXY_IPS` (default `loopback,uniquelocal`) and takes the first address
beyond them as the client. A forged entry sits further left and is discarded, which
keeps the per-IP login throttle meaningful.

The default covers same-host proxying over loopback, a shared container network, and a
proxy on another LAN machine. You need to set `TRUST_PROXY_IPS` when:

- **the proxy reaches DAVe from a public address** — Cloudflare, or a proxy in another
  network. List its ranges, or `X-Forwarded-For` is ignored and every client appears to
  come from the proxy, throttling them as one.
- **you want to stop private-address clients spoofing.** `uniquelocal` trusts any
  private hop, so a client on your LAN can still name its own IP. Narrowing to the
  proxy's own address closes that.

Two things to get right when setting it: the value **replaces** the default rather than
adding to it, and it is the address the proxy *connects from*. For nginx in a compose
network that is the container subnet (`172.18.0.0/16`), not its public address.

### Caddy

```caddyfile
dave.example.com {
    reverse_proxy localhost:3000
}
```

Caddy handles TLS automatically.

---

## Common commands

```bash
npm run dev          # Start backend + frontend dev servers
npm run build        # Production build (backend bundle + frontend SPA)
npm test             # Unit tests
npm run test:e2e     # Playwright E2E tests (app must be running)
npm run lint         # ESLint
npm run typecheck    # tsc --noEmit across all packages

docker compose -f docker-compose.dev.yml up -d   # Dev stack with hot reload
docker compose -f docker-compose.dev.yml down -v  # Tear down + remove volumes
```

---

## Testing

### Unit tests

```bash
npm test                        # all unit tests
npm test -w packages/backend    # backend only (vCard, iCal, crypto, routes, sync worker)
npm test -w packages/frontend   # frontend only (API client, hooks, forms, components)
```

### Integration tests

Integration tests use Fastify's in-process `.inject()` against a real DAV container. There are two
stacks, and the suite is identical against both — no test branches on which server is running. That
equivalence is the point: it is what keeps the app from silently re-acquiring server-specific
behavior.

```bash
npm run stack:baikal              # Baikal on 8801, seeded testuser/testpass
npm run test:integration:baikal

npm run stack:radicale            # Radicale on 8802, seeded testuser/testpass
npm run test:integration:radicale

npm run test:integration:all      # both, plus the OIDC suite below, sequentially
npm run stack:down                # tear every test stack down
```

Both ports are distinct from the dev stack's 8800. The two also exercise different base-URL shapes:
Baikal is served from a path (`/dav.php`), Radicale from the root.

[OIDC sign-in](#oidc-sign-in-optional) has its own pair of header-trusting stacks, plus a mock
identity provider on 8443. The same remote-user suite runs against both; the Baikal stack also
demands the shared secret, so between them they cover both ways of securing the endpoint.

```bash
npm run stack:oidc                # Radicale (header auth) on 8803, Baikal (Apache auth + nginx) on 8804
npm run test:integration:oidc     # both; or :oidc:radicale / :oidc:baikal
```

The OIDC browser specs need a second DAVe in OIDC mode on 3500, since OIDC mode disables the
password sign-in the main suite relies on:

```bash
npm run stack:oidc
npm run e2e:oidc:app                       # builds, then serves on 3500 against Radicale
DAV_SERVER=baikal npm run e2e:oidc:app     # ...or against Baikal, with the shared secret
npm run test:e2e:oidc                      # in another terminal
```

### E2E tests (Playwright)

```bash
npx playwright install --with-deps   # first run only
RATE_LIMIT_MAX=10000 npm run dev &   # app must be running, with the request cap raised
npm run test:e2e                     # headless
npm run test:e2e:ui                  # interactive UI mode
```

A full run sends more requests than the default per-minute cap allows, hence `RATE_LIMIT_MAX`. See
[docs/CONTRIBUTING.md](docs/CONTRIBUTING.md) for why the settings specs run last.

---

## Project structure

```
packages/
  shared/     TypeScript types shared between frontend and backend
  backend/    Fastify server — session management, DAV proxy, sync cache, sync worker
  frontend/   React SPA (Vite + Tailwind)
docs/
  examples/baikal-oidc/    nginx + secret template for a header-trusting Baikal (OIDC sign-in)
scripts/
  seed.sh                  Populate a dev Baikal with a test user + collections
  demo-seed.mjs            Fake demo data for README screenshots
  screenshots.mjs          Playwright capture of docs/images (see file headers)
test/
  e2e/                     Playwright specs (config: playwright.config.ts at the root)
  compose/
    baikal.yml             Integration test stack (Baikal, port 8801)
    radicale.yml           Integration test stack (Radicale, port 8802)
    radicale-oidc.yml      OIDC test stack (header-auth Radicale 8803 + mock provider 8443)
    baikal-oidc.yml        OIDC test stack (Apache-auth Baikal behind nginx, port 8804)
  stack/
    seed-baikal.sh         Seed the integration-test Baikals (Basic and OIDC stacks)
    seed-radicale.sh       Seed the integration-test Radicale (testuser/testpass)
    seed-radicale-oidc.sh  Seed the header-auth Radicale
    baikal-oidc-secret.conf The test secret for docs/examples/baikal-oidc/nginx.conf
    oidc-users.yml         Users for the mock OIDC provider
    gen-oidc-cert.sh       Self-signed cert for the mock provider (output: test/.oidc-certs/)
    e2e-oidc-app.sh        Second DAVe in OIDC mode for the e2e OIDC project
Dockerfile         Production multi-stage build
Dockerfile.dev     Development image (source bind-mounted)
docker-compose.yml           Production compose (app only)
docker-compose.dev.yml       Dev compose (app + hot reload)
```

### Backend internals

- **Sessions:** server-side in SQLite (`/data/sessions.sqlite`), credentials AES-256-GCM encrypted (HKDF-SHA256 key from `SESSION_SECRET`, per-record salt)
- **Sync cache:** separate SQLite file (`/data/cache.db`) with FTS5 full-text search; stores normalized tasks, notes, and journals for responsive querying. Content is stored unencrypted — see [Data at rest](#data-at-rest)
- **Sync worker:** background process that runs `sync-collection` against each VTODO/VJOURNAL collection every `SYNC_INTERVAL_SECONDS`; writes are immediately reflected in the cache without waiting for the next poll
- **Rate limiting:** login is throttled to 10 attempts / 15 min per IP, with a looser global cap (`RATE_LIMIT_MAX`, 1000 requests/min per IP) as a backstop; client IPs come from `X-Forwarded-For` only when `TRUST_PROXY=1`

---

## Interoperability

DAVe is tested against Baikal and Radicale, and designed to round-trip cleanly with:

- **DAVx⁵** on Android for CalDAV/CardDAV sync
- **jtx Board** on Android for tasks, notes, and journals (VTODO + VJOURNAL)

DAVe reads and writes vCard 3.0 and preserves all unknown properties and parameters on round-trip. iCalendar edits work the same way: DAVe changes only the properties you edited and keeps everything else, including alarms and time zone definitions. It adds a time zone definition where a file names a standard zone without one, which RFC 7809 allows servers to leave out. A definition DAVe writes also covers dates before the zone's first change. When another client's definition starts after an item's date, DAVe reads that date at the offset the definition starts with, as other clients do.

Times in the repeated or skipped hour of a daylight-saving change are read as RFC 5545 §3.3.5 says: the first of a repeated hour, and the offset from before a skipped one. Clients built on ical.js, including Thunderbird, read those times differently, so for items in those hours they and DAVe show times an hour apart.

Notes and journals are stored as plain text in `DESCRIPTION` (with markdown syntax visible as-is in other clients) so they remain readable outside DAVe.

---

**Stack:** Node 26 · Fastify · React 19 · Vite · Tailwind v4 · TypeScript  
**DAV:** [tsdav](https://github.com/natelindev/tsdav) · [ical.js](https://github.com/kewisch/ical.js)

***Disclaimer***: This project is almost entirely vibe-coded with [Claude Code](https://claude.com/product/claude-code). It has been thoroughly tested with my real data and calendars, but that doesn't mean I have caught everything. If you find issues please open a bug report.

---

## License

DAVe is licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only).
