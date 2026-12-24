/**
 * Repo model → the diagram set, each as the ONE call that draws it with the
 * Plota MCP (create_architecture_spec, render_diagram or build_erd) — the
 * same arguments the CLI renders locally (./render.ts).
 *
 * House rules every generator keeps: labels of 2–6 words, edge labels of 14
 * characters or fewer, the detail (technology, ports, routes, steps) in
 * notes, and every note naming the files it was read from.
 */
import type { CloudProvider, CloudResource, Component, ComponentType, Evidence, RepoModel } from './model.ts';
import { evText } from './model.ts';
import { componentIcon, TIER_ORDER } from './catalog.ts';
import { humanName } from './analyzers/iac.ts';

export const DIAGRAM_KINDS = ['context', 'cloud', 'docker', 'k8s', 'ci', 'erd', 'flow', 'sequence', 'deps'] as const;
export type DiagramKind = (typeof DIAGRAM_KINDS)[number];

export const KIND_LABEL: Record<DiagramKind, string> = {
  context: 'System context (C4 containers)', cloud: 'Cloud architecture', docker: 'Docker Compose', k8s: 'Kubernetes',
  ci: 'CI/CD pipelines', erd: 'Data model (ERD)', flow: 'Request flow', sequence: 'Main request (sequence)', deps: 'Module dependencies',
};

export interface NoteItem { kind?: string; title?: string; body?: string; badge?: string }
export interface PageNote extends NoteItem { on: string }
export interface ArchNode { id: string; text: string; icon?: string; kind?: string; parent?: string; body?: string; notes?: NoteItem[] }
export interface ArchContainer { id: string; text: string; parent?: string }
export interface ArchEdge { from: string; to: string; label?: string; stroke?: 'solid' | 'dashed' | 'dotted' }
export interface ArchSpec { title: string; kicker?: string; containers?: ArchContainer[]; nodes: ArchNode[]; edges: ArchEdge[]; notes?: PageNote[] }
export interface ErdSpec { title: string; entities: { name: string; attributes: string[] }[]; relationships: { from: string; to: string; cardinality?: string; label?: string }[] }
export interface MermaidSpec { text: string; title?: string }

export type RepoDiagram = {
  /** file stem, e.g. "cloud-aws" */
  id: string;
  kind: DiagramKind;
  title: string;
  /** one line: what it shows and from what */
  summary: string;
  /** the files it was drawn from */
  sources: string[];
} & (
  | { tool: 'create_architecture_spec'; args: ArchSpec }
  | { tool: 'render_diagram'; args: MermaidSpec }
  | { tool: 'build_erd'; args: ErdSpec }
);

