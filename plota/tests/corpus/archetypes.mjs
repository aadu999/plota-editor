/**
 * Archetypes: realistic generated charts for the review sheet (M14).
 *
 * The corpus fixtures are the charts people reported; `generate.mjs` makes
 * charts that are *large* for the budget tests. These are neither: they are
 * the kinds of diagram people actually draw — an architecture with sections, a
 * data pipeline, a CI/CD flow with gates, a state machine, a runbook, an org
 * chart, an ERD, a cross-team process — with multi-word names and labelled
 * decision branches, at sizes from 8 to 90 shapes, LR and TD, three seeds each.
 *
 * They are **review material, not a gate**: they are not in `fixtures.mjs`,
 * `baseline.json` or the bench, so adding or changing one never churns a
 * regression number. `tools/review/run.sh` renders them next to the corpus and
 * scores them; `tests/reviewScore.test.mjs` pins that the same seed gives the
 * same source.
 *
 * Deterministic: a fixed LCG per (class, seed, direction), no `Math.random`,
 * no clock, no environment.
 */

/** The LCG `generate.mjs` uses, wrapped with the helpers every generator needs. */
export function rng(seed) {
  let s = seed >>> 0;
  const next = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  const int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)); // inclusive
  const pick = (a) => a[Math.floor(next() * a.length)];
  const chance = (p) => next() < p;
  const shuffle = (a) => {
    const b = a.slice();
    for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; }
    return b;
  };
  /** `n` distinct items of `a`, in a seeded order. */
  const take = (a, n) => shuffle(a).slice(0, Math.min(n, a.length));
  return { next, int, pick, chance, shuffle, take };
}

/** A stable 32-bit hash of a string (FNV-1a), so each class gets its own stream. */
function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619) >>> 0;
  return h >>> 0;
}

/** Mermaid-safe label: quotes are the only thing the flowchart reader cannot take inside `["…"]`. */
const q = (s) => `"${String(s).replace(/"/g, "'")}"`;

/** A small builder so generators speak in shapes and connectors, not in strings. */
function chart(dir) {
  const lines = [`flowchart ${dir}`];
  const ids = new Set();
  let indent = '  ';
  const uid = (base) => {
    const b = base.replace(/[^A-Za-z0-9]/g, '').replace(/^(\d)/, 'n$1') || 'n';
    let id = b, k = 2;
    while (ids.has(id)) id = `${b}${k++}`;
    ids.add(id);
    return id;
  };
  const shape = {
    box: (t) => `[${q(t)}]`,
    round: (t) => `(${q(t)})`,
    stadium: (t) => `([${q(t)}])`,
    db: (t) => `[(${q(t)})]`,
    sub: (t) => `[[${q(t)}]]`,
    decision: (t) => `{${q(t)}}`,
    doc: (t) => `@{ shape: doc, label: ${q(t)} }`,
    circle: (t) => `((${q(t)}))`,
  };
  let nodes = 0, edges = 0;
  return {
    /** declare a shape; returns its id */
    node(text, kind = 'box', idBase = text) {
      const id = uid(idBase);
      lines.push(`${indent}${id}${shape[kind](text)}`);
      nodes++;
      return id;
    },
    edge(a, b, label, style = 'solid') {
      const arrow = style === 'dotted' ? (label ? `-. ${label} .->` : '-.->') : style === 'thick' ? '==>' : '-->';
      lines.push(`${indent}${a} ${label && style !== 'dotted' ? `${arrow}|${label}|` : arrow} ${b}`);
      edges++;
    },
    open(title, idBase = title) {
      const id = uid(idBase);
      lines.push(`${indent}subgraph ${id} [${q(title)}]`);
      indent += '  ';
      return id;
    },
    close() { indent = indent.slice(2); lines.push(`${indent}end`); },
    get nodes() { return nodes; },
    get edges() { return edges; },
    text: () => lines.join('\n'),
  };
}

// ───────────────────────────── vocabularies

