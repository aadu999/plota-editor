#!/bin/bash
# tools/fonts/build-landing-fonts.sh [source dir, default tools/fonts/landing-src]
#
# Regenerates the plota.live landing faces in public/fonts/ (LANDING-V4):
#   plota-display.woff2  Bricolage Grotesque, opsz pinned at 96, wght 500–800
#   plota-text.woff2     Geist, wght 400–600
#   plota-mono.woff2     Geist Mono, wght 400–600
# Each is cut to the characters the landing page sets (Basic Latin plus the
# punctuation, arrows and marks it uses) and keeps only kerning, so the page
# preloads ~60 KB of type instead of ~130 KB. All SIL OFL 1.1 (public/fonts/LICENSE.txt).
#
# Needs uvx (or python3 with fonttools + brotli; set FT="python3 -m fontTools").
set -euo pipefail
SRC=${1:-$(dirname "$0")/landing-src}
R=$(cd "$(dirname "$0")/../.." && pwd)
FT=${FT:-uvx --with brotli --from fonttools fonttools}
T=$(mktemp -d)
U="U+0020-007E,U+00A0,U+00A9,U+00B7,U+00D7,U+2013-2014,U+2018-2019,U+201C-201D,U+2022,U+2026,U+2190-2193,U+2318,U+21E7,U+2713"
cut() { # cut <src> <out> <axes...>
  local src=$1 out=$2; shift 2
  $FT varLib.instancer "$src" "$@" -o "$T/i.ttf" -q
  $FT subset "$T/i.ttf" --unicodes="$U" --layout-features='kern' --no-hinting --desubroutinize \
    --flavor=woff2 --output-file="$R/public/fonts/$out"
}
cut "$SRC/bricolage-grotesque-latin.woff2" plota-display.woff2 opsz=96 wght=500:800
cut "$SRC/geist-latin.woff2" plota-text.woff2 wght=400:600
cut "$SRC/geist-mono-latin.woff2" plota-mono.woff2 wght=400:600
rm -rf "$T"
ls -l "$R/public/fonts/"plota-*.woff2
