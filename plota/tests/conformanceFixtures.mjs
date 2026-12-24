// CONFORMANCE-1: one small but realistic source per Mermaid dialect, and what a
// correct drawing of it must hold — counted from the SOURCE, not from what the
// reader happens to produce today.
//
// Shared by the app's harness (`tests/conformance.test.mjs`) and the MCP's
// (`mcp-diagram-server/test/conformance.mjs`), so every door is held to the
// same expectations.
//
//   nodes    shapes the source declares (lifelines/activations/frames counted
//            separately where the type has them; see `kinds`)
//   edges    connectors the source declares
//   labels   text that must appear, whole, on some shape or connector
//   kinds    { kind: count } the drawing must contain
//   geometry type-specific checks, by name (see the harnesses' GEOMETRY)
//
// `refused` types are recognised by Mermaid but not drawable by the app: the
// only correct answer is a refusal that names the type — never a drawing made
// out of the chart's axis or data lines.

export const FIXTURES = {
  flowchart: {
    src: `flowchart LR
  A[Customer] --> B{In stock?}
  B -- yes --> C[Ship order]
  B -- no --> D[Back-order]
  C --> E([Done])
  D --> E`,
    nodes: 5, edges: 5,
    labels: ['Customer', 'In stock?', 'Ship order', 'Back-order', 'Done', 'yes', 'no'],
    geometry: ['flow'],
  },
  sequence: {
    src: `sequenceDiagram
  participant U as User
  participant W as Web
  participant A as API
  U->>W: open page
  W->>A: GET /items
  A-->>W: 200 items
  W-->>U: render`,
    // 3 actors + 3 lifelines; 4 messages
    nodes: 6, edges: 4,
    labels: ['User', 'Web', 'API', 'open page', 'GET /items', '200 items', 'render'],
    kinds: { lifeline: 3 },
    geometry: ['sequence'],
  },
  state: {
    src: `stateDiagram-v2
  [*] --> Idle
  Idle --> Running : start
  Running --> Paused : pause
  Paused --> Running : resume
  Running --> Idle : stop
  Running --> [*]`,
    // Idle, Running, Paused + a start pip and an end pip
    nodes: 5, edges: 6,
    labels: ['Idle', 'Running', 'Paused', 'start', 'pause', 'resume', 'stop'],
    kinds: { start: 1, stop: 1 },
    geometry: ['flow', 'stateEnds'],
  },
  class: {
    src: `classDiagram
  class Animal {
    +String name
    +int age
    +makeSound() void
  }
  class Dog {
    +fetch() void
  }
  class Cat {
    +purr() void
  }
  class Owner
  Animal <|-- Dog
  Animal <|-- Cat
  Owner "1" --> "*" Animal : owns`,
    nodes: 4, edges: 3,
    labels: ['Animal', 'Dog', 'Cat', 'Owner', '+makeSound() void', '+fetch() void'],
    geometry: ['flow', 'ends'],
    // inheritance is a hollow triangle on the parent, keyed "from>to" by label
    ends: { 'Dog>Animal': [undefined, 'generalization'], 'Cat>Animal': [undefined, 'generalization'] },
  },
  erd: {
    src: `erDiagram
  CUSTOMER ||--o{ ORDER : places
  ORDER ||--|{ LINE_ITEM : contains
  PRODUCT ||--o{ LINE_ITEM : "ordered in"
  CUSTOMER {
    string id PK
    string name
  }
  ORDER {
    string id PK
    string customer_id FK
  }`,
    nodes: 4, edges: 3,
    labels: ['CUSTOMER', 'ORDER', 'LINE_ITEM', 'PRODUCT', 'places', 'contains', 'ordered in'],
    geometry: ['flow', 'ends'],
    // crow's feet, from the source's cardinality marks
    ends: { places: ['crowOne', 'crowZeroMany'], contains: ['crowOne', 'crowOneMany'], 'ordered in': ['crowOne', 'crowZeroMany'] },
  },
  c4: {
    src: `C4Context
  title Internet banking
  Person(customer, "Customer", "A bank customer")
  System(bank, "Internet Banking", "Lets customers view accounts")
  System_Ext(mail, "E-mail system", "Microsoft Exchange")
  SystemDb_Ext(mainframe, "Mainframe", "Core banking")
  Rel(customer, bank, "Uses")
  Rel(bank, mail, "Sends e-mail")
  Rel(bank, mainframe, "Reads from")
  Rel(mail, customer, "Delivers to")`,
    nodes: 4, edges: 4,
    labels: ['Customer', 'Internet Banking', 'E-mail system', 'Mainframe', 'Uses', 'Sends e-mail', 'Reads from', 'Delivers to'],
    // SystemDb_Ext is a database, external or not
    kinds: { person: 1, store: 1 },
    geometry: ['flow'],
  },
  architecture: {
    src: `architecture-beta
  group api(cloud)[API]
  service db(database)[Database] in api
  service disk1(disk)[Storage] in api
  service server(server)[Server] in api
  service gateway(internet)[Gateway]
  db:L -- R:server
  disk1:T -- B:server
  gateway:R --> L:server`,
    // 4 services + the group frame
    nodes: 5, edges: 3,
    labels: ['API', 'Database', 'Storage', 'Server', 'Gateway'],
    geometry: ['flow'],
  },
  block: {
    src: `block-beta
  columns 3
  frontend["Front end"] api["API"] db[("Database")]
  frontend --> api
  api --> db`,
    nodes: 3, edges: 2,
    labels: ['Front end', 'API', 'Database'],
    kinds: { store: 1 },
    geometry: ['flow'],
  },
  gitGraph: {
    src: `gitGraph
  commit id: "init"
  commit id: "readme"
  branch develop
  checkout develop
  commit id: "feat-a"
  commit id: "feat-b"
  checkout main
  merge develop id: "release"
  commit id: "hotfix"`,
    // 6 commits (the merge is one) + 2 branch lanes
    nodes: 8, edges: 6,
    labels: ['init', 'readme', 'feat-a', 'feat-b', 'release', 'hotfix', 'main', 'develop'],
    geometry: ['flow', 'gitOrder'],
    order: ['init', 'readme', 'feat-a', 'feat-b', 'release', 'hotfix'],
  },
  mindmap: {
    src: `mindmap
  root((Product launch))
    Marketing
      Blog post
      Social media
    Engineering
      Release build
      Docs
    Sales
      Pricing`,
    nodes: 9, edges: 8,
    labels: ['Product launch', 'Marketing', 'Blog post', 'Social media', 'Engineering', 'Release build', 'Docs', 'Sales', 'Pricing'],
    geometry: ['tree'],
  },
  timeline: {
    src: `timeline
  title History of social media
  2002 : LinkedIn
  2004 : Facebook : Google
  2005 : YouTube
  2006 : Twitter`,
    // 4 periods (frames) + 5 events; the periods chained in order
    nodes: 9, edges: 3,
    labels: ['2002', '2004', '2005', '2006', 'LinkedIn', 'Facebook', 'Google', 'YouTube', 'Twitter'],
    geometry: ['timelineOrder'],
    order: ['2002', '2004', '2005', '2006'],
  },
  journey: {
    src: `journey
  title My working day
  section Go to work
    Make tea: 5: Me
    Go upstairs: 3: Me
    Do work: 1: Me, Cat
  section Go home
    Go downstairs: 5: Me
    Sit down: 5: Me`,
    // 2 sections (frames) + 5 tasks; tasks chained in order
    nodes: 7, edges: 4,
    labels: ['Go to work', 'Go home', 'Make tea', 'Go upstairs', 'Do work', 'Go downstairs', 'Sit down'],
    geometry: ['journeyOrder'],
    order: ['Make tea', 'Go upstairs', 'Do work', 'Go downstairs', 'Sit down'],
  },
  requirement: {
    src: `requirementDiagram
  requirement test_req {
    id: 1
    text: the test text.
    risk: high
    verifymethod: test
  }
  functionalRequirement test_req2 {
    id: 1.1
    text: the second test text.
    risk: low
    verifymethod: inspection
  }
  element test_entity {
    type: simulation
  }
  test_entity - satisfies -> test_req2
  test_req - contains -> test_req2`,
    nodes: 3, edges: 2,
    labels: ['test_req', 'test_req2', 'test_entity', 'satisfies', 'contains'],
    geometry: ['flow'],
  },
};