const SERVICES = {
  Identity: ['Auth service', 'Session service', 'User profile service', 'Token issuer', 'Permissions service'],
  Catalogue: ['Catalogue service', 'Pricing service', 'Product search', 'Recommendations', 'Media service'],
  Orders: ['Orders service', 'Cart service', 'Checkout service', 'Returns service', 'Invoice generator'],
  Payments: ['Payments service', 'Fraud scoring', 'Refunds service', 'Ledger service', 'Payout scheduler'],
  Inventory: ['Inventory service', 'Reservation service', 'Stock sync job', 'Warehouse adapter'],
  Shipping: ['Shipping service', 'Rate calculator', 'Label printer', 'Tracking service'],
  Notifications: ['Notification service', 'Email worker', 'SMS worker', 'Push gateway', 'Template renderer'],
  Search: ['Search API', 'Indexer worker', 'Query suggester', 'Ranking service'],
  Analytics: ['Event collector', 'Clickstream processor', 'Reporting API', 'Metrics aggregator'],
  Admin: ['Admin console', 'Back-office API', 'Audit log service', 'Feature flags'],
  Support: ['Ticketing service', 'Chat service', 'Knowledge base', 'Case router'],
  Billing: ['Billing service', 'Subscription manager', 'Tax calculator', 'Dunning worker'],
};
const THIRD = ['Payments provider', 'Email provider', 'SMS gateway', 'Courier API', 'Tax API', 'Maps API', 'CRM'];

// ───────────────────────────── 1. microservice architecture, 6–14 sections

function microservices(R, dir, size) {
  const c = chart(dir);
  // Clients, Edge, Messaging and Data always; Third parties from 7 sections, Observability from 8
  const fixed = 4 + (size.sections >= 7 ? 1 : 0) + (size.sections >= 8 ? 1 : 0);
  const domains = R.take(Object.keys(SERVICES), Math.max(2, size.sections - fixed));
  // clients and edge
  c.open('Clients');
  const clients = R.take(['Web storefront', 'Mobile app', 'Partner portal', 'Admin web app'], R.int(2, 3)).map((t) => c.node(t));
  c.close();
  c.open('Edge');
  const cdn = c.node('CDN');
  const gw = c.node('API gateway');
  const waf = R.chance(0.5) ? c.node('Web firewall') : null;
  c.close();
  for (const k of clients) c.edge(k, cdn);
  if (waf) { c.edge(cdn, waf); c.edge(waf, gw); } else c.edge(cdn, gw);
  // services
  const entries = [], all = [], home = {};
  const perDomain = Math.max(2, Math.round(size.nodes / (domains.length + 3)));
  for (const d of domains) {
    c.open(d);
    const names = R.take(SERVICES[d], R.int(2, Math.min(SERVICES[d].length, perDomain)));
    const ids = names.map((t) => c.node(t));
    for (let i = 1; i < ids.length; i++) if (R.chance(0.6)) c.edge(ids[0], ids[i], R.chance(0.25) ? R.pick(['calls', 'reads', 'enqueues']) : undefined);
    c.close();
    entries.push(ids[0]); all.push(...ids);
    for (const x of ids) home[x] = d;
  }
  for (const e of entries) if (R.chance(0.8)) c.edge(gw, e);
  // messaging
  c.open('Messaging');
  const bus = c.node('Event bus', 'sub');
  const dlq = R.chance(0.5) ? c.node('Dead letter queue', 'db') : null;
  c.close();
  if (dlq) c.edge(bus, dlq, 'failed');
  const publishers = R.take(all, R.int(2, Math.min(5, all.length)));
  for (const p of publishers) c.edge(p, bus, R.chance(0.4) ? 'publishes' : undefined);
  const consumers = R.take(all.filter((x) => !publishers.includes(x)), R.int(1, 4));
  for (const s of consumers) c.edge(bus, s, R.chance(0.3) ? 'consumes' : undefined);
  // data
  c.open('Data');
  // each domain owns its store; a cache and object storage are shared
  const own = Object.fromEntries(domains.filter(() => R.chance(0.8)).map((d) => [d, c.node(`${d} DB`, 'db')]));
  const shared = R.take(['Session cache', 'Object storage', 'Search index'], R.int(1, 2)).map((t) => c.node(t, 'db'));
  c.close();
  for (const s of all) {
    if (own[home[s]] && R.chance(0.55)) c.edge(s, own[home[s]], R.chance(0.15) ? R.pick(['reads', 'writes']) : undefined);
    else if (R.chance(0.2)) c.edge(s, R.pick(shared));
  }
  // observability and third parties only once there are sections to spare
  if (size.sections >= 8) {
    c.open('Observability');
    const logs = c.node('Log pipeline'), mon = c.node('Metrics and alerts');
    c.close();
    for (const s of R.take(all, 3)) c.edge(s, R.chance(0.5) ? logs : mon, undefined, 'dotted');
  }
  if (size.sections >= 7) {
    c.open('Third parties');
    const ext = R.take(THIRD, R.int(2, 3)).map((t) => c.node(t));
    c.close();
    for (const x of ext) c.edge(R.pick(all), x, R.chance(0.4) ? R.pick(['webhook', 'REST', 'batch upload']) : undefined);
  }
  return c;
}

