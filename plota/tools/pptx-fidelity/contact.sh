#!/bin/bash
# contact.sh <file.diagram.json|deck.pptx> <out dir> [cols]  — every page as a PNG plus contact.png (a grid)
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); APP=$(cd "$HERE/../.." && pwd)
IN=$(realpath "$1"); mkdir -p "$2"; O=$(cd "$2" && pwd); rm -f "$O"/*.html "$O"/*.png
( cd "$APP" && node --experimental-strip-types --no-warnings --import ./tests/resolve.mjs "$HERE/render.mjs" "$IN" "$O" --pages all )
"$HERE/shots.sh" "$O"
python3 -P - "$O" "${3:-4}" <<'PY'
import sys, glob, os, json, cv2, numpy as np
d, cols = sys.argv[1], int(sys.argv[2])
order = [p['id'] for p in json.load(open(os.path.join(d, 'convert.json')))['pages']]
ims = []
for pid in order:
    im = cv2.imread(os.path.join(d, pid + '.png'))
    if im is None: continue
    im = cv2.resize(im, (480, 270), interpolation=cv2.INTER_AREA)
    cv2.putText(im, pid, (6, 264), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 0, 255), 1)
    ims.append(cv2.copyMakeBorder(im, 2, 2, 2, 2, cv2.BORDER_CONSTANT, value=(160, 160, 160)))
while len(ims) % cols: ims.append(np.full_like(ims[0], 255))
cv2.imwrite(os.path.join(d, 'contact.png'), np.vstack([np.hstack(ims[i:i + cols]) for i in range(0, len(ims), cols)]))
PY
