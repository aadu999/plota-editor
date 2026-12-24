/**
 * Prompt → diagram, with a mode.
 *
 * Each mode carries its own system prompt, its own vocabulary and its own
 * deterministic fallback. Every mode emits **DSL source** rather than raw ops:
 * the DSL parser then validates it, which means a malformed model reply is
 * caught by the same code that catches a user's typo, and the retry can hand
 * the model real line-and-column diagnostics.
 *
 * The fallbacks matter as much as the model path — with no model at all, every
 * mode still produces a real diagram. They are built on `outline.ts`'s parser
 * rather than a second copy of it.
 */
import { chooseVisualType, generationBudgetNote } from './designGuide.ts';
import type { DiagramType } from '../layout/designRules.ts';
import type { ChatFn } from './copilot.ts';
import { parseOutline } from './outline.ts';
import { readSequenceProse, sequenceDsl } from './seqProse.ts';
import type { OutlineGraph } from './outline.ts';
import { parse } from '../dsl/parse.ts';
import type { Diagnostic } from '../dsl/ast.ts';
import { slugify } from '../dsl/ast.ts';
import { DSL_MODES, MODE_LABEL } from '../dsl/vocab.ts';
import type { DslMode } from '../dsl/vocab.ts';
import { resolveIconId } from '../dsl/icons.ts';
import { SHAPE_WORD } from '../dsl/vocab.ts';

export type { DslMode };
export { DSL_MODES, MODE_LABEL };

export interface ModeRequest {
  prompt: string;
  mode: DslMode;
  /** absent → deterministic only */
  chat?: ChatFn;
  /** schema-failure retries before giving up on the model (default 1) */
  retries?: number;
}

export interface ModeOutcome {
  dsl: string;
  mode: DslMode;
  source: 'model' | 'deterministic';
  notes: string[];
  /** raw model replies, in order, for the honest status line */
  attempts: { raw: string; errors: string[] }[];
  diagnostics: Diagnostic[];
}

// ───────────────────────────────────────────── the language, for the model
export const DSL_REFERENCE = `The diagram language:

  title: <text>              document title
  mode: flowchart|sequence|erd|cloud
  direction: down|right      flowchart rank direction

  <id>                             a shape; the id is also its label
  <id> "Label"                     a shape with an explicit label
  <id> "Label" [key: value, ...]   attributes
  group <id> "Label" { ... }       a container; shapes inside it are nested
  <id> "Label" { ... }             a record: each inner line is one field

  a > b            arrow a to b
  a < b            arrow b to a
  a <> b           arrows at both ends
  a - b            plain line, no arrowheads
  a -- b           dashed line
  a > b: label     a labelled connector
  a > b > c        a chain
  a > b [style: fail]

Attributes: shape, icon, label, style, color, background, badge, body, at.
  shape:  process start end stop decision gate data store database document
          note user service queue cloud card entity class actor server
  style:  default pass fail retry async message return thin
  icon:   aws-lambda aws-s3 aws-rds aws-ec2 aws-sqs aws-api-gateway
          gcp-run gcp-storage azure-functions kubernetes docker postgres redis
          kafka grafana prometheus github user users api cache cdn firewall

In erd mode a record's fields read as \`pk id: uuid\`, \`fk user_id: uuid\`,
\`email: text\`, and the connector operators mean cardinality:
  many.col > one.col   many-to-one      one.col < many.col   one-to-many
  a - b                one-to-one       a <> b               many-to-many`;

const RULES = `Rules:
- Reply with ONLY the diagram source. No prose, no markdown fences.
- Declare every shape before the connectors that use it.
- Ids are lowercase snake_case and unique. Labels are 2-6 words.
- Prefer 5-9 shapes and at most 12 connectors; enough to be useful, few enough to read.
  If the subject needs more, draw the overview (one shape or group per section) and
  leave the busiest section for a detail diagram.
- Connector labels are 14 characters or fewer: a verb, a protocol or a condition.
- Before adding a shape, ask whether it can be removed or merged with one it always
  travels with. The diagram is done when nothing can be removed.`;

/**
 * One finished answer per mode: a small model copies a shape far better than it follows a grammar.
 * tests/aiModes.test.mjs parses each and holds it to the rules above it.
 */