// Larger variants that reach the passes the small ones do not: service tiles
// (and the re-layout they trigger), frames, notes and fragments, route baking.
Object.assign(FIXTURES, {
  flowchartCloud: {
    src: `flowchart LR
  subgraph edge[Edge]
    U[Users] --> CF[CloudFront]
  end
  subgraph app[Application]
    AG[API Gateway] --> L[Lambda]
    L --> D[(DynamoDB)]
    L --> Q[SQS queue]
  end
  CF --> AG
  Q --> W[Worker Lambda]
  W --> S3[S3 bucket]`,
    // 8 shapes + 2 frames
    nodes: 10, edges: 7,
    labels: ['Users', 'CloudFront', 'API Gateway', 'Lambda', 'DynamoDB', 'SQS queue', 'Worker Lambda', 'S3 bucket', 'Edge', 'Application'],
    geometry: ['flow'],
  },
  sequenceFull: {
    src: `sequenceDiagram
  participant U as User
  participant W as Web
  participant A as API
  participant D as DB
  U->>W: open page
  activate W
  W->>A: GET /items
  A->>D: query
  D-->>A: rows
  Note over A,D: cached 60s
  alt found
    A-->>W: 200 items
  else missing
    A-->>W: 404
  end
  loop every 5s
    W->>A: poll
  end
  W-->>U: render
  deactivate W`,
    // 4 actors, 4 lifelines, 1 activation, 1 note, 2 fragments, 1 `else` operand
    nodes: 13, edges: 8,
    labels: ['User', 'Web', 'API', 'DB', 'open page', 'GET /items', 'query', 'rows', 'cached 60s', '200 items', '404', 'missing', 'poll', 'render'],
    kinds: { lifeline: 4, note: 1 },
    geometry: ['sequence'],
  },
  stateComposite: {
    src: `stateDiagram-v2
  [*] --> Active
  state Active {
    [*] --> Editing
    Editing --> Saving : save
    Saving --> Editing : done
  }
  Active --> Archived : archive
  Archived --> [*]`,
    // Active (frame), Editing, Saving, Archived + 2 starts + 1 end
    nodes: 7, edges: 6,
    labels: ['Active', 'Editing', 'Saving', 'Archived', 'save', 'done', 'archive'],
    kinds: { start: 2, stop: 1, group: 1 },
    geometry: ['flow', 'stateEnds'],
  },
  c4Boundary: {
    src: `C4Container
  title Container diagram for Internet Banking
  Person(customer, "Customer", "A bank customer")
  System_Boundary(c1, "Internet Banking") {
    Container(web, "Web Application", "Java, Spring MVC", "Delivers the SPA")
    Container(spa, "Single-Page App", "JavaScript, Angular", "Banking in the browser")
    ContainerDb(db, "Database", "Oracle", "Holds accounts")
  }
  System_Ext(mail, "E-mail system", "Exchange")
  Rel(customer, web, "Visits", "HTTPS")
  Rel(customer, spa, "Uses", "HTTPS")
  Rel(web, spa, "Delivers")
  Rel(spa, db, "Reads from and writes to", "JDBC")
  Rel(web, mail, "Sends e-mail using")`,
    // 5 elements + the boundary frame
    nodes: 6, edges: 5,
    labels: ['Customer', 'Web Application', 'Single-Page App', 'Database', 'E-mail system', 'Internet Banking', 'Visits', 'Uses', 'Delivers'],
    kinds: { person: 1, store: 1 },
    geometry: ['flow'],
  },
  erdLarge: {
    src: `erDiagram
  CUSTOMER ||--o{ ORDER : places
  CUSTOMER ||--o{ ADDRESS : "lives at"
  ORDER ||--|{ LINE_ITEM : contains
  PRODUCT ||--o{ LINE_ITEM : "ordered in"
  PRODUCT }o--|| CATEGORY : "belongs to"
  ORDER ||--o| PAYMENT : "paid by"
  ORDER }o--|| ADDRESS : "ships to"`,
    nodes: 7, edges: 7,
    labels: ['CUSTOMER', 'ORDER', 'ADDRESS', 'LINE_ITEM', 'PRODUCT', 'CATEGORY', 'PAYMENT', 'places', 'lives at', 'contains', 'ordered in', 'belongs to', 'paid by', 'ships to'],
    geometry: ['flow', 'ends'],
    ends: { places: ['crowOne', 'crowZeroMany'], 'belongs to': ['crowZeroMany', 'crowOne'], 'paid by': ['crowOne', 'crowZeroOne'] },
  },
  timelineSections: {
    src: `timeline
  title Release plan
  section 2025
    Q1 : Alpha : Design review
    Q2 : Beta
  section 2026
    Q1 : GA
    Q2 : LTS : Docs refresh`,
    // 4 periods + 6 events + 2 section frames
    nodes: 12, edges: 3,
    labels: ['2025', '2026', 'Q1', 'Q2', 'Alpha', 'Design review', 'Beta', 'GA', 'LTS', 'Docs refresh'],
    geometry: ['flow'],
  },
  architectureAws: {
    src: `architecture-beta
  group vpc(cloud)[VPC]
  service gw(internet)[API Gateway]
  service fn(server)[Lambda] in vpc
  service tbl(database)[DynamoDB] in vpc
  service bucket(disk)[S3] in vpc
  gw:R --> L:fn
  fn:R --> L:tbl
  fn:B --> T:bucket`,
    nodes: 5, edges: 3,
    labels: ['VPC', 'API Gateway', 'Lambda', 'DynamoDB', 'S3'],
    geometry: ['flow'],
  },
});

