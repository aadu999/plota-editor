#!/bin/bash
# run.sh <root> <outdir> [--png]
#   Full defect audit of every corpus fixture and code template built from source tree <root>
#   (default: the live repo). Writes <outdir>/{<id>.svg,<id>.html,geom/,icons-ink.json,defects.json,summary.txt}
#   and, with --png, screenshots in <outdir>/png/.
set -e
A=$(cd "$(dirname "$0")" && pwd)
ROOT=${1:-$(cd "$A/../.." && pwd)}; OUT=${2:-$A/out}; mkdir -p $OUT
NODE=${NODE:-node}
cd $ROOT
ROOT=$ROOT $NODE --import ./tests/resolve.mjs $A/render.mjs $OUT > /dev/null
$A/iconInk.sh $OUT > /dev/null
$A/geom.sh $OUT
if [ "$3" = "--png" ]; then for f in $OUT/*.html; do id=$(basename $f .html); [ $id = icons ] || $A/shot.sh $OUT $id; done; fi
ROOT=$ROOT $NODE --import ./tests/resolve.mjs $A/detect.mjs $OUT | tee $OUT/summary.txt