export const MODE_EXAMPLES: Record<DslMode, string> = {
  flowchart: `title: Refund request
mode: flowchart
direction: down

request "Refund requested" [shape: start]
in_time "Within 30 days?" [shape: decision]
refund "Issue refund" [shape: process]
refuse "Explain refusal" [shape: process]
closed "Case closed" [shape: end]

request > in_time
in_time > refund: yes [style: pass]
in_time > refuse: no [style: fail]
refund > closed
refuse > closed`,
  sequence: `title: Sign in
mode: sequence

user "User" [shape: user]
app "Web app"
idp "Identity provider"

user > app: sign in
app > idp: check login
idp > app: token [style: return]
app > user: home page [style: return]`,
  erd: `title: Orders
mode: erd

customer "customer" {
  pk id: uuid
  email: text
}
orders "orders" {
  pk id: uuid
  fk customer_id: uuid
  total: numeric
}

orders.customer_id > customer.id`,
  cloud: `title: Orders API
mode: cloud
direction: right

users "Customers" [icon: users]
group vpc "VPC" {
  api "API Gateway" [icon: aws-api-gateway]
  handler "Order handler" [icon: aws-lambda]
  queue "Order queue" [icon: aws-sqs]
}

users > api: HTTPS
api > handler: invoke
handler > queue: publish`,
};
const exampleOf = (m: DslMode): string => `Example of a complete reply:\n${MODE_EXAMPLES[m]}`;

export interface ModeSpec {
  id: DslMode;
  label: string;
  hint: string;
  system: string;
  fallback: (prompt: string) => { dsl: string; notes: string[] };
}

// ───────────────────────────────────────────── shared helpers
const idFor = (text: string, used: Set<string>): string => {
  let base = slugify(text.toLowerCase().split(/\s+/).slice(0, 3).join('_')).toLowerCase();
  if (!/^[a-z_]/.test(base)) base = `n_${base}`;
  let id = base;
  let i = 2;
  while (used.has(id)) id = `${base}_${i++}`;
  used.add(id);
  return id;
};

const q = (s: string): string => `"${s.replace(/"/g, '\\"')}"`;

/**
 * A title from the prompt's first line: list markers stripped, one sentence,
 * 64 characters at most. Anything too short or purely numeric is not a title,
 * so the mode's own name is used instead.
 */