/** Recognised, not drawable: each must be refused by name. */
export const REFUSED = {
  gantt: `gantt
  title A Gantt Diagram
  dateFormat YYYY-MM-DD
  section Section
    A task: a1, 2014-01-01, 30d
    Another task: after a1, 20d`,
  pie: `pie title Pets adopted
  "Dogs" : 386
  "Cats" : 85
  "Rats" : 15`,
  xychart: `xychart-beta
  title "Sales Revenue"
  x-axis [jan, feb, mar]
  y-axis "Revenue" 4000 --> 11000
  bar [5000, 6000, 7500]
  line [5000, 6000, 7500]`,
  xychartPlain: `xychart
  x-axis [jan, feb, mar]
  y-axis 0 --> 100
  bar [10, 50, 90]`,
  quadrant: `quadrantChart
  title Reach and engagement
  x-axis Low Reach --> High Reach
  y-axis Low Engagement --> High Engagement
  Campaign A: [0.3, 0.6]
  Campaign B: [0.45, 0.23]`,
  sankey: `sankey-beta
  Agricultural waste,Bio-conversion,124.729
  Bio-conversion,Liquid,0.597
  Bio-conversion,Losses,26.862`,
  sankeyPlain: `sankey
  Agricultural waste,Bio-conversion,124.729
  Bio-conversion,Liquid,0.597`,
  kanban: `kanban
  Todo
    [Create documentation]
    docs[Create blog post about Mermaid]
  [In progress]
    id6[Create renderer so that it works in all cases]
  id9[Ready for deploy]
    id8[Design grammar]@{ assigned: 'knsv' }`,
  packet: `packet-beta
  0-15: "Source Port"
  16-31: "Destination Port"
  32-63: "Sequence Number"`,
  packetPlain: `packet
  0-15: "Source Port"
  16-31: "Destination Port"`,
  radar: `radar-beta
  axis A, B, C
  curve c1{1,2,3}`,
  treemap: `treemap-beta
  "Section 1"
    "Leaf 1.1": 12
    "Leaf 1.2": 2`,
  zenuml: `zenuml
  Alice->John: Hello John, how are you?
  John->Alice: Great!`,
};

