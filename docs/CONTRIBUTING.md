# Contributing

## Prerequisites

- Node.js 26 (project uses the `node:sqlite` built-in; CI and the Docker images run 26)
- Docker + Docker Compose (integration tests and dev stack)
- `npm` (workspaces)

## Setup

```bash
git clone <repo> dave && cd dave
npm install
cp .env.example .env   # fill in DAV_BASE_URL and SESSION_SECRET
```

## Development

```bash
docker compose -f docker-compose.dev.yml up -d   # start the app
npm run dev                                       # backend tsx watch + Vite HMR
```

The Vite dev server listens on loopback only. To test from a phone or another device on your LAN, opt in with `DEV_HOST=0.0.0.0 npm run dev` (or the same variable in front of `docker compose -f docker-compose.dev.yml up -d`), then open `http://<your-machine-ip>:5173`. Don't leave it exposed on untrusted networks; the dev server is not hardened.

`DAV_BASE_URL` must point at a reachable CalDAV/CardDAV server using **Basic auth** — `tsdav` does not do Digest, which fails with 401. For a fully local stack, uncomment the `radicale` service in `docker-compose.dev.yml`; Radicale needs no install wizard and no auth-type switch. If you point at a fresh Baikal instead, complete the wizard at `http://localhost:8800/admin/` first and switch **WebDAV auth type** from Digest to Basic.

## Testing

### Unit tests

```bash
npm test                            # all unit tests (backend + frontend)
npm test -w packages/backend        # backend only
npm test -w packages/frontend       # frontend only
```

Backend tests cover: crypto, session lifecycle, vCard parse/serialize/round-trip, iCal parse/serialize/round-trip/mutation, and all route handlers. Frontend tests cover the API client and `useHotkey` hook.

### Integration tests

Integration tests run Fastify in-process against a real DAV container. There are two main stacks,
and the suite must pass against both **without any test branching on which server is running** — that
equivalence is what keeps the app from re-acquiring server-specific behavior.

```bash
npm run stack:baikal              # Baikal on 8801
npm run test:integration:baikal

npm run stack:radicale            # Radicale on 8802
npm run test:integration:radicale

npm run test:integration:all      # both, then the OIDC suite (needs stack:oidc, below)
npm run stack:down                # tear down every test stack
```

Both avoid colliding with the dev stack on 8800. Each seeds `testuser`/`testpass` with a `Personal`
calendar and a `Contacts` address book.

#### OIDC

OIDC sign-in needs a DAV server that trusts a user header, which the stacks above don't. It has its
own pair, plus a mock OIDC provider:

```bash
npm run stack:oidc                # Radicale on 8803, Baikal on 8804, mock provider on 8443
npm run test:integration:oidc     # both; or :oidc:radicale / :oidc:baikal
```

The same no-branching rule applies. The Baikal stack also demands the shared secret
(`DAV_REMOTE_USER_SECRET`), so the tests for that run there and skip on Radicale. The whole suite
opts in via `DAV_OIDC_URL` and skips during the password-mode runs, so `test:integration:baikal` and
`test:integration:radicale` still need only their own stack.

### E2E tests (Playwright)

```bash
RATE_LIMIT_MAX=10000 npm run dev &  # app must be running on localhost:3000
npx playwright install --with-deps  # first run only
npm run test:e2e
npm run test:e2e:ui                  # interactive mode
```

Start the app with `RATE_LIMIT_MAX=10000` however you run it. A full run makes about a thousand
requests from one IP within seconds, which is the default per-minute cap, so against a default app
random tests fail with 429s. Setup checks the app's limit first and stops with a clear message if
it's too low. The login throttle stays at 10 attempts per 15 minutes either way.

The specs share one test account. `settings.spec.ts` changes that account's settings (default
page, time zone, week start, clock), which the other specs read, so it runs in its own `settings`
project that starts only after the main `chromium` project has finished. A failure in `chromium`
makes Playwright skip `settings` for that run; fix the first failure and the settings tests run
again.

OIDC sign-in is a separate Playwright project, because OIDC mode disables password login and so
cannot share an app instance with the suite above. It runs against a second DAVe on port 3500:

```bash
npm run stack:oidc
npm run e2e:oidc:app                       # builds, then serves against Radicale
DAV_SERVER=baikal npm run e2e:oidc:app     # ...or against Baikal, with the shared secret
npm run test:e2e:oidc                      # in another terminal
```

Run it against both servers when you change OIDC code. A plain `npm run test:e2e` doesn't include
this project and still needs just one app and one stack.

## Before opening a PR

```bash
npm ci && npm run lint && npm run typecheck && npm test && npm run build
```

This is what CI runs, and all of it must pass. `npm ci` catches a `package.json`/`package-lock.json`
mismatch; `build` catches a broken frontend build. Do not skip or weaken existing tests to make a
change land. CI does not run the integration or e2e suites, so run them locally against both
servers when a change touches DAV interaction, sync, auth or a user-visible flow.

## Commit style

Follow [Conventional Commits](https://www.conventionalcommits.org/):

```
feat: add recurring event edit dialog
fix: preserve TZID on contact save
chore: bump tsdav to 2.1.0
```

Subject in imperative mood, under 72 characters. Body explains *why*, not *what*.

## Branches

- `main` is stable and releasable; `next` is the integration branch where changes are tested
  before release.
- `feat/short-description` branches come off `next` and open their PR against `next`.
- `fix/short-description` is for a bug fix that must ship now: branch off `main`, PR into `main`,
  then merge `main` back into `next` so the fix isn't lost.
- Releases merge `next` into `main` with a merge commit (not a squash) and tag `vX.Y.Z` on `main`.
  Pre-release builds are tagged `vX.Y.Z-rc.N` from `next`.

Don't merge to either branch with failing lint or tests.

Images are published to GHCR only after the CI checks pass: `:latest` from `main`, `:next` from
`next`, and `:vX.Y.Z` / `:vX.Y.Z-rc.N` from tags.

Pushing a version tag also creates a draft GitHub release once its image is published: a
pre-release for rc tags, with the merged PRs listed automatically. Add the highlights (new
features, breaking changes, upgrade steps) above that list, then publish it. If a release for the
tag already exists, the workflow leaves it alone.

## Key invariants

- **ETags on every mutation.** Every PUT and DELETE must send `If-Match`. Handle 412 as an expected case, not an edge case.
- **Round-trip fidelity.** Read → mutate → write must preserve unknown vCard/iCal fields. Don't drop what you don't recognise.
- **Credentials never leave the backend.** Don't log them, don't include them in API responses, don't surface them in error messages.
- **All DAV traffic through the proxy.** The browser should never talk to the DAV server directly.
- **No server-specific behavior.** The app targets standard CalDAV/CardDAV. If something only works on one server, fix it generically rather than branching — and make sure the integration suite still passes on both.
