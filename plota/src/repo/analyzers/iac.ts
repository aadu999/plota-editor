/**
 * Infrastructure as code → cloud resources, their frames and their links.
 *
 * Seven dialects are read into one raw shape (`Raw`: a resource, its body text
 * and the other resources it names), then one resolver decides what is drawn:
 * tiles (services), frames (region, VPC, subnet, resource group), and edges —
 * direct references (a function naming its table) and wiring resources
 * collapsed into the edge they stand for (an SQS event source mapping becomes
 * queue → function).
 */
import { isMap, parseJsonOrYaml, parseYaml } from '../../ai/miniYaml.ts';
import type { YamlValue } from '../../ai/miniYaml.ts';
import type { RepoFiles } from '../files.ts';
import { baseOf, dirOf, extOf, lineAt, lineOf } from '../files.ts';
import type { CloudProvider, CloudResource, Evidence, IacSource, Relation, RepoModel } from '../model.ts';
import { AWS_GLOBAL, azureSiteEntry, catalogEntry, typeSlug } from '../catalog.ts';
import type { CatalogEntry, Tier } from '../catalog.ts';

interface Ref { target: string; attr?: string; inbound?: boolean }

interface Raw {
  id: string;
  provider: CloudProvider;
  type: string;
  name: string;
  entry?: CatalogEntry;
  source: IacSource;
  ev: Evidence;
  refs: Ref[];
  props: Record<string, string>;
}

/** Wiring attributes that name the SOURCE of what flows (the rest name the target). */
const FROM_ATTRS = /^(event_source_arn|topic_arn|bucket|rule|event_bus_name|api_id|rest_api_id|load_balancer_arn|source_arn|topic|EventSourceArn|TopicArn|RestApiId|ApiId|SourceArn|LoadBalancerArn)$/;

/** Rank in a wiring edge: the lowest sends, the highest receives. */
const SOURCE_RANK: Record<Tier, number> = { edge: 0, api: 1, integration: 2, data: 3, security: 5, ops: 6, network: 7, compute: 4 };

const MAX_ID = 64;
const safeId = (s: string): string => s.replace(/[^A-Za-z0-9_.:-]+/g, '_').slice(0, MAX_ID);

// ═════════════════════════════════════════════ Terraform

function blocks(text: string, re: RegExp): { m: RegExpExecArray; body: string; start: number }[] {
  const out: { m: RegExpExecArray; body: string; start: number }[] = [];
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const open = re.lastIndex - 1;
    let depth = 0;
    let close = text.length;
    // `${…}` inside strings is balanced, so braces can be counted without tracking quotes
    for (let i = open; i < text.length; i++) {
      const c = text[i];
      if (c === '{') depth++;
      else if (c === '}' && --depth === 0) { close = i; break; }
    }
    out.push({ m, body: text.slice(open + 1, close), start: m.index });
    re.lastIndex = Math.max(re.lastIndex, close);
  }
  return out;
}

