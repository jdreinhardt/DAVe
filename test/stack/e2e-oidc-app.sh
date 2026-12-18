#!/usr/bin/env sh
# Start the second DAVe instance the OIDC Playwright project needs (port 3500),
# in OIDC mode against the mock provider and a header-trusting test stack.
#
#   npm run stack:oidc                          # provider + both OIDC DAV stacks
#   npm run e2e:oidc:app                        # this, against Radicale (default)
#   DAV_SERVER=baikal npm run e2e:oidc:app      # ... or against Baikal + shared secret
#   npm run test:e2e:oidc                       # in another terminal
#
# Runs in the foreground; Ctrl-C stops it and removes its data directory.
#
# Builds first: production mode serves the frontend from dist/, and a stale
# build would test yesterday's code. NODE_ENV=production also means OIDC
# requires TRUST_PROXY=1, which marks cookies Secure — fine here, because
# browsers treat http://localhost as a secure context.

set -eu

cd "$(dirname "$0")/../.."

SERVER="${DAV_SERVER:-radicale}"
case "$SERVER" in
  radicale)
    DAV_BASE_URL=http://localhost:8803
    # Network isolation only: this stack has no proxy to check a secret.
    DAV_REMOTE_USER_SECRET=
    ;;
  baikal)
    DAV_BASE_URL=http://localhost:8804/dav.php
    # Must match test/stack/baikal-oidc-secret.conf and package.json's
    # test:integration:oidc:baikal.
    DAV_REMOTE_USER_SECRET=baikal-oidc-test-secret-not-for-production-0123456789abcdef
    ;;
  *)
    echo "DAV_SERVER must be radicale or baikal, got '$SERVER'" >&2
    exit 1
    ;;
esac

CERT=test/.oidc-certs/cert.pem
if [ ! -s "$CERT" ]; then
  echo "No mock-provider cert at $CERT — run npm run stack:oidc first" >&2
  exit 1
fi

npm run build

# Fresh sessions every run, so a previous run's sign-in can't mask a broken one.
DATA_DIR=$(mktemp -d "${TMPDIR:-/tmp}/dave-e2e-oidc-XXXXXX")
trap 'rm -rf "$DATA_DIR"' EXIT INT TERM

echo "==> DAVe (OIDC) on http://localhost:3500 against $SERVER at $DAV_BASE_URL"

NODE_ENV=production \
TRUST_PROXY=1 \
PORT=3500 \
BIND_ADDRESS=127.0.0.1 \
DATA_DIR="$DATA_DIR" \
SESSION_SECRET=e2e-oidc-session-secret-not-for-production \
DAV_BASE_URL="$DAV_BASE_URL" \
DAV_REMOTE_USER_SECRET="$DAV_REMOTE_USER_SECRET" \
OIDC_ISSUER_URL=https://localhost:8443 \
OIDC_CLIENT_ID=dave \
OIDC_REDIRECT_URI=http://localhost:3500/api/auth/oidc/callback \
OIDC_POST_LOGOUT_REDIRECT_URI='http://localhost:3500/login?signedOut' \
NODE_EXTRA_CA_CERTS="$PWD/$CERT" \
  node packages/backend/dist/server.js
