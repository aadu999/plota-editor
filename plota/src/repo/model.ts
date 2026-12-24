/**
 * The repo model: what a repository is made of, as structured data, with the
 * evidence for every claim.
 *
 * `analyzeRepo` (./analyze.ts) fills it deterministically from the files; a
 * coding agent that has the files open can fill it itself and send it to the
 * MCP `create_repo_diagrams` tool (over HTTP the server has no filesystem).
 * Either way the diagram generators (./generate.ts) read only this.
 *
 * Every node and edge carries `evidence` (file and line) and a `confidence`
 * in 0..1: 1 for what a manifest states outright (a compose service, a
 * Terraform resource), lower for what was inferred (an env var URL naming
 * another service, an import of a client library).
 */

export const REPO_MODEL_SCHEMA = 'plota.repo-model/1';

export interface Evidence {
  /** repository-relative path, forward slashes */
  file: string;
  /** 1-based */
  line?: number;
}

/** What a component is, in C4 container terms. */
export type ComponentType =
  | 'service' | 'web' | 'worker' | 'function' | 'job' | 'gateway' | 'cli' | 'library'
  | 'database' | 'cache' | 'queue' | 'stream' | 'storage' | 'search'
  | 'external' | 'user';

export interface Component {
  id: string;
  name: string;
  type: ComponentType;
  /** the main technology: "Node.js / Express", "PostgreSQL 16", "Django" */
  tech?: string;
  /** directory it lives in, for code components */
  path?: string;
  /** where it was declared */
  runtime?: 'compose' | 'k8s' | 'process' | 'cloud' | 'code';
  /** where it runs, when a deploy file says so: "Cloudflare Pages", "Linux server (systemd)" */
  deployedTo?: string;
  description?: string;
  evidence: Evidence[];
  confidence: number;
}

export type RelationKind =
  | 'calls' | 'reads' | 'writes' | 'publishes' | 'consumes' | 'depends' | 'routes' | 'uses'
  | 'imports' | 'triggers' | 'needs' | 'mounts' | 'invokes';

export interface Relation {
  from: string;
  to: string;
  kind: RelationKind;
  /** short connector label, 14 characters or fewer */
  label?: string;
  evidence: Evidence[];
  confidence: number;
}

export type CloudProvider = 'aws' | 'azure' | 'gcp';
export type IacSource =
  | 'terraform' | 'cloudformation' | 'sam' | 'serverless' | 'cdk' | 'pulumi' | 'bicep' | 'arm';

/** A cloud resource read from infrastructure as code. */
export interface CloudResource {
  id: string;
  provider: CloudProvider;
  /** the type as written: aws_lambda_function, AWS::Lambda::Function, Microsoft.Web/sites */
  type: string;
  /** the logical name in the code */
  name: string;
  /** the product: "AWS Lambda", "Azure Functions" (drives the icon) */
  service: string;
  /** an icon word for create_architecture_spec / the DSL (`aws-lambda`) */
  icon?: string;
  /** a frame rather than a tile: region, VPC, subnet, VNet, resource group, project */
  container?: 'region' | 'vpc' | 'subnet' | 'resource-group' | 'project' | 'cluster';
  /** enclosing container resource id */
  parent?: string;
  source: IacSource;
  /** a few useful properties (runtime, cidr, sku), short values */
  props?: Record<string, string>;
  evidence: Evidence[];
  confidence: number;
}

export interface ComposeService {
  id: string;
  name: string;
  image?: string;
  build?: string;
  ports: string[];
  networks: string[];
  volumes: string[];
  dependsOn: string[];
  /** environment variable names (never values: they can be secrets) */
  env: string[];
  evidence: Evidence[];
}

export interface K8sResource {
  id: string;
  kind: string;
  name: string;
  namespace: string;
  image?: string;
  ports?: string[];
  replicas?: number;
  /** Ingress hosts/paths, Service type */
  detail?: string;
  evidence: Evidence[];
}

