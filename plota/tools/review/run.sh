#!/bin/bash
# run.sh [--base <git-rev>] [--out <dir>] [--keep-base]
#
# The review sheet: every corpus fixture, code template and archetype built from this tree,
# measured with the audit detectors, scored, and laid out in one self-contained page,
# <out>/review.html (default out/). With --base, the same set is built from <git-rev> in a
# temporary git worktree — measured with *this* tree's detectors, score and archetypes, so
# both sides are judged by one ruler — and shown before/after, worst regression first.
#
# Needs Node 22 (NODE=..., or found under ~/.nvm) and the gstack browse binary.
set -e
H=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$H/../.." && pwd)
OUT=$ROOT/out; BASE=; KEEP=
while [ $# -gt 0 ]; do
  case "$1" in
    --base) BASE=$2; shift 2 ;;
    --out) OUT=$2; shift 2 ;;
    --keep-base) KEEP=1; shift ;;
    -h|--help) sed -n 2,10p "$0"; exit 0 ;;
    *) echo "unknown argument $1" >&2; exit 2 ;;
  esac
done
mkdir -p "$OUT"; OUT=$(cd "$OUT" && pwd)

# Node 22: the repo's .ts imports need it
NODE=${NODE:-node}
if ! "$NODE" -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)' 2>/dev/null; then
  NODE=$(ls -d "$HOME"/.nvm/versions/node/v2[2-9]*/bin/node 2>/dev/null | tail -1)
  [ -x "$NODE" ] || { echo "run.sh: Node 22+ required (set NODE=)" >&2; exit 1; }
fi
export NODE PATH="$(dirname "$NODE"):$PATH"

T0=$(date +%s)
stamp() { echo "[$(( $(date +%s) - T0 ))s] $*"; }

label() { # short sha, +dirty when the app tree has uncommitted changes
  local s; s=$(git -C "$1" rev-parse --short HEAD)
  [ -n "$(git -C "$1" status --porcelain -- . 2>/dev/null | command grep -v '^??' | head -1)" ] && s="$s+dirty"
  echo "$s"
}
HL=$(label "$ROOT")

collect() { # <app-root> <outdir>
  rm -rf "$2"; mkdir -p "$2"
  (cd "$1" && ROOT="$1" "$NODE" --import ./tests/resolve.mjs "$H/collect.mjs" "$2")
}

WT=
cleanup() { if [ -n "$WT" ] && [ -z "$KEEP" ]; then git -C "$ROOT" worktree remove --force "$WT" >/dev/null 2>&1 || true; rm -rf "$WT"; fi; }
trap cleanup EXIT

if [ -n "$BASE" ]; then
  SHA=$(git -C "$ROOT" rev-parse --verify --short "$BASE^{commit}")
  BL=$SHA
  TOP=$(git -C "$ROOT" rev-parse --show-toplevel)
  SUB=${ROOT#"$TOP"}; SUB=${SUB#/}
  WT=$(mktemp -d "${TMPDIR:-/tmp}/plota-review-base-XXXXXX")
  git -C "$ROOT" worktree add --detach --force "$WT" "$SHA" >/dev/null 2>&1
  BROOT=$WT/$SUB
  [ -e "$BROOT/node_modules" ] || ln -s "$(readlink -f "$ROOT/node_modules")" "$BROOT/node_modules"
  stamp "base $BL checked out at $WT"
  collect "$BROOT" "$OUT/base" > "$OUT/base.collect.log" 2>&1 &
  PB=$!
fi

collect "$ROOT" "$OUT/head" | sed "s/^/  head: /"
stamp "head $HL built"
"$H/measure.sh" "$OUT/head"
stamp "head measured"
"$NODE" "$H/analyse.mjs" "$OUT/head" | sed "s/^/  head: /" &
PA=$!

if [ -n "$BASE" ]; then
  wait $PB || { cat "$OUT/base.collect.log" >&2; exit 1; }
  sed "s/^/  base: /" "$OUT/base.collect.log"
  stamp "base $BL built"
  "$H/measure.sh" "$OUT/base"
  stamp "base measured"
  "$NODE" "$H/analyse.mjs" "$OUT/base" | sed "s/^/  base: /"
fi
wait $PA

echo
if [ -n "$BASE" ]; then
  "$NODE" "$H/sheet.mjs" "$OUT/review.html" "$OUT/head" "$HL" "$OUT/base" "$BL"
else
  "$NODE" "$H/sheet.mjs" "$OUT/review.html" "$OUT/head" "$HL"
fi
"$NODE" "$H/score.mjs" "$OUT/head" > "$OUT/scores.txt"
echo
echo "worst at $HL:"; sed -n 2,11p "$OUT/scores.txt"
echo
stamp "done: $OUT/review.html  ($OUT/scores.txt, $OUT/summary.md, $OUT/review.json)"
