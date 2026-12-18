#!/usr/bin/env sh
# Regenerates the favicon / home-screen icon set in packages/frontend/public from
# the master logo, assets/dave-logo.svg. The outputs are committed, so this only
# needs to run when the logo changes; the build itself has no image tooling.
#
# Requires rsvg-convert (librsvg) and ImageMagick 7 (`magick`).
#
# The logo's artwork sits centred in its 1024 viewBox with ~10% margin, which
# is right for browser tabs but not for the OS-masked icons:
#   - apple-touch-icon: iOS paints transparency black and rounds the corners,
#     so it gets an opaque white tile with extra padding.
#   - icon-maskable-512: Android crops maskable icons to an arbitrary shape that
#     is only guaranteed to contain the centre circle of 80% diameter, so the
#     artwork is shrunk to fit inside it on an opaque tile.

set -eu

SRC="${1:-assets/dave-logo.svg}"
OUT="${2:-packages/frontend/public}"
BG='#ffffff'
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$OUT"

png() { rsvg-convert -w "$1" -h "$1" "$SRC" -o "$2"; }

# Logo rendered at $2 px, centred on an opaque $1 px tile.
tile() {
  png "$2" "$TMP/inner.png"
  magick -size "$1x$1" "xc:$BG" "$TMP/inner.png" -gravity center -composite \
    -depth 8 -strip "$3"
}

cp "$SRC" "$OUT/favicon.svg"

for s in 16 32 48; do png "$s" "$TMP/ico-$s.png"; done
magick "$TMP/ico-16.png" "$TMP/ico-32.png" "$TMP/ico-48.png" "$OUT/favicon.ico"

png 192 "$TMP/icon-192.png" && magick "$TMP/icon-192.png" -strip "$OUT/icon-192.png"
png 512 "$TMP/icon-512.png" && magick "$TMP/icon-512.png" -strip "$OUT/icon-512.png"

tile 180 150 "$OUT/apple-touch-icon.png"
tile 512 368 "$OUT/icon-maskable-512.png"

echo "Icons written to $OUT"