// ───────────────────────────── 2. data / ETL pipeline

const SOURCES = ['Orders DB', 'CRM export', 'Clickstream', 'Billing API', 'Support tickets', 'IoT telemetry', 'Ad spend feed', 'HR system'];
const TRANSFORMS = ['Deduplicate records', 'Normalise currencies', 'Join customer keys', 'Sessionise events', 'Apply GDPR masking', 'Enrich with geo data', 'Compute daily aggregates', 'Build slowly changing dims', 'Score churn model'];
const MARTS = ['Finance mart', 'Marketing mart', 'Product mart', 'Ops mart', 'Customer 360'];
const SINKS = ['Revenue dashboard', 'Exec weekly report', 'Churn alerts', 'Reverse ETL to CRM', 'Data science notebooks'];

function etl(R, dir, size) {
  const c = chart(dir);
  const framed = size.nodes >= 14;
  const nSrc = R.int(2, Math.min(SOURCES.length, 2 + Math.floor(size.nodes / 8)));
  if (framed) c.open('Sources');
  const srcs = R.take(SOURCES, nSrc).map((t) => c.node(t, /DB|system/.test(t) ? 'db' : 'box'));
  if (framed) c.close();
  if (framed) c.open('Ingestion');
  const land = c.node('Raw landing zone', 'db');
  const cdc = c.node(R.pick(['Ingest scheduler', 'CDC connector', 'Batch loader']));
  if (framed) c.close();
  for (const s of srcs) c.edge(s, cdc, R.chance(0.3) ? R.pick(['hourly', 'stream', 'nightly']) : undefined);
  c.edge(cdc, land);
  if (framed) c.open('Validation');
  const schema = c.node('Schema valid?', 'decision');
  const quarantine = c.node('Quarantine bucket', 'db');
  const alert = c.node('Alert data owner');
  if (framed) c.close();
  c.edge(land, schema);
  c.edge(schema, quarantine, 'No');
  c.edge(quarantine, alert);
  if (framed) c.open('Transform');
  const steps = R.take(TRANSFORMS, Math.max(2, Math.min(TRANSFORMS.length, size.nodes - nSrc - 10))).map((t) => c.node(t));
  if (framed) c.close();
  c.edge(schema, steps[0], 'Yes');
  for (let i = 1; i < steps.length; i++) c.edge(steps[R.chance(0.75) ? i - 1 : Math.max(0, i - 2)], steps[i]);
  const dq = c.node('Row counts match?', 'decision');
  c.edge(steps[steps.length - 1], dq);
  c.edge(dq, R.pick(steps.slice(0, Math.max(1, steps.length - 1))), 'No, re-run');
  if (framed) c.open('Serve');
  const wh = c.node('Warehouse', 'db');
  const marts = R.take(MARTS, R.int(1, 3)).map((t) => c.node(t, 'db'));
  const sinks = R.take(SINKS, R.int(1, 3)).map((t) => c.node(t));
  if (framed) c.close();
  c.edge(dq, wh, 'Yes');
  for (const m of marts) c.edge(wh, m);
  for (const s of sinks) c.edge(R.pick(marts), s);
  const cat = c.node('Data catalogue', 'doc');
  c.edge(wh, cat, 'lineage', 'dotted');
  return c;
}

// ───────────────────────────── 3. CI/CD with quality gates

