/**
 * Deterministic Infrastructure-as-Code (IaC) to Diagram compiler.
 * Supports Terraform HCL (`resource "aws_..."`) and Docker Compose YAML (`services:`).
 * Compiles into tiered Mermaid flowchart IR and delegates layout + routing to `mermaidToDoc`.
 */
import type { ParseResult } from './mermaid';
import { mermaidToDoc } from './mermaid';

interface IacNode {
  id: string;
  label: string;
  tier: 'edge' | 'compute' | 'data' | 'ops';
  group?: string;
  shape: 'rect' | 'cyl' | 'stadium' | 'hex';
}

interface IacEdge {
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
}

const AWS_RESOURCE_META: Record<string, { label: string; tier: IacNode['tier']; shape: IacNode['shape'] }> = {
  aws_cloudfront_distribution: { label: 'CloudFront', tier: 'edge', shape: 'stadium' },
  aws_route53_record: { label: 'Route 53', tier: 'edge', shape: 'stadium' },
  aws_wafv2_web_acl: { label: 'AWS WAF', tier: 'edge', shape: 'hex' },
  aws_lb: { label: 'Application LB', tier: 'edge', shape: 'rect' },
  aws_alb: { label: 'Application LB', tier: 'edge', shape: 'rect' },
  aws_api_gateway_rest_api: { label: 'API Gateway', tier: 'compute', shape: 'rect' },
  aws_apigatewayv2_api: { label: 'API Gateway', tier: 'compute', shape: 'rect' },
  aws_lambda_function: { label: 'AWS Lambda', tier: 'compute', shape: 'rect' },
  aws_ecs_service: { label: 'ECS Service', tier: 'compute', shape: 'rect' },
  aws_eks_cluster: { label: 'EKS Cluster', tier: 'compute', shape: 'rect' },
  aws_instance: { label: 'EC2 Instance', tier: 'compute', shape: 'rect' },
  aws_sqs_queue: { label: 'Amazon SQS', tier: 'data', shape: 'hex' },
  aws_sns_topic: { label: 'Amazon SNS', tier: 'data', shape: 'hex' },
  aws_db_instance: { label: 'Amazon RDS', tier: 'data', shape: 'cyl' },
  aws_rds_cluster: { label: 'Aurora RDS', tier: 'data', shape: 'cyl' },
  aws_dynamodb_table: { label: 'DynamoDB', tier: 'data', shape: 'cyl' },
  aws_elasticache_cluster: { label: 'ElastiCache', tier: 'data', shape: 'cyl' },
  aws_s3_bucket: { label: 'Amazon S3', tier: 'data', shape: 'cyl' },
  aws_kms_key: { label: 'AWS KMS', tier: 'ops', shape: 'hex' },
  aws_cloudwatch_log_group: { label: 'CloudWatch', tier: 'ops', shape: 'rect' },
  aws_iam_role: { label: 'IAM Role', tier: 'ops', shape: 'hex' },
};

const TIER_TITLES: Record<IacNode['tier'], string> = {
  edge: 'Edge & Ingress',
  compute: 'Compute & API',
  data: 'Data & Messaging',
  ops: 'Security & Observability',
};

function sanitizeId(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_]/g, '_').replace(/^(\d)/, 'n_$1');
}

function formatNode(n: IacNode): string {
  const safe = n.label.replace(/"/g, "'");
  if (n.shape === 'cyl') return `${n.id}[("${safe}")]`;
  if (n.shape === 'stadium') return `${n.id}(["${safe}"])`;
  if (n.shape === 'hex') return `${n.id}{{"${safe}"}}`;
  return `${n.id}["${safe}"]`;
}

/** True when text looks like Terraform HCL or Docker Compose YAML. */
export function looksLikeIac(src: string): boolean {
  const t = (src ?? '').trim();
  if (!t) return false;
  if (/^\s*resource\s+"[a-z0-9_]+"/m.test(t)) return true;
  if (/^\s*services\s*:\s*$/m.test(t) && /^\s{2,}[A-Za-z0-9_-]+\s*:\s*$/m.test(t)) return true;
  return false;
}

function parseTerraform(src: string): { nodes: IacNode[]; edges: IacEdge[] } {
  const nodes: IacNode[] = [];
  const edges: IacEdge[] = [];
  const byRef = new Map<string, string>();
  const blocks: Array<{ type: string; name: string; body: string; id: string }> = [];

  const resRe = /resource\s+"([^"]+)"\s+"([^"]+)"\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = resRe.exec(src))) {
    const [, type, name] = m;
    // Scan balanced braces for body
    let depth = 1;
    let pos = m.index + m[0].length;
    while (pos < src.length && depth > 0) {
      if (src[pos] === '{') depth++;
      else if (src[pos] === '}') depth--;
      pos++;
    }
    const body = src.slice(m.index + m[0].length, Math.max(m.index + m[0].length, pos - 1));
    if (type === 'aws_vpc' || type === 'aws_subnet') continue;
    const meta = AWS_RESOURCE_META[type];
    const id = sanitizeId(`${type}_${name}`);
    const label = meta ? `${meta.label}\n(${name})` : `${type.replace(/^aws_/, '')} (${name})`;
    byRef.set(`${type}.${name}`, id);
    blocks.push({ type, name, body, id });
    nodes.push({
      id,
      label,
      tier: meta?.tier ?? 'compute',
      shape: meta?.shape ?? 'rect',
    });
  }

  for (const b of blocks) {
    const seenTargets = new Set<string>();
    const refRe = /\b(aws_[a-z0-9_]+\.[A-Za-z0-9_-]+)/g;
    let rm: RegExpExecArray | null;
    while ((rm = refRe.exec(b.body))) {
      const targetId = byRef.get(rm[1]);
      if (targetId && targetId !== b.id && !seenTargets.has(targetId)) {
        seenTargets.add(targetId);
        edges.push({ from: b.id, to: targetId });
      }
    }
  }
  return { nodes, edges };
}