// ═════════════════════════════════════════════════ the invariants

const CONTAINERS = new Set(['group', 'lane', 'plane', 'fragment']);
const cx = (n) => n.x + n.w / 2;
const cy = (n) => n.y + n.h / 2;
/** Distance from a point to a box (0 inside). */
const toBox = (p, n) => Math.hypot(Math.max(n.x - p.x, 0, p.x - (n.x + n.w)), Math.max(n.y - p.y, 0, p.y - (n.y + n.h)));

/** Every word a document shows, shape and connector. */
function textsOf(doc) {
  const out = [];
  for (const n of Object.values(doc.nodes)) {
    if (n.text) out.push(String(n.text));
    if (n.body) out.push(...String(n.body).split('\n'));
    if (n.caption) out.push(String(n.caption));
  }
  for (const e of Object.values(doc.edges)) if (e.label) out.push(String(e.label));
  return out.map((t) => t.replace(/<[^>]+>/g, '').trim());
}

/**
 * Check a document against what a correct drawing of `fx` holds. Returns the
 * failures, in words (empty when it conforms). `prefix` limits the check to the
 * nodes and edges whose ids start with it (a merge's `paste_`).
 */
export function checkDoc(doc, fx, { only } = {}) {
  const fails = [];
  const keep = (id) => !only || only.has(id);
  const nodes = Object.values(doc.nodes).filter((n) => keep(n.id) && !n.hidden);
  const edges = Object.values(doc.edges).filter((e) => keep(e.id));
  const byId = doc.nodes;

  // nothing lost
  if (nodes.length !== fx.nodes) fails.push(`${fx.nodes} shapes expected, ${nodes.length} drawn`);
  if (edges.length !== fx.edges) fails.push(`${fx.edges} connectors expected, ${edges.length} drawn`);
  const texts = textsOf({ nodes: Object.fromEntries(nodes.map((n) => [n.id, n])), edges: Object.fromEntries(edges.map((e) => [e.id, e])) });
  const joined = texts.join('\n');
  for (const l of fx.labels ?? []) {
    if (!texts.some((t) => t === l || t.includes(l)) && !joined.includes(l)) fails.push(`label "${l}" missing`);
  }
  for (const t of texts) if (/(…|\.\.\.)$/.test(t)) fails.push(`label "${t}" truncated`);
  for (const [k, c] of Object.entries(fx.kinds ?? {})) {
    const got = nodes.filter((n) => n.kind === k).length;
    if (got !== c) fails.push(`${c} "${k}" shapes expected, ${got} drawn`);
  }

  // every connector attached to shapes that exist, its bends starting and ending at them
  for (const e of edges) {
    for (const [end, which] of [[e.from, 'from'], [e.to, 'to']]) {
      if (!end.point && !byId[end.node]) fails.push(`connector ${e.id} ${which} a missing shape ${end.node}`);
    }
    const wp = e.waypoints ?? [];
    if (wp.length && byId[e.from.node] && byId[e.to.node]) {
      const a = toBox(wp[0], byId[e.from.node]), b = toBox(wp[wp.length - 1], byId[e.to.node]);
      if (a > 80 || b > 80) fails.push(`connector ${e.id} detached: its bends start ${Math.round(a)} px from its source and end ${Math.round(b)} px from its target`);
    }
  }

  // no two shapes overlapping unless one holds the other — and a held shape inside its holder
  const anc = (n) => { const s = new Set(); let p = n.parent; while (p && byId[p] && !s.has(p)) { s.add(p); p = byId[p].parent; } return s; };
  const ancestors = new Map(nodes.map((n) => [n.id, anc(n)]));
  const holds = (o, n) => n.x >= o.x - 1 && n.y >= o.y - 1 && n.x + n.w <= o.x + o.w + 1 && n.y + n.h <= o.y + o.h + 1;
  const overlay = (o, n) => (n.kind === 'lifeline' || n.kind === 'activation')
    ? o.kind === 'fragment' || o.kind === 'note'
    : o.kind === 'fragment' && holds(o, n);
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j];
      if (ancestors.get(a.id).has(b.id) || ancestors.get(b.id).has(a.id)) continue;
      // a sequence fragment or note is drawn across the lifelines it covers, by design
      if (overlay(a, b) || overlay(b, a)) continue;
      const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (w > 1 && h > 1) fails.push(`"${a.text ?? a.id}" overlaps "${b.text ?? b.id}"`);
    }
    const n = nodes[i];
    const p = n.parent && byId[n.parent];
    // only a frame holds shapes (a lifeline hangs from its actor, an
    // activation sits on its lifeline): a composite state drawn as a state box
    // over its own children was invisible to every other check (COMPOSITE-STATE)
    if (p && !CONTAINERS.has(p.kind) && !(n.kind === 'lifeline' || n.kind === 'activation')) {
      fails.push(`"${n.text || n.id}" is inside "${p.text || p.id}", a ${p.kind} — not a frame`);
    }
    if (p && CONTAINERS.has(p.kind) && (n.x < p.x - 1 || n.y < p.y - 1 || n.x + n.w > p.x + p.w + 1 || n.y + n.h > p.y + p.h + 1)) {
      fails.push(`"${n.text ?? n.id}" spills out of its frame "${p.text ?? p.id}"`);
    }
  }

  // the type's own geometry
  const byText = (t) => nodes.find((n) => n.text === t);
  const inOrder = (labels, axis) => {
    const ps = labels.map(byText);
    if (ps.some((n) => !n)) return `order: a shape of ${labels.join(', ')} missing`;
    const vs = ps.map(axis);
    for (let i = 1; i < vs.length; i++) if (!(vs[i] > vs[i - 1] + 1)) return `"${labels[i]}" is not after "${labels[i - 1]}" (${Math.round(vs[i - 1])} → ${Math.round(vs[i])})`;
    return null;
  };
  const dirOf = () => (doc.meta?.direction === 'TD' || doc.meta?.direction === 'TB' ? cy : cx);
  for (const g of fx.geometry ?? []) {
    if (g === 'sequence') {
      const lifelines = nodes.filter((n) => n.kind === 'lifeline');
      const life = new Set(lifelines.map((n) => n.id));
      const msgs = edges.filter((e) => life.has(e.from.node) && life.has(e.to.node));
      if (msgs.length !== fx.edges) fails.push(`sequence: ${fx.edges} messages between lifelines expected, ${msgs.length}`);
      if (!msgs.every((m) => (m.waypoints ?? []).length >= 2)) { fails.push('sequence: messages lost their rows (all on one line)'); continue; }
      const ys = msgs.map((m) => m.waypoints[0].y);
      if (new Set(ys).size !== ys.length || ys.some((y, i) => i && y <= ys[i - 1])) fails.push(`sequence: messages not on their own increasing rows (${ys.map(Math.round).join(', ')})`);
      for (const m of msgs) {
        const a = byId[m.from.node], b = byId[m.to.node], p = m.waypoints;
        if (Math.abs(p[0].x - cx(a)) > 12 || Math.abs(p[p.length - 1].x - cx(b)) > 12) fails.push(`sequence: "${m.label}" does not run lifeline to lifeline`);
        if (![a, b].every((l) => l.y < p[0].y && p[0].y < l.y + l.h)) fails.push(`sequence: "${m.label}" is off its lifelines' span`);
      }
      for (const l of lifelines) {
        const h = byId[l.parent];
        if (!h || Math.abs(cx(h) - cx(l)) > 2 || h.y + h.h > l.y + 2) fails.push(`sequence: lifeline ${l.id} is not under its actor`);
      }
    } else if (g === 'stateEnds') {
      const start = nodes.filter((n) => n.kind === 'start'), stop = nodes.filter((n) => n.kind === 'stop');
      if (start.some((s) => edges.some((e) => e.to.node === s.id))) fails.push('state: an arrow enters the start pip');
      if (stop.some((s) => edges.some((e) => e.from.node === s.id))) fails.push('state: an arrow leaves the end pip');
    } else if (g === 'ends') {
      for (const [key, [s, t]] of Object.entries(fx.ends)) {
        const e = key.includes('>')
          ? edges.find((x) => `${byId[x.from.node]?.text}>${byId[x.to.node]?.text}` === key)
          : edges.find((x) => x.label === key);
        if (!e) { fails.push(`ends: connector "${key}" missing`); continue; }
        if ((s && e.style?.start !== s) || e.style?.end !== t) fails.push(`ends: "${key}" drawn ${e.style?.start}→${e.style?.end}, expected ${s}→${t}`);
      }
    } else if (g === 'gitOrder' || g === 'timelineOrder' || g === 'journeyOrder') {
      const why = inOrder(fx.order, dirOf());
      if (why) fails.push(`${g}: ${why}`);
    } else if (g === 'tree') {
      const into = new Map();
      for (const e of edges) into.set(e.to.node, (into.get(e.to.node) ?? 0) + 1);
      const roots = nodes.filter((n) => !into.has(n.id));
      if (roots.length !== 1 || [...into.values()].some((v) => v !== 1)) fails.push(`tree: ${roots.length} roots, a node with two parents: ${[...into.values()].some((v) => v !== 1)}`);
    }
  }
  return fails;
}