export interface CiJob {
  id: string;
  name: string;
  needs: string[];
  stage?: string;
  /** short step summaries: "npm test", "docker build", "deploy: wrangler" */
  steps: string[];
  /** what it deploys to, when a step says so */
  deploys?: string;
  evidence: Evidence[];
}

export interface CiPipeline {
  id: string;
  provider: 'github' | 'gitlab';
  name: string;
  file: string;
  triggers: string[];
  jobs: CiJob[];
}

export interface Entity {
  name: string;
  /** build_erd attribute lines: "PK id: uuid", "FK user_id: int", "email: text" */
  attributes: string[];
  source: 'sql' | 'prisma' | 'typeorm' | 'django' | 'sqlalchemy';
  evidence: Evidence[];
}

export interface EntityRelation {
  from: string;
  to: string;
  /** build_erd cardinality */
  cardinality: '1-1' | '1-n' | 'n-1' | 'n-n';
  label?: string;
  evidence: Evidence[];
}

export interface Route {
  method: string;
  path: string;
  /** the component that serves it */
  component?: string;
  /** stores/queues/APIs the handler's file talks to (component ids) */
  touches?: string[];
  evidence: Evidence[];
}

export interface ModuleNode {
  id: string;
  name: string;
  path: string;
  kind: 'workspace' | 'package' | 'dir';
  language?: string;
  files: number;
  evidence: Evidence[];
}

export interface ModuleEdge {
  from: string;
  to: string;
  /** import statements counted */
  count: number;
  evidence: Evidence[];
}

export interface RepoModel {
  schema: typeof REPO_MODEL_SCHEMA;
  name: string;
  description?: string;
  summary: {
    languages: { name: string; files: number }[];
    frameworks: { name: string; evidence: Evidence[] }[];
    entryPoints: { name: string; kind: string; evidence: Evidence[] }[];
  };
  components: Component[];
  relations: Relation[];
  cloud: { resources: CloudResource[]; links: Relation[] };
  compose: { files: string[]; services: ComposeService[]; networks: string[]; volumes: string[] };
  k8s: { resources: K8sResource[]; links: Relation[] };
  ci: { pipelines: CiPipeline[] };
  data: { entities: Entity[]; relations: EntityRelation[] };
  routes: Route[];
  modules: { nodes: ModuleNode[]; edges: ModuleEdge[] };
  stats: { files: number; bytes: number; skipped: number };
  warnings: string[];
}

export function emptyModel(name: string): RepoModel {
  return {
    schema: REPO_MODEL_SCHEMA,
    name,
    summary: { languages: [], frameworks: [], entryPoints: [] },
    components: [],
    relations: [],
    cloud: { resources: [], links: [] },
    compose: { files: [], services: [], networks: [], volumes: [] },
    k8s: { resources: [], links: [] },
    ci: { pipelines: [] },
    data: { entities: [], relations: [] },
    routes: [],
    modules: { nodes: [], edges: [] },
    stats: { files: 0, bytes: 0, skipped: 0 },
    warnings: [],
  };
}

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? v as T[] : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

/**
 * A model as an agent may send it: partial, sections missing, evidence as
 * "file:line" strings. Filled out to a full `RepoModel`; never throws.
 */
