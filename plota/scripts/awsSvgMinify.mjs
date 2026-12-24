/**
 * Lossless-in-practice minification for the AWS Architecture Icons — see
 * `import-aws-icons.mjs` for what is stripped and why the artwork itself is
 * not touched. Pure functions; `tests/awsArchitectureIcons.test.mjs` runs them.
 */

// ── minify ───────────────────────────────────────────────────────────
/** decimals kept; `AWS_ICON_DECIMALS=7` reproduces the exports' own precision */
const SCALE = 10 ** Number(process.env.AWS_ICON_DECIMALS ?? 3);
const round = (n) => {
  const v = Math.round(parseFloat(n) * SCALE) / SCALE;
  return Object.is(v, -0) ? '0' : String(v);
};
const roundAll = (s) => s.replace(/-?\d*\.\d+(?:e[-+]?\d+)?/gi, round);

// ── path data ────────────────────────────────────────────────────────
const NUM = /[+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?/g;
const ARITY = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
const q3 = (v) => Math.round(v * SCALE) / SCALE;

/** `0.5` → `.5`, `-0.5` → `-.5`, `-0` → `0`. */
function fmt(v) {
  const r = q3(v);
  if (Object.is(r, -0) || r === 0) return '0';
  return String(r).replace(/^(-?)0\./, '$1.');
}

/**
 * Append numbers with the fewest separators a conforming parser still splits:
 * none before a `-`, none before a `.` when the previous number already has
 * its decimal point (`1.5.5` reads as 1.5, .5), a space otherwise.
 */
function joinNums(list, prev = '') {
  let out = '';
  for (const n of list) {
    const glue = !prev || n.startsWith('-') || (n.startsWith('.') && prev.includes('.'));
    out += (glue ? '' : ' ') + n;
    prev = n;
  }
  return out;
}

/**
 * Re-spell a path's data: the same points, written shorter.
 *
 * Every coordinate is rounded to 3 decimals in *absolute* terms first; a
 * relative coordinate is then the exact difference of two rounded absolutes,
 * so writing a segment relatively never accumulates error. Per segment the
 * shorter of the absolute and relative spellings is kept; a repeated command
 * letter is omitted (never the first after `M`, which would turn into an
 * implicit lineto); a straight line along one axis becomes `H`/`V`. With
 * `dropClose`, a final lineto back to the subpath's start is dropped before
 * `Z`, which draws that same edge — only for unstroked icons, where the two
 * render identically (a stroke would gain a join there).
 */
export function compactPath(d, dropClose) {
  // parse into absolute segments
  const segs = [];
  let cx = 0, cy = 0, sx = 0, sy = 0;
  for (const m of d.matchAll(/([MLHVCSQTAZmlhvcsqtaz])([^MLHVCSQTAZmlhvcsqtaz]*)/g)) {
    const op = m[1], U = op.toUpperCase(), rel = op !== U;
    const nums = (m[2].match(NUM) ?? []).map(Number);
    if (U === 'Z') { segs.push({ U: 'Z', p: [] }); cx = sx; cy = sy; continue; }
    const n = ARITY[U];
    for (let i = 0; i + n <= nums.length; i += n) {
      const a = nums.slice(i, i + n);
      const kind = U === 'M' && i > 0 ? 'L' : U;
      let p;
      if (kind === 'H') p = [q3(rel ? cx + a[0] : a[0]), cy];
      else if (kind === 'V') p = [cx, q3(rel ? cy + a[0] : a[0])];
      else if (kind === 'A') p = [a[0], a[1], a[2], a[3], a[4], q3(rel ? cx + a[5] : a[5]), q3(rel ? cy + a[6] : a[6])];
      else p = a.map((v, j) => q3(rel ? v + (j % 2 ? cy : cx) : v));
      const U2 = kind === 'H' || kind === 'V' ? 'L' : kind;
      segs.push({ U: U2, p });
      cx = p[p.length - 2]; cy = p[p.length - 1];
      if (kind === 'M') { sx = cx; sy = cy; }
    }
  }
  // drop a closing lineto that lands on the subpath start
  if (dropClose) {
    let start = null;
    for (let i = 0; i < segs.length; i++) {
      const g = segs[i];
      if (g.U === 'M') start = g.p;
      if (g.U === 'L' && segs[i + 1]?.U === 'Z' && start && g.p[0] === start[0] && g.p[1] === start[1]
        && segs[i - 1]?.U !== 'M') {
        segs.splice(i, 1); i--;
      }
    }
  }
  // emit
  let out = '', last = '', lastNum = '';
  cx = 0; cy = 0; sx = 0; sy = 0;
  for (const g of segs) {
    if (g.U === 'Z') { out += 'z'; last = 'z'; lastNum = ''; cx = sx; cy = sy; continue; }
    const [ex, ey] = g.p.slice(-2);
    const cand = [];
    if (g.U === 'L' && ey === cy && ex !== cx) {
      cand.push(['H', [fmt(ex)]], ['h', [fmt(ex - cx)]]);
    } else if (g.U === 'L' && ex === cx && ey !== cy) {
      cand.push(['V', [fmt(ey)]], ['v', [fmt(ey - cy)]]);
    } else if (g.U === 'A') {
      const [rx, ry, rot, la, sw] = g.p;
      cand.push(['A', [fmt(rx), fmt(ry), fmt(rot), String(la), String(sw), fmt(ex), fmt(ey)]]);
      cand.push(['a', [fmt(rx), fmt(ry), fmt(rot), String(la), String(sw), fmt(ex - cx), fmt(ey - cy)]]);
    } else {
      cand.push([g.U, g.p.map(fmt)]);
      cand.push([g.U.toLowerCase(), g.p.map((v, j) => fmt(v - (j % 2 ? cy : cx)))]);
    }
    let best = null;
    for (const [op, nums] of cand) {
      const implicit = op === last && last !== '';
      const text = implicit ? joinNums(nums, lastNum) : op + joinNums(nums);
      if (!best || text.length < best.text.length) best = { op, text, tail: nums[nums.length - 1] };
    }
    out += best.text;
    lastNum = best.tail;
    // after an M, a repeated pair is an implicit L — never let the next
    // segment ride on an M's letter
    last = best.op.toUpperCase() === 'M' ? '' : best.op;
    cx = ex; cy = ey;
    if (g.U === 'M') { sx = cx; sy = cy; }
  }
  return out;
}

/** Short stable per-icon id prefix (FNV-1a of the vendored path). */
function idPrefix(key) {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return 'a' + (h >>> 0).toString(36);
}

export function minify(raw, key) {
  let s = raw
    .replace(/<\?xml[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<title>[\s\S]*?<\/title>/g, '')
    .replace(/<desc>[\s\S]*?<\/desc>/g, '');

  // ids: keep (renamed) only the ones something points at
  const refs = new Set([
    ...[...s.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]),
    ...[...s.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]),
  ]);
  const p = idPrefix(key);
  const renamed = new Map([...refs].map((id, i) => [id, `${p}${i}`]));
  s = s.replace(/\sid="([^"]*)"/g, (_m, id) => (renamed.has(id) ? ` id="${renamed.get(id)}"` : ''));
  s = s.replace(/url\(#([^)]+)\)/g, (_m, id) => `url(#${renamed.get(id)})`);
  s = s.replace(/href="#([^"]+)"/g, (_m, id) => `href="#${renamed.get(id)}"`);

  // the root: namespace and viewBox first, then any presentation attribute it
  // carries (the Figma-exported category icons put `fill="none"` there, and
  // dropping it paints their outline frame solid black)
  const open = /<svg\b([^>]*)>/.exec(s);
  if (!open) throw new Error(`${key}: no <svg> root`);
  const vb = /viewBox="([^"]+)"/.exec(open[1]);
  if (!vb) throw new Error(`${key}: no viewBox`);
  const xlink = /xlink:/.test(s.slice(open.index + open[0].length));
  const keep = [...open[1].matchAll(/([\w:-]+)="([^"]*)"/g)]
    .filter(([, a]) => !/^(xmlns|xmlns:xlink|viewBox|width|height|version|id)$/.test(a))
    .map(([, a, v]) => ` ${a}="${v}"`).join('');
  s = s.slice(0, open.index)
    + `<svg xmlns="http://www.w3.org/2000/svg"${xlink ? ' xmlns:xlink="http://www.w3.org/1999/xlink"' : ''} viewBox="${vb[1]}"${keep}>`
    + s.slice(open.index + open[0].length);

  // geometry: round numbers, re-spell path data compactly
  const stroked = /\sstroke="(?!none")[^"]+"/.test(s);
  s = s.replace(/\s(d|points)="([^"]*)"/g, (_m, a, v) => {
    const d = a === 'd' ? compactPath(v, !stroked) : roundAll(v).replace(/\s+/g, ' ').trim();
    return ` ${a}="${d}"`;
  });
  s = s.replace(/\s(x|y|x1|y1|x2|y2|cx|cy|r|rx|ry|width|height|stroke-width|transform)="([^"]*)"/g,
    (_m, a, v) => ` ${a}="${roundAll(v).replace(/\s+/g, ' ').trim()}"`);

  // whitespace and empty elements
  s = s.replace(/>\s+</g, '><').replace(/\s+/g, ' ').replace(/\s*\/>/g, '/>').replace(/\s+>/g, '>').trim();
  s = s.replace(/<(\w+)([^<>]*)><\/\1>/g, '<$1$2/>');
  return s;
}