function cicd(R, dir, size) {
  const c = chart(dir);
  const push = c.node('Developer pushes commit', 'stadium');
  const build = c.node('Build and compile');
  c.edge(push, build);
  let last = build;
  const fix = c.node('Fix and push again');
  c.edge(fix, push);
  const notify = c.node('Notify the author');
  c.edge(notify, fix);
  // parallel checks
  const checks = R.take(['Unit tests', 'Lint and format', 'Security scan', 'Licence check', 'Type check', 'Dependency audit'], R.int(2, Math.min(6, 2 + Math.floor(size.nodes / 10))));
  const ids = checks.map((t) => c.node(t));
  for (const k of ids) c.edge(last, k);
  const g1 = c.node('All checks green?', 'decision');
  for (const k of ids) c.edge(k, g1);
  c.edge(g1, notify, 'No');
  last = g1;
  const gates = [
    ['Coverage at least 80%?', 'Coverage report', 'No'],
    ['Image signed?', 'Sign container image', 'Unsigned'],
    ['Smoke tests pass?', 'Deploy to staging', 'Fail'],
    ['Load test within SLO?', 'Run load test', 'Over budget'],
    ['Change approved?', 'Request change approval', 'Rejected'],
    ['Canary healthy?', 'Canary to 5% of traffic', 'Unhealthy'],
  ];
  const n = Math.max(2, Math.min(gates.length, Math.round((size.nodes - 8) / 3)));
  const chosen = gates.slice(0, n);
  let first = true;
  for (const [gate, step, no] of chosen) {
    const s = c.node(step);
    c.edge(last, s, first ? 'Yes' : 'Pass');
    first = false;
    const g = c.node(gate, 'decision');
    c.edge(s, g);
    if (/Canary/.test(gate)) {
      const rb = c.node('Automatic rollback');
      c.edge(g, rb, no);
      c.edge(rb, notify);
    } else if (/approved/.test(gate)) {
      c.edge(g, R.chance(0.5) ? fix : notify, no);
    } else {
      c.edge(g, R.chance(0.6) ? notify : fix, no);
    }
    last = g;
  }
  const prod = c.node('Deploy to production');
  c.edge(last, prod, 'Yes');
  const done = c.node('Release tagged', 'stadium');
  c.edge(prod, done);
  if (size.nodes > 22) {
    const notes = c.node('Release notes', 'doc');
    c.edge(prod, notes, 'publishes', 'dotted');
  }
  return c;
}

// ───────────────────────────── 4. state machine

const MACHINES = [
  {
    title: 'Order',
    states: ['Draft', 'Submitted', 'Awaiting payment', 'Paid', 'Picking', 'Packed', 'Shipped', 'Delivered', 'Returned', 'Refunded', 'Cancelled', 'On hold'],
    tx: [['Draft', 'Submitted', 'submit'], ['Submitted', 'Awaiting payment', 'confirm'], ['Awaiting payment', 'Paid', 'payment captured'], ['Awaiting payment', 'Cancelled', 'timeout'], ['Paid', 'Picking', 'release'], ['Picking', 'On hold', 'stock short'], ['On hold', 'Picking', 'restocked'], ['On hold', 'Cancelled', 'give up'], ['Picking', 'Packed', 'packed'], ['Packed', 'Shipped', 'courier scan'], ['Shipped', 'Delivered', 'proof of delivery'], ['Delivered', 'Returned', 'return requested'], ['Returned', 'Refunded', 'inspected'], ['Submitted', 'Draft', 'edit'], ['Paid', 'Refunded', 'cancel after pay']],
  },
  {
    title: 'Support ticket',
    states: ['New', 'Triaged', 'Assigned', 'In progress', 'Waiting on customer', 'Escalated', 'Resolved', 'Reopened', 'Closed', 'Duplicate'],
    tx: [['New', 'Triaged', 'triage'], ['New', 'Duplicate', 'matches existing'], ['Triaged', 'Assigned', 'assign'], ['Assigned', 'In progress', 'start work'], ['In progress', 'Waiting on customer', 'need info'], ['Waiting on customer', 'In progress', 'customer replies'], ['Waiting on customer', 'Closed', 'no reply 14 days'], ['In progress', 'Escalated', 'SLA breach'], ['Escalated', 'In progress', 'expert assigned'], ['In progress', 'Resolved', 'fix shipped'], ['Resolved', 'Reopened', 'still broken'], ['Reopened', 'Assigned', 're-assign'], ['Resolved', 'Closed', 'confirmed']],
  },
  {
    title: 'Connection',
    states: ['Idle', 'Resolving', 'Connecting', 'TLS handshake', 'Connected', 'Draining', 'Backoff', 'Failed', 'Closed'],
    tx: [['Idle', 'Resolving', 'open'], ['Resolving', 'Connecting', 'address found'], ['Resolving', 'Backoff', 'DNS error'], ['Connecting', 'TLS handshake', 'socket open'], ['Connecting', 'Backoff', 'refused'], ['TLS handshake', 'Connected', 'verified'], ['TLS handshake', 'Failed', 'bad certificate'], ['Connected', 'Draining', 'shutdown'], ['Connected', 'Backoff', 'reset by peer'], ['Backoff', 'Resolving', 'retry'], ['Backoff', 'Failed', 'max retries'], ['Draining', 'Closed', 'drained'], ['Failed', 'Idle', 'reset']],
  },
];