/**
 * Separate the failures a fixture declares open (a defect owned by another
 * branch, named in `fx.open`) from the ones that fail the harness.
 */
export function splitOpen(fails, fx) {
  const pats = Object.entries(fx.open ?? {}).map(([re, owner]) => ({ re: new RegExp(re), owner }));
  const open = [], hard = [];
  for (const f of fails) {
    const p = pats.find((x) => x.re.test(f));
    if (p) open.push(`${f} (${p.owner})`); else hard.push(f);
  }
  return { fails: hard, open };
}

/** The drawing's content, independent of ids: kinds and words of shapes, words and ends of connectors. */
export function contentOf(doc, { only, tiled = new Set() } = {}) {
  const keep = (id) => !only || only.has(id);
  const ns = Object.values(doc.nodes).filter((n) => keep(n.id) && !n.hidden);
  // a shape the MCP drew as a cloud service tile is compared by its words only
  const kindOf = (n) => (n.kind === 'cloudTile' || tiled.has(n.text) ? 'tile' : n.kind);
  const name = (id) => { const n = doc.nodes[id]; return n ? `${kindOf(n)}:${n.text ?? ''}` : '?'; };
  return {
    nodes: ns.map((n) => `${kindOf(n)}:${n.text ?? ''}|${n.body ?? ''}`).sort(),
    edges: Object.values(doc.edges).filter((e) => keep(e.id)).map((e) => `${name(e.from.node)}→${name(e.to.node)}|${e.label ?? ''}|${e.style?.start ?? ''}>${e.style?.end ?? ''}`).sort(),
  };
}

