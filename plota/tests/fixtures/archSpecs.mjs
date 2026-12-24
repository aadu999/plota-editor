// Seeded architecture specs (create_architecture_spec's arguments): containers nested up to
// three deep (region > VPC > subnet, or a C4 system boundary), services inside them and
// beside them (users, third parties), connectors across. Shared by
// `tests/frameCover.test.mjs` (the app's builders) and the MCP server's
// `test/frameCover.mjs` (the tool itself). Deterministic per seed.

/** mulberry32 */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SERVICES = [
  ['API gateway', 'aws-api-gateway'], ['Orders function', 'aws-lambda'], ['Orders table', 'aws-dynamodb'],
  ['Assets bucket', 'aws-s3'], ['Queue', 'aws-sqs'], ['Database', 'aws-rds'], ['Cache', 'aws-elasticache'],
  ['Web app', undefined], ['Worker', undefined], ['Search', undefined], ['Auth service', undefined],
  ['Billing', undefined], ['Notifier', undefined], ['Reports', undefined], ['Scheduler', undefined],
];
const OUTSIDE = [['Users', 'users'], ['Stripe API', undefined], ['SMTP server', undefined], ['Site CDN', 'aws-cloudfront'], ['Partner API', undefined]];
const FRAMES = [['AWS eu-west-1', 'VPC', 'Private subnet'], ['Shop system', 'Backend', 'Data'], ['Azure westeurope', 'Virtual network', 'Apps subnet']];

/** One spec. `size` scales how many shapes it has (default 4–14 services). */
export function archSpec(seed, size = 1) {
  const r = rng(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const names = FRAMES[seed % FRAMES.length];
  const containers = [];
  const depth = 1 + Math.floor(r() * 3);
  // a chain region > vpc > subnet, plus sometimes a second frame beside one of them
  for (let d = 0; d < depth; d++) containers.push({ id: `f${d}`, text: names[d], ...(d ? { parent: `f${d - 1}` } : {}) });
  if (r() < 0.5) {
    const at = Math.floor(r() * containers.length);
    containers.push({ id: 'g', text: 'Shared services', ...(r() < 0.7 ? { parent: containers[at].id } : {}) });
  }
  const nodes = [];
  const n = Math.max(3, Math.round((4 + Math.floor(r() * 11)) * size));
  for (let i = 0; i < n; i++) {
    const [text, icon] = SERVICES[i % SERVICES.length];
    // most inside some frame, some at the top level beside the frames
    const parent = r() < 0.2 ? undefined : pick(containers).id;
    nodes.push({ id: `s${i}`, text: i >= SERVICES.length ? `${text} ${i}` : text, ...(icon ? { icon } : {}), ...(parent ? { parent } : {}) });
  }
  const outside = 1 + Math.floor(r() * 3);
  for (let i = 0; i < outside; i++) {
    const [text, icon] = OUTSIDE[i];
    nodes.push({ id: `o${i}`, text, ...(icon ? { icon } : { kind: i === 0 ? 'person' : undefined }) });
  }
  for (const x of nodes) if (x.kind === undefined) delete x.kind;
  const edges = [];
  const seen = new Set();
  const m = Math.round(nodes.length * (0.9 + r() * 0.6));
  for (let i = 0; i < m; i++) {
    const a = pick(nodes), b = pick(nodes);
    if (a === b || seen.has(`${a.id}>${b.id}`) || seen.has(`${b.id}>${a.id}`)) continue;
    seen.add(`${a.id}>${b.id}`);
    edges.push({ from: a.id, to: b.id, ...(r() < 0.4 ? { label: pick(['HTTPS', 'SQL', 'events', 'reads', 'publish']) } : {}) });
  }
  // every outside party talks to something inside
  for (let i = 0; i < outside; i++) if (!edges.some((e) => e.from === `o${i}` || e.to === `o${i}`)) edges.push({ from: `o${i}`, to: 's0' });
  return { title: `Spec ${seed}`, containers, nodes, edges };
}

/**
 * Every (frame, shape) pair where the shape is not a member of the frame (at any depth) and
 * the two rectangles overlap or come within `margin` px. Independent of the app's own
 * `frameCovers`, so the test does not grade the code with itself.
 */
export function coveredPairs(doc, margin = 0) {
  const ns = doc.nodes;
  const up = (id) => { const s = new Set(); for (let p = ns[id]?.parent; p && ns[p] && !s.has(p); p = ns[p].parent) s.add(p); return s; };
  const shown = Object.values(ns).filter((n) => !n.hidden);
  const frames = shown.filter((f) => shown.some((k) => k.parent === f.id));
  const out = [];
  for (const f of frames) {
    for (const n of shown) {
      if (n.id === f.id || up(n.id).has(f.id) || up(f.id).has(n.id)) continue;
      const ix = Math.min(f.x + f.w, n.x + n.w) - Math.max(f.x, n.x) + margin;
      const iy = Math.min(f.y + f.h, n.y + n.h) - Math.max(f.y, n.y) + margin;
      if (ix > 0.5 && iy > 0.5) out.push(`${f.text ?? f.id} over ${n.text ?? n.id}`);
    }
  }
  return out;
}

/** Members outside their frame (or closer than `margin` to its edge). */
export function strayMembers(doc, margin = 0) {
  const out = [];
  for (const n of Object.values(doc.nodes)) {
    const p = n.parent ? doc.nodes[n.parent] : undefined;
    if (!p || n.hidden || p.hidden) continue;
    if (n.x < p.x + margin - 0.5 || n.y < p.y + margin - 0.5 || n.x + n.w > p.x + p.w - margin + 0.5 || n.y + n.h > p.y + p.h - margin + 0.5) out.push(`${n.text ?? n.id} outside ${p.text ?? p.id}`);
  }
  return out;
}