function stateMachine(R, dir, size) {
  const c = chart(dir);
  const m = MACHINES[R.int(0, MACHINES.length - 1)];
  const keep = Math.max(5, Math.min(m.states.length, size.nodes - 2));
  const states = new Set(m.states.slice(0, keep));
  const id = {};
  const start = c.node('Start', 'circle', 'start');
  for (const s of m.states) if (states.has(s)) id[s] = c.node(s, 'round');
  c.edge(start, id[m.states[0]]);
  for (const [a, b, ev] of m.tx) if (states.has(a) && states.has(b)) c.edge(id[a], id[b], ev);
  // terminal states (no outgoing) feed the end marker
  const outs = new Set(m.tx.filter(([a, b]) => states.has(a) && states.has(b)).map(([a]) => a));
  const end = c.node('End', 'circle', 'end');
  for (const s of m.states) if (states.has(s) && !outs.has(s)) c.edge(id[s], end);
  return c;
}

// ───────────────────────────── 5. incident / decision runbook

const RUNBOOK = [
  ['step', 'Alert fires'], ['step', 'Page on-call engineer'], ['ask', 'Acknowledged in 5 min?', 'Escalate to secondary'],
  ['step', 'Check service dashboard'], ['ask', 'Customer impact?', 'Log and fix in hours'], ['step', 'Declare incident'],
  ['step', 'Open incident channel'], ['doc', 'Status page update'], ['ask', 'Recent deploy?', 'Check upstream dependencies'],
  ['step', 'Roll back last release'], ['ask', 'Error rate falling?', 'Form new hypothesis'], ['step', 'Scale out workers'],
  ['ask', 'Database healthy?', 'Fail over to replica'], ['step', 'Flush bad cache keys'], ['ask', 'Latency within SLO?', 'Shed non-critical traffic'],
  ['step', 'Monitor for 30 minutes'], ['ask', 'Still green?', 'Re-open investigation'], ['step', 'Resolve incident'],
  ['doc', 'Postmortem draft'], ['step', 'File action items'], ['ask', 'Repeat incident?', 'Schedule review'], ['step', 'Close incident'],
];

function runbook(R, dir, size) {
  const c = chart(dir);
  const n = Math.max(6, Math.min(RUNBOOK.length, Math.round(size.nodes * 0.62)));
  const ids = [];
  const asks = [];
  for (let i = 0; i < n; i++) {
    const [k, t] = RUNBOOK[i];
    const kind = i === 0 ? 'stadium' : k === 'ask' ? 'decision' : k === 'doc' ? 'doc' : 'box';
    ids.push(c.node(t, kind));
    if (k === 'ask') asks.push(i);
  }
  const end = c.node('Incident closed', 'stadium');
  for (let i = 1; i < n; i++) c.edge(ids[i - 1], ids[i], RUNBOOK[i - 1][0] === 'ask' ? 'Yes' : undefined);
  c.edge(ids[n - 1], end, RUNBOOK[n - 1][0] === 'ask' ? 'Yes' : undefined);
  // every "No" goes to a side step that either loops back or rejoins further on
  for (const i of asks) {
    const side = c.node(RUNBOOK[i][2]);
    c.edge(ids[i], side, 'No');
    const r = R.next();
    if (r < 0.45) c.edge(side, ids[Math.max(0, i - R.int(1, 3))], 'retry');
    else if (r < 0.8) c.edge(side, ids[Math.min(n - 1, i + R.int(2, 3))]);
    else { const s2 = c.node(R.pick(['Page database on-call', 'Engage vendor support', 'Notify leadership', 'Freeze deploys'])); c.edge(side, s2); c.edge(s2, ids[Math.min(n - 1, i + 1)]); }
  }
  if (size.nodes > 20) {
    const tel = c.node('Telemetry', 'db');
    c.edge(tel, ids[Math.min(n - 1, 3)], 'informs', 'dotted');
    const book = c.node('Service runbook', 'doc');
    c.edge(book, ids[Math.min(n - 1, 5)], 'guides', 'dotted');
  }
  return c;
}

