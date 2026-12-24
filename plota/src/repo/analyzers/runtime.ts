/**
 * Docker Compose and Kubernetes manifests → runtime services, ports,
 * networks, volumes, ingress, and the links between them.
 *
 * Links come from what the manifests state (depends_on, a Service's
 * selector, an Ingress backend) and, at lower confidence, from what they
 * imply: an environment value such as `postgres://db:5432/app` or
 * `http://orders:8080` names another service by host.
 */
import { isMap, parseYaml, parseYamlAll } from '../../ai/miniYaml.ts';
import type { YamlValue } from '../../ai/miniYaml.ts';
import type { RepoFiles } from '../files.ts';
import { baseOf, extOf, lineAt, lineOf } from '../files.ts';
import type { ComponentType, ComposeService, K8sResource, Relation, RepoModel } from '../model.ts';

const COMPOSE_NAME = /^(docker-)?compose(\.[\w-]+)?\.ya?ml$/;

/** What a container image is: type and technology. */
export function imageKind(image: string): { type: ComponentType; tech: string } | undefined {
  const name = image.toLowerCase().split('/').pop()?.split(/[:@]/)[0] ?? '';
  const table: [RegExp, ComponentType, string][] = [
    [/postgres|postgis|pgvector|timescale/, 'database', 'PostgreSQL'],
    [/mysql|mariadb|percona/, 'database', 'MySQL'],
    [/mongo/, 'database', 'MongoDB'],
    [/mssql|sqlserver/, 'database', 'SQL Server'],
    [/cockroach/, 'database', 'CockroachDB'],
    [/cassandra|scylla/, 'database', 'Cassandra'],
    [/clickhouse/, 'database', 'ClickHouse'],
    [/redis|valkey|keydb|dragonfly/, 'cache', 'Redis'],
    [/memcached/, 'cache', 'Memcached'],
    [/kafka|redpanda/, 'stream', 'Kafka'],
    [/rabbitmq/, 'queue', 'RabbitMQ'],
    [/nats/, 'queue', 'NATS'],
    [/localstack/, 'external', 'LocalStack'],
    [/elasticsearch|opensearch|meilisearch|typesense|solr/, 'search', 'Search'],
    [/minio|azurite|fake-gcs/, 'storage', 'Object storage'],
    [/nginx|traefik|caddy|haproxy|envoy|kong/, 'gateway', 'Reverse proxy'],
    [/keycloak|authelia|zitadel/, 'service', 'Identity provider'],
    [/grafana/, 'service', 'Grafana'],
    [/prometheus/, 'service', 'Prometheus'],
    [/jaeger|otel|zipkin|tempo|loki/, 'service', 'Observability'],
    [/mailhog|mailpit|smtp/, 'external', 'Mail'],
  ];
  for (const [re, type, tech] of table) if (re.test(name)) return { type, tech };
  return undefined;
}

/** A service-ish name: worker, web, gateway, or plain service. */
export function nameKind(name: string): ComponentType {
  const n = name.toLowerCase();
  if (/worker|consumer|processor|scheduler|cron|queue-?runner|celery|sidekiq|beat/.test(n)) return /cron|scheduler|beat/.test(n) ? 'job' : 'worker';
  if (/^(web|frontend|front|ui|client|app-web|spa|site|dashboard|admin)$|frontend|-ui$|-web$/.test(n)) return 'web';
  if (/gateway|proxy|ingress|edge|lb$/.test(n)) return 'gateway';
  return 'service';
}

/** Hosts named in an env value: `postgres://u:p@db:5432/x`, `http://orders:8080`, `redis:6379`. */
export function hostsIn(value: string): string[] {
  const out: string[] = [];
  for (const m of value.matchAll(/[a-z][a-z0-9+.-]*:\/\/(?:[^@/\s]*@)?([A-Za-z0-9_.-]+)(?::\d+)?/gi)) out.push(m[1].toLowerCase());
  const bare = /^([A-Za-z0-9_-]+):\d{2,5}$/.exec(value.trim());
  if (bare) out.push(bare[1].toLowerCase());
  return out;
}

const PROTOCOL_LABEL: [RegExp, string][] = [
  [/^postgres|^postgresql|^mysql|^mariadb|^sqlserver|^jdbc/i, 'SQL'], [/^redis|^rediss/i, 'cache'], [/^mongodb/i, 'queries'],
  [/^amqps?/i, 'AMQP'], [/^kafka/i, 'events'], [/^nats/i, 'messages'], [/^https?/i, 'HTTP'], [/^grpc/i, 'gRPC'],
];
export const protocolLabel = (value: string, targetType?: ComponentType): string => {
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(value)?.[1] ?? '';
  for (const [re, l] of PROTOCOL_LABEL) if (re.test(scheme)) return l;
  return targetType === 'database' ? 'SQL' : targetType === 'cache' ? 'cache' : targetType === 'queue' || targetType === 'stream' ? 'publish' : 'calls';
};

