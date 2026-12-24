#!/bin/bash
# shots.sh <dir>  — screenshot every <dir>/*.html (1280 × 720) to <dir>/<id>.png
# with a headless Chromium (CHROME, else Playwright's chrome-headless-shell, else chromium).
set -e
D=$(cd "$1" && pwd)
CH=${CHROME:-$(ls -d "$HOME"/.cache/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell 2>/dev/null | tail -1)}
[ -x "$CH" ] || CH=$(command -v chromium || command -v chromium-browser || command -v google-chrome)
[ -x "$CH" ] || { echo "no headless Chromium found: set CHROME=/path/to/chrome" >&2; exit 2; }
ls "$D"/*.html | xargs -P "${JOBS:-6}" -I{} sh -c '
  f="{}"; p="${f%.html}.png"
  "'"$CH"'" --headless --no-sandbox --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
    --window-size=1280,720 --virtual-time-budget=4000 --screenshot="$p" "file://$f" >/dev/null 2>&1 || echo "shot failed: $f" >&2'