// ───────────────────────────── 6. org / hierarchy tree

const ORG = {
  top: ['Chief Executive Officer'],
  vp: ['VP Engineering', 'VP Product', 'VP Sales', 'VP Operations', 'Chief Financial Officer', 'VP People', 'VP Marketing'],
  dir: ['Director, Platform', 'Director, Apps', 'Director, Data', 'Director, Security', 'Director, Design', 'Director, EMEA Sales', 'Director, Americas Sales', 'Director, Finance', 'Director, Support', 'Director, Talent', 'Director, Brand', 'Director, Growth', 'Director, Infrastructure', 'Director, Partnerships'],
  team: ['Payments API team', 'Mobile team', 'Web team', 'Search team', 'Data platform team', 'ML team', 'SRE team', 'Identity team', 'Billing team', 'Design systems team', 'Research team', 'Enterprise accounts', 'Mid-market sales', 'Solutions engineering', 'Accounts payable', 'Payroll', 'Tier 1 support', 'Tier 2 support', 'Recruiting', 'Learning and development', 'Content team', 'Events team', 'Lifecycle marketing', 'Developer relations', 'Compliance team', 'Procurement', 'Facilities', 'IT helpdesk', 'QA guild', 'Release team', 'Analytics team', 'Pricing team', 'Onboarding team', 'Partner success', 'Field marketing', 'Brand studio', 'Core API team', 'Notifications team', 'Growth squad', 'Experimentation', 'Localisation', 'Docs team', 'Network team', 'Storage team', 'Observability team', 'Fraud team', 'Trust and safety', 'Legal ops', 'Revenue ops', 'Customer insights', 'Accessibility team', 'Edge team', 'Platform tools', 'Data governance', 'Warehouse team', 'Logistics team', 'Vendor management', 'People ops', 'Benefits team', 'Treasury', 'Tax team', 'Audit team', 'Integrations team', 'Commerce team', 'Catalogue team', 'Checkout team', 'Ads team', 'Partnerships team', 'Media team', 'Community team', 'Ops analytics', 'Field ops', 'Supply planning', 'Quality team', 'Security ops', 'AppSec team', 'Identity governance', 'Endpoint team', 'Help centre', 'Social team'],
};

function orgTree(R, dir, size) {
  const c = chart(dir);
  const ceo = c.node(ORG.top[0]);
  let budget = size.nodes - 1;
  const vps = R.take(ORG.vp, Math.max(2, Math.min(ORG.vp.length, Math.round(Math.sqrt(size.nodes) * 0.8))));
  const dirs = R.shuffle(ORG.dir), teams = R.shuffle(ORG.team);
  let di = 0, ti = 0;
  const vpIds = vps.map((t) => c.node(t));
  budget -= vpIds.length;
  for (const v of vpIds) c.edge(ceo, v);
  // breadth first so the budget spreads across the tree
  const dirIds = [];
  for (let round = 0; budget > 0 && round < 3; round++) for (const v of vpIds) {
    if (budget <= 0 || di >= dirs.length) break;
    if (round > 0 && R.chance(0.5)) continue;
    const d = c.node(dirs[di++]); c.edge(v, d); dirIds.push(d); budget--;
  }
  const parents = dirIds.length ? dirIds : vpIds;
  for (let round = 0; budget > 0 && ti < teams.length; round++) for (const d of parents) {
    if (budget <= 0 || ti >= teams.length) break;
    if (round > 0 && R.chance(0.35)) continue;
    const t = c.node(teams[ti++]); c.edge(d, t); budget--;
  }
  // a dotted-line report or two: matrix management
  if (size.nodes > 30 && dirIds.length > 3) c.edge(R.pick(dirIds), R.pick(vpIds), 'dotted line', 'dotted');
  return c;
}