const MAX_NOTES = 14;
const uniq = <T>(xs: T[]): T[] => [...new Set(xs)];
const filesOf = (evs: Evidence[]): string[] => uniq(evs.map((e) => e.file));
const cite = (evs: Evidence[], n = 3): string => {
  const list = uniq(evs.map(evText)).slice(0, n);
  return list.length ? `Evidence: ${list.map((x) => `\`${x}\``).join(', ')}` : '';
};
const lines = (...xs: (string | number | undefined | false | null)[]): string => xs.filter(Boolean).join('\n');

/** 2–6 words, ≤ 40 characters. */
export function shortLabel(s: string, max = 40): string {
  const words = s.replace(/\s+/g, ' ').trim().split(' ');
  let out = words.slice(0, 6).join(' ');
  if (out.length > max) out = `${out.slice(0, max - 1).trimEnd()}…`;
  return out;
}
const edgeLabel = (s: string | undefined): string | undefined => (s ? (s.length > 14 ? s.slice(0, 14) : s) : undefined);

// ═════════════════════════════════════════════ context (C4 container view)

const INTERNAL: ComponentType[] = ['service', 'web', 'worker', 'function', 'job', 'gateway', 'cli'];
const STORES: ComponentType[] = ['database', 'cache', 'queue', 'stream', 'storage', 'search'];
/** "api" → "API", "db" (PostgreSQL) → "PostgreSQL": a compose service name is often a host name, not a label. */
function displayName(c: Component): string {
  if (STORES.includes(c.type) && c.tech && (c.name.length <= 8 || /^(db|database|cache|redis|postgres|mysql|mongo|queue|broker|kafka|store|storage)$/i.test(c.name))) return c.tech;
  const t = c.name.replace(/[-_]+/g, ' ').replace(/\b(api|ui|db|cdn|sql|http|grpc|mcp|cli|ai|llm|aws|gcp)\b/gi, (w) => w.toUpperCase());
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const C4_KIND: Partial<Record<ComponentType, string>> = { database: 'database', cache: 'database', queue: 'queue', stream: 'queue', storage: 'store', search: 'database', external: 'cloud', user: 'person' };

function context(m: RepoModel): RepoDiagram | undefined {
  let internal = m.components.filter((c) => INTERNAL.includes(c.type));
  if (!internal.length) {
    // a library-only repository has no runtime containers; its packages are the deps view
    return undefined;
  }
  internal = internal.slice(0, 18);
  const linked = new Set(m.relations.flatMap((r) => [r.from, r.to]));
  const stores = m.components.filter((c) => STORES.includes(c.type) && (linked.has(c.id) || c.runtime === 'compose' || c.runtime === 'k8s')).slice(0, 10);
  const inside = new Set([...internal, ...stores].map((c) => c.id));
  const externals = m.components.filter((c) => c.type === 'external' && m.relations.some((r) => (r.to === c.id && inside.has(r.from)) || (r.from === c.id && inside.has(r.to)))).slice(0, 8);
  const drawn = new Set([...internal, ...stores, ...externals].map((c) => c.id));
  const sys = shortLabel(`${humanName(m.name.replace(/^@[^/]+\//, ''))} system`);
  const nodes: ArchNode[] = [];
  const entry = internal.filter((c) => c.type === 'gateway').length ? internal.filter((c) => c.type === 'gateway')
    : internal.filter((c) => c.type === 'web').length ? internal.filter((c) => c.type === 'web')
      : internal.filter((c) => c.type === 'service' || c.type === 'function' || c.type === 'cli').slice(0, 3);
  nodes.push({ id: 'users', text: entry.some((c) => c.type === 'cli') && entry.length === 1 ? 'Developers' : 'Users', icon: 'users' });
  const asNode = (c: Component, parent?: string): ArchNode => {
    const icon = componentIcon(c.type, c.tech);
    return {
      id: c.id, text: shortLabel(displayName(c)), ...(icon ? { icon } : { kind: C4_KIND[c.type] ?? 'component' }), ...(parent ? { parent } : {}),
      ...(c.tech && c.tech !== c.name && !icon ? { body: shortLabel(c.deployedTo ? `${c.tech.split(' / ').pop()} · ${c.deployedTo}` : c.tech, 34) } : {}),
      notes: [{ kind: 'info', title: `${c.name} (${c.type})`, body: lines(c.tech && `Technology: ${c.tech}`, c.path !== undefined && `Code: \`${c.path || '.'}\``, c.deployedTo && `Runs on: ${c.deployedTo}`, c.description, cite(c.evidence)) }],
    };
  };
  for (const c of internal) nodes.push(asNode(c, 'system'));
  for (const c of stores) nodes.push(asNode(c, 'system'));
  for (const c of externals) nodes.push(asNode(c));
  // every way in: the web front, the CLI, an MCP server's agents, the API
  const doors = uniq([...entry, ...internal.filter((c) => c.type === 'cli' || /MCP/.test(c.tech ?? ''))]);
  const edges: ArchEdge[] = doors.map((c) => ({ from: 'users', to: c.id, label: c.type === 'cli' ? 'runs' : /MCP/.test(c.tech ?? '') ? 'MCP' : 'HTTPS' }));
  const pairs = new Set<string>();
  for (const r of [...m.relations].sort((a, b) => (a.kind === 'depends' ? 1 : 0) - (b.kind === 'depends' ? 1 : 0))) {
    if (!drawn.has(r.from) || !drawn.has(r.to)) continue;
    const k = [r.from, r.to].sort().join('|');
    if (pairs.has(k)) continue;
    pairs.add(k);
    const gw = m.components.find((c) => c.id === r.from)?.type === 'gateway' && r.kind === 'depends';
    edges.push({ from: r.from, to: r.to, label: edgeLabel(gw ? 'routes' : r.label ?? r.kind), ...(r.confidence < 0.7 ? { stroke: 'dashed' as const } : {}) });
  }
  trimNotes(nodes);
  const sources = uniq([...internal, ...stores, ...externals].flatMap((c) => filesOf(c.evidence)));
  return {
    id: 'context', kind: 'context', title: `${humanName(m.name.replace(/^@[^/]+\//, ''))}: containers`,
    summary: `${internal.length} runtime container(s), ${stores.length} data store(s), ${externals.length} external system(s)`,
    sources, tool: 'create_architecture_spec',
    args: {
      title: shortLabel(`${humanName(m.name.replace(/^@[^/]+\//, ''))} containers`), kicker: 'C4 CONTAINER VIEW',
      containers: [{ id: 'system', text: sys }],
      nodes, edges,
      notes: [{ on: 'page', kind: 'info', title: 'How this was drawn', body: lines(m.description, `Read from ${summarizeSources(sources)}. Dashed links are inferred (a dependency or an environment URL), solid ones are declared.`) }],
    },
  };
}

function summarizeSources(files: string[]): string {
  const shown = files.slice(0, 6).map((f) => `\`${f}\``).join(', ');
  return files.length > 6 ? `${shown} and ${files.length - 6} more` : shown || 'the repository';
}

function trimNotes(nodes: ArchNode[]): void {
  let n = 0;
  for (const x of nodes) {
    if (!x.notes?.length) continue;
    if (n >= MAX_NOTES) delete x.notes;
    else n++;
  }
}

// ═════════════════════════════════════════════ cloud (one page per provider)

const NOUN: Record<string, string> = {
  DynamoDB: 'table', 'Amazon S3': 'bucket', 'Amazon SQS': 'queue', 'Amazon SNS': 'topic', 'Amazon RDS': 'database', Aurora: 'database',
  ElastiCache: 'cache', 'API Gateway': 'API', CloudFront: 'CDN', EventBridge: 'events', Kinesis: 'stream', 'Step Functions': 'workflow',
  'Storage Account': 'storage', 'Cosmos DB': 'database', 'Azure SQL': 'database', 'Service Bus': 'bus', 'Key Vault': 'vault', 'Cloud Storage': 'bucket',
  'Pub/Sub': 'topic', 'Cloud SQL': 'database', BigQuery: 'dataset', 'Secrets Manager': 'secret', Cognito: 'user pool', 'Load Balancer': 'load balancer',
};
const GENERIC = /^(this|main|default|primary|application|lambda|bucket|table|queue|topic|function|fn|db|database|cache|example|resource|my\w*)$/i;

function resourceLabel(r: CloudResource): string {
  if (r.container) return shortLabel(r.container === 'region' ? r.service : r.service);
  const name = r.name.replace(/^(?:ServerlessImplicitApi|Implicit API)$/, '');
  if (!name || GENERIC.test(name)) return r.service;
  let label = humanName(name.replace(/(Function|Fn|Lambda|Bucket|Table|Queue|Topic)$/i, (x) => ` ${x}`)).replace(/\b(api|ui|cdn|sql|http|db)\b/gi, (w) => w.toUpperCase());
  const noun = NOUN[r.service];
  if (noun && !new RegExp(`\\b${noun.split(' ')[0]}\\b`, 'i').test(label) && !/(bucket|table|queue|topic|api|db|database|cache|stream|bus|vault|dataset|secret|pool|cdn)$/i.test(label)) label = `${label} ${noun}`;
  return shortLabel(label);
}

const ENTRY_SERVICES = /CloudFront|API Gateway|Load Balancer|Front Door|Application Gateway|API Management|Static Web Apps|Cloud Load Balancing|AWS Amplify|AppSync|Route 53/;

function cloud(m: RepoModel, provider: CloudProvider): RepoDiagram | undefined {
  const all = m.cloud.resources.filter((r) => r.provider === provider);
  let tiles = all.filter((r) => !r.container);
  if (!tiles.length) return undefined;
  const tierOf = (r: CloudResource): number => { const s = r.service; return /CloudFront|Route 53|WAF|Front Door|CDN/.test(s) ? 0 : /API|Gateway|Load Balanc|APIM|AppSync/.test(s) ? 1 : /Lambda|ECS|EKS|EC2|Functions|App Service|Container Apps|Cloud Run|GKE|Compute|App Runner|Batch|AKS|Virtual Machine/.test(s) ? 2 : /SQS|SNS|EventBridge|Kinesis|MSK|Service Bus|Event|Pub\/Sub|Tasks|Step Functions|Logic/.test(s) ? 3 : 4; };
  void TIER_ORDER;
  tiles = [...tiles].sort((a, b) => tierOf(a) - tierOf(b));
  const omitted = tiles.length > 45 ? tiles.slice(45) : [];
  tiles = tiles.slice(0, 45);
  const tileIds = new Set(tiles.map((t) => t.id));
  // frames that hold something drawn (directly or through a nested frame)
  const frames = all.filter((r) => r.container);
  const used = new Set<string>();
  const mark = (id: string | undefined): void => { for (let at = id; at && !used.has(at); at = frames.find((f) => f.id === at)?.parent) used.add(at); };
  for (const t of tiles) mark(t.parent);
  const containers: ArchContainer[] = frames.filter((f) => used.has(f.id)).map((f) => ({ id: f.id, text: resourceLabel(f), ...(f.parent && used.has(f.parent) ? { parent: f.parent } : {}) }));
  // a VPC/VNet holding a single subnet frame and nothing else: one frame says both, one nesting level less
  for (const v of [...containers]) {
    const kids = containers.filter((c) => c.parent === v.id);
    if (kids.length !== 1 || tiles.some((t) => t.parent === v.id)) continue;
    kids[0].text = shortLabel(`${v.text} · ${kids[0].text}`);
    kids[0].parent = v.parent;
    if (!kids[0].parent) delete kids[0].parent;
    containers.splice(containers.indexOf(v), 1);
  }
  const containerIds = new Set(containers.map((c) => c.id));
  const nodes: ArchNode[] = [];
  const entries = tiles.filter((t) => ENTRY_SERVICES.test(t.service));
  const hasInbound = new Set(m.cloud.links.map((l) => l.to));
  const front = entries.filter((t) => !hasInbound.has(t.id) || /CloudFront|Front Door|Route 53/.test(t.service));
  if (front.length) nodes.push({ id: 'users', text: 'Users', icon: 'users' });
  let noted = 0;
  for (const t of tiles) {
    const props = Object.entries(t.props ?? {}).filter(([k]) => !['name', 'merged', 'location', 'region'].includes(k)).map(([k, v]) => `${k}: ${v}`).slice(0, 4).join(' · ');
    nodes.push({
      id: t.id, text: resourceLabel(t), ...(t.icon ? { icon: t.icon } : {}), ...(t.parent && containerIds.has(t.parent) ? { parent: t.parent } : {}),
      ...(noted++ < MAX_NOTES ? { notes: [{ kind: 'info', title: `${t.service}: ${t.name}`, body: lines(`\`${t.type}\` (${t.source})`, props, cite(t.evidence)) }] } : {}),
    });
  }
  const edges: ArchEdge[] = front.map((t) => ({ from: 'users', to: t.id, label: /Route 53/.test(t.service) ? 'DNS' : 'HTTPS' }));
  for (const l of m.cloud.links) if (tileIds.has(l.from) && tileIds.has(l.to)) edges.push({ from: l.from, to: l.to, label: edgeLabel(l.label), ...(l.confidence < 0.8 ? { stroke: 'dashed' as const } : {}) });
  const name = provider === 'aws' ? 'AWS' : provider === 'azure' ? 'Azure' : 'Google Cloud';
  const region = frames.find((f) => f.container === 'region');
  const sources = uniq(all.flatMap((r) => filesOf(r.evidence)));
  const iac = uniq(all.map((r) => r.source));
  const pageNotes: PageNote[] = [{ on: 'page', kind: 'info', title: 'Read from infrastructure as code', body: lines(`${tiles.length} resource(s) from ${iac.join(', ')}: ${summarizeSources(sources)}.`, 'IAM, policies, rules and versions are left out; wiring resources (event source mappings, integrations, subscriptions) are drawn as the connector they create. Dashed connectors come from wiring.', omitted.length ? `Not drawn (page limit): ${omitted.map((o) => o.name).slice(0, 12).join(', ')}${omitted.length > 12 ? ' …' : ''}.` : undefined) }];
  return {
    id: `cloud-${provider}`, kind: 'cloud', title: `${name} architecture${region ? ` (${region.name})` : ''}`,
    summary: `${tiles.length} ${name} resource(s), ${containers.length} frame(s), ${edges.length} connector(s) from ${iac.join(', ')}`,
    sources, tool: 'create_architecture_spec',
    args: { title: `${shortLabel(humanName(m.name.replace(/^@[^/]+\//, '')), 30)} on ${name}`, kicker: `${name.toUpperCase()} ARCHITECTURE`, containers, nodes, edges, notes: pageNotes },
  };
}

// ═════════════════════════════════════════════ docker compose

function docker(m: RepoModel): RepoDiagram | undefined {
  const svcs = m.compose.services;
  if (!svcs.length) return undefined;
  const comp = new Map(m.components.map((c) => [c.id, c]));
  const nets = uniq(svcs.flatMap((s) => s.networks));
  const oneNet = svcs.every((s) => s.networks.length <= 1) && nets.length > 1;
  const containers: ArchContainer[] = oneNet
    ? [{ id: 'compose', text: 'Compose project' }, ...nets.map((n) => ({ id: `net-${n}`, text: `${n} network`, parent: 'compose' }))]
    : [{ id: 'compose', text: nets.length === 1 ? `Compose · ${nets[0]} network` : 'Compose project' }];
  const nodes: ArchNode[] = [];
  const edges: ArchEdge[] = [];
  const published = svcs.filter((s) => s.ports.length);
  if (published.length) nodes.push({ id: 'host', text: 'Host / browser', icon: 'users' });
  for (const s of svcs) {
    const c = comp.get(s.id);
    const icon = componentIcon(c?.type ?? 'service', c?.tech ?? s.image ?? '') ?? 'docker';
    nodes.push({
      id: s.id, text: shortLabel(c ? displayName(c) : s.name), icon,
      parent: oneNet && s.networks[0] ? `net-${s.networks[0]}` : 'compose',
      notes: [{ kind: 'info', title: s.name, body: lines(s.image ? `Image: \`${s.image}\`` : s.build ? `Built from \`${s.build}\`` : undefined, s.ports.length && `Ports: ${s.ports.join(', ')}`, s.volumes.length && `Volumes: ${s.volumes.join(', ')}`, s.env.length && `Env: ${s.env.slice(0, 8).join(', ')}${s.env.length > 8 ? ' …' : ''}`, cite(s.evidence)) }],
    });
    for (const p of s.ports.slice(0, 1)) edges.push({ from: 'host', to: s.id, label: edgeLabel(`:${p.split(':')[0].replace(/^.*?(\d+)$/, '$1')}`) });
  }
  const named = new Set(m.compose.volumes);
  const vols = uniq(svcs.flatMap((s) => s.volumes.filter((v) => named.has(v))));
  for (const v of vols) nodes.push({ id: `vol-${v}`.replace(/[^A-Za-z0-9_.:-]/g, '_'), text: shortLabel(`${v} volume`), icon: 'storage', parent: 'compose' });
  for (const s of svcs) for (const v of s.volumes.filter((x) => named.has(x))) edges.push({ from: s.id, to: `vol-${v}`.replace(/[^A-Za-z0-9_.:-]/g, '_'), label: 'mounts', stroke: 'dotted' });
  const ids = new Set(svcs.map((s) => s.id));
  const pairs = new Set<string>();
  for (const r of [...m.relations].sort((a, b) => (a.kind === 'depends' ? 1 : 0) - (b.kind === 'depends' ? 1 : 0))) {
    if (!ids.has(r.from) || !ids.has(r.to)) continue;
    const k = `${r.from}>${r.to}`;
    if (pairs.has(k)) continue;
    pairs.add(k);
    const viaGateway = comp.get(r.from)?.type === 'gateway' && r.kind === 'depends';
    edges.push({ from: r.from, to: r.to, label: edgeLabel(viaGateway ? 'routes' : r.label), ...(r.kind === 'depends' && !viaGateway ? { stroke: 'dashed' as const } : {}) });
  }
  trimNotes(nodes);
  return {
    id: 'docker', kind: 'docker', title: 'Docker Compose services',
    summary: `${svcs.length} service(s), ${vols.length} volume(s), ${nets.length} network(s)`,
    sources: m.compose.files, tool: 'create_architecture_spec',
    args: { title: 'Docker Compose services', kicker: 'CONTAINERS', containers, nodes, edges, notes: [{ on: 'page', kind: 'info', title: 'Compose files', body: lines(`Read from ${summarizeSources(m.compose.files)}.`, 'Solid connectors: an environment URL names the target. Dashed: depends_on only.') }] },
  };
}

// ═════════════════════════════════════════════ kubernetes

const K8S_ICON: Record<string, string> = {
  Deployment: 'kubernetes', StatefulSet: 'database', DaemonSet: 'kubernetes', Job: 'cron', CronJob: 'cron', Rollout: 'kubernetes',
  Service: 'network', Ingress: 'network', Gateway: 'network', HTTPRoute: 'network', ConfigMap: 'lucide:layers', Secret: 'key', PersistentVolumeClaim: 'storage', HorizontalPodAutoscaler: 'lucide:cpu',
};

function k8s(m: RepoModel): RepoDiagram | undefined {
  let res = m.k8s.resources.filter((r) => K8S_ICON[r.kind]);
  if (!res.some((r) => ['Deployment', 'StatefulSet', 'DaemonSet', 'Job', 'CronJob', 'Rollout'].includes(r.kind))) return undefined;
  if (res.length > 30) res = res.filter((r) => !['ConfigMap', 'Secret'].includes(r.kind));
  res = res.slice(0, 40);
  const ids = new Set(res.map((r) => r.id));
  const nss = uniq(res.map((r) => r.namespace));
  const containers: ArchContainer[] = [{ id: 'cluster', text: 'Kubernetes cluster' }, ...nss.map((n) => ({ id: `ns-${n}`, text: `namespace ${n}`, parent: 'cluster' }))];
  const nodes: ArchNode[] = [];
  const edges: ArchEdge[] = [];
  const entries = res.filter((r) => r.kind === 'Ingress' || r.kind === 'Gateway' || (r.kind === 'Service' && /LoadBalancer|NodePort/.test(r.detail ?? '')));
  if (entries.length) nodes.push({ id: 'users', text: 'Users', icon: 'users' });
  for (const r of res) {
    const imageKindIcon = r.image ? componentIcon('service', r.image) : undefined;
    nodes.push({
      id: r.id, text: shortLabel(`${r.name} ${r.kind === 'PersistentVolumeClaim' ? 'volume' : r.kind === 'HorizontalPodAutoscaler' ? 'autoscaler' : r.kind.toLowerCase()}`),
      icon: r.kind === 'StatefulSet' || r.kind === 'Deployment' ? imageKindIcon ?? K8S_ICON[r.kind] : K8S_ICON[r.kind], parent: `ns-${r.namespace}`,
      notes: [{ kind: 'info', title: `${r.kind} ${r.name}`, body: lines(r.image && `Image: \`${r.image}\``, r.replicas !== undefined && `Replicas: ${r.replicas}`, r.ports?.length && `Ports: ${r.ports.join(', ')}`, r.detail && `${r.kind === 'Ingress' ? 'Hosts' : 'Type'}: ${r.detail}`, cite(r.evidence)) }],
    });
  }
  for (const e of entries) edges.push({ from: 'users', to: e.id, label: 'HTTPS' });
  for (const l of m.k8s.links) if (ids.has(l.from) && ids.has(l.to)) edges.push({ from: l.from, to: l.to, label: edgeLabel(l.label), ...(l.kind === 'uses' || l.kind === 'mounts' ? { stroke: 'dotted' as const } : {}) });
  trimNotes(nodes);
  const sources = uniq(res.flatMap((r) => filesOf(r.evidence)));
  return {
    id: 'k8s', kind: 'k8s', title: 'Kubernetes workloads',
    summary: `${res.length} resource(s) in ${nss.length} namespace(s)`,
    sources, tool: 'create_architecture_spec',
    args: { title: 'Kubernetes workloads', kicker: 'KUBERNETES', containers, nodes, edges, notes: [{ on: 'page', kind: 'info', title: 'Manifests', body: lines(`Read from ${summarizeSources(sources)}.`, 'Service → workload by label selector; Ingress → Service by backend; workload → Service by an env URL; dotted: config and volumes.') }] },
  };
}

// ═════════════════════════════════════════════ CI/CD (Mermaid flowchart)

const mid = (s: string): string => s.replace(/[^A-Za-z0-9_]/g, '_').replace(/^(\d)/, 'n$1');
const mq = (s: string): string => s.replace(/"/g, "'").replace(/[[\](){}<>|]/g, ' ').replace(/\s+/g, ' ').trim();
const noteLine = (id: string, kind: string, text: string): string => `  %% ${kind} ${id}: ${text.replace(/\n/g, '<br>').replace(/%%/g, '%')}`;

function ci(m: RepoModel): RepoDiagram | undefined {
  let pipes = m.ci.pipelines.filter((p) => p.jobs.length);
  if (!pipes.length) return undefined;
  if (pipes.length > 6) pipes = [...pipes].sort((a, b) => Number(b.jobs.some((j) => j.deploys)) - Number(a.jobs.some((j) => j.deploys)) || b.jobs.length - a.jobs.length).slice(0, 6);
  const out = ['flowchart LR'];
  const notes: string[] = [];
  const targets = new Map<string, string>();
  for (const p of pipes) {
    const pid = mid(`wf_${p.id}`);
    out.push(`  subgraph ${pid}["${mq(shortLabel(p.name, 36))}"]`);
    const trig = `${pid}_on`;
    out.push(`    ${trig}(["${mq(shortLabel(p.triggers.map((t) => t.split(' (')[0]).join(', ') || 'manual', 30))}"])`);
    const jobs = p.jobs.slice(0, 10);
    for (const j of jobs) {
      const jid = mid(`${pid}_${j.id}`);
      out.push(`    ${jid}["${mq(shortLabel(humanName(j.name), 32))}"]`);
      notes.push(noteLine(jid, 'info', `${j.steps.length ? `Steps: ${j.steps.join('; ')}` : 'No steps listed'}. ${cite(j.evidence, 1)}`));
    }
    for (const j of jobs) {
      const jid = mid(`${pid}_${j.id}`);
      const needs = j.needs.filter((n) => jobs.some((x) => x.id === n));
      if (!needs.length) out.push(`    ${trig} --> ${jid}`);
      for (const n of needs) out.push(`    ${mid(`${pid}_${n}`)} --> ${jid}`);
    }
    out.push('  end');
    for (const j of jobs) {
      if (!j.deploys) continue;
      const tid = targets.get(j.deploys) ?? mid(`deploy_${j.deploys}`);
      if (!targets.has(j.deploys)) { targets.set(j.deploys, tid); out.push(`  ${tid}[("${mq(shortLabel(j.deploys, 30))}")]`); }
      out.push(`  ${mid(`${pid}_${j.id}`)} -->|deploys| ${tid}`);
    }
    notes.push(noteLine(trig, 'info', `Triggers: ${p.triggers.join('; ') || 'none'}. Evidence: \`${p.file}\``));
  }
  const text = [`---\ntitle: CI/CD pipelines\n---`, ...out, ...notes].join('\n');
  return {
    id: 'ci', kind: 'ci', title: 'CI/CD pipelines',
    summary: `${pipes.length} pipeline(s), ${pipes.reduce((n, p) => n + p.jobs.length, 0)} job(s), deploys to ${[...targets.keys()].join(', ') || 'nothing detected'}`,
    sources: pipes.map((p) => p.file), tool: 'render_diagram', args: { text, title: 'CI/CD pipelines' },
  };
}

// ═════════════════════════════════════════════ ERD

function erd(m: RepoModel): RepoDiagram | undefined {
  const ents = m.data.entities.slice(0, 40);
  if (!ents.length) return undefined;
  const names = new Set(ents.map((e) => e.name));
  const entities = ents.map((e) => ({ name: e.name, attributes: e.attributes.length > 14 ? [...e.attributes.slice(0, 13), `… ${e.attributes.length - 13} more`] : e.attributes }));
  // build_erd reads from → to as one → many ("1-n", "n-m", "1-1"): a model's n-1 is drawn from the referenced side
  const relationships = m.data.relations.filter((r) => names.has(r.from) && names.has(r.to) && r.from !== r.to).map((r) => {
    const flip = r.cardinality === 'n-1';
    return { from: flip ? r.to : r.from, to: flip ? r.from : r.to, cardinality: r.cardinality === 'n-n' ? 'n-m' : flip ? '1-n' : r.cardinality, ...(r.label ? { label: edgeLabel(r.label) } : {}) };
  });
  const sources = uniq(ents.flatMap((e) => filesOf(e.evidence)));
  return {
    id: 'erd', kind: 'erd', title: 'Data model',
    summary: `${ents.length} entit${ents.length === 1 ? 'y' : 'ies'}, ${relationships.length} relationship(s) from ${uniq(ents.map((e) => e.source)).join(', ')}`,
    sources, tool: 'build_erd', args: { title: 'Data model', entities, relationships },
  };
}

// ═════════════════════════════════════════════ request flow (Mermaid flowchart)

const SHAPE: Partial<Record<ComponentType, [string, string]>> = { database: ['[(', ')]'], cache: ['[(', ')]'], search: ['[(', ')]'], queue: ['[/', '/]'], stream: ['[/', '/]'], storage: ['[(', ')]'], external: ['{{', '}}'], user: ['([', '])'] };
const node = (id: string, label: string, type?: ComponentType): string => { const [a, b] = (type && SHAPE[type]) ?? ['[', ']']; return `${id}${a}"${mq(label)}"${b}`; };

function flow(m: RepoModel): RepoDiagram | undefined {
  const comps = new Map(m.components.map((c) => [c.id, c]));
  const byComp = new Map<string, typeof m.routes>();
  for (const r of m.routes) { if (!r.component) continue; const a = byComp.get(r.component) ?? []; a.push(r); byComp.set(r.component, a); }
  if (!byComp.size) return undefined;
  const out = ['flowchart LR'];
  const notes: string[] = [];
  out.push(`  ${node('client', 'Client', 'user')}`);
  const gateways = m.components.filter((c) => c.type === 'gateway');
  const gw = gateways[0];
  if (gw) { out.push(`  ${node(mid(gw.id), shortLabel(displayName(gw)))}`); out.push(`  client -->|HTTPS| ${mid(gw.id)}`); }
  const stores = new Set<string>();
  const services = [...byComp.keys()].sort((a, b) => byComp.get(b)!.length - byComp.get(a)!.length).slice(0, 4);
  for (const cid of services) {
    const c = comps.get(cid)!;
    const sid = mid(cid);
    out.push(`  subgraph ${sid}_s["${mq(shortLabel(displayName(c), 32))}"]`);
    const groups = new Map<string, typeof m.routes>();
    for (const r of byComp.get(cid)!) {
      const seg = r.path.split('/').filter((s) => s && !s.startsWith(':') && !s.startsWith('{') && !/^v\d+$|^api$/.test(s))[0] ?? '/';
      const g = groups.get(seg) ?? []; g.push(r); groups.set(seg, g);
    }
    const top = [...groups].sort((a, b) => b[1].length - a[1].length).slice(0, 7);
    for (const [seg, rs] of top) {
      const gid = mid(`${cid}_${seg}`);
      out.push(`    ${node(gid, seg === '/' ? 'Root endpoints' : shortLabel(`${humanName(seg)} endpoints`))}`);
      notes.push(noteLine(gid, 'info', `${rs.slice(0, 8).map((r) => `${r.method} ${r.path}`).join(', ')}${rs.length > 8 ? ` and ${rs.length - 8} more` : ''}. ${cite(rs.flatMap((r) => r.evidence), 2)}`));
    }
    out.push('  end');
    for (const [seg] of top) out.push(`  ${gw ? mid(gw.id) : 'client'} --> ${mid(`${cid}_${seg}`)}`);
    for (const [seg, rs] of top) {
      for (const t of uniq(rs.flatMap((r) => r.touches ?? []))) {
        const tc = comps.get(t);
        if (!tc) continue;
        if (!stores.has(t)) { stores.add(t); out.push(`  ${node(mid(t), shortLabel(displayName(tc)), tc.type)}`); }
        const rel = m.relations.find((r) => r.from === cid && r.to === t);
        out.push(`  ${mid(`${cid}_${seg}`)} -->${rel?.label ? `|${mq(edgeLabel(rel.label)!)}|` : ''} ${mid(t)}`);
      }
    }
  }
  const total = services.reduce((n, s) => n + byComp.get(s)!.length, 0);
  const text = [`---\ntitle: Request flow\n---`, ...out, ...notes].join('\n');
  return {
    id: 'flow', kind: 'flow', title: 'Request flow',
    summary: `${total} route(s) in ${services.length} service(s), grouped by resource, to the stores their handlers touch`,
    sources: uniq(m.routes.flatMap((r) => filesOf(r.evidence))), tool: 'render_diagram', args: { text, title: 'Request flow' },
  };
}

// ═════════════════════════════════════════════ main request (Mermaid sequence)

function sequence(m: RepoModel): RepoDiagram | undefined {
  const comps = new Map(m.components.map((c) => [c.id, c]));
  const verbs: Partial<Record<ComponentType, [string, string]>> = {
    cache: ['GET cached value', 'hit or miss'], database: ['query / write', 'rows'], search: ['search', 'results'],
    queue: ['publish message', ''], stream: ['publish event', ''], storage: ['put / get object', 'object'], external: ['API call', 'response'],
  };
  const ranked = [...m.routes].filter((r) => r.component && comps.has(r.component))
    .sort((a, b) => (b.touches?.length ?? 0) - (a.touches?.length ?? 0) || Number(b.method === 'POST') - Number(a.method === 'POST'));
  const route = ranked[0];
  const lines_: string[] = ['sequenceDiagram', '  autonumber'];
  let sources: string[] = [];
  let title = 'Main request';
  if (route) {
    const svc = comps.get(route.component!)!;
    const gw = m.components.find((c) => c.type === 'gateway' && m.relations.some((r) => r.from === c.id && r.to === svc.id));
    lines_.push('  actor U as Client');
    if (gw) lines_.push(`  participant G as ${mq(shortLabel(displayName(gw), 28))}`);
    lines_.push(`  participant S as ${mq(shortLabel(displayName(svc), 28))}`);
    const touched = (route.touches ?? []).map((t) => comps.get(t)).filter((c): c is Component => !!c);
    const order: ComponentType[] = ['cache', 'database', 'search', 'storage', 'external', 'queue', 'stream'];
    touched.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
    touched.forEach((c, i) => lines_.push(`  participant T${i} as ${mq(shortLabel(displayName(c), 28))}`));
    const req = `${route.method === 'ANY' ? 'request' : route.method} ${route.path}`.slice(0, 40);
    if (gw) { lines_.push(`  U->>G: ${mq(req)}`); lines_.push(`  G->>S: forward`); } else lines_.push(`  U->>S: ${mq(req)}`);
    lines_.push(`  Note over S: handler ${route.evidence[0] ? evText(route.evidence[0]) : ''}`);
    touched.forEach((c, i) => {
      const [ask, reply] = verbs[c.type] ?? ['call', 'reply'];
      if (c.type === 'queue' || c.type === 'stream') lines_.push(`  S-)T${i}: ${ask}`);
      else { lines_.push(`  S->>T${i}: ${ask}`); if (reply) lines_.push(`  T${i}-->>S: ${reply}`); }
    });
    if (gw) { lines_.push('  S-->>G: response'); lines_.push(`  G-->>U: ${route.method === 'POST' ? '201 Created' : '200 OK'}`); } else lines_.push(`  S-->>U: ${route.method === 'POST' ? '201 Created' : '200 OK'}`);
    sources = uniq([...filesOf(route.evidence), ...filesOf(svc.evidence)]);
    title = shortLabel(`${route.method === 'ANY' ? '' : route.method} ${route.path}`.trim(), 40);
  } else {
    // serverless: follow the cloud links from the entry point
    const res = m.cloud.resources.filter((r) => !r.container);
    const start = res.find((r) => /API Gateway|Load Balancer|Front Door|API Management|Cloud Load Balancing/.test(r.service));
    if (!start) return undefined;
    const chain: CloudResource[] = [start];
    const next = (id: string): CloudResource[] => m.cloud.links.filter((l) => l.from === id).map((l) => res.find((r) => r.id === l.to)).filter((r): r is CloudResource => !!r && !chain.includes(r));
    const hop = next(start.id).find((r) => /Lambda|Functions|ECS|Cloud Run|App Service|Container Apps|EC2|EKS|AKS|GKE/.test(r.service));
    if (!hop) return undefined;
    chain.push(hop);
    const after = next(hop.id).slice(0, 4);
    chain.push(...after);
    lines_.push('  actor U as Client');
    chain.forEach((r, i) => lines_.push(`  participant R${i} as ${mq(resourceLabel(r))}`));
    lines_.push('  U->>R0: HTTPS request', `  R0->>R1: invoke`);
    after.forEach((r, j) => {
      const i = j + 2;
      if (/SQS|SNS|EventBridge|Kinesis|Service Bus|Event|Pub\/Sub/.test(r.service)) lines_.push(`  R1-)R${i}: publish`);
      else { lines_.push(`  R1->>R${i}: ${/Secret|Key Vault/.test(r.service) ? 'read secret' : 'read / write'}`); lines_.push(`  R${i}-->>R1: result`); }
    });
    lines_.push('  R1-->>R0: response', '  R0-->>U: 200 OK');
    sources = uniq(chain.flatMap((r) => filesOf(r.evidence)));
    title = `${resourceLabel(start)} request`;
  }
  return {
    id: 'sequence', kind: 'sequence', title: `Sequence: ${title}`,
    summary: route ? `${route.method} ${route.path} through ${route.touches?.length ?? 0} dependency(ies)` : 'the entry API through its function and the resources it touches',
    sources, tool: 'render_diagram', args: { text: [`---\ntitle: ${mq(`Sequence: ${title}`)}\n---`, ...lines_].join('\n'), title: `Sequence: ${title}` },
  };
}

// ═════════════════════════════════════════════ module dependencies (Mermaid flowchart)

function depsOf(m: RepoModel, level: 'workspace' | 'dir'): RepoDiagram | undefined {
  const nodes = m.modules.nodes.filter((n) => (level === 'workspace' ? n.kind === 'workspace' : n.kind !== 'workspace'));
  const ids = new Set(nodes.map((n) => n.id));
  const all = m.modules.edges.filter((e) => ids.has(e.from) && ids.has(e.to));
  // packages that never import each other make no dependency picture
  if (nodes.length < 2 || !all.length) return undefined;
  // the heaviest links, and only between the biggest modules, so the page stays readable
  const big = new Set(nodes.slice(0, 12).map((n) => n.id));
  const edges = all.filter((e) => big.has(e.from) && big.has(e.to)).slice(0, 20);
  const linked = new Set(edges.flatMap((e) => [e.from, e.to]));
  const shown = nodes.filter((n) => linked.has(n.id) || (nodes.length <= 12 && big.has(n.id)));
  const out = [`flowchart ${shown.length > 10 ? 'TD' : 'LR'}`];
  const notes: string[] = [];
  for (const n of shown) {
    out.push(`  ${node(mid(n.id), shortLabel(n.name, 30))}`);
    notes.push(noteLine(mid(n.id), 'info', `\`${n.path || '.'}\`: ${n.files} source file(s)${n.language ? `, ${n.language}` : ''}`));
  }
  const max = Math.max(1, ...edges.map((e) => e.count));
  for (const e of edges) {
    if (!shown.some((n) => n.id === e.from) || !shown.some((n) => n.id === e.to)) continue;
    out.push(`  ${mid(e.from)} ${e.count >= max / 2 ? '==>' : '-->'}|${e.count} import${e.count === 1 ? '' : 's'}| ${mid(e.to)}`);
  }
  const root = level === 'dir' && nodes[0] ? nodes[0].path.split('/').slice(0, -1).join('/') : '';
  const title = level === 'workspace' ? 'Packages and dependencies' : root ? shortLabel(`Modules of ${root}`, 40) : 'Module dependencies';
  const text = [`---\ntitle: ${title}\n---`, ...out, ...notes].join('\n');
  return {
    id: level === 'workspace' ? 'deps' : (m.modules.nodes.some((n) => n.kind === 'workspace') ? 'deps-modules' : 'deps'), kind: 'deps', title,
    summary: `${shown.length} ${level === 'workspace' ? 'package' : 'module'}(s), ${edges.length} import link(s) (thick: the heaviest)${all.length > edges.length ? `, ${all.length - edges.length} weaker link(s) left out` : ''}`,
    sources: uniq(edges.flatMap((e) => filesOf(e.evidence))).slice(0, 20), tool: 'render_diagram', args: { text, title },
  };
}

// ═════════════════════════════════════════════ the set

export function parseKinds(s: string | undefined): DiagramKind[] {
  if (!s || s === 'all') return [...DIAGRAM_KINDS];
  const out: DiagramKind[] = [];
  for (const k of s.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)) {
    const alias: Record<string, DiagramKind> = { c4: 'context', container: 'context', containers: 'context', aws: 'cloud', azure: 'cloud', gcp: 'cloud', compose: 'docker', kubernetes: 'k8s', cicd: 'ci', pipeline: 'ci', data: 'erd', er: 'erd', flowchart: 'flow', seq: 'sequence', modules: 'deps', imports: 'deps' };
    const kind = (DIAGRAM_KINDS as readonly string[]).includes(k) ? k as DiagramKind : alias[k];
    if (!kind) throw new Error(`unknown diagram kind "${k}" (expected ${DIAGRAM_KINDS.join(', ')} or all)`);
    if (!out.includes(kind)) out.push(kind);
  }
  return out;
}

/** Every diagram the model supports, among `kinds`, in reading order. */
export function repoDiagrams(m: RepoModel, kinds: readonly DiagramKind[] = DIAGRAM_KINDS): RepoDiagram[] {
  const out: RepoDiagram[] = [];
  const want = new Set(kinds);
  const push = (d: RepoDiagram | undefined): void => { if (d) out.push(d); };
  if (want.has('context')) push(context(m));
  if (want.has('cloud')) for (const p of ['aws', 'azure', 'gcp'] as const) push(cloud(m, p));
  if (want.has('docker')) push(docker(m));
  if (want.has('k8s')) push(k8s(m));
  if (want.has('flow')) push(flow(m));
  if (want.has('sequence')) push(sequence(m));
  if (want.has('erd')) push(erd(m));
  if (want.has('ci')) push(ci(m));
  if (want.has('deps')) { push(depsOf(m, 'workspace')); push(depsOf(m, 'dir')); }
  return out;
}

/** A markdown index of the set: what each file shows and what it was read from. */
export function summaryMarkdown(m: RepoModel, ds: RepoDiagram[], files: Record<string, string[]> = {}): string {
  const out: string[] = [`# ${m.name}: architecture diagrams`, ''];
  if (m.description) out.push(`> ${m.description}`, '');
  out.push(`Generated by \`plota analyze\` from ${m.stats.files} file(s). Every node and edge carries evidence (file:line) in \`repo-model.json\`; each diagram's notes cite the files it came from. Edit the \`.diagram.json\` files in Plota, or regenerate.`, '');
  if (m.summary.languages.length) out.push(`**Languages:** ${m.summary.languages.map((l) => `${l.name} (${l.files})`).join(', ')}`, '');
  if (m.summary.frameworks.length) out.push(`**Frameworks and tools:** ${uniq(m.summary.frameworks.map((f) => f.name)).join(', ')}`, '');
  if (m.summary.entryPoints.length) out.push(`**Entry points:** ${m.summary.entryPoints.slice(0, 10).map((e) => `\`${e.name}\``).join(', ')}`, '');
  out.push('| Diagram | Shows | Read from | Files |', '|---|---|---|---|');
  for (const d of ds) out.push(`| ${d.title} | ${d.summary} | ${d.sources.slice(0, 4).map((s) => `\`${s}\``).join(', ')}${d.sources.length > 4 ? ` +${d.sources.length - 4}` : ''} | ${(files[d.id] ?? []).map((f) => `[${f.split('.').slice(1).join('.') || f}](${f})`).join(' · ')} |`);
  const missing = DIAGRAM_KINDS.filter((k) => !ds.some((d) => d.kind === k));
  if (missing.length) out.push('', `Not drawn (nothing found for them): ${missing.map((k) => KIND_LABEL[k]).join(', ')}.`);
  if (m.warnings.length) out.push('', '**Warnings**', '', ...m.warnings.map((w) => `- ${w}`));
  return `${out.join('\n')}\n`;
}
