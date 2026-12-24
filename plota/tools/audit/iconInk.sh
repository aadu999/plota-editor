#!/bin/bash
# iconInk.sh <dir> : writes <dir>/icons-ink.json
D=$1; export PATH=$HOME/.bun/bin:$PATH GSTACK_CHROMIUM_NO_SANDBOX=1; B="$HOME/.claude/skills/gstack/browse/dist/browse"
${NODE:-node} $(dirname $0)/iconInk.mjs $D
$B goto "file://$D/icons.html" >/dev/null; sleep 1.5
$B js "window.measure()" > $D/icons-ink.json