const strList = (v: YamlValue | undefined): string[] => (Array.isArray(v) ? v.map((x) => (isMap(x) ? String(x.target ?? x.published ?? JSON.stringify(x)) : String(x))) : v && typeof v === 'object' && isMap(v) ? Object.keys(v) : []);

export function analyzeCompose(files: RepoFiles, model: RepoModel): void {
  const composeFiles = files.paths.filter((p) => COMPOSE_NAME.test(baseOf(p)));
  for (const p of composeFiles) {
    const text = files.read(p) ?? '';
    let doc: YamlValue;
    try { doc = parseYaml(text); } catch { model.warnings.push(`${p}: not readable YAML`); continue; }
    if (!isMap(doc) || !isMap(doc.services)) continue;
    model.compose.files.push(p);
    for (const n of strList(doc.networks)) if (!model.compose.networks.includes(n)) model.compose.networks.push(n);
    for (const v of strList(doc.volumes)) if (!model.compose.volumes.includes(v)) model.compose.volumes.push(v);
    const names = Object.keys(doc.services);
    for (const name of names) {
      const s = doc.services[name];
      if (!isMap(s)) continue;
      if (model.compose.services.some((x) => x.name === name)) continue;
      const envNames: string[] = [];
      const envValues: { key: string; value: string }[] = [];
      if (isMap(s.environment)) for (const [k, v] of Object.entries(s.environment)) { envNames.push(k); envValues.push({ key: k, value: String(v ?? '') }); }
      else if (Array.isArray(s.environment)) for (const e of s.environment) { const [k, ...rest] = String(e).split('='); envNames.push(k); envValues.push({ key: k, value: rest.join('=') }); }
      const svc: ComposeService = {
        id: `svc-${name}`,
        name,
        ...(typeof s.image === 'string' ? { image: s.image } : {}),
        ...(typeof s.build === 'string' ? { build: s.build } : isMap(s.build) && typeof s.build.context === 'string' ? { build: s.build.context } : {}),
        ports: strList(s.ports),
        networks: strList(s.networks),
        volumes: strList(s.volumes).map((v) => v.split(':')[0]),
        dependsOn: strList(s.depends_on),
        env: envNames,
        evidence: [{ file: p, line: lineOf(text, new RegExp(`^\\s{2}${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:`, 'm')) }],
      };
      model.compose.services.push(svc);
      const kind = svc.image ? imageKind(svc.image) : undefined;
      model.components.push({
        id: svc.id, name, type: kind?.type ?? nameKind(name),
        tech: kind?.tech ?? (svc.build ? 'built from source' : svc.image?.split(':')[0]),
        runtime: 'compose', ...(svc.build ? { path: svc.build.replace(/^\.\/?/, '') || '.' } : {}),
        evidence: svc.evidence, confidence: 1,
      });
      for (const d of svc.dependsOn) {
        if (!names.includes(d)) continue;
        model.relations.push({ from: svc.id, to: `svc-${d}`, kind: 'depends', label: 'depends on', evidence: svc.evidence, confidence: 0.9 });
      }
      for (const { key, value } of envValues) {
        for (const host of hostsIn(value)) {
          if (!names.includes(host) || host === name) continue;
          const tk = isMap(doc.services[host]) && typeof (doc.services[host] as Record<string, YamlValue>).image === 'string' ? imageKind((doc.services[host] as Record<string, YamlValue>).image as string) : undefined;
          model.relations.push({ from: svc.id, to: `svc-${host}`, kind: tk?.type === 'database' ? 'reads' : tk?.type === 'queue' || tk?.type === 'stream' ? 'publishes' : 'calls', label: protocolLabel(value, tk?.type), evidence: [{ file: p, line: lineOf(text, key) }], confidence: 0.8 });
        }
      }
    }
  }
}

// ═════════════════════════════════════════════ Kubernetes

const K8S_WORKLOADS = new Set(['Deployment', 'StatefulSet', 'DaemonSet', 'Job', 'CronJob', 'Pod', 'ReplicaSet', 'Rollout']);