function parseDockerCompose(src: string): { nodes: IacNode[]; edges: IacEdge[] } {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const nodes: IacNode[] = [];
  const edges: IacEdge[] = [];
  let inServices = false;
  let servicesIndent = 0;
  let svcIndent: number | null = null;
  let currentSvc: string | null = null;
  let dependsIndent: number | null = null;
  const svcMap = new Map<string, IacNode>();

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+#.*$/, '');
    if (/^\s*$/.test(line) || /^\s*#/.test(line)) continue;
    const indent = line.match(/^(\s*)/)?.[1].length ?? 0;
    const trimmed = line.trim();

    if (/^services\s*:\s*$/.test(trimmed)) {
      inServices = true;
      servicesIndent = indent;
      svcIndent = null;
      currentSvc = null;
      dependsIndent = null;
      continue;
    }
    if (inServices && indent <= servicesIndent && /^[A-Za-z0-9_-]+\s*:/.test(trimmed)) {
      inServices = false;
      currentSvc = null;
      dependsIndent = null;
      continue;
    }
    if (!inServices) continue;

    if (svcIndent === null && indent > servicesIndent) svcIndent = indent;
    if (svcIndent !== null && indent === svcIndent) {
      const svcMatch = /^([A-Za-z0-9_-]+)\s*:\s*$/.exec(trimmed);
      if (svcMatch) {
        const name = svcMatch[1];
        currentSvc = sanitizeId(name);
        dependsIndent = null;
        const isData = /(postgres|mysql|mongo|redis|kafka|rabbit|db|cache|minio|elastic)/i.test(name);
        const isEdge = /(nginx|traefik|caddy|proxy|gateway|envoy)/i.test(name);
        const node: IacNode = {
          id: currentSvc,
          label: name,
          tier: isEdge ? 'edge' : isData ? 'data' : 'compute',
          shape: isData ? 'cyl' : isEdge ? 'stadium' : 'rect',
        };
        svcMap.set(name, node);
        nodes.push(node);
      }
      continue;
    }
    if (!currentSvc || svcIndent === null || indent <= svcIndent) continue;

    const inlineDep = /^depends_on\s*:\s*\[([^\]]+)\]\s*$/.exec(trimmed);
    if (inlineDep) {
      dependsIndent = null;
      for (const item of inlineDep[1].split(',')) {
        const dep = item.trim().replace(/^['"]|['"]$/g, '');
        if (dep) edges.push({ from: currentSvc, to: sanitizeId(dep) });
      }
      continue;
    }
    if (/^depends_on\s*:\s*$/.test(trimmed)) {
      dependsIndent = indent;
      continue;
    }
    if (dependsIndent !== null) {
      if (indent <= dependsIndent) {
        dependsIndent = null;
      } else {
        const depDash = /^-\s*([A-Za-z0-9_-]+)/.exec(trimmed);
        const depKey = /^([A-Za-z0-9_-]+)\s*:/.exec(trimmed);
        const dep = depDash?.[1] ?? depKey?.[1];
        if (dep) edges.push({ from: currentSvc, to: sanitizeId(dep) });
      }
    }
  }
  return { nodes, edges };
}

/** Compile Terraform HCL or Docker Compose YAML into a routed Plota `Doc`. */
export function iacToDoc(src: string, title = 'Infrastructure Architecture'): ParseResult {
  const isTf = /^\s*resource\s+"[a-z0-9_]+"/m.test(src);
  const { nodes, edges } = isTf ? parseTerraform(src) : parseDockerCompose(src);
  if (!nodes.length) {
    return { ok: false, error: 'No Terraform resources or Docker Compose services found' };
  }

  const byTier = new Map<IacNode['tier'], IacNode[]>();
  for (const n of nodes) {
    const list = byTier.get(n.tier) ?? [];
    list.push(n);
    byTier.set(n.tier, list);
  }

  const lines: string[] = ['flowchart LR'];
  for (const tier of ['edge', 'compute', 'data', 'ops'] as const) {
    const list = byTier.get(tier);
    if (!list?.length) continue;
    lines.push(`  subgraph ${TIER_TITLES[tier]}`);
    for (const n of list) lines.push(`    ${formatNode(n)}`);
    lines.push('  end');
  }
  for (const e of edges) {
    lines.push(`  ${e.from} ${e.dashed ? '-.->' : '-->'} ${e.to}`);
  }
  const res = mermaidToDoc(lines.join('\n'));
  if (res.ok && res.doc && title) res.doc.title = title;
  return res;
}