/**
 * What an icon paints with, independent of how it is spelled: the drawing
 * elements it has, every colour it names, its transforms, fill rules and
 * opacities. The importer records this for the *source* file in
 * `manifest.json`; the test recomputes it from the vendored copy, so a
 * minifier change that drops or alters anything that paints fails the build
 * without needing AWS's download to hand.
 */
export function inventory(svg) {
  const body = svg.replace(/<\?xml[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<title>[\s\S]*?<\/title>/g, '').replace(/<desc>[\s\S]*?<\/desc>/g, '');
  const elements = {};
  for (const m of body.matchAll(/<([a-zA-Z]+)[\s>/]/g)) {
    if (m[1] === 'svg' || m[1] === 'g' || m[1] === 'defs') continue;
    elements[m[1]] = (elements[m[1]] ?? 0) + 1;
  }
  const values = (attr) => [...new Set([...body.matchAll(new RegExp(`\\s${attr}="([^"]*)"`, 'g'))]
    .map((m) => m[1].trim().toLowerCase()))].sort();
  return {
    elements,
    fill: values('fill'),
    stroke: values('stroke'),
    'fill-rule': values('fill-rule'),
    'clip-rule': values('clip-rule'),
    opacity: values('opacity'),
    'fill-opacity': values('fill-opacity'),
    transforms: (body.match(/\stransform="/g) ?? []).length,
    viewBox: /viewBox="([^"]+)"/.exec(body)?.[1] ?? '',
  };
}