// ───────────────────────────── 7. ERD-like

const TABLES = [
  ['Customers', ['Orders', 'places'], ['Addresses', 'has'], ['Payment methods', 'stores'], ['Reviews', 'writes']],
  ['Orders', ['Order lines', 'contains'], ['Payments', 'paid by'], ['Shipments', 'fulfilled by'], ['Invoices', 'billed as']],
  ['Order lines', ['Products', 'references']],
  ['Products', ['Categories', 'belongs to'], ['Prices', 'priced by'], ['Stock levels', 'tracked in'], ['Suppliers', 'sourced from']],
  ['Shipments', ['Carriers', 'carried by'], ['Warehouses', 'ships from']],
  ['Warehouses', ['Stock levels', 'holds']],
  ['Reviews', ['Products', 'rates']],
  ['Payments', ['Refunds', 'reversed by'], ['Payment methods', 'charged to']],
  ['Invoices', ['Tax rates', 'applies']],
  ['Suppliers', ['Purchase orders', 'receives']],
  ['Purchase orders', ['Products', 'restocks']],
  ['Employees', ['Warehouses', 'works at'], ['Shipments', 'packs']],
  ['Coupons', ['Orders', 'discounts']],
  ['Categories', ['Categories', 'parent of']],
];
const DOMAIN = { Customers: 'Customer', Addresses: 'Customer', 'Payment methods': 'Customer', Reviews: 'Customer', Orders: 'Sales', 'Order lines': 'Sales', Payments: 'Sales', Invoices: 'Sales', Refunds: 'Sales', Coupons: 'Sales', 'Tax rates': 'Sales', Products: 'Catalogue', Categories: 'Catalogue', Prices: 'Catalogue', Suppliers: 'Catalogue', 'Purchase orders': 'Catalogue', Shipments: 'Fulfilment', Carriers: 'Fulfilment', Warehouses: 'Fulfilment', 'Stock levels': 'Fulfilment', Employees: 'Fulfilment' };

function erd(R, dir, size) {
  const c = chart(dir);
  // grow the table set from Customers along relations until the budget is met
  const want = Math.max(5, Math.min(Object.keys(DOMAIN).length, size.nodes));
  const rel = TABLES.flatMap(([a, ...bs]) => bs.map(([b, l]) => [a, b, l]));
  const keep = new Set(['Customers']);
  for (let guard = 0; keep.size < want && guard < 200; guard++) {
    const cand = rel.filter(([a, b]) => keep.has(a) !== keep.has(b));
    if (!cand.length) break;
    const [a, b] = R.pick(cand); keep.add(keep.has(a) ? b : a);
  }
  const grouped = size.nodes >= 12;
  const id = {};
  const tables = [...keep];
  if (grouped) {
    for (const dom of ['Customer', 'Sales', 'Catalogue', 'Fulfilment']) {
      const ts = tables.filter((t) => DOMAIN[t] === dom);
      if (!ts.length) continue;
      c.open(`${dom} domain`);
      for (const t of ts) id[t] = c.node(t, 'db');
      c.close();
    }
  } else for (const t of tables) id[t] = c.node(t, 'db');
  for (const [a, b, l] of rel) if (keep.has(a) && keep.has(b) && a !== b) c.edge(id[a], id[b], R.chance(0.8) ? l : R.pick(['1..*', '0..1', 'many to one']));
  return c;
}

// ───────────────────────────── 8. cross-team swimlane process