/** The attribute a reference at `index` sits under (`subnet_ids = [ … ]` spans lines). */
function attrAt(body: string, index: number): string | undefined {
  const before = body.slice(0, index).split('\n');
  for (let i = before.length - 1; i >= 0 && i >= before.length - 12; i--) {
    const m = /^\s*([A-Za-z_][\w-]*)\s*[=:]/.exec(before[i]) ?? /^\s*([A-Za-z_][\w-]*)\s*\{/.exec(before[i]);
    if (m) return m[1];
  }
  return undefined;
}

const stripHcl = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, (x) => x.replace(/[^\n]/g, ' ')).replace(/^\s*(#|\/\/).*$/gm, (x) => ' '.repeat(x.length));

function readTerraform(files: RepoFiles, raws: Raw[], regions: Map<CloudProvider, Evidence & { name: string }>): void {
  const tf = files.paths.filter((p) => extOf(p) === 'tf');
  const vars = new Map<string, string>();
  for (const p of tf) {
    const text = stripHcl(files.read(p) ?? '');
    for (const b of blocks(text, /variable\s+"([\w-]+)"\s*\{/g)) {
      const d = /default\s*=\s*"([^"]*)"/.exec(b.body);
      if (d) vars.set(b.m[1], d[1]);
    }
  }
  const resolve = (v: string): string => v.replace(/^\$\{?var\.([\w-]+)\}?$/, (_, n) => vars.get(n) ?? v).replace(/^var\.([\w-]+)$/, (_, n) => vars.get(n) ?? v);
  const addresses = new Map<string, number>();
  for (const p of tf) {
    const text = stripHcl(files.read(p) ?? '');
    for (const b of blocks(text, /provider\s+"(aws|azurerm|google)"\s*\{/g)) {
      const reg = /^\s*(region|location)\s*=\s*("([^"]*)"|var\.[\w-]+)/m.exec(b.body);
      const provider: CloudProvider = b.m[1] === 'aws' ? 'aws' : b.m[1] === 'google' ? 'gcp' : 'azure';
      if (reg && !regions.has(provider)) regions.set(provider, { name: resolve(reg[3] ?? reg[2]), file: p, line: lineAt(text, b.start) });
    }
    for (const b of blocks(text, /resource\s+"([\w-]+)"\s+"([\w-]+)"\s*\{/g)) {
      const type = b.m[1];
      const { provider, slug } = typeSlug(type);
      if (!provider) continue;
      const address = `${type}.${b.m[2]}`;
      const n = (addresses.get(address) ?? 0) + 1;
      addresses.set(address, n);
      const id = safeId(n > 1 ? `${dirOf(p).split('/').pop()}:${address}` : address);
      const refs: Ref[] = [];
      for (const r of b.body.matchAll(/(?<![\w.])((?:aws|azurerm|azuread|google|google-beta)_[a-z0-9_]+)\.([\w-]+)\b/g)) {
        refs.push({ target: `${r[1]}.${r[2]}`, attr: attrAt(b.body, r.index ?? 0) });
      }
      const props: Record<string, string> = {};
      for (const k of ['runtime', 'handler', 'cidr_block', 'address_prefixes', 'instance_class', 'engine', 'engine_version', 'memory_size', 'instance_type', 'node_type', 'sku_name', 'kind', 'location', 'region', 'name', 'billing_mode', 'availability_zone', 'fifo_queue']) {
        const m = new RegExp(`^\\s{2}${k}\\s*=\\s*("([^"]*)"|[\\w.]+|\\[[^\\]]*\\])`, 'm').exec(b.body);
        if (m) props[k] = resolve((m[2] ?? m[1]).replace(/[[\]"]/g, '').trim()).slice(0, 40);
      }
      if (/^\s*(count|for_each)\s*=/m.test(b.body)) props.count = 'many';
      const kind = props.kind;
      const entry = provider === 'azure' && /web_app|function_app/.test(slug) ? catalogEntry(provider, slug) : catalogEntry(provider, slug);
      raws.push({ id, provider, type, name: b.m[2], entry: kind && slug === 'app_service' ? azureSiteEntry(kind) : entry, source: 'terraform', ev: { file: p, line: lineAt(text, b.start) }, refs, props });
    }
  }
  // references were written as addresses; map them onto ids (a duplicated address keeps the first)
  const byAddress = new Map<string, string>();
  for (const r of raws) if (r.source === 'terraform') { const a = `${r.type}.${r.name}`; if (!byAddress.has(a)) byAddress.set(a, r.id); }
  for (const r of raws) if (r.source === 'terraform') for (const ref of r.refs) ref.target = byAddress.get(ref.target) ?? ref.target;
}

// ═════════════════════════════════════════════ CloudFormation / SAM / Serverless

const looksCfn = (text: string): boolean => /AWSTemplateFormatVersion|Transform:\s*['"]?AWS::Serverless|"Type"\s*:\s*"AWS::|^\s+Type:\s*['"]?AWS::\w+::/m.test(text);

function refsIn(value: YamlValue, ids: string[], self: string, attr?: string, inbound = false): Ref[] {
  const out: Ref[] = [];
  const walk = (v: YamlValue, key: string | undefined, events: boolean): void => {
    if (typeof v === 'string') {
      for (const id of ids) {
        if (id === self) continue;
        const re = new RegExp(`(^|[^\\w])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\w]|$)`);
        if (re.test(v) && /!Ref|!GetAtt|!Sub|Ref|GetAtt|\$\{|^[A-Za-z0-9]+$/.test(v)) out.push({ target: id, attr: key, inbound: events });
      }
      return;
    }
    if (Array.isArray(v)) { for (const x of v) walk(x, key, events); return; }
    if (isMap(v)) {
      for (const [k, x] of Object.entries(v)) {
        if (k === 'Ref' || k === 'Fn::GetAtt' || k === 'Fn::Sub') { walk(x, key, events); continue; }
        walk(x, k, events || k === 'Events');
      }
    }
  };
  walk(value, attr, inbound);
  return out;
}

function readCloudFormation(files: RepoFiles, raws: Raw[], regions: Map<CloudProvider, Evidence & { name: string }>): void {
  for (const p of files.paths) {
    const ext = extOf(p);
    if (!['yaml', 'yml', 'json'].includes(ext)) continue;
    const text = files.read(p) ?? '';
    const isServerless = /^serverless\.(ya?ml|json)$/.test(baseOf(p));
    if (!isServerless && !looksCfn(text)) continue;
    let doc: YamlValue;
    try { doc = ext === 'json' ? JSON.parse(text) : parseYaml(text); } catch { continue; }
    if (!isMap(doc)) continue;
    const source: IacSource = isServerless ? 'serverless' : /AWS::Serverless/.test(text) ? 'sam' : 'cloudformation';
    const resources = isMap(doc.resources) && isMap(doc.resources.Resources) ? doc.resources.Resources : isMap(doc.Resources) ? doc.Resources : {};
    const ids = Object.keys(resources);
    const prefix = files.paths.filter((x) => looksCfn(files.read(x) ?? '') || /^serverless\./.test(baseOf(x))).length > 1 ? `${baseOf(p).replace(/\.\w+$/, '')}:` : '';
    for (const [logical, r] of Object.entries(resources)) {
      if (!isMap(r) || typeof r.Type !== 'string') continue;
      const { provider, slug } = typeSlug(r.Type);
      if (provider !== 'aws') continue;
      const propsIn = isMap(r.Properties) ? r.Properties : {};
      const props: Record<string, string> = {};
      for (const k of ['Runtime', 'Handler', 'CidrBlock', 'Engine', 'DBInstanceClass', 'MemorySize', 'BillingMode', 'InstanceType']) {
        if (typeof propsIn[k] === 'string' || typeof propsIn[k] === 'number') props[k.toLowerCase()] = String(propsIn[k]).slice(0, 40);
      }
      const refs = refsIn(propsIn, ids, logical).map((x) => ({ ...x, target: prefix + x.target }));
      // SAM implicit API: an `Api`/`HttpApi` event with no RestApiId is the template's implicit API Gateway
      const events = isMap(propsIn.Events) ? propsIn.Events : {};
      for (const e of Object.values(events)) {
        if (isMap(e) && (e.Type === 'Api' || e.Type === 'HttpApi') && !(isMap(e.Properties) && (e.Properties.RestApiId || e.Properties.ApiId))) {
          refs.push({ target: `${prefix}ServerlessImplicitApi`, inbound: true });
          if (!raws.some((x) => x.id === `${prefix}ServerlessImplicitApi`)) {
            raws.push({ id: `${prefix}ServerlessImplicitApi`, provider: 'aws', type: 'AWS::Serverless::Api', name: 'Implicit API', entry: catalogEntry('aws', 'serverless_api'), source, ev: { file: p, line: lineOf(text, /Type:\s*['"]?(Http)?Api\b/) }, refs: [], props: {} });
          }
        }
      }
      raws.push({ id: safeId(prefix + logical), provider: 'aws', type: r.Type, name: logical, entry: catalogEntry('aws', slug), source, ev: { file: p, line: lineOf(text, new RegExp(`^\\s*"?${logical}"?\\s*:`, 'm')) }, refs, props });
    }
    if (isServerless) {
      const provider = isMap(doc.provider) ? doc.provider : {};
      if (typeof provider.region === 'string' && !regions.has('aws')) regions.set('aws', { name: provider.region, file: p, line: lineOf(text, /^\s+region:/m) });
      const fns = isMap(doc.functions) ? doc.functions : {};
      let api: Raw | undefined;
      for (const [name, f] of Object.entries(fns)) {
        if (!isMap(f)) continue;
        const refs: Ref[] = [];
        const evs = Array.isArray(f.events) ? f.events : [];
        for (const e of evs) {
          if (!isMap(e)) continue;
          if (e.http || e.httpApi) {
            api ??= { id: 'ServerlessApi', provider: 'aws', type: 'AWS::ApiGateway::RestApi', name: 'API', entry: catalogEntry('aws', 'apigateway_restapi'), source, ev: { file: p, line: lineOf(text, /^\s+-?\s*http(Api)?:/m) }, refs: [], props: {} };
            refs.push({ target: 'ServerlessApi', inbound: true });
          }
          refs.push(...refsIn(e, ids, name, undefined, true));
        }
        refs.push(...refsIn(isMap(f.environment) ? f.environment : {}, ids, name));
        raws.push({ id: safeId(`fn:${name}`), provider: 'aws', type: 'AWS::Lambda::Function', name, entry: catalogEntry('aws', 'lambda_function'), source, ev: { file: p, line: lineOf(text, new RegExp(`^\\s+${name}:`, 'm')) }, refs, props: typeof f.handler === 'string' ? { handler: f.handler } : {} });
      }
      if (api) raws.push(api);
    }
  }
}

// ═════════════════════════════════════════════ CDK and Pulumi (TypeScript / Python)

const CDK_ALIAS: Record<string, string> = { apigw: 'apigateway', apigateway: 'apigateway', ddb: 'dynamodb', dynamo: 'dynamodb', lambda: 'lambda', _lambda: 'lambda', lambda_: 'lambda', sfn: 'stepfunctions', events: 'events', ecs_patterns: 'ecs_patterns', elbv2: 'elasticloadbalancingv2', logs: 'logs', iam: 'iam', s3: 's3', sqs: 'sqs', sns: 'sns', ec2: 'ec2', ecs: 'ecs', rds: 'rds', cognito: 'cognito', kms: 'kms', secretsmanager: 'secretsmanager', cloudfront: 'cloudfront', route53: 'route53', kinesis: 'kinesis', elasticache: 'elasticache', apigatewayv2: 'apigatewayv2' };

function readCode(files: RepoFiles, raws: Raw[]): void {
  for (const p of files.paths) {
    const ext = extOf(p);
    if (!['ts', 'js', 'py', 'mjs'].includes(ext) || /\.test\.|\.spec\.|__tests__|node_modules/.test(p)) continue;
    const text = files.read(p) ?? '';
    const cdk = /aws-cdk-lib|@aws-cdk\/|from aws_cdk|import aws_cdk/.test(text);
    const pulumi = /@pulumi\/|import pulumi/.test(text);
    if (!cdk && !pulumi) continue;
    const local: { id: string; varName?: string; start: number; end: number }[] = [];
    if (cdk) {
      const alias = new Map<string, string>();
      for (const m of text.matchAll(/import\s+\*\s+as\s+(\w+)\s+from\s+['"](?:aws-cdk-lib\/aws-|@aws-cdk\/aws-)([\w-]+)['"]/g)) alias.set(m[1], m[2].replace(/-/g, '_'));
      for (const m of text.matchAll(/from\s+aws_cdk\s+import\s+([^\n]+)/g)) {
        for (const part of m[1].replace(/[()]/g, '').split(',')) {
          const x = /aws_(\w+)(?:\s+as\s+(\w+))?/.exec(part.trim());
          if (x) alias.set(x[2] ?? `aws_${x[1]}`, x[1]);
        }
      }
      // named imports: import { Function, Runtime } from 'aws-cdk-lib/aws-lambda'
      const named = new Map<string, string>();
      for (const m of text.matchAll(/import\s*\{([^}]+)\}\s*from\s+['"](?:aws-cdk-lib\/aws-|@aws-cdk\/aws-)([\w-]+)['"]/g)) {
        for (const n of m[1].split(',')) { const k = n.trim().split(/\s+as\s+/).pop(); if (k) named.set(k, m[2].replace(/-/g, '_')); }
      }
      const re = /(?:(?:const|let|var|this\.)\s*(\w+)\s*=\s*|(\w+)\s*=\s*)?(?:new\s+)?(?:(\w+)\.)?([A-Z]\w*)\(\s*(?:this|self|scope|stack)\s*,\s*['"]([^'"]+)['"]/g;
      for (const m of text.matchAll(re)) {
        const mod = m[3] ? alias.get(m[3]) ?? CDK_ALIAS[m[3]] ?? m[3].replace(/^aws_/, '') : named.get(m[4]);
        if (!mod) continue;
        const slug = `${mod}_${m[4]}`.toLowerCase();
        const entry = catalogEntry('aws', slug);
        if (!entry) continue;
        const id = safeId(`cdk:${m[5]}`);
        if (raws.some((r) => r.id === id)) continue;
        local.push({ id, varName: m[1] ?? m[2], start: m.index ?? 0, end: endOfCall(text, (m.index ?? 0) + m[0].length) });
        raws.push({ id, provider: 'aws', type: `${mod}.${m[4]}`, name: m[5], entry, source: 'cdk', ev: { file: p, line: lineAt(text, m.index ?? 0) }, refs: [], props: {} });
      }
    }
    if (pulumi) {
      const re = /(?:(?:const|let|var)\s+(\w+)\s*=\s*|(\w+)\s*=\s*)?(?:new\s+)?(aws|azure|azure_native|azurenative|gcp)\.(\w+)\.([A-Z]\w*)\(\s*['"]([^'"]+)['"]/g;
      for (const m of text.matchAll(re)) {
        const { provider, slug } = typeSlug(`${m[3]}.${m[4]}.${m[5]}`);
        if (!provider) continue;
        const entry = catalogEntry(provider, slug) ?? catalogEntry(provider, `${m[4]}_${m[5]}`.toLowerCase());
        if (!entry) continue;
        const id = safeId(`pulumi:${m[6]}`);
        local.push({ id, varName: m[1] ?? m[2], start: m.index ?? 0, end: endOfCall(text, (m.index ?? 0) + m[0].length) });
        raws.push({ id, provider, type: `${m[3]}.${m[4]}.${m[5]}`, name: m[6], entry, source: 'pulumi', ev: { file: p, line: lineAt(text, m.index ?? 0) }, refs: [], props: {} });
      }
    }
    // references: another construct's variable inside this one's arguments; grants and event sources read the other way
    for (const c of local) {
      const raw = raws.find((r) => r.id === c.id)!;
      const args = text.slice(c.start, c.end);
      for (const o of local) {
        if (o === c || !o.varName) continue;
        if (new RegExp(`\\b(this\\.)?${o.varName}\\b`).test(args)) raw.refs.push({ target: o.id });
      }
    }
    for (const g of text.matchAll(/\b(?:this\.)?(\w+)\.grant\w*\(\s*(?:this\.)?(\w+)/g)) {
      const res = local.find((l) => l.varName === g[1]);
      const who = local.find((l) => l.varName === g[2]);
      if (res && who) raws.find((r) => r.id === who.id)!.refs.push({ target: res.id });
    }
    for (const g of text.matchAll(/\b(?:this\.)?(\w+)\.addEventSource\(\s*new\s+\w+\(\s*(?:this\.)?(\w+)/g)) {
      const fn = local.find((l) => l.varName === g[1]);
      const src = local.find((l) => l.varName === g[2]);
      if (fn && src) raws.find((r) => r.id === fn.id)!.refs.push({ target: src.id, inbound: true });
    }
    for (const g of text.matchAll(/\b(?:this\.)?(\w+)\.addEventNotification\([^,]+,\s*new\s+\w+\(\s*(?:this\.)?(\w+)/g)) {
      const bucket = local.find((l) => l.varName === g[1]);
      const target = local.find((l) => l.varName === g[2]);
      if (bucket && target) raws.find((r) => r.id === bucket.id)!.refs.push({ target: target.id });
    }
    for (const g of text.matchAll(/\b(?:this\.)?(\w+)\.addSubscription\(\s*new\s+\w+\(\s*(?:this\.)?(\w+)/g)) {
      const topic = local.find((l) => l.varName === g[1]);
      const target = local.find((l) => l.varName === g[2]);
      if (topic && target) raws.find((r) => r.id === topic.id)!.refs.push({ target: target.id });
    }
  }
}

/** Index just past the `)` that closes the call opened before `from`. */
function endOfCall(text: string, from: number): number {
  let depth = 1;
  for (let i = from; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return i + 1;
  }
  return text.length;
}

// ═════════════════════════════════════════════ Bicep and ARM

function readBicep(files: RepoFiles, raws: Raw[], regions: Map<CloudProvider, Evidence & { name: string }>): void {
  for (const p of files.paths.filter((x) => extOf(x) === 'bicep')) {
    const text = stripHcl(files.read(p) ?? '');
    const loc = /param\s+location\s+string\s*=\s*'([^']+)'/.exec(text) ?? /location:\s*'([^']+)'/.exec(text);
    if (loc && !regions.has('azure')) regions.set('azure', { name: loc[1], file: p, line: lineAt(text, loc.index) });
    const found = blocks(text, /resource\s+(\w+)\s+'([^'@]+)@[^']*'\s*(?:existing\s*)?=\s*(?:if\s*\([^)]*\)\s*)?(?:\[\s*for[^:]+:\s*(?:if\s*\([^)]*\)\s*)?)?\{/g);
    const syms = found.map((b) => b.m[1]);
    for (const b of found) {
      const [, sym, type] = b.m;
      const { slug } = typeSlug(type);
      const kind = /^\s*kind:\s*'([^']*)'/m.exec(b.body)?.[1];
      const entry = slug === 'web_sites' ? azureSiteEntry(kind) : catalogEntry('azure', slug);
      const literal = /^\s*name:\s*'([^']*)'/m.exec(b.body)?.[1];
      const name = literal && !literal.includes('${') ? literal : sym;
      const refs: Ref[] = [];
      for (const s of syms) {
        if (s === sym) continue;
        const r = new RegExp(`\\b${s}\\b(?=\\.|\\s*$|\\s*\\n|\\s*[,}\\]])`, 'm').exec(b.body);
        if (r) refs.push({ target: `bicep:${s}`, attr: attrAt(b.body, r.index) });
      }
      const props: Record<string, string> = {};
      if (kind) props.kind = kind;
      const sku = /sku:\s*\{[^}]*name:\s*'([^']+)'/.exec(b.body);
      if (sku) props.sku = sku[1];
      raws.push({ id: safeId(`bicep:${sym}`), provider: 'azure', type, name: name.slice(0, 40), entry, source: 'bicep', ev: { file: p, line: lineAt(text, b.start) }, refs, props });
    }
  }
  for (const p of files.paths.filter((x) => extOf(x) === 'json')) {
    const text = files.read(p) ?? '';
    if (!/deploymentTemplate\.json/.test(text)) continue;
    let doc: YamlValue;
    try { doc = parseJsonOrYaml(text); } catch { continue; }
    if (!isMap(doc) || !Array.isArray(doc.resources)) continue;
    const list: { r: Record<string, YamlValue>; id: string; key: string }[] = [];
    const collect = (arr: YamlValue[]): void => {
      for (const r of arr) {
        if (!isMap(r) || typeof r.type !== 'string') continue;
        const name = typeof r.name === 'string' ? r.name : String(list.length);
        const key = /\[(?:parameters|variables)\('([^']+)'\)\]/.exec(name)?.[1] ?? name;
        list.push({ r, id: safeId(`arm:${key}`), key });
        if (Array.isArray(r.resources)) collect(r.resources);
      }
    };
    collect(doc.resources);
    let from = 0;
    for (const { r, id, key } of list) {
      const type = r.type as string;
      const { slug } = typeSlug(type);
      const kind = typeof r.kind === 'string' ? r.kind : undefined;
      const entry = slug === 'web_sites' ? azureSiteEntry(kind) : catalogEntry('azure', slug);
      const body = JSON.stringify({ ...r, type: undefined, name: undefined });
      const refs: Ref[] = [];
      for (const o of list) if (o.id !== id && body.includes(o.key)) refs.push({ target: o.id, attr: JSON.stringify(r.dependsOn ?? []).includes(o.key) ? 'dependsOn' : undefined });
      const at = text.indexOf(`"${type}"`, from);
      if (at >= 0) from = at + 1;
      raws.push({ id, provider: 'azure', type, name: key, entry, source: 'arm', ev: { file: p, line: at >= 0 ? lineAt(text, at) : undefined }, refs, props: kind ? { kind } : {} });
      if (typeof r.location === 'string' && !/\[/.test(r.location) && !regions.has('azure')) regions.set('azure', { name: r.location, file: p });
    }
  }
}

// ═════════════════════════════════════════════ resolve: tiles, frames, edges

const relLabel = (from: CatalogEntry, to: CatalogEntry): string => {
  if (to.tier === 'compute' || to.tier === 'api') return from.tier === 'edge' ? 'HTTPS' : 'invoke';
  if (to.tier === 'integration') return from.tier === 'integration' ? 'fan-out' : 'publish';
  if (from.tier === 'edge' && to.tier === 'data') return 'origin';
  if (to.tier === 'data') return /RDS|Aurora|SQL|Postgre/.test(to.service) ? 'SQL' : 'read/write';
  if (to.tier === 'security') return /Secret|Key Vault/.test(to.service) ? 'secrets' : 'auth';
  return '';
};

const FRAME_GENERIC = /^(main|this|default|primary|vpc|vnet|network|net|rg|group|resource_?group|\w*-?(vpc|vnet))$/i;

/** Strip AZ / index suffixes so private_a and private_b share one frame. */
const subnetKey = (name: string): string => name.toLowerCase().replace(/[-_]?(az)?[-_]?([a-f]|\d+)$/i, '').replace(/[-_]?subnets?$/, '') || name;

export function analyzeIac(files: RepoFiles, model: RepoModel): void {
  const raws: Raw[] = [];
  const regions = new Map<CloudProvider, Evidence & { name: string }>();
  readTerraform(files, raws, regions);
  readCloudFormation(files, raws, regions);
  readCode(files, raws);
  readBicep(files, raws, regions);
  if (!raws.length) return;

  const byId = new Map(raws.map((r) => [r.id, r]));
  const role = (r: Raw | undefined): CatalogEntry['role'] | undefined => r?.entry?.role;
  // references both ways, for wiring and frames
  const referrers = new Map<string, Raw[]>();
  for (const r of raws) for (const ref of r.refs) { const arr = referrers.get(ref.target) ?? []; arr.push(r); referrers.set(ref.target, arr); }

  // ── frames: merge sibling subnets that differ only by AZ
  const frameAlias = new Map<string, string>();
  const subnetGroups = new Map<string, Raw>();
  for (const r of raws) {
    if (r.entry?.container !== 'subnet') continue;
    const parentVpc = r.refs.map((x) => byId.get(x.target)).find((x) => x?.entry?.container === 'vpc');
    const key = `${parentVpc?.id ?? ''}|${subnetKey(r.name)}`;
    const first = subnetGroups.get(key);
    if (first) { frameAlias.set(r.id, first.id); first.props.merged = String(Number(first.props.merged ?? 1) + 1); } else subnetGroups.set(key, r);
  }
  const canon = (id: string): string => frameAlias.get(id) ?? id;

  const frameRank: Record<string, number> = { subnet: 0, vpc: 1, cluster: 2, 'resource-group': 3, project: 4 };
  const parentOf = (r: Raw): string | undefined => {
    const seen = new Set<string>();
    const candidates: Raw[] = [];
    const visit = (x: Raw, depth: number): void => {
      for (const ref of x.refs) {
        const t = byId.get(ref.target);
        if (!t || seen.has(t.id)) continue;
        seen.add(t.id);
        if (t.entry?.role === 'frame') candidates.push(t);
        else if (depth < 1 && (role(t) === 'hide' || role(t) === 'glue')) visit(t, depth + 1);
      }
    };
    visit(r, 0);
    const own = r.entry?.container ? frameRank[r.entry.container] ?? 9 : -1;
    const ok = candidates.filter((c) => (frameRank[c.entry!.container!] ?? 9) > own).sort((a, b) => frameRank[a.entry!.container!] - frameRank[b.entry!.container!]);
    return ok[0] ? canon(ok[0].id) : undefined;
  };

  const resources: CloudResource[] = [];
  const drawn = new Set<string>();
  for (const r of raws) {
    if (!r.entry || (r.entry.role !== 'tile' && r.entry.role !== 'frame')) continue;
    if (frameAlias.has(r.id)) continue;
    drawn.add(r.id);
  }
  // regions: one frame per provider that has a known region, round everything regional
  for (const [provider, reg] of regions) {
    if (!raws.some((r) => r.provider === provider && drawn.has(r.id))) continue;
    resources.push({ id: `region-${provider}`, provider, type: 'region', name: reg.name, service: provider === 'azure' ? `Azure ${reg.name}` : provider === 'gcp' ? `GCP ${reg.name}` : `AWS ${reg.name}`, container: 'region', source: raws.find((r) => r.provider === provider)!.source, evidence: [{ file: reg.file, ...(reg.line ? { line: reg.line } : {}) }], confidence: 0.9 });
  }
  const regionIds = new Set(resources.map((r) => r.id));
  for (const r of raws) {
    if (!drawn.has(r.id)) continue;
    let parent = parentOf(r);
    if (!parent && regionIds.has(`region-${r.provider}`) && !(r.provider === 'aws' && AWS_GLOBAL.has(r.entry!.service)) && r.entry!.container !== 'region') parent = `region-${r.provider}`;
    const merged = r.props.merged;
    const label = r.entry!.container === 'subnet'
      ? `${humanName(subnetKey(r.name))} subnet${merged ? 's' : ''}`
      : r.entry!.container && !FRAME_GENERIC.test(r.name) ? `${r.entry!.service} ${humanName(r.name)}`.trim() : r.entry!.service;
    resources.push({
      id: r.id, provider: r.provider, type: r.type, name: r.name, service: label,
      ...(r.entry!.icon ? { icon: r.entry!.icon } : {}),
      ...(r.entry!.container ? { container: r.entry!.container } : {}),
      ...(parent ? { parent } : {}),
      source: r.source,
      ...(Object.keys(r.props).length ? { props: r.props } : {}),
      evidence: [r.ev], confidence: r.entry ? 0.95 : 0.6,
    });
  }

  // ── edges
  const links: Relation[] = [];
  const seen = new Set<string>();
  const tile = (id: string): Raw | undefined => { const r = byId.get(id); return r && r.entry?.role === 'tile' && drawn.has(r.id) ? r : undefined; };
  const noisy = (r: Raw): boolean => /KMS|ACM|Container Registry|Amazon ECR|Artifact Registry|Log Analytics|CloudWatch/.test(r.entry!.service);
  const add = (a: Raw, b: Raw, ev: Evidence, conf: number): void => {
    if (a.id === b.id || noisy(b) || noisy(a)) return;
    const key = `${a.id}>${b.id}`;
    if (seen.has(key) || seen.has(`${b.id}>${a.id}`)) return;
    seen.add(key);
    const label = relLabel(a.entry!, b.entry!);
    links.push({ from: a.id, to: b.id, kind: b.entry!.tier === 'integration' ? 'publishes' : b.entry!.tier === 'data' ? 'writes' : 'invokes', ...(label ? { label } : {}), evidence: [ev], confidence: conf });
  };
  for (const r of raws) {
    const a = tile(r.id);
    if (!a) continue;
    for (const ref of r.refs) {
      const b = tile(ref.target);
      if (!b) continue;
      if (ref.inbound || (ref.attr && FROM_ATTRS.test(ref.attr) && b.entry!.tier !== 'compute')) add(b, a, r.ev, 0.85);
      else add(a, b, r.ev, 0.85);
    }
  }
  // wiring: union glue resources that name each other, then join the tiles around each cluster
  const glueIds = raws.filter((r) => role(r) === 'glue').map((r) => r.id);
  const uf = new Map<string, string>(glueIds.map((g) => [g, g]));
  const find = (x: string): string => { while (uf.get(x) !== x) x = uf.get(x)!; return x; };
  for (const g of glueIds) for (const ref of byId.get(g)!.refs) if (uf.has(ref.target)) uf.set(find(ref.target), find(g));
  const clusters = new Map<string, Raw[]>();
  for (const g of glueIds) { const k = find(g); const arr = clusters.get(k) ?? []; arr.push(byId.get(g)!); clusters.set(k, arr); }
  for (const members of clusters.values()) {
    const sources = new Map<string, Raw>();
    const targets = new Map<string, Raw>();
    for (const g of members) {
      for (const ref of g.refs) {
        const t = tile(ref.target);
        if (!t) continue;
        (ref.attr && FROM_ATTRS.test(ref.attr) ? sources : targets).set(t.id, t);
      }
      for (const who of referrers.get(g.id) ?? []) { const t = tile(who.id); if (t) targets.set(t.id, t); }
    }
    const all = [...new Map([...sources, ...targets]).values()];
    if (all.length < 2 || all.length > 8) continue;
    let from = [...sources.values()];
    if (!from.length) {
      const min = Math.min(...all.map((x) => SOURCE_RANK[x.entry!.tier]));
      from = all.filter((x) => SOURCE_RANK[x.entry!.tier] === min);
    }
    for (const a of from) for (const b of all) if (!from.includes(b)) add(a, b, members[0].ev, 0.75);
  }

  model.cloud.resources.push(...resources);
  model.cloud.links.push(...links);
  const sources = [...new Set(raws.map((r) => r.source))];
  model.summary.frameworks.push(...sources.map((s) => ({ name: IAC_NAME[s], evidence: [raws.find((r) => r.source === s)!.ev] })));
}

const IAC_NAME: Record<IacSource, string> = {
  terraform: 'Terraform', cloudformation: 'CloudFormation', sam: 'AWS SAM', serverless: 'Serverless Framework',
  cdk: 'AWS CDK', pulumi: 'Pulumi', bicep: 'Bicep', arm: 'ARM templates',
};

/** `private_app` → "Private app" */
export const humanName = (s: string): string => {
  const t = s.replace(/[-_.]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim();
  return t ? t[0].toUpperCase() + t.slice(1).toLowerCase() : s;
};
