#!/bin/bash
# geom.sh <dir> [ids...] : browser-measured node outlines + text boxes -> <dir>/geom/<id>.json
D=$1; shift; mkdir -p $D/geom
export PATH=$HOME/.bun/bin:$PATH GSTACK_CHROMIUM_NO_SANDBOX=1; B="$HOME/.claude/skills/gstack/browse/dist/browse"
IDS="$@"; [ -z "$IDS" ] && IDS=$(cd $D && ls *.html | command grep -v "^icons.html" | sed 's/\.html$//')
JS=$(cat $(dirname $0)/geom.js)
for id in $IDS; do $B goto "file://$D/$id.html" >/dev/null; sleep 0.4; $B js "$JS" > $D/geom/$id.json; done