export function titleOf(prompt: string, fallback: string): string {
  const firstLine = (prompt ?? '').split('\n').map((l) => l.trim()).find((l) => l.length > 0) ?? '';
  const noMarker = firstLine.replace(/^[\s\-*\u2022#>]+/, '').replace(/^\(?\d+[.)]\s*/, '').replace(/^[a-z][.)]\s+/i, '');
  const sentence = noMarker.split(/(?<=[.!?])\s/)[0] ?? noMarker;
  const clean = sentence
    .replace(/^(please\s+)?(draw|make|create|build|show|generate|diagram)\s+(me\s+)?(a|an|the)?\s*/i, '')
    .replace(/[.\s]+$/, '')
    .trim();
  if (clean.replace(/[^A-Za-z]/g, '').length < 3) return fallback;
  const capped = clean.length > 64 ? `${clean.slice(0, 61).trimEnd()}\u2026` : clean;
  return capped[0].toUpperCase() + capped.slice(1);
}

/** Outline graph → flowchart DSL. */
function graphToDsl(g: OutlineGraph, title: string, mode: DslMode, extra?: (text: string) => string): string {
  const used = new Set<string>();
  const ids = new Map<string, string>();
  for (const n of g.nodes) ids.set(n.id, idFor(n.text, used));
  const out = [`title: ${title}`, `mode: ${mode}`, ''];
  for (const n of g.nodes) {
    const id = ids.get(n.id)!;
    const attrs: string[] = [];
    const word = SHAPE_WORD[n.kind];
    if (word && word !== 'process') attrs.push(`shape: ${word}`);
    const more = extra?.(n.text);
    if (more) attrs.push(more);
    out.push(`${id} ${q(n.text)}${attrs.length ? ` [${attrs.join(', ')}]` : ''}`);
  }
  out.push('');
  for (const e of g.edges) {
    const a = ids.get(e.from);
    const b = ids.get(e.to);
    if (!a || !b) continue;
    const attrs = e.styleKey ? ` [style: ${e.styleKey}]` : '';
    out.push(`${a} > ${b}${e.label ? `: ${e.label}` : ''}${attrs}`);
  }
  return `${out.join('\n')}\n`;
}

// ───────────────────────────────────────────── flowchart
const flowchartFallback = (prompt: string): { dsl: string; notes: string[] } => {
  const g = parseOutline(prompt);
  if (!g.nodes.length) {
    return {
      dsl: `title: ${titleOf(prompt, 'Flowchart')}\nmode: flowchart\n\nstart "Start" [shape: start]\nstep "First step"\nfinish "Done" [shape: end]\n\nstart > step\nstep > finish\n`,
      notes: ['Nothing readable in that prompt — a three-step skeleton was produced instead.'],
    };
  }
  return {
    dsl: graphToDsl(g, g.title ?? titleOf(prompt, 'Flowchart'), 'flowchart'),
    notes: [`Built without a model: ${g.notes.join(' ')}`],
  };
};

// ───────────────────────────────────────────── cloud
const TIER_WORDS: [RegExp, string][] = [
  [/\b(browser|client|user|customer|mobile|web app|frontend|front end|spa|ui)\b/i, 'clients'],
  [/\b(cdn|dns|edge|waf|firewall|load balanc|ingress|gateway|proxy)\b/i, 'edge'],
  [/\b(service|api|worker|lambda|function|backend|handler|job|cron|consumer)\b/i, 'services'],
  [/\b(database|db|postgres|mysql|mongo|redis|cache|bucket|s3|storage|queue|kafka|topic|table)\b/i, 'data'],
  [/\b(log|metric|monitor|alert|trace|observab|dashboard|secret|vault|iam)\b/i, 'platform'],
];

const TIER_LABEL: Record<string, string> = {
  clients: 'Clients', edge: 'Edge', services: 'Services', data: 'Data', platform: 'Platform',
};

/** Best icon word for a phrase, from the alias table then the catalogue. */
export function iconWordFor(text: string): string | undefined {
  const words = text.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter(Boolean);
  for (let n = Math.min(3, words.length); n >= 1; n--) {
    for (let i = 0; i + n <= words.length; i++) {
      const phrase = words.slice(i, i + n).join('-');
      const hit = resolveIconId(phrase);
      if (hit?.exact) return phrase;
    }
  }
  const loose = resolveIconId(words.join(' '));
  return loose ? words[words.length - 1] : undefined;
}

const cloudFallback = (prompt: string): { dsl: string; notes: string[] } => {
  const g = parseOutline(prompt, { addStart: false, addEnd: false, completeBranches: false });
  if (!g.nodes.length) {
    return {
      dsl: `title: ${titleOf(prompt, 'Architecture')}\nmode: cloud\n\nusers "Users" [icon: users]\napi "API service" [icon: api]\ndb "Database" [icon: database]\n\nusers > api\napi > db\n`,
      notes: ['Nothing readable in that prompt — a three-component skeleton was produced instead.'],
    };
  }
  const used = new Set<string>();
  const ids = new Map<string, string>();
  for (const n of g.nodes) ids.set(n.id, idFor(n.text, used));
  const tierOf = (text: string): string => {
    for (const [re, tier] of TIER_WORDS) if (re.test(text)) return tier;
    return 'services';
  };
  const tiers = new Map<string, string[]>();
  for (const n of g.nodes) {
    const t = tierOf(n.text);
    const list = tiers.get(t) ?? [];
    list.push(n.id);
    tiers.set(t, list);
  }
  const out = [`title: ${g.title ?? titleOf(prompt, 'Architecture')}`, 'mode: cloud', ''];
  for (const tier of ['clients', 'edge', 'services', 'data', 'platform']) {
    const list = tiers.get(tier);
    if (!list?.length) continue;
    out.push(`group ${tier} ${q(TIER_LABEL[tier])} {`);
    for (const nid of list) {
      const n = g.nodes.find((x) => x.id === nid)!;
      const icon = iconWordFor(n.text);
      out.push(`  ${ids.get(nid)} ${q(n.text)}${icon ? ` [icon: ${icon}]` : ''}`);
    }
    out.push('}');
  }
  out.push('');
  for (const e of g.edges) {
    const a = ids.get(e.from);
    const b = ids.get(e.to);
    if (a && b) out.push(`${a} > ${b}${e.label ? `: ${e.label}` : ''}`);
  }
  return {
    dsl: `${out.join('\n')}\n`,
    notes: [
      `Built without a model: ${g.notes.join(' ')}`,
      `Grouped into ${tiers.size} tier(s) by keyword and matched icons from the bundled catalogue.`,
    ],
  };
};

// ───────────────────────────────────────────── sequence
const VERB_SPLIT =
  /^\s*([A-Z][\w' -]{1,28}?)\s+(sends?|submits?|asks?|calls?|requests?|posts?|gets?|returns?|replies|responds?|notifies|validates?|verifies|issues?|forwards?|redirects?|queries|fetch(?:es)?|writes?|reads?|publishes|emits?|stores?|checks?|uploads?|downloads?|opens?|creates?|updates?|deletes?|logs)\b\s*(.*)$/;

/** `… to the payment service` / `… from the registry` names the other end. */
const TARGET = /\b(?:to|from|against|on|into|via|at)\s+(?:the\s+)?([A-Za-z][\w' -]{1,28}?)(?:[.,;]|$)/;

export function sequenceSteps(prompt: string): { actors: string[]; messages: { from: string; to: string; label: string }[] } {
  const g = parseOutline(prompt, { addStart: false, addEnd: false, completeBranches: false });
  const actors: string[] = [];
  const messages: { from: string; to: string; label: string }[] = [];
  const seen = (name: string): string => {
    const norm = name.trim().replace(/\s+/g, ' ');
    const hit = actors.find((a) => a.toLowerCase() === norm.toLowerCase());
    if (hit) return hit;
    actors.push(norm);
    return norm;
  };
  // arrow syntax wins outright
  if (g.mode === 'arrows') {
    const label = new Map(g.edges.map((e) => [`${e.from}|${e.to}`, e.label]));
    for (const e of g.edges) {
      const a = g.nodes.find((n) => n.id === e.from);
      const b = g.nodes.find((n) => n.id === e.to);
      if (!a || !b) continue;
      messages.push({ from: seen(a.text), to: seen(b.text), label: label.get(`${e.from}|${e.to}`) ?? '' });
    }
    return { actors, messages };
  }
  // every other phrasing: a clause at a time, the target read from the clause
  // (prepositions, a party verb's object, passive voice, pronouns, replies to
  // their caller) — the line-by-line guess below sent "Auth queries DB" back
  // to the last sender and made "Browser with a session" a participant
  const prose = readSequenceProse(prompt, { min: 1 });
  if (prose) {
    return { actors: prose.participants, messages: prose.messages.map(({ from, to, label }) => ({ from, to, label })) };
  }
  let last = '';
  for (const n of g.nodes) {
    const m = VERB_SPLIT.exec(n.text);
    if (m) {
      const from = seen(m[1]);
      const rest = `${m[2]} ${m[3]}`.trim();
      const t = TARGET.exec(m[3] ?? '');
      const to = t ? seen(t[1]) : seen(last && last !== from ? last : 'System');
      messages.push({ from, to, label: rest.replace(TARGET, '').replace(/\s+/g, ' ').trim() || rest });
      last = from;
      continue;
    }
    const t = TARGET.exec(n.text);
    const from = seen(last || 'User');
    const to = t ? seen(t[1]) : seen('System');
    messages.push({ from, to, label: n.text.replace(TARGET, '').trim() || n.text });
  }
  return { actors, messages };
}

const sequenceFallback = (prompt: string): { dsl: string; notes: string[] } => {
  // prose read clause by clause: who sends what to whom, replies to their caller
  const prose = readSequenceProse(prompt);
  if (prose) {
    return {
      dsl: sequenceDsl(prose, titleOf(prompt, 'Sequence')),
      notes: [`Built without a model: read ${prose.messages.length} message(s) between ${prose.participants.length} participant(s) from the prose, clause by clause; replies dashed.`],
    };
  }
  const { actors, messages } = sequenceSteps(prompt);
  if (!messages.length) {
    return {
      dsl: `title: ${titleOf(prompt, 'Sequence')}\nmode: sequence\n\nuser "User" [shape: user]\nsystem "System"\n\nuser > system: Request\nsystem > user: Response [style: return]\n`,
      notes: ['Nothing readable in that prompt — a two-participant skeleton was produced instead.'],
    };
  }
  const used = new Set<string>();
  const ids = new Map<string, string>();
  for (const a of actors) ids.set(a, idFor(a, used));
  const out = [`title: ${titleOf(prompt, 'Sequence')}`, 'mode: sequence', ''];
  for (const a of actors) {
    const isPerson = /\b(user|customer|client|person|operator|admin|browser)\b/i.test(a);
    out.push(`${ids.get(a)} ${q(a)}${isPerson ? ' [shape: user]' : ''}`);
  }
  out.push('');
  for (const m of messages) {
    const back = /\b(return|reply|respond|response|ack|confirm)/i.test(m.label);
    out.push(`${ids.get(m.from)} > ${ids.get(m.to)}: ${m.label}${back ? ' [style: return]' : ''}`);
  }
  return {
    dsl: `${out.join('\n')}\n`,
    notes: [`Built without a model: found ${actors.length} participant(s) and ${messages.length} message(s) by reading each line's subject and target.`],
  };
};

// ───────────────────────────────────────────── ERD
const HAS_MANY = /^(.+?)\s+(?:has|have)\s+many\s+(.+?)\.?$/i;
const HAS_ONE = /^(.+?)\s+(?:has|have)\s+(?:one|a|an)\s+(.+?)\.?$/i;
const BELONGS = /^(.+?)\s+belongs\s+to\s+(?:a\s+|an\s+|the\s+)?(.+?)\.?$/i;
const MANY_MANY = /^(.+?)\s+(?:has|have)\s+many\s+(.+?)\s+and\s+vice\s+versa\.?$/i;

const singular = (s: string): string =>
  s.endsWith('ies') ? `${s.slice(0, -3)}y` : s.endsWith('ses') ? s.slice(0, -2) : s.endsWith('s') ? s.slice(0, -1) : s;

const plural = (s: string): string =>
  s.endsWith('y') ? `${s.slice(0, -1)}ies` : s.endsWith('s') ? s : `${s}s`;

const tableName = (s: string): string =>
  plural(slugify(s.trim().toLowerCase().replace(/^(a|an|the)\s+/i, '').replace(/\s+/g, '_')).toLowerCase());

export function erdRelations(prompt: string): {
  tables: Map<string, Set<string>>;
  rels: { from: string; column: string; to: string }[];
} {
  const tables = new Map<string, Set<string>>();
  const rels: { from: string; column: string; to: string }[] = [];
  const ensure = (t: string): Set<string> => {
    const cur = tables.get(t);
    if (cur) return cur;
    const set = new Set<string>(['pk id: uuid']);
    tables.set(t, set);
    return set;
  };
  const link = (many: string, one: string): void => {
    const m = tableName(many);
    const o = tableName(one);
    ensure(m);
    ensure(o);
    const col = `${singular(o)}_id`;
    ensure(m).add(`fk ${col}: uuid`);
    rels.push({ from: m, column: col, to: o });
  };
  for (const raw of prompt.split(/[\n;]|(?<=\.)\s+/)) {
    const line = raw.replace(/^[\s\-*•\d.)]+/, '').trim();
    if (!line) continue;
    let m = MANY_MANY.exec(line);
    if (m) {
      const a = tableName(m[1]);
      const b = tableName(m[2]);
      ensure(a); ensure(b);
      const join = [singular(a), plural(singular(b))].join('_');
      ensure(join).add(`fk ${singular(a)}_id: uuid`);
      ensure(join).add(`fk ${singular(b)}_id: uuid`);
      rels.push({ from: join, column: `${singular(a)}_id`, to: a });
      rels.push({ from: join, column: `${singular(b)}_id`, to: b });
      continue;
    }
    m = HAS_MANY.exec(line);
    if (m) { link(m[2], m[1]); continue; }
    m = BELONGS.exec(line);
    if (m) { link(m[1], m[2]); continue; }
    m = HAS_ONE.exec(line);
    if (m) { link(m[2], m[1]); continue; }
    // a bare noun phrase is just an entity
    const noun = /^([A-Za-z][\w -]{1,40})$/.exec(line);
    if (noun) ensure(tableName(noun[1]));
  }
  return { tables, rels };
}

const erdFallback = (prompt: string): { dsl: string; notes: string[] } => {
  const { tables, rels } = erdRelations(prompt);
  if (!tables.size) {
    return {
      dsl: `title: ${titleOf(prompt, 'Data model')}\nmode: erd\n\nusers {\n  pk id: uuid\n  email: text\n}\nitems {\n  pk id: uuid\n  fk user_id: uuid\n}\n\nitems.user_id > users.id\n`,
      notes: ['Nothing readable in that prompt — a two-table skeleton was produced instead.'],
    };
  }
  const out = [`title: ${titleOf(prompt, 'Data model')}`, 'mode: erd', ''];
  for (const [name, cols] of tables) {
    out.push(`${name} {`);
    for (const c of cols) out.push(`  ${c}`);
    out.push('}');
  }
  out.push('');
  for (const r of rels) out.push(`${r.from}.${r.column} > ${r.to}.id`);
  return {
    dsl: `${out.join('\n')}\n`,
    notes: [`Built without a model: read ${tables.size} entity/entities and ${rels.length} relationship(s) from "has many"/"belongs to" phrasing.`],
  };
};

// ───────────────────────────────────────────── the specs
export const MODE_SPECS: Record<DslMode, ModeSpec> = {
  flowchart: {
    id: 'flowchart',
    label: 'Flowchart',
    hint: 'A process, decision by decision.',
    system: `You draw flowcharts in a small diagram language.

${DSL_REFERENCE}

${RULES}
- Start with a \`start\` shape and finish at an \`end\` (or \`stop\` for a failure).
- Every \`decision\` must have at least two labelled outgoing connectors, and the
  happy path should carry [style: pass], the failure path [style: fail].
- Use \`mode: flowchart\`.

${exampleOf('flowchart')}`,
    fallback: flowchartFallback,
  },
  sequence: {
    id: 'sequence',
    label: 'Sequence',
    hint: 'Who says what to whom, in order.',
    system: `You draw sequence diagrams in a small diagram language.

${DSL_REFERENCE}

${RULES}
- Declare every participant first, in the left-to-right order they should appear.
  Give human participants [shape: user].
- Then write one connector per message, in the order the messages happen.
  A reply carries [style: return].
- Use \`mode: sequence\`.

${exampleOf('sequence')}`,
    fallback: sequenceFallback,
  },
  erd: {
    id: 'erd',
    label: 'Entity relationship',
    hint: 'Tables, columns and keys.',
    system: `You draw entity-relationship diagrams in a small diagram language.

${DSL_REFERENCE}

${RULES}
- Every entity is a record block with a \`pk id\` first, then its columns as
  \`name: type\`, then its foreign keys as \`fk other_id: uuid\`.
- Write one connector per foreign key: \`child.child_col > parent.id\`.
- Use real column types (uuid, text, integer, numeric, timestamptz, boolean).
- Use \`mode: erd\`.

${exampleOf('erd')}`,
    fallback: erdFallback,
  },
  cloud: {
    id: 'cloud',
    label: 'Cloud architecture',
    hint: 'Services, containers and the traffic between them.',
    system: `You draw cloud architecture diagrams in a small diagram language.

${DSL_REFERENCE}

${RULES}
- Put related components inside \`group\` containers (VPC, tier, namespace,
  account, region) — a flat architecture diagram is a bad one.
- Give every component an [icon: …] from the list above; pick the closest match
  rather than inventing a new icon name.
- Label the connectors with the protocol or the payload (HTTPS, SQL, publish).
- Use \`mode: cloud\`.

${exampleOf('cloud')}`,
    fallback: cloudFallback,
  },
};

export const modeSpec = (m: DslMode): ModeSpec => MODE_SPECS[m] ?? MODE_SPECS.flowchart;

// ───────────────────────────────────────────── the pipeline
/** Strip fences and any stray prose around the source the model returned. */
export function extractDsl(raw: string): string {
  let s = (raw ?? '').trim();
  const fence = /```[a-zA-Z]*\s*([\s\S]*?)```/.exec(s);
  if (fence) s = fence[1];
  s = s.replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '');
  // drop leading chatter before the first directive or declaration
  const lines = s.split('\n');
  let start = 0;
  while (start < lines.length && !/^\s*(title|mode|direction|group)\b|^[A-Za-z_][\w]*\s*(\[|\{|"|>|<|-|$)/.test(lines[start])) start++;
  return (start < lines.length ? lines.slice(start) : lines).join('\n').trim();
}

const diagLines = (ds: Diagnostic[]): string[] =>
  ds.filter((d) => d.severity === 'error').map((d) => `line ${d.line}, col ${d.col}: ${d.message}`);

/**
 * Ask the model for DSL, validate it by parsing, retry once with the
 * diagnostics, and fall back to the deterministic builder if it still fails.
 */
export async function generateDiagram(req: ModeRequest): Promise<ModeOutcome> {
  const spec = modeSpec(req.mode);
  const attempts: ModeOutcome['attempts'] = [];
  const notes: string[] = [];
  const retries = req.retries ?? 1;

  if (req.chat) {
    let user = req.prompt.trim();
    for (let i = 0; i <= retries; i++) {
      const reply = await req.chat(spec.system, user);
      if (!reply.ok) {
        notes.push(`The model could not be reached (${reply.code}): ${reply.message}`);
        break;
      }
      const dsl = extractDsl(reply.text);
      const prog = parse(dsl);
      const errors = diagLines(prog.diagnostics);
      attempts.push({ raw: reply.text, errors });
      const shapes = prog.body.filter((s) => s.type === 'node' || s.type === 'group').length;
      if (!errors.length && shapes >= 2) {
        notes.push(`The model returned ${shapes} shapes in ${MODE_LABEL[spec.id].toLowerCase()} mode.`);
        notes.push(...designNotes(req.prompt, spec.id, shapes, prog.body.filter((x) => x.type === 'edge').length));
        return { dsl, mode: spec.id, source: 'model', notes, attempts, diagnostics: prog.diagnostics };
      }
      const why = errors.length ? errors.slice(0, 6).join('\n') : 'the reply declared fewer than two shapes';
      notes.push(i < retries
        ? `Attempt ${i + 1} did not parse — retrying with the errors.`
        : `The model's output still did not parse after ${retries + 1} attempt(s).`);
      user = `${req.prompt.trim()}\n\nYour previous reply was:\n${dsl.slice(0, 4000)}\n\nIt could not be parsed:\n${why}\n\nReply again with corrected diagram source only.`;
    }
  } else {
    notes.push('No model is configured — the deterministic builder was used.');
  }

  const fb = spec.fallback(req.prompt);
  const prog = parse(fb.dsl);
  const shapes = prog.body.filter((x) => x.type === 'node' || x.type === 'group').length;
  return {
    dsl: fb.dsl, mode: spec.id, source: 'deterministic',
    notes: [...notes, ...fb.notes, ...designNotes(req.prompt, spec.id, shapes, prog.body.filter((x) => x.type === 'edge').length)],
    attempts, diagnostics: prog.diagnostics,
  };
}

/** The type each DSL mode draws, for the design guide's budget and type check. */
const MODE_TYPE: Record<DslMode, DiagramType> = { flowchart: 'flowchart', sequence: 'sequence', erd: 'er', cloud: 'architecture' };

/**
 * Editorial notes on a generated diagram (`designGuide.ts`): past the
 * complexity budget, say so and suggest the overview + detail split; when the
 * request reads as a type this mode does not draw, say which and why.
 */
export function designNotes(prompt: string, mode: DslMode, shapes: number, connectors: number): string[] {
  const out: string[] = [];
  const type = MODE_TYPE[mode] ?? 'diagram';
  const over = generationBudgetNote(shapes, connectors, type);
  if (over) out.push(over);
  const read = chooseVisualType(prompt);
  if (read.score >= 2 && (read.type === 'state' || read.type === 'swimlane' || read.type === 'org') && type === 'flowchart') {
    out.push(`This reads as a ${read.type === 'state' ? 'state machine' : read.type === 'org' ? 'org chart' : 'swimlane'} (${read.why}) — consider drawing it as one.`);
  }
  return out;
}

/** Deterministic only — used by tests and by the "no model" path. */
export const fallbackDiagram = (prompt: string, mode: DslMode): { dsl: string; notes: string[] } =>
  modeSpec(mode).fallback(prompt);