export function normalizeModel(raw: unknown): RepoModel {
  // `plota analyze --json` prints {model, diagrams}: take the model out of it
  const outer = obj(raw);
  const r = outer.model && typeof outer.model === 'object' && !outer.components && !outer.cloud ? obj(outer.model) : outer;
  const m = emptyModel(typeof r.name === 'string' && r.name ? r.name : 'Repository');
  if (typeof r.description === 'string') m.description = r.description;
  const ev = (v: unknown): Evidence[] => arr<unknown>(v).map((e) => {
    if (typeof e === 'string') {
      const x = /^(.*?)(?::(\d+))?$/.exec(e)!;
      return x[2] ? { file: x[1], line: Number(x[2]) } : { file: x[1] };
    }
    const o = obj(e);
    return typeof o.file === 'string' ? { file: o.file, ...(typeof o.line === 'number' ? { line: o.line } : {}) } : null;
  }).filter((e): e is Evidence => !!e);
  const withEv = <T>(list: unknown, fill: (o: Record<string, unknown>) => T | null): T[] =>
    arr<unknown>(list).map((x) => fill(obj(x))).filter((x): x is T => x !== null);
  const conf = (v: unknown, d: number): number => (typeof v === 'number' && v >= 0 && v <= 1 ? v : d);
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const strs = (v: unknown): string[] => arr<unknown>(v).map(String);

  const summary = obj(r.summary);
  m.summary.languages = withEv(summary.languages, (o) => (str(o.name) ? { name: str(o.name)!, files: Number(o.files) || 0 } : null));
  m.summary.frameworks = arr<unknown>(summary.frameworks).map((f) => (typeof f === 'string' ? { name: f, evidence: [] } : { name: String(obj(f).name ?? ''), evidence: ev(obj(f).evidence) })).filter((f) => f.name);
  m.summary.entryPoints = withEv(summary.entryPoints, (o) => (str(o.name) ? { name: str(o.name)!, kind: str(o.kind) ?? 'entry', evidence: ev(o.evidence) } : null));

  m.components = withEv(r.components, (o) => {
    const id = str(o.id) ?? str(o.name);
    if (!id) return null;
    return {
      id, name: str(o.name) ?? id, type: (str(o.type) ?? 'service') as ComponentType,
      ...(str(o.tech) ? { tech: str(o.tech) } : {}), ...(str(o.path) ? { path: str(o.path) } : {}),
      ...(str(o.runtime) ? { runtime: str(o.runtime) as Component['runtime'] } : {}),
      ...(str(o.description) ? { description: str(o.description) } : {}),
      ...(str(o.deployedTo) ? { deployedTo: str(o.deployedTo) } : {}),
      evidence: ev(o.evidence), confidence: conf(o.confidence, 0.8),
    };
  });
  const rel = (o: Record<string, unknown>): Relation | null => (str(o.from) && str(o.to)
    ? { from: str(o.from)!, to: str(o.to)!, kind: (str(o.kind) ?? 'uses') as RelationKind, ...(str(o.label) ? { label: str(o.label) } : {}), evidence: ev(o.evidence), confidence: conf(o.confidence, 0.8) }
    : null);
  m.relations = withEv(r.relations, rel);

  const cloud = obj(r.cloud);
  m.cloud.resources = withEv(cloud.resources, (o) => {
    const id = str(o.id) ?? str(o.name);
    const provider = str(o.provider)?.toLowerCase();
    if (!id || (provider !== 'aws' && provider !== 'azure' && provider !== 'gcp')) return null;
    const props = obj(o.props);
    return {
      id, provider, type: str(o.type) ?? '', name: str(o.name) ?? id, service: str(o.service) ?? str(o.type) ?? id,
      ...(str(o.icon) ? { icon: str(o.icon) } : {}),
      ...(str(o.container) ? { container: str(o.container) as CloudResource['container'] } : {}),
      ...(str(o.parent) ? { parent: str(o.parent) } : {}),
      source: (str(o.source) ?? 'terraform') as IacSource,
      ...(Object.keys(props).length ? { props: Object.fromEntries(Object.entries(props).map(([k, v]) => [k, String(v)])) } : {}),
      evidence: ev(o.evidence), confidence: conf(o.confidence, 0.9),
    };
  });
  m.cloud.links = withEv(cloud.links, rel);

  const compose = obj(r.compose);
  m.compose.files = strs(compose.files);
  m.compose.networks = strs(compose.networks);
  m.compose.volumes = strs(compose.volumes);
  m.compose.services = withEv(compose.services, (o) => {
    const name = str(o.name) ?? str(o.id);
    if (!name) return null;
    return {
      id: str(o.id) ?? name, name, ...(str(o.image) ? { image: str(o.image) } : {}), ...(str(o.build) ? { build: str(o.build) } : {}),
      ports: strs(o.ports), networks: strs(o.networks), volumes: strs(o.volumes), dependsOn: strs(o.dependsOn), env: strs(o.env),
      evidence: ev(o.evidence),
    };
  });

  const k8s = obj(r.k8s);
  m.k8s.resources = withEv(k8s.resources, (o) => {
    const name = str(o.name);
    const kind = str(o.kind);
    if (!name || !kind) return null;
    return {
      id: str(o.id) ?? `${kind}_${name}`, kind, name, namespace: str(o.namespace) ?? 'default',
      ...(str(o.image) ? { image: str(o.image) } : {}), ...(Array.isArray(o.ports) ? { ports: strs(o.ports) } : {}),
      ...(typeof o.replicas === 'number' ? { replicas: o.replicas } : {}), ...(str(o.detail) ? { detail: str(o.detail) } : {}),
      evidence: ev(o.evidence),
    };
  });
  m.k8s.links = withEv(k8s.links, rel);

  m.ci.pipelines = withEv(obj(r.ci).pipelines, (o) => {
    const name = str(o.name) ?? str(o.file);
    if (!name) return null;
    return {
      id: str(o.id) ?? name, provider: str(o.provider) === 'gitlab' ? 'gitlab' : 'github', name, file: str(o.file) ?? '',
      triggers: strs(o.triggers),
      jobs: withEv(o.jobs, (j) => {
        const jid = str(j.id) ?? str(j.name);
        if (!jid) return null;
        return {
          id: jid, name: str(j.name) ?? jid, needs: strs(j.needs), ...(str(j.stage) ? { stage: str(j.stage) } : {}),
          steps: strs(j.steps), ...(str(j.deploys) ? { deploys: str(j.deploys) } : {}), evidence: ev(j.evidence),
        };
      }),
    };
  });

  const data = obj(r.data);
  m.data.entities = withEv(data.entities, (o) => (str(o.name)
    ? { name: str(o.name)!, attributes: strs(o.attributes), source: (str(o.source) ?? 'sql') as Entity['source'], evidence: ev(o.evidence) }
    : null));
  m.data.relations = withEv(data.relations, (o) => (str(o.from) && str(o.to)
    ? { from: str(o.from)!, to: str(o.to)!, cardinality: (['1-1', '1-n', 'n-1', 'n-n'].includes(String(o.cardinality)) ? o.cardinality : 'n-1') as EntityRelation['cardinality'], ...(str(o.label) ? { label: str(o.label) } : {}), evidence: ev(o.evidence) }
    : null));

  m.routes = withEv(r.routes, (o) => (str(o.path)
    ? { method: (str(o.method) ?? 'GET').toUpperCase(), path: str(o.path)!, ...(str(o.component) ? { component: str(o.component) } : {}), ...(Array.isArray(o.touches) ? { touches: strs(o.touches) } : {}), evidence: ev(o.evidence) }
    : null));

  const modules = obj(r.modules);
  m.modules.nodes = withEv(modules.nodes, (o) => {
    const id = str(o.id) ?? str(o.path) ?? str(o.name);
    if (!id) return null;
    return { id, name: str(o.name) ?? id, path: str(o.path) ?? id, kind: (str(o.kind) ?? 'dir') as ModuleNode['kind'], ...(str(o.language) ? { language: str(o.language) } : {}), files: Number(o.files) || 0, evidence: ev(o.evidence) };
  });
  m.modules.edges = withEv(modules.edges, (o) => (str(o.from) && str(o.to) ? { from: str(o.from)!, to: str(o.to)!, count: Number(o.count) || 1, evidence: ev(o.evidence) } : null));
  m.warnings = strs(r.warnings);
  const stats = obj(r.stats);
  m.stats = { files: Number(stats.files) || 0, bytes: Number(stats.bytes) || 0, skipped: Number(stats.skipped) || 0 };
  return m;
}

/** "file:line" for notes. */
export const evText = (e: Evidence): string => (e.line ? `${e.file}:${e.line}` : e.file);