/**
 * Do two drawings agree — the same content, and the same arrangement up to one
 * translation (a banner, a page seat)? Ids are matched by kind and words.
 * Returns the differences in words.
 */
export function compareDrawings(a, b, { geometry = true, onlyA, onlyB } = {}) {
  const out = [];
  // service tiles are the MCP's documented reading of a chart about cloud
  // services: larger shapes, laid out again — content compared, not geometry
  const tiled = new Set([a, b].flatMap((d) => Object.values(d.nodes).filter((n) => n.kind === 'cloudTile').map((n) => n.text)));
  if (tiled.size) geometry = false;
  const ca = contentOf(a, { only: onlyA, tiled }), cb = contentOf(b, { only: onlyB, tiled });
  const diff = (x, y) => {
    const left = [...y];
    return x.filter((v) => { const i = left.indexOf(v); if (i < 0) return true; left.splice(i, 1); return false; });
  };
  const say = (what, x, y) => {
    const lost = diff(x, y), extra = diff(y, x);
    if (lost.length || extra.length) out.push(`${what} differ: missing ${lost.slice(0, 3).join('; ') || '—'}; extra ${extra.slice(0, 3).join('; ') || '—'}`);
  };
  say('shapes', ca.nodes, cb.nodes);
  say('connectors', ca.edges, cb.edges);
  if (!geometry || out.length) return out;
  const key = (n) => `${n.kind}:${n.text ?? ''}|${n.body ?? ''}`;
  const boxes = (d, only) => {
    const m = new Map();
    for (const n of Object.values(d.nodes)) if ((!only || only.has(n.id)) && !n.hidden) { const k = key(n); m.set(k, [...(m.get(k) ?? []), n]); }
    return m;
  };
  const ba = boxes(a, onlyA), bb = boxes(b, onlyB);
  const all = [...ba.values()].flat();
  const minA = { x: Math.min(...all.map((n) => n.x)), y: Math.min(...all.map((n) => n.y)) };
  const allB = [...bb.values()].flat();
  const minB = { x: Math.min(...allB.map((n) => n.x)), y: Math.min(...allB.map((n) => n.y)) };
  let moved = 0, first = '';
  for (const [k, list] of ba) {
    const other = bb.get(k) ?? [];
    list.forEach((n, i) => {
      const m = other[i];
      if (!m) return;
      const d = Math.max(Math.abs((n.x - minA.x) - (m.x - minB.x)), Math.abs((n.y - minA.y) - (m.y - minB.y)), Math.abs(n.w - m.w), Math.abs(n.h - m.h));
      if (d > 1.5) { moved++; first ||= `"${n.text ?? n.kind}" ${Math.round(d)} px`; }
    });
  }
  if (moved) out.push(`${moved} shape(s) placed differently from the app's drawing (first: ${first})`);
  return out;
}
