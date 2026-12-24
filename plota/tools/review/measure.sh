#!/bin/bash
# measure.sh <outdir> : browser measurements for everything collect.mjs built
#   <outdir>/icons-ink.json   ink box of every icon glyph (tools/audit/iconInk.mjs)
#   <outdir>/geom/<id>.json   node outlines, text and chip boxes, one page load for all diagrams
set -e
D=$(cd "$1" && pwd); A=$(cd "$(dirname "$0")/../audit" && pwd)
export PATH=$HOME/.bun/bin:$PATH GSTACK_CHROMIUM_NO_SANDBOX=1
B="$HOME/.claude/skills/gstack/browse/dist/browse"
mkdir -p "$D/geom"
${NODE:-node} "$A/iconInk.mjs" "$D/svg" > /dev/null
$B goto "file://$D/svg/icons.html" > /dev/null; sleep 1.2
$B js "window.measure()" > "$D/icons-ink.json"
$B goto "file://$D/measure.html" > /dev/null; sleep 1
for f in "$D"/svg/*.svg; do
  id=$(basename "$f" .svg)
  $B js "geom('$id')" > "$D/geom/$id.json"
done