const LANES = ['Customer', 'Sales', 'Finance', 'Legal', 'Warehouse', 'Support', 'Engineering'];
const PROCESS = [
  ['Customer', 'Submit purchase request'], ['Sales', 'Qualify the lead'], ['Sales', 'Deal size over 50k?', 'ask', 'Legal'],
  ['Legal', 'Review contract terms'], ['Legal', 'Terms acceptable?', 'ask', 'Sales'], ['Sales', 'Send quote'],
  ['Customer', 'Accept quote?', 'ask', 'Sales'], ['Finance', 'Run credit check'], ['Finance', 'Credit approved?', 'ask', 'Customer'],
  ['Finance', 'Issue invoice'], ['Customer', 'Pay invoice'], ['Finance', 'Payment received?', 'ask', 'Finance'],
  ['Warehouse', 'Pick and pack order'], ['Warehouse', 'Items in stock?', 'ask', 'Sales'], ['Warehouse', 'Ship order'],
  ['Customer', 'Receive delivery'], ['Support', 'Onboarding call'], ['Engineering', 'Provision account'],
  ['Support', 'Customer satisfied?', 'ask', 'Engineering'], ['Support', 'Close the case'],
];

function swimlane(R, dir, size) {
  const c = chart(dir);
  const n = Math.max(6, Math.min(PROCESS.length, Math.round(size.nodes * 0.75)));
  const steps = PROCESS.slice(0, n);
  const lanes = LANES.filter((l) => steps.some((s) => s[0] === l));
  const id = new Array(n);
  const sides = [];
  for (const lane of lanes) {
    c.open(lane, `lane${lane}`);
    steps.forEach((s, i) => { if (s[0] === lane) id[i] = c.node(s[1], s[2] === 'ask' ? 'decision' : i === 0 ? 'stadium' : 'box'); });
    // the "No" side step lives in the lane that handles it
    steps.forEach((s, i) => { if (s[2] === 'ask' && s[3] === lane) sides.push([i, c.node(R.pick(['Revise and resubmit', 'Negotiate changes', 'Request more detail', 'Escalate to manager', 'Backorder items', 'Chase payment', 'Raise a bug'])) ]); });
    c.close();
  }
  for (let i = 1; i < n; i++) c.edge(id[i - 1], id[i], steps[i - 1][2] === 'ask' ? 'Yes' : undefined);
  for (const [i, side] of sides) {
    c.edge(id[i], side, 'No');
    c.edge(side, id[Math.max(0, i - R.int(1, 2))], R.chance(0.5) ? 'retry' : undefined);
  }
  return c;
}

// ───────────────────────────── the set

/**
 * Class → generator and its size range (shapes). Each seed index takes the
 * small, middle or large end, so every class shows at three scales.
 */
export const CLASSES = {
  microservices: { gen: microservices, nodes: [16, 40, 70], sections: [6, 10, 14], note: 'microservice architecture with sections' },
  etl: { gen: etl, nodes: [10, 22, 32], note: 'data / ETL pipeline with validation gates' },
  cicd: { gen: cicd, nodes: [12, 22, 32], note: 'CI/CD with quality gates and loops back to the author' },
  state: { gen: stateMachine, nodes: [8, 12, 14], note: 'state machine, every transition labelled' },
  runbook: { gen: runbook, nodes: [14, 28, 44], note: 'incident runbook: many decisions, loops back' },
  org: { gen: orgTree, nodes: [14, 40, 90], note: 'org chart / hierarchy tree' },
  erd: { gen: erd, nodes: [8, 14, 21], note: 'ERD-like: tables as cylinders, labelled relations' },
  swimlane: { gen: swimlane, nodes: [10, 18, 26], note: 'cross-team process, sections as lanes' },
};

export const SEEDS = [1, 2, 3];
export const DIRS = ['LR', 'TD'];

/** One archetype's Mermaid source. Same (cls, seed, dir) → same text, always. */
export function archetype(cls, seed, dir = 'LR') {
  const C = CLASSES[cls];
  if (!C) throw new Error(`unknown archetype class ${cls}`);
  const k = (seed - 1) % 3;
  const size = { nodes: C.nodes[k], sections: C.sections?.[k] ?? 0 };
  const R = rng(hash(`${cls}:${seed}:${dir}`));
  return C.gen(R, dir, size).text();
}

/** Every archetype, in a fixed order: class, direction, seed. */
export const ARCHETYPES = Object.keys(CLASSES).flatMap((cls) => DIRS.flatMap((dir) => SEEDS.map((seed) => ({
  id: `x-${cls}-${dir.toLowerCase()}-${seed}`,
  cls,
  dir,
  seed,
  note: `archetype: ${CLASSES[cls].note}, ${dir}, seed ${seed}`,
  src: archetype(cls, seed, dir),
}))));

export default ARCHETYPES;
