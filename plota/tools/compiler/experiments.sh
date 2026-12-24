#!/bin/bash
# tools/compiler/experiments.sh [--out <dir>] [--jobs N] [strategy …]
# A0 Phase 4, experiments A and B (tools/compiler/experiments.mjs): every strategy named (all
# by default) builds the review set and the bench with the strategy installed in `layered`,
# measured in the browser and scored as the review scores; then the corpus import is timed,
# one strategy at a time; then the tables, against `today`. Run from plota/.
# About 2 minutes a strategy. Needs what tools/review/run.sh needs.
set -e
H=$(cd "$(dirname "$0")" && pwd); R=$(cd "$H/../.." && pwd)
OUT=$R/out/experiments; JOBS=4; NAMES=()
while [ $# -gt 0 ]; do
  case "$1" in
    --out) OUT=$2; shift 2 ;;
    --jobs) JOBS=$2; shift 2 ;;
    *) NAMES+=("$1"); shift ;;
  esac
done
NODE=${NODE:-node}
X() { (cd "$R" && "$NODE" --import ./tests/resolve.mjs "$H/experiments.mjs" "$@"); }
[ ${#NAMES[@]} -eq 0 ] && mapfile -t NAMES < <(X list)
[ "${NAMES[0]}" = today ] || NAMES=(today "${NAMES[@]}")
mkdir -p "$OUT"
echo "[experiments] build ${NAMES[*]}"
for n in "${NAMES[@]}"; do
  rm -rf "$OUT/$n"; mkdir -p "$OUT/$n"
  X build "$n" "$OUT/$n" > "$OUT/$n.build.log" 2>&1 &
  while [ "$(jobs -rp | wc -l)" -ge "$JOBS" ]; do wait -n; done
done
wait
for n in "${NAMES[@]}"; do
  echo "[experiments] measure $n"
  "$R/tools/review/measure.sh" "$OUT/$n"
  "$NODE" "$R/tools/review/analyse.mjs" "$OUT/$n" > /dev/null
done
for n in "${NAMES[@]}"; do X time "$n" "$OUT/$n"; done
X table "$OUT" "${NAMES[@]}" | tee "$OUT/tables.md"
