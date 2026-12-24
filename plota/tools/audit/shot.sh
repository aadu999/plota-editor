#!/bin/bash
# shot.sh <dir> <id> [maxpx]  -> <dir>/png/<id>.png  (scaled to fit maxpx square, default 1990)
D=$1; ID=$2; M=${3:-1990}
export PATH=$HOME/.bun/bin:$PATH GSTACK_CHROMIUM_NO_SANDBOX=1; B="$HOME/.claude/skills/gstack/browse/dist/browse"
mkdir -p $D/png
$B viewport ${M}x${M} >/dev/null; $B goto "file://$D/$ID.html" >/dev/null; sleep 0.6
$B js "(() => { const s = document.querySelector('svg'); const w = +s.getAttribute('width'), h = +s.getAttribute('height'); const f = Math.min($M / w, $M / h); s.style.width = (w*f)+'px'; s.style.height = (h*f)+'px'; return w+'x'+h; })()" >/dev/null
$B screenshot --selector svg $D/png/$ID.png >/dev/null
