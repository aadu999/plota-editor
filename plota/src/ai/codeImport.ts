/**
 * Code → diagram.
 *
 * Paste a schema, a manifest or a source file and get a real diagram. Every
 * reader here emits **DSL source**, not a document: the DSL parser then does
 * the validation, the layout and the icon resolution, so a reader only has to
 * understand its own input format. That also means anything these produce can
 * be edited as code straight afterwards.
 *
 * Fully deterministic — no model is involved in any of it.
 */
import { isMap, parseJsonOrYaml, parseYamlAll } from './miniYaml.ts';
import type { YamlValue } from './miniYaml.ts';
import { slugify } from '../dsl/ast.ts';
import type { DslMode } from '../dsl/vocab.ts';

export type CodeKind =
  | 'sql' | 'prisma' | 'django' | 'openapi' | 'compose' | 'kubernetes' | 'terraform' | 'source';

export interface CodeImport {
  kind: CodeKind;
  mode: DslMode;
  dsl: string;
  /** honest notes about what was read and what was skipped */
  notes: string[];
}

const ident = (s: string): string => {
  const t = String(s ?? '').trim().replace(/^["'`[]|["'`\]]$/g, '');
  const slug = t.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  if (!slug) return 'n';
  return /^[0-9]/.test(slug) ? `n_${slug}` : slug;
};

const quote = (s: string): string => `"${String(s).replace(/"/g, '\\"')}"`;

// ═════════════════════════════════════════════ detection
/** Which reader suits this text. Cheap heuristics, in specificity order. */
export function detectCodeKind(src: string): CodeKind {
  const s = src.slice(0, 20000);
  if (/^\s*(datasource|generator|model)\s+\w+\s*\{/m.test(s) && /@id|@relation|@default/.test(s)) return 'prisma';
  if (/\bCREATE\s+TABLE\b/i.test(s) || /\bALTER\s+TABLE\b.*\bFOREIGN\s+KEY\b/is.test(s)) return 'sql';
  if (/class\s+\w+\s*\(\s*(models\.)?Model\s*\)/.test(s) && /models\.\w+Field|models\.ForeignKey/.test(s)) return 'django';
  if (/"?openapi"?\s*:/.test(s) || /^\s*openapi\s*:/m.test(s) || /^\s*swagger\s*:/m.test(s)) return 'openapi';
  if (/^\s*resource\s+"[\w-]+"\s+"[\w-]+"\s*\{/m.test(s)) return 'terraform';
  if (/^\s*apiVersion\s*:/m.test(s) && /^\s*kind\s*:/m.test(s)) return 'kubernetes';
  if (/^\s*services\s*:/m.test(s)) return 'compose';
  return 'source';
}

// ═════════════════════════════════════════════ SQL DDL → ERD
interface Column { name: string; type: string; pk: boolean; fk?: { table: string; column: string }; notNull: boolean; unique: boolean }
interface Table { name: string; columns: Column[] }

const SQL_TYPE_WORDS = /^(?:big|small|medium|tiny)?(?:int|integer|serial|bigserial|text|varchar|char|character|nvarchar|decimal|numeric|float|double|real|money|bool|boolean|date|time|timestamp|timestamptz|datetime|uuid|json|jsonb|bytea|blob|enum|inet|interval)/i;

/** Split the body of a CREATE TABLE on top-level commas. */
function splitDefs(body: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  let quoteCh: string | null = null;
  for (const c of body) {
    if (quoteCh) { cur += c; if (c === quoteCh) quoteCh = null; continue; }
    if (c === '"' || c === "'" || c === '`') { quoteCh = c; cur += c; continue; }
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (c === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

/**
 * The type at the head of a column definition. Multi-word SQL types are a
 * closed set, so anything else stops at the first word — otherwise `id uuid
 * PRIMARY KEY` reads as the type "uuid PRIMARY".
 */
export function sqlType(rest: string): string {
  const multi = /^(double\s+precision|character\s+varying|bit\s+varying|time(?:stamp)?\s+with(?:out)?\s+time\s+zone|unsigned\s+\w+|\w+\s+unsigned)/i.exec(rest);
  const head = multi ? multi[1] : /^[\w]+/.exec(rest)?.[0] ?? '';
  const after = rest.slice(head.length);
  const args = /^\s*\(([^)]*)\)/.exec(after);
  const array = /^\s*(\[\s*\])+/.exec(args ? after.slice(args[0].length) : after);
  return `${head.replace(/\s+/g, ' ')}${args ? `(${args[1].trim()})` : ''}${array ? '[]' : ''}`;
}

const bare = (s: string): string => s.trim().replace(/^[`"[]|[`"\]]$/g, '').replace(/^\w+\./, '');

/** Parse `CREATE TABLE` statements plus any `ALTER TABLE … FOREIGN KEY`. */
export function parseSql(src: string): { tables: Table[]; notes: string[] } {
  const notes: string[] = [];
  const tables: Table[] = [];
  const text = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*--.*$/gm, '');
  const re = /CREATE\s+(?:GLOBAL\s+|LOCAL\s+|TEMP(?:ORARY)?\s+|UNLOGGED\s+)*TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([`"[\]\w.]+)\s*\(/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const open = re.lastIndex - 1;
    let depth = 0;
    let close = -1;
    for (let i = open; i < text.length; i++) {
      if (text[i] === '(') depth++;
      else if (text[i] === ')' && --depth === 0) { close = i; break; }
    }
    if (close < 0) { notes.push(`“${bare(m[1])}” has an unbalanced definition and was skipped.`); continue; }
    const body = text.slice(open + 1, close);
    const table: Table = { name: bare(m[1]), columns: [] };
    for (const def of splitDefs(body)) {
      const head = /^([`"[]?[\w]+[`"\]]?)\s+(.*)$/.exec(def);
      const first = def.split(/\s+/)[0].toUpperCase();
      if (['PRIMARY', 'FOREIGN', 'UNIQUE', 'CONSTRAINT', 'KEY', 'INDEX', 'CHECK', 'EXCLUDE'].includes(first)) {
        applyTableConstraint(table, def, tables);
        continue;
      }
      if (!head) continue;
      const name = bare(head[1]);
      const rest = head[2];
      const type = sqlType(rest);
      if (!SQL_TYPE_WORDS.test(type) && !/^\w+$/.test(type)) continue;
      const col: Column = {
        name, type,
        pk: /\bPRIMARY\s+KEY\b/i.test(rest),
        notNull: /\bNOT\s+NULL\b/i.test(rest),
        unique: /\bUNIQUE\b/i.test(rest),
      };
      const ref = /\bREFERENCES\s+([`"[\]\w.]+)\s*(?:\(\s*([`"[\]\w]+)\s*\))?/i.exec(rest);
      if (ref) col.fk = { table: bare(ref[1]), column: ref[2] ? bare(ref[2]) : 'id' };
      table.columns.push(col);
    }
    tables.push(table);
  }

  // table-level and ALTER-added foreign keys
  const alter = /ALTER\s+TABLE\s+(?:ONLY\s+)?([`"[\]\w.]+)[\s\S]*?FOREIGN\s+KEY\s*\(\s*([^)]+)\)\s*REFERENCES\s+([`"[\]\w.]+)\s*(?:\(\s*([^)]+)\))?/gi;
  while ((m = alter.exec(text))) {
    const t = tables.find((x) => x.name.toLowerCase() === bare(m![1]).toLowerCase());
    if (!t) { notes.push(`ALTER TABLE referenced “${bare(m[1])}”, which is not in this script.`); continue; }
    const cols = m[2].split(',').map(bare);
    const target = bare(m[3]);
    const targetCols = (m[4] ?? 'id').split(',').map(bare);
    cols.forEach((cn, i) => {
      const col = t.columns.find((c) => c.name.toLowerCase() === cn.toLowerCase());
      if (col) col.fk = { table: target, column: targetCols[i] ?? targetCols[0] ?? 'id' };
    });
  }
  if (!tables.length) notes.push('No CREATE TABLE statement was found.');
  return { tables, notes };
}

function applyTableConstraint(table: Table, def: string, _all: Table[]): void {
  const pk = /PRIMARY\s+KEY\s*\(([^)]*)\)/i.exec(def);
  if (pk) {
    for (const c of pk[1].split(',').map(bare)) {
      const col = table.columns.find((x) => x.name.toLowerCase() === c.toLowerCase());
      if (col) col.pk = true;
    }
  }
  const uq = /UNIQUE\s*(?:KEY\s+\w+\s*)?\(([^)]*)\)/i.exec(def);
  if (uq) {
    for (const c of uq[1].split(',').map(bare)) {
      const col = table.columns.find((x) => x.name.toLowerCase() === c.toLowerCase());
      if (col) col.unique = true;
    }
  }
  const fk = /FOREIGN\s+KEY\s*\(([^)]*)\)\s*REFERENCES\s+([`"[\]\w.]+)\s*(?:\(([^)]*)\))?/i.exec(def);
  if (fk) {
    const cols = fk[1].split(',').map(bare);
    const targetCols = (fk[3] ?? 'id').split(',').map(bare);
    cols.forEach((cn, i) => {
      const col = table.columns.find((x) => x.name.toLowerCase() === cn.toLowerCase());
      if (col) col.fk = { table: bare(fk[2]), column: targetCols[i] ?? targetCols[0] ?? 'id' };
    });
  }
}

function tablesToDsl(tables: Table[], title: string): string {
  const out: string[] = [`title: ${title}`, 'mode: erd', ''];
  const known = new Set(tables.map((t) => t.name.toLowerCase()));
  for (const t of tables) {
    out.push(`${ident(t.name)} {`);
    for (const c of t.columns) {
      const marker = c.pk && c.fk ? 'pfk ' : c.pk ? 'pk ' : c.fk ? 'fk ' : c.unique ? 'uq ' : c.notNull ? 'nn ' : '';
      out.push(`  ${marker}${c.name}: ${c.type}`);
    }
    out.push('}');
  }
  out.push('');
  for (const t of tables) {
    for (const c of t.columns) {
      if (!c.fk) continue;
      if (!known.has(c.fk.table.toLowerCase())) continue;
      // `>` is many-here-to-one-there: crow's foot on the referencing table
      out.push(`${ident(t.name)}.${c.name} > ${ident(c.fk.table)}.${c.fk.column}`);
    }
  }
  return `${out.join('\n')}\n`;
}

export function sqlToDsl(src: string, title = 'Database schema'): CodeImport {
  const { tables, notes } = parseSql(src);
  return {
    kind: 'sql', mode: 'erd', dsl: tablesToDsl(tables, title),
    notes: [`Read ${tables.length} table(s) and ${tables.reduce((n, t) => n + t.columns.filter((c) => c.fk).length, 0)} foreign key(s).`, ...notes],
  };
}

// ═════════════════════════════════════════════ Prisma → ERD
const PRISMA_SCALARS = /^(String|Boolean|Int|BigInt|Float|Decimal|DateTime|Json|Bytes|Unsupported)/;

export function prismaToDsl(src: string, title = 'Prisma schema'): CodeImport {
  const notes: string[] = [];
  const tables: Table[] = [];
  const rels: { from: string; column: string; to: string; toColumn: string }[] = [];
  const modelRe = /model\s+(\w+)\s*\{([\s\S]*?)\n\}/g;
  const enums = new Set<string>();
  for (const m of src.matchAll(/enum\s+(\w+)\s*\{/g)) enums.add(m[1]);
  let m: RegExpExecArray | null;
  while ((m = modelRe.exec(src))) {
    const name = m[1];
    const table: Table = { name, columns: [] };
    for (const raw of m[2].split('\n')) {
      const line = raw.trim();
      if (!line || line.startsWith('//') || line.startsWith('@@')) continue;
      const f = /^(\w+)\s+([\w[\]?]+)\s*(.*)$/.exec(line);
      if (!f) continue;
      const [, field, typeRaw, attrs] = f;
      const type = typeRaw.replace(/[?[\]]/g, '');
      const isScalar = PRISMA_SCALARS.test(type) || enums.has(type);
      if (!isScalar) {
        // a relation field: the FK lives in `@relation(fields: [...])`
        const rel = /@relation\([^)]*fields:\s*\[([^\]]+)\][^)]*references:\s*\[([^\]]+)\]/.exec(attrs);
        if (rel) {
          rels.push({
            from: name, column: rel[1].split(',')[0].trim(),
            to: type, toColumn: rel[2].split(',')[0].trim(),
          });
        }
        continue;
      }
      table.columns.push({
        name: field, type,
        pk: /@id\b/.test(attrs),
        notNull: !typeRaw.includes('?'),
        unique: /@unique\b/.test(attrs),
      });
    }
    tables.push(table);
  }
  for (const r of rels) {
    const t = tables.find((x) => x.name === r.from);
    const col = t?.columns.find((c) => c.name === r.column);
    if (col) col.fk = { table: r.to, column: r.toColumn };
    else notes.push(`“${r.from}.${r.column}” is declared as a relation field but has no scalar column.`);
  }
  if (!tables.length) notes.push('No `model` block was found.');
  return {
    kind: 'prisma', mode: 'erd', dsl: tablesToDsl(tables, title),
    notes: [`Read ${tables.length} model(s) and ${rels.length} relation(s).`, ...notes],
  };
}

// ═════════════════════════════════════════════ Django models → ERD
export function djangoToDsl(src: string, title = 'Django models'): CodeImport {
  const notes: string[] = [];
  const tables: Table[] = [];
  const classRe = /class\s+(\w+)\s*\(\s*[\w.]*Model\s*\)\s*:/g;
  const starts: { name: string; at: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = classRe.exec(src))) starts.push({ name: m[1], at: m.index + m[0].length });
  starts.forEach((s, i) => {
    const body = src.slice(s.at, i + 1 < starts.length ? starts[i + 1].at : src.length);
    const table: Table = { name: s.name, columns: [{ name: 'id', type: 'AutoField', pk: true, notNull: true, unique: true }] };
    for (const raw of body.split('\n')) {
      const line = raw.trim();
      const f = /^(\w+)\s*=\s*models\.(\w+)\s*\(([\s\S]*?)\)\s*$/.exec(line);
      if (!f) continue;
      const [, field, kind, args] = f;
      if (kind === 'ForeignKey' || kind === 'OneToOneField' || kind === 'ManyToManyField') {
        const target = /^\s*['"]?([\w.]+)['"]?/.exec(args)?.[1]?.split('.').pop() ?? 'Unknown';
        table.columns.push({
          name: kind === 'ManyToManyField' ? field : `${field}_id`,
          type: kind, pk: false, notNull: !/null\s*=\s*True/.test(args),
          unique: kind === 'OneToOneField',
          fk: { table: target, column: 'id' },
        });
        continue;
      }
      table.columns.push({
        name: field, type: kind,
        pk: /primary_key\s*=\s*True/.test(args),
        notNull: !/null\s*=\s*True/.test(args),
        unique: /unique\s*=\s*True/.test(args),
      });
    }
    tables.push(table);
  });
  if (!tables.length) notes.push('No `class X(models.Model)` was found.');
  return {
    kind: 'django', mode: 'erd', dsl: tablesToDsl(tables, title),
    notes: [`Read ${tables.length} model(s). An implicit \`id\` primary key was added to each.`, ...notes],
  };
}

// ═════════════════════════════════════════════ OpenAPI → endpoint map
const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];

export function openApiToDsl(src: string, title?: string): CodeImport {
  const notes: string[] = [];
  const doc = parseJsonOrYaml(src);
  if (!isMap(doc)) {
    return { kind: 'openapi', mode: 'flowchart', dsl: '', notes: ['That does not read as an OpenAPI document.'] };
  }
  const info = isMap(doc.info) ? doc.info : {};
  const name = title ?? (typeof info.title === 'string' ? info.title : 'API');
  const paths = isMap(doc.paths) ? doc.paths : {};
  const out: string[] = [`title: ${name}`, 'mode: cloud', ''];
  const client = 'client';
  out.push(`${client} "API consumer" [icon: users]`);
  const base = ident(name) === client ? 'api_root' : ident(name);
  out.push(`${base} ${quote(name)} [icon: api]`);
  out.push('');

  interface Ep { id: string; label: string; tag: string; method: string }
  const eps: Ep[] = [];
  for (const [path, item] of Object.entries(paths)) {
    if (!isMap(item)) continue;
    for (const method of METHODS) {
      const op = item[method];
      if (!isMap(op)) continue;
      const tags = Array.isArray(op.tags) ? op.tags.filter((t): t is string => typeof t === 'string') : [];
      const tag = tags[0] ?? path.split('/').filter(Boolean)[0] ?? 'default';
      const summary = typeof op.summary === 'string' ? op.summary : '';
      eps.push({
        id: ident(`${method}_${path}`),
        label: `${method.toUpperCase()} ${path}${summary ? ` — ${summary}` : ''}`,
        tag, method,
      });
    }
  }
  if (!eps.length) notes.push('The document declared no operations.');
  const byTag = new Map<string, Ep[]>();
  for (const e of eps) {
    const list = byTag.get(e.tag) ?? [];
    list.push(e);
    byTag.set(e.tag, list);
  }
  for (const [tag, list] of byTag) {
    out.push(`group ${ident(tag)} ${quote(tag)} {`);
    for (const e of list) out.push(`  ${e.id} ${quote(e.label)} [icon: ${methodIcon(e.method)}]`);
    out.push('}');
  }
  out.push('');
  out.push(`${client} > ${base}: HTTPS`);
  for (const [, list] of byTag) {
    for (const e of list) out.push(`${base} > ${e.id} [style: thin]`);
  }
  const servers = Array.isArray(doc.servers) ? doc.servers : [];
  if (servers.length) notes.push(`Base URL: ${servers.map((s) => (isMap(s) ? String(s.url ?? '') : '')).filter(Boolean).join(', ')}`);
  return {
    kind: 'openapi', mode: 'cloud', dsl: `${out.join('\n')}\n`,
    notes: [`Read ${eps.length} operation(s) across ${byTag.size} tag(s).`, ...notes],
  };
}

const methodIcon = (m: string): string =>
  m === 'get' ? 'search' : m === 'delete' ? 'trash' : m === 'post' ? 'webhook' : 'api';

// ═════════════════════════════════════════════ docker-compose → architecture
/** Guess a vendor icon from a container image reference. */
export function imageIcon(image: string): string {
  const name = image.split('/').pop()?.split(':')[0]?.toLowerCase() ?? '';
  const table: [RegExp, string][] = [
    [/postgres|pgvector|timescale/, 'postgres'],
    [/mysql|mariadb/, 'database'],
    [/mongo/, 'mongodb'],
    [/redis|valkey/, 'redis'],
    [/kafka|redpanda/, 'kafka'],
    [/rabbit/, 'queue'],
    [/mosquitto|mqtt/, 'mqtt'],
    [/influx/, 'influxdb'],
    [/grafana/, 'grafana'],
    [/prometheus/, 'prometheus'],
    [/nginx|traefik|caddy|haproxy|envoy/, 'network'],
    [/keycloak/, 'keycloak'],
    [/vault/, 'vault'],
    [/elastic|opensearch|solr/, 'search'],
    [/minio|s3/, 'bucket'],
    [/python/, 'python'],
    [/node|bun|deno/, 'server'],
    [/rust/, 'rust'],
  ];
  for (const [re, icon] of table) if (re.test(name)) return icon;
  return 'docker';
}

export function composeToDsl(src: string, title = 'Docker Compose stack'): CodeImport {
  const notes: string[] = [];
  const doc = parseJsonOrYaml(src);
  const services = isMap(doc) && isMap(doc.services) ? doc.services : {};
  const names = Object.keys(services);
  if (!names.length) notes.push('No `services:` block was found.');
  const out: string[] = [`title: ${title}`, 'mode: cloud', ''];
  const exposed: string[] = [];
  out.push('group stack "Compose stack" {');
  for (const name of names) {
    const svc = isMap(services[name]) ? services[name] as Record<string, YamlValue> : {};
    const image = typeof svc.image === 'string' ? svc.image : (isMap(svc.build) || typeof svc.build === 'string' ? 'built locally' : '');
    const icon = image ? imageIcon(image) : 'docker';
    const ports = Array.isArray(svc.ports) ? svc.ports.map(String) : [];
    if (ports.length) exposed.push(name);
    const detail = [image, ports.length ? `ports ${ports.join(' ')}` : ''].filter(Boolean).join(' · ');
    out.push(`  ${ident(name)} ${quote(name)} [icon: ${icon}${detail ? `, body: ${quote(detail)}` : ''}]`);
  }
  out.push('}');
  const volumes = isMap(doc) && isMap(doc.volumes) ? Object.keys(doc.volumes) : [];
  if (volumes.length) {
    out.push('group volumes "Volumes" {');
    for (const v of volumes) out.push(`  ${ident(`vol_${v}`)} ${quote(v)} [icon: storage]`);
    out.push('}');
  }
  if (exposed.length) out.push('users "Clients" [icon: users]');
  out.push('');
  for (const name of names) {
    const svc = isMap(services[name]) ? services[name] as Record<string, YamlValue> : {};
    const deps = Array.isArray(svc.depends_on)
      ? svc.depends_on.map(String)
      : isMap(svc.depends_on) ? Object.keys(svc.depends_on) : [];
    for (const d of deps) {
      if (!names.includes(d)) { notes.push(`“${name}” depends on “${d}”, which is not a service here.`); continue; }
      out.push(`${ident(name)} > ${ident(d)}: depends on`);
    }
    const links = Array.isArray(svc.links) ? svc.links.map((l) => String(l).split(':')[0]) : [];
    for (const l of links) if (names.includes(l) && !deps.includes(l)) out.push(`${ident(name)} > ${ident(l)} [style: thin]`);
    const vols = Array.isArray(svc.volumes) ? svc.volumes.map(String) : [];
    for (const v of vols) {
      const named = v.split(':')[0];
      if (volumes.includes(named)) out.push(`${ident(name)} - ${ident(`vol_${named}`)} [style: thin]`);
    }
  }
  for (const name of exposed) out.push(`users > ${ident(name)}: published port`);
  return {
    kind: 'compose', mode: 'cloud', dsl: `${out.join('\n')}\n`,
    notes: [`Read ${names.length} service(s), ${volumes.length} volume(s).`, ...notes],
  };
}

// ═════════════════════════════════════════════ Kubernetes → architecture
const K8S_ICON: Record<string, string> = {
  Deployment: 'docker', StatefulSet: 'database', DaemonSet: 'docker', ReplicaSet: 'docker',
  Pod: 'docker', Job: 'cron', CronJob: 'cron',
  Service: 'network', Ingress: 'network', Gateway: 'network',
  ConfigMap: 'file', Secret: 'secret', PersistentVolumeClaim: 'storage',
  Namespace: 'cloud', ServiceAccount: 'user', HorizontalPodAutoscaler: 'metrics',
};

export function kubernetesToDsl(src: string, title = 'Kubernetes workloads'): CodeImport {
  const notes: string[] = [];
  const docs = parseYamlAll(src).filter(isMap);
  const out: string[] = [`title: ${title}`, 'mode: cloud', ''];
  interface Res { id: string; kind: string; name: string; ns: string; selector: Record<string, string>; labels: Record<string, string>; backends: string[] }
  const list: Res[] = [];
  for (const d of docs) {
    const kind = typeof d.kind === 'string' ? d.kind : '';
    const meta = isMap(d.metadata) ? d.metadata : {};
    const name = typeof meta.name === 'string' ? meta.name : '';
    if (!kind || !name) continue;
    const ns = typeof meta.namespace === 'string' ? meta.namespace : 'default';
    const spec = isMap(d.spec) ? d.spec : {};
    const selector = isMap(spec.selector)
      ? flatten(isMap(spec.selector.matchLabels) ? spec.selector.matchLabels : spec.selector)
      : {};
    const tmpl = isMap(spec.template) && isMap(spec.template.metadata) ? spec.template.metadata : {};
    const labels = flatten(isMap(tmpl.labels) ? tmpl.labels : (isMap(meta.labels) ? meta.labels : {}));
    const backends: string[] = [];
    collectServiceNames(spec, backends);
    list.push({ id: ident(`${kind}_${name}`), kind, name, ns, selector, labels, backends });
  }
  if (!list.length) notes.push('No manifest with both `kind:` and `metadata.name` was found.');
  const byNs = new Map<string, Res[]>();
  for (const r of list) {
    const arr = byNs.get(r.ns) ?? [];
    arr.push(r);
    byNs.set(r.ns, arr);
  }
  for (const [ns, rs] of byNs) {
    out.push(`group ${ident(`ns_${ns}`)} ${quote(`namespace ${ns}`)} [icon: kubernetes] {`);
    for (const r of rs) out.push(`  ${r.id} ${quote(`${r.name} (${r.kind})`)} [icon: ${K8S_ICON[r.kind] ?? 'kubernetes'}]`);
    out.push('}');
  }
  out.push('');
  // Service → workload by label selector; Ingress → Service by backend name
  for (const r of list) {
    if (r.kind === 'Service' && Object.keys(r.selector).length) {
      for (const w of list) {
        if (w === r || !Object.keys(w.labels).length) continue;
        const matches = Object.entries(r.selector).every(([k, v]) => w.labels[k] === v);
        if (matches) out.push(`${r.id} > ${w.id}: selects`);
      }
    }
    for (const b of r.backends) {
      const target = list.find((x) => x.kind === 'Service' && x.name === b && x.ns === r.ns);
      if (target && target.id !== r.id) out.push(`${r.id} > ${target.id}: routes to`);
    }
  }
  return {
    kind: 'kubernetes', mode: 'cloud', dsl: `${out.join('\n')}\n`,
    notes: [`Read ${list.length} manifest(s) across ${byNs.size} namespace(s).`, ...notes],
  };
}

function flatten(v: YamlValue): Record<string, string> {
  if (!isMap(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) if (typeof val === 'string' || typeof val === 'number') out[k] = String(val);
  return out;
}

/** Any `service.name` / `serviceName` anywhere under an Ingress spec. */
function collectServiceNames(v: YamlValue, into: string[]): void {
  if (Array.isArray(v)) { for (const x of v) collectServiceNames(x, into); return; }
  if (!isMap(v)) return;
  for (const [k, val] of Object.entries(v)) {
    if (k === 'serviceName' && typeof val === 'string') into.push(val);
    else if (k === 'service' && isMap(val) && typeof val.name === 'string') into.push(val.name);
    else collectServiceNames(val, into);
  }
}

// ═════════════════════════════════════════════ Terraform → architecture
const TF_ICON: [RegExp, string][] = [
  [/lambda/, 'aws-lambda'], [/^aws_instance|ec2/, 'aws-ec2'], [/s3_bucket/, 'aws-s3'],
  [/rds|db_instance|aurora/, 'aws-rds'], [/dynamodb/, 'aws-dynamodb'], [/elasticache/, 'aws-elasticache'],
  [/sqs/, 'aws-sqs'], [/sns/, 'aws-sns'], [/kinesis/, 'aws-kinesis'],
  [/api_gateway|apigateway/, 'aws-api-gateway'], [/cloudfront/, 'aws-cloudfront'],
  [/route53/, 'aws-route53'], [/_lb|alb|elb|load_balancer/, 'aws-alb'],
  [/vpc|subnet|security_group|network/, 'aws-vpc'], [/ecs|fargate/, 'aws-ecs'], [/eks/, 'aws-eks'],
  [/iam/, 'aws-iam'], [/kms/, 'aws-kms'], [/secretsmanager/, 'aws-secrets-manager'],
  [/cloudwatch/, 'aws-cloudwatch'], [/google_cloud_run|cloudrun/, 'gcp-run'],
  [/google_storage/, 'gcp-storage'], [/google_sql/, 'gcp-sql'], [/google_pubsub/, 'gcp-pubsub'],
  [/azurerm_function/, 'azure-functions'], [/azurerm_storage/, 'azure-blob'],
  [/azurerm_kubernetes/, 'azure-aks'], [/azurerm_sql|azurerm_mssql/, 'azure-sql'],
  [/kubernetes_/, 'kubernetes'], [/docker_/, 'docker'],
];

const tfIcon = (type: string): string => {
  for (const [re, icon] of TF_ICON) if (re.test(type)) return icon;
  return type.startsWith('google_') ? 'gcp-cloud' : type.startsWith('azurerm_') ? 'cloud' : 'cloud';
};

export function terraformToDsl(src: string, title = 'Terraform resources'): CodeImport {
  const notes: string[] = [];
  const text = src.replace(/^\s*#.*$/gm, '').replace(/^\s*\/\/.*$/gm, '');
  interface Res { id: string; type: string; name: string; body: string }
  const list: Res[] = [];
  const re = /(resource|data|module)\s+"([\w-]+)"(?:\s+"([\w-]+)")?\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const open = re.lastIndex - 1;
    let depth = 0;
    let close = text.length;
    for (let i = open; i < text.length; i++) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}' && --depth === 0) { close = i; break; }
    }
    const block = m[1];
    const type = block === 'module' ? 'module' : m[2];
    const name = block === 'module' ? m[2] : (m[3] ?? m[2]);
    list.push({ id: ident(`${type}_${name}`), type, name, body: text.slice(open + 1, close) });
  }
  if (!list.length) notes.push('No `resource`, `data` or `module` block was found.');

  const out: string[] = [`title: ${title}`, 'mode: cloud', ''];
  const byProvider = new Map<string, Res[]>();
  for (const r of list) {
    const provider = r.type === 'module' ? 'modules' : (r.type.split('_')[0] || 'other');
    const arr = byProvider.get(provider) ?? [];
    arr.push(r);
    byProvider.set(provider, arr);
  }
  for (const [provider, rs] of byProvider) {
    out.push(`group ${ident(`p_${provider}`)} ${quote(provider)} {`);
    for (const r of rs) out.push(`  ${r.id} ${quote(`${r.name} (${r.type})`)} [icon: ${tfIcon(r.type)}]`);
    out.push('}');
  }
  out.push('');
  // `aws_lambda_function.api.arn` inside one block is a dependency on another
  const byRef = new Map<string, Res>();
  for (const r of list) byRef.set(`${r.type}.${r.name}`, r);
  let edges = 0;
  for (const r of list) {
    const seen = new Set<string>();
    for (const ref of r.body.matchAll(/\b([a-z][\w]*)\.([\w-]+)\.[\w-]+/g)) {
      const key = `${ref[1]}.${ref[2]}`;
      const target = byRef.get(key);
      if (!target || target === r || seen.has(key)) continue;
      seen.add(key);
      out.push(`${r.id} > ${target.id} [style: thin]`);
      edges++;
    }
    for (const ref of r.body.matchAll(/module\.([\w-]+)\./g)) {
      const target = list.find((x) => x.type === 'module' && x.name === ref[1]);
      if (!target || target === r || seen.has(`module.${ref[1]}`)) continue;
      seen.add(`module.${ref[1]}`);
      out.push(`${r.id} > ${target.id} [style: thin]`);
      edges++;
    }
  }
  return {
    kind: 'terraform', mode: 'cloud', dsl: `${out.join('\n')}\n`,
    notes: [`Read ${list.length} block(s) and ${edges} inter-resource reference(s).`, ...notes],
  };
}

// ═════════════════════════════════════════════ general source → module graph
const IMPORT_RES = [
  /import\s+[\s\S]*?from\s+['"]([^'"]+)['"]/g,
  /import\s+['"]([^'"]+)['"]/g,
  /require\(\s*['"]([^'"]+)['"]\s*\)/g,
  /^\s*from\s+([\w.]+)\s+import\b/gm,
  /^\s*import\s+([\w.]+)\s*$/gm,
];

const FN_RES = [
  /(?:export\s+)?(?:async\s+)?function\s+(\w+)\s*\(/g,
  /(?:export\s+)?const\s+(\w+)\s*=\s*(?:async\s*)?\([^)]*\)\s*=>/g,
  /^\s*(?:async\s+)?def\s+(\w+)\s*\(/gm,
  /(?:export\s+)?class\s+(\w+)\b/g,
];

/**
 * A module/call graph for an arbitrary source file: imported modules on one
 * side, the functions and classes the file declares on the other, with a call
 * edge wherever one declared function names another.
 */
export function sourceToDsl(src: string, title = 'Module graph'): CodeImport {
  const notes: string[] = [];
  const imports = new Set<string>();
  for (const re of IMPORT_RES) for (const m of src.matchAll(re)) imports.add(m[1]);
  const fns: string[] = [];
  for (const re of FN_RES) for (const m of src.matchAll(re)) if (!fns.includes(m[1])) fns.push(m[1]);

  const out: string[] = [`title: ${title}`, 'mode: cloud', ''];
  if (imports.size) {
    out.push('group deps "Imports" {');
    for (const i of imports) {
      const local = i.startsWith('.') || i.startsWith('/');
      out.push(`  ${ident(`imp_${i}`)} ${quote(i)} [icon: ${local ? 'file' : 'package'}]`);
    }
    out.push('}');
  }
  if (fns.length) {
    out.push('group defs "Declared here" {');
    for (const f of fns) out.push(`  ${ident(`fn_${f}`)} ${quote(f)} [icon: code]`);
    out.push('}');
  }
  out.push('');
  // call edges: a declared name mentioned inside another declaration's body
  let calls = 0;
  for (const caller of fns) {
    const body = bodyOf(src, caller);
    if (!body) continue;
    for (const callee of fns) {
      if (callee === caller) continue;
      if (new RegExp(`\\b${escapeRe(callee)}\\s*\\(`).test(body)) {
        out.push(`${ident(`fn_${caller}`)} > ${ident(`fn_${callee}`)} [style: thin]`);
        calls++;
      }
    }
  }
  if (!fns.length && !imports.size) notes.push('No imports or declarations were recognised in that source.');
  return {
    kind: 'source', mode: 'cloud', dsl: `${out.join('\n')}\n`,
    notes: [
      `Read ${imports.size} import(s), ${fns.length} declaration(s) and ${calls} call edge(s).`,
      'Call edges are name-matched, not resolved — shadowed or dynamically dispatched calls are missed.',
      ...notes,
    ],
  };
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Brace/indent-delimited body of a declaration, best effort. */
function bodyOf(src: string, name: string): string {
  const at = src.search(new RegExp(`(function|def|class|const)\\s+${escapeRe(name)}\\b`));
  if (at < 0) return '';
  const open = src.indexOf('{', at);
  if (open >= 0 && open - at < 200) {
    let depth = 0;
    for (let i = open; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}' && --depth === 0) return src.slice(open + 1, i);
    }
    return src.slice(open + 1);
  }
  // Python: everything indented under the declaration line
  const lineEnd = src.indexOf('\n', at);
  if (lineEnd < 0) return '';
  const rest = src.slice(lineEnd + 1).split('\n');
  const body: string[] = [];
  for (const line of rest) {
    if (line.trim() && !/^[ \t]/.test(line)) break;
    body.push(line);
  }
  return body.join('\n');
}

// ═════════════════════════════════════════════ entry point
/** Detect the format (unless told) and run the matching reader. */
export function codeToDsl(src: string, kind?: CodeKind, title?: string): CodeImport {
  const k = kind ?? detectCodeKind(src);
  switch (k) {
    case 'sql': return sqlToDsl(src, title ?? 'Database schema');
    case 'prisma': return prismaToDsl(src, title ?? 'Prisma schema');
    case 'django': return djangoToDsl(src, title ?? 'Django models');
    case 'openapi': return openApiToDsl(src, title);
    case 'compose': return composeToDsl(src, title ?? 'Docker Compose stack');
    case 'kubernetes': return kubernetesToDsl(src, title ?? 'Kubernetes workloads');
    case 'terraform': return terraformToDsl(src, title ?? 'Terraform resources');
    default: return sourceToDsl(src, title ?? 'Module graph');
  }
}

export const CODE_KIND_LABEL: Record<CodeKind, string> = {
  sql: 'SQL DDL → ERD',
  prisma: 'Prisma schema → ERD',
  django: 'Django models → ERD',
  openapi: 'OpenAPI → endpoint map',
  compose: 'docker-compose → architecture',
  kubernetes: 'Kubernetes manifests → architecture',
  terraform: 'Terraform → architecture',
  source: 'Source file → module graph',
};

export { slugify };