function flatten(v: YamlValue | undefined): Record<string, string> {
  if (!v || typeof v !== 'object' || !isMap(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) if (typeof val === 'string' || typeof val === 'number') out[k] = String(val);
  return out;
}

function podSpec(spec: Record<string, YamlValue>): Record<string, YamlValue> {
  if (isMap(spec.jobTemplate) && isMap(spec.jobTemplate.spec)) return podSpec(spec.jobTemplate.spec);
  return isMap(spec.template) && isMap(spec.template.spec) ? spec.template.spec : spec;
}

export function analyzeK8s(files: RepoFiles, model: RepoModel): void {
  interface Item { res: K8sResource; selector: Record<string, string>; labels: Record<string, string>; backends: string[]; env: { key: string; value: string }[]; configRefs: string[] }
  const items: Item[] = [];
  for (const p of files.paths) {
    if (!['yaml', 'yml'].includes(extOf(p)) || COMPOSE_NAME.test(baseOf(p)) || p.includes('.github/')) continue;
    const raw = files.read(p) ?? '';
    if (!/^\s*apiVersion\s*:/m.test(raw) || !/^\s*kind\s*:/m.test(raw)) continue;
    // Helm templates: drop template-only lines so the rest still reads
    const text = raw.replace(/^\s*\{\{[^\n]*\}\}\s*$/gm, '').replace(/\{\{[^}]*\}\}/g, 'tpl');
    let docs: YamlValue[];
    try { docs = parseYamlAll(text); } catch { continue; }
    let from = 0;
    for (const d of docs) {
      if (!isMap(d) || typeof d.kind !== 'string' || !isMap(d.metadata) || typeof d.metadata.name !== 'string') continue;
      const kind = d.kind;
      const name = d.metadata.name;
      const at = text.indexOf(`kind: ${kind}`, from);
      const line = at >= 0 ? lineAt(text, at) : undefined;
      if (at >= 0) from = at + 1;
      const ns = typeof d.metadata.namespace === 'string' ? d.metadata.namespace : 'default';
      const spec = isMap(d.spec) ? d.spec : {};
      const pod = podSpec(spec);
      const containers = Array.isArray(pod.containers) ? pod.containers.filter(isMap) : [];
      const image = containers.map((c) => (typeof c.image === 'string' ? c.image : '')).find(Boolean);
      const ports: string[] = [];
      for (const c of containers) for (const pt of Array.isArray(c.ports) ? c.ports : []) if (isMap(pt) && pt.containerPort !== undefined) ports.push(String(pt.containerPort));
      if (kind === 'Service' && Array.isArray(spec.ports)) for (const pt of spec.ports) if (isMap(pt)) ports.push(`${pt.port ?? ''}${pt.targetPort ? `→${pt.targetPort}` : ''}`);
      const env: { key: string; value: string }[] = [];
      const configRefs: string[] = [];
      for (const c of containers) {
        for (const e of Array.isArray(c.env) ? c.env : []) {
          if (!isMap(e)) continue;
          if (e.value !== undefined) env.push({ key: String(e.name), value: String(e.value) });
          const vf = isMap(e.valueFrom) ? e.valueFrom : {};
          for (const k of ['secretKeyRef', 'configMapKeyRef']) if (isMap(vf[k]) && typeof (vf[k] as Record<string, YamlValue>).name === 'string') configRefs.push(String((vf[k] as Record<string, YamlValue>).name));
        }
        for (const e of Array.isArray(c.envFrom) ? c.envFrom : []) {
          if (!isMap(e)) continue;
          for (const k of ['secretRef', 'configMapRef']) if (isMap(e[k]) && typeof (e[k] as Record<string, YamlValue>).name === 'string') configRefs.push(String((e[k] as Record<string, YamlValue>).name));
        }
      }
      for (const v of Array.isArray(pod.volumes) ? pod.volumes : []) {
        if (!isMap(v)) continue;
        if (isMap(v.persistentVolumeClaim) && typeof v.persistentVolumeClaim.claimName === 'string') configRefs.push(v.persistentVolumeClaim.claimName);
        if (isMap(v.configMap) && typeof v.configMap.name === 'string') configRefs.push(v.configMap.name);
        if (isMap(v.secret) && typeof v.secret.secretName === 'string') configRefs.push(v.secret.secretName);
      }
      for (const t of isMap(spec) && Array.isArray(spec.volumeClaimTemplates) ? spec.volumeClaimTemplates : []) if (isMap(t) && isMap(t.metadata) && typeof t.metadata.name === 'string') configRefs.push(`${t.metadata.name}`);
      const backends: string[] = [];
      if (/^(Ingress|Gateway|HTTPRoute|GRPCRoute|HorizontalPodAutoscaler)$/.test(kind)) collectBackends(spec, backends);
      let detail: string | undefined;
      if (kind === 'Service') detail = typeof spec.type === 'string' ? spec.type : 'ClusterIP';
      if (kind === 'Ingress' && Array.isArray(spec.rules)) detail = spec.rules.filter(isMap).map((r) => String(r.host ?? '*')).join(', ');
      const res: K8sResource = {
        id: `k8s-${kind.toLowerCase()}-${ns === 'default' ? '' : `${ns}-`}${name}`.slice(0, 64),
        kind, name, namespace: ns,
        ...(image ? { image } : {}), ...(ports.length ? { ports } : {}),
        ...(typeof spec.replicas === 'number' ? { replicas: spec.replicas } : {}),
        ...(detail ? { detail } : {}),
        evidence: [{ file: p, ...(line ? { line } : {}) }],
      };
      if (items.some((i) => i.res.id === res.id)) continue;
      const selector = isMap(spec.selector) ? flatten(isMap(spec.selector.matchLabels) ? spec.selector.matchLabels : spec.selector) : {};
      const tmplMeta = isMap(spec.template) && isMap(spec.template.metadata) ? spec.template.metadata : {};
      const labels = flatten(isMap(tmplMeta.labels) ? tmplMeta.labels : d.metadata.labels);
      items.push({ res, selector, labels, backends, env, configRefs });
    }
  }
  if (!items.length) return;
  const links: Relation[] = [];
  const link = (a: Item, b: Item, kind: Relation['kind'], label: string, conf: number): void => {
    if (a === b || links.some((l) => l.from === a.res.id && l.to === b.res.id)) return;
    links.push({ from: a.res.id, to: b.res.id, kind, label, evidence: a.res.evidence, confidence: conf });
  };
  for (const a of items) {
    if (a.res.kind === 'Service' && Object.keys(a.selector).length) {
      for (const w of items) {
        if (!K8S_WORKLOADS.has(w.res.kind) || w.res.namespace !== a.res.namespace) continue;
        if (Object.entries(a.selector).every(([k, v]) => w.labels[k] === v)) link(a, w, 'routes', 'selects', 1);
      }
    }
    if (a.res.kind === 'HorizontalPodAutoscaler') {
      for (const w of items) if (K8S_WORKLOADS.has(w.res.kind) && a.backends.includes(w.res.name)) link(a, w, 'uses', 'scales', 1);
    }
    for (const b of a.res.kind === 'HorizontalPodAutoscaler' ? [] : a.backends) {
      const svc = items.find((x) => x.res.kind === 'Service' && x.res.name === b && x.res.namespace === a.res.namespace);
      if (svc) link(a, svc, 'routes', 'routes to', 1);
    }
    for (const e of a.env) {
      for (const host of hostsIn(e.value)) {
        const short = host.split('.')[0];
        const svc = items.find((x) => x.res.kind === 'Service' && x.res.name === short);
        if (svc) link(a, svc, 'calls', protocolLabel(e.value), 0.8);
      }
    }
    for (const ref of a.configRefs) {
      const target = items.find((x) => ['ConfigMap', 'Secret', 'PersistentVolumeClaim'].includes(x.res.kind) && x.res.name === ref);
      if (target) link(a, target, target.res.kind === 'PersistentVolumeClaim' ? 'mounts' : 'uses', target.res.kind === 'PersistentVolumeClaim' ? 'mounts' : 'reads', 1);
    }
  }
  model.k8s.resources.push(...items.map((i) => i.res));
  model.k8s.links.push(...links);
  for (const i of items) {
    if (!K8S_WORKLOADS.has(i.res.kind) || i.res.kind === 'ReplicaSet' || i.res.kind === 'Pod') continue;
    if (model.components.some((c) => c.name === i.res.name)) continue;
    const kind = i.res.image ? imageKind(i.res.image) : undefined;
    model.components.push({
      id: i.res.id, name: i.res.name, type: kind?.type ?? (i.res.kind === 'CronJob' || i.res.kind === 'Job' ? 'job' : nameKind(i.res.name)),
      tech: kind?.tech ?? i.res.image?.split(':')[0], runtime: 'k8s', evidence: i.res.evidence, confidence: 0.9,
    });
  }
  // component-level relations follow the workloads behind each Service
  const behind = (svcId: string): string[] => links.filter((l) => l.from === svcId && l.kind === 'routes').map((l) => l.to);
  for (const l of links) {
    if (l.kind !== 'calls') continue;
    for (const target of behind(l.to)) {
      if (model.components.some((c) => c.id === l.from) && model.components.some((c) => c.id === target)) {
        model.relations.push({ from: l.from, to: target, kind: 'calls', label: l.label, evidence: l.evidence, confidence: 0.75 });
      }
    }
  }
}

function collectBackends(v: YamlValue, into: string[]): void {
  if (Array.isArray(v)) { for (const x of v) collectBackends(x, into); return; }
  if (!isMap(v)) return;
  for (const [k, val] of Object.entries(v)) {
    if (k === 'serviceName' && typeof val === 'string') into.push(val);
    else if (k === 'service' && isMap(val) && typeof val.name === 'string') into.push(val.name);
    else if (k === 'scaleTargetRef' && isMap(val) && typeof val.name === 'string') into.push(val.name);
    else if (k === 'backendRefs' && Array.isArray(val)) for (const b of val) { if (isMap(b) && typeof b.name === 'string') into.push(b.name); }
    else collectBackends(val, into);
  }
}
