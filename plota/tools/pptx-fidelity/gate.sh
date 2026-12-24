#!/bin/bash
# gate.sh [--update] — the fidelity regression gate on the synthetic templates (tests/fixtures/pptxSynth.mjs).
#
# Writes every synthetic .pptx/.potx, scores Plota's reproduction against LibreOffice (run.sh), and
# compares each file's mean and worst page score with tools/pptx-fidelity/baseline.json. Fails (exit 1)
# when a mean drops by more than 0.5 or a worst page by more than 1.5 (render noise stays under that).
# --update writes the current scores as the new baseline (commit it with the change that earned it).
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); APP=$(cd "$HERE/../.." && pwd)
W=${WORK:-$(mktemp -d)}
( cd "$APP" && node --experimental-strip-types --no-warnings --import ./tests/resolve.mjs tests/fixtures/pptxSynth.mjs "$W/files" >/dev/null )
for f in "$W"/files/*; do
  n=$(basename "${f%.*}")
  "$HERE/run.sh" "$f" "$W/$n" > "$W/$n.log" 2>&1 || { cat "$W/$n.log"; exit 2; }
done
python3 -P - "$W" "$HERE/baseline.json" "${1:-}" <<'PY'
import json, os, sys
w, base_path, mode = sys.argv[1], sys.argv[2], sys.argv[3]
now = {}
for n in sorted(os.listdir(os.path.join(w, 'files'))):
    name = n.rsplit('.', 1)[0]
    rows = json.load(open(os.path.join(w, name, 'scores.json')))
    s = [r['score'] for r in rows]
    now[name] = {'mean': round(sum(s) / len(s), 2), 'worst': round(min(s), 2), 'pages': len(s)}
if mode == '--update' or not os.path.exists(base_path):
    json.dump(now, open(base_path, 'w'), indent=1)
    print('baseline written:', json.dumps(now))
    sys.exit(0)
base = json.load(open(base_path))
bad = []
for k, v in now.items():
    b = base.get(k)
    flag = ''
    if b and (v['mean'] < b['mean'] - 0.5 or v['worst'] < b['worst'] - 1.5):
        flag = '  << REGRESSION'
        bad.append(k)
    print(f"{k:10s} mean {v['mean']:6.2f} (base {b['mean'] if b else '-':>6}) worst {v['worst']:6.2f} (base {b['worst'] if b else '-':>6}){flag}")
sys.exit(1 if bad else 0)
PY
