#!/bin/bash
# run.sh <deck.pptx|.potx> <work dir> [--keep-ref]
#
# PowerPoint fidelity: how closely Plota's converter reproduces a template.
#   1. probe.py     the file's slides + one probe slide per layout (prompt text in its placeholders)
#   2. LibreOffice  probe → PDF → ref-N.png (the reference; cached unless the probe changed)
#   3. render.mjs   Plota converts the probe; every slide page → HTML → shots.sh → S<NN>.png
#   4. score.py     per-page score (structure + colour), per-master and samples mean/worst,
#                   side-by-side sheets in <work dir>/sheet
# Needs: python3 with python-pptx, numpy, opencv; LibreOffice (soffice); poppler (pdftoppm);
# a headless Chromium (see shots.sh). Keep customer files and their renders out of the repo.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
APP=$(cd "$HERE/../.." && pwd)
IN=$(realpath "$1"); W=$2; mkdir -p "$W"; W=$(cd "$W" && pwd)
python3 -P "$HERE/probe.py" "$IN" "$W/probe.pptx" "$W/map.json"
SUM=$(cat "$IN" "$HERE/probe.py" | md5sum | cut -d' ' -f1)
if [ ! -f "$W/ref/.sum" ] || [ "$(cat "$W/ref/.sum")" != "$SUM" ]; then
  rm -rf "$W/ref"; mkdir -p "$W/ref"
  ( cd "$W/ref" && timeout 600 soffice --headless --norestore -env:UserInstallation=file://$W/lo-profile \
      --convert-to pdf --outdir "$W/ref" "$W/probe.pptx" >/dev/null 2>&1 )
  pdftoppm -png -scale-to-x 1280 -scale-to-y -1 "$W/ref/probe.pdf" "$W/ref/ref"
  echo "$SUM" > "$W/ref/.sum"
fi
rm -rf "$W/plota"; mkdir -p "$W/plota"
( cd "$APP" && node --experimental-strip-types --no-warnings --import ./tests/resolve.mjs "$HERE/render.mjs" "$W/probe.pptx" "$W/plota" )
"$HERE/shots.sh" "$W/plota"
python3 -P "$HERE/score.py" "$W/map.json" "$W/ref" "$W/plota" "$W/scores.json" "$W/sheet"
