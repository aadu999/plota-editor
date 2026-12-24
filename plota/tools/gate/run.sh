#!/bin/bash
# tools/gate/run.sh <base-rev> [allow-file]
# The release gate: no phase may make Plota worse. Fails on any failing test (`npm test` and the
# slow sweeps, `npm run test:slow`), any review class (or the overall mean) getting worse, any diagram worse by
# more than 10 % that is not listed in the allow file (one id per line, a
# stated trade), or layout time regressing (a fixture > 1.25x and +50 ms, or
# the corpus total > 1.10x). Run from plota/.
set -e
BASE=${1:?usage: run.sh <base-rev> [allow-file]}; ALLOW=${2:-}
A=$(cd "$(dirname "$0")" && pwd); R=$(cd "$A/../.." && pwd); OUT=$R/out/gate; mkdir -p $OUT
NODE=${NODE:-node}
echo "[gate] tests"; (cd $R && npm test 2>&1 | tee $OUT/test.log | command grep -E "^# (tests|pass|fail)") ; command grep -q "^# fail 0" $OUT/test.log
echo "[gate] slow tests"; (cd $R && npm run test:slow 2>&1 | tee $OUT/test-slow.log | command grep -E "^# (tests|pass|fail)") ; command grep -q "^# fail 0" $OUT/test-slow.log
echo "[gate] review vs $BASE"; (cd $R && tools/review/run.sh --base $BASE > $OUT/review.log 2>&1)
echo "[gate] timing"; WT=$(mktemp -d); git -C $R worktree add -q --detach $WT/base $BASE
ln -s $R/node_modules $WT/base/plota/node_modules 2>/dev/null || true
BROOT=$WT/base/plota; [ -d $BROOT ] || BROOT=$WT/base
(cd $BROOT && ROOT=$BROOT $NODE --import ./tests/resolve.mjs $A/timing.mjs > $OUT/base-timing.json)
(cd $R && ROOT=$R $NODE --import ./tests/resolve.mjs $A/timing.mjs > $OUT/head-timing.json)
git -C $R worktree remove --force $WT/base; rm -rf $WT
$NODE $A/judge.mjs $R/out/summary.md $OUT/base-timing.json $OUT/head-timing.json $ALLOW
