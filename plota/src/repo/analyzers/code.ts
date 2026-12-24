/**
 * Source code → languages, frameworks, deployable units (packages, apps,
 * services), entry points, the data stores / queues / external APIs each
 * unit talks to, HTTP routes, and the module import graph.
 *
 * A "unit" is a directory with its own manifest (package.json, pyproject,
 * go.mod …). Units become C4 containers; their dependencies say what they
 * talk to (a `pg` dependency is a PostgreSQL database, `kafkajs` a Kafka
 * stream), merged with what compose/Kubernetes already declared.
 */
import type { RepoFiles } from '../files.ts';
import { baseOf, dirOf, extOf, joinPath, lineAt, lineOf } from '../files.ts';
import type { Component, ComponentType, Evidence, ModuleEdge, ModuleNode, RepoModel, Route } from '../model.ts';
import { nameKind } from './runtime.ts';

const LANG: Record<string, string> = {
  ts: 'TypeScript', tsx: 'TypeScript', mts: 'TypeScript', cts: 'TypeScript', js: 'JavaScript', jsx: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript',
  py: 'Python', go: 'Go', rs: 'Rust', java: 'Java', kt: 'Kotlin', cs: 'C#', rb: 'Ruby', php: 'PHP', scala: 'Scala', swift: 'Swift',
  c: 'C', h: 'C', cpp: 'C++', hpp: 'C++', dart: 'Dart', ex: 'Elixir', exs: 'Elixir', vue: 'Vue', svelte: 'Svelte',
  sql: 'SQL', tf: 'HCL', bicep: 'Bicep', sh: 'Shell', css: 'CSS', scss: 'CSS', html: 'HTML',
};
const CODE_EXT = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'go', 'rs', 'java', 'kt', 'cs', 'rb', 'php']);
const isTest = (p: string): boolean => /(^|\/)(tests?|__tests__|spec|e2e|fixtures?|mocks?|examples?|testdata)\//.test(p) || /\.(test|spec)\.\w+$|_test\.go$|^test_.*\.py$/.test(baseOf(p));

/** Dependency name → what it says the unit talks to. */
interface Talk { type: ComponentType; tech: string; key: string; label: string }
const DEP_TALKS: [RegExp, Talk][] = [
  [/^(pg|postgres|pg-promise|@neondatabase\/serverless|@vercel\/postgres|psycopg2?(-binary)?|psycopg|asyncpg|github\.com\/lib\/pq|github\.com\/jackc\/pgx.*)$/, { type: 'database', tech: 'PostgreSQL', key: 'postgres', label: 'SQL' }],
  [/^(mysql2?|pymysql|mysqlclient|github\.com\/go-sql-driver\/mysql)$/, { type: 'database', tech: 'MySQL', key: 'mysql', label: 'SQL' }],
  [/^(better-sqlite3|sqlite3|@libsql\/client)$/, { type: 'database', tech: 'SQLite', key: 'sqlite', label: 'SQL' }],
  [/^(mongoose|mongodb|pymongo|motor|go\.mongodb\.org\/mongo-driver)$/, { type: 'database', tech: 'MongoDB', key: 'mongodb', label: 'queries' }],
  [/^(redis|ioredis|@upstash\/redis|aioredis|github\.com\/(go-)?redis\/.*|github\.com\/redis\/go-redis.*)$/, { type: 'cache', tech: 'Redis', key: 'redis', label: 'cache' }],
  [/^(bullmq|bull|bee-queue)$/, { type: 'queue', tech: 'Redis queue', key: 'redis', label: 'jobs' }],
  [/^(kafkajs|kafka-python|confluent-kafka|aiokafka|github\.com\/segmentio\/kafka-go|github\.com\/IBM\/sarama)$/, { type: 'stream', tech: 'Kafka', key: 'kafka', label: 'events' }],
  [/^(amqplib|amqp-connection-manager|pika|aio-pika|kombu|github\.com\/rabbitmq\/amqp091-go)$/, { type: 'queue', tech: 'RabbitMQ', key: 'rabbitmq', label: 'AMQP' }],
  [/^(celery)$/, { type: 'queue', tech: 'Celery broker', key: 'celery', label: 'tasks' }],
  [/^(nats|nats\.py)$/, { type: 'queue', tech: 'NATS', key: 'nats', label: 'messages' }],
  [/^(@elastic\/elasticsearch|elasticsearch|@opensearch-project\/opensearch|opensearch-py|meilisearch)$/, { type: 'search', tech: 'Search', key: 'search', label: 'search' }],
  [/^(@aws-sdk\/client-s3|@aws-sdk\/lib-storage)$/, { type: 'storage', tech: 'Amazon S3', key: 's3', label: 'objects' }],
  [/^(@aws-sdk\/client-sqs)$/, { type: 'queue', tech: 'Amazon SQS', key: 'sqs', label: 'messages' }],
  [/^(@aws-sdk\/client-sns)$/, { type: 'queue', tech: 'Amazon SNS', key: 'sns', label: 'publish' }],
  [/^(@aws-sdk\/client-dynamodb|@aws-sdk\/lib-dynamodb|dynamoose)$/, { type: 'database', tech: 'DynamoDB', key: 'dynamodb', label: 'read/write' }],
  [/^(@aws-sdk\/client-eventbridge)$/, { type: 'queue', tech: 'EventBridge', key: 'eventbridge', label: 'events' }],
  [/^(@google-cloud\/storage|google-cloud-storage)$/, { type: 'storage', tech: 'Cloud Storage', key: 'gcs', label: 'objects' }],
  [/^(@google-cloud\/pubsub|google-cloud-pubsub)$/, { type: 'queue', tech: 'Pub/Sub', key: 'pubsub', label: 'publish' }],
  [/^(@google-cloud\/firestore|google-cloud-firestore|firebase-admin)$/, { type: 'database', tech: 'Firestore', key: 'firestore', label: 'read/write' }],
  [/^(@azure\/storage-blob|azure-storage-blob)$/, { type: 'storage', tech: 'Azure Blob Storage', key: 'azblob', label: 'objects' }],
  [/^(@azure\/service-bus|azure-servicebus)$/, { type: 'queue', tech: 'Azure Service Bus', key: 'servicebus', label: 'messages' }],
  [/^(@azure\/cosmos|azure-cosmos)$/, { type: 'database', tech: 'Cosmos DB', key: 'cosmos', label: 'read/write' }],
  [/^(stripe)$/, { type: 'external', tech: 'Stripe API', key: 'stripe', label: 'payments' }],
  [/^(twilio)$/, { type: 'external', tech: 'Twilio API', key: 'twilio', label: 'SMS' }],
  [/^(@sendgrid\/mail|sendgrid|resend|postmark|@mailchimp\/mailchimp_transactional)$/, { type: 'external', tech: 'Email API', key: 'email', label: 'email' }],
  [/^(nodemailer)$/, { type: 'external', tech: 'SMTP server', key: 'smtp', label: 'email' }],
  [/^(openai)$/, { type: 'external', tech: 'OpenAI API', key: 'openai', label: 'LLM calls' }],
  [/^(@anthropic-ai\/sdk|anthropic)$/, { type: 'external', tech: 'Anthropic API', key: 'anthropic', label: 'LLM calls' }],
  [/^(@google\/genai|@google\/generative-ai|google-genai|google-generativeai|google-adk)$/, { type: 'external', tech: 'Gemini API', key: 'gemini', label: 'LLM calls' }],
  [/^(@slack\/web-api|@slack\/bolt|slack-sdk|slack_sdk)$/, { type: 'external', tech: 'Slack API', key: 'slack', label: 'messages' }],
  [/^(@sentry\/[\w-]+|sentry-sdk)$/, { type: 'external', tech: 'Sentry', key: 'sentry', label: 'errors' }],
  [/^(@supabase\/supabase-js|supabase)$/, { type: 'external', tech: 'Supabase', key: 'supabase', label: 'data' }],
  [/^(@clerk\/[\w-]+|auth0|@auth0\/[\w-]+|next-auth|@auth\/core)$/, { type: 'external', tech: 'Identity provider', key: 'idp', label: 'auth' }],
];
const PRISMA_PROVIDER: Record<string, Talk> = {
  postgresql: DEP_TALKS[0][1], mysql: DEP_TALKS[1][1], sqlite: DEP_TALKS[2][1], mongodb: DEP_TALKS[3][1],
};

const FRAMEWORKS: [RegExp, string, ComponentType][] = [
  [/^next$/, 'Next.js', 'web'], [/^nuxt$/, 'Nuxt', 'web'], [/^@remix-run\/\w+$/, 'Remix', 'web'], [/^@sveltejs\/kit$/, 'SvelteKit', 'web'], [/^astro$/, 'Astro', 'web'],
  [/^@nestjs\/core$/, 'NestJS', 'service'], [/^express$/, 'Express', 'service'], [/^fastify$/, 'Fastify', 'service'], [/^koa$/, 'Koa', 'service'], [/^hono$/, 'Hono', 'service'],
  [/^@hapi\/hapi$/, 'hapi', 'service'], [/^@modelcontextprotocol\/sdk$/, 'MCP server', 'service'], [/^@apollo\/server|^apollo-server/, 'Apollo GraphQL', 'service'], [/^@trpc\/server$/, 'tRPC', 'service'],
  [/^django$/i, 'Django', 'service'], [/^flask$/i, 'Flask', 'service'], [/^fastapi$/i, 'FastAPI', 'service'], [/^starlette$/i, 'Starlette', 'service'], [/^aiohttp$/i, 'aiohttp', 'service'],
  [/^github\.com\/gin-gonic\/gin$/, 'Gin', 'service'], [/^github\.com\/labstack\/echo/, 'Echo', 'service'], [/^github\.com\/gofiber\/fiber/, 'Fiber', 'service'], [/^github\.com\/go-chi\/chi/, 'chi', 'service'],
  [/^spring-boot/, 'Spring Boot', 'service'], [/^rails$/, 'Rails', 'service'], [/^actix-web$|^axum$/, 'Rust web', 'service'],
  [/^react$/, 'React', 'web'], [/^vue$/, 'Vue', 'web'], [/^svelte$/, 'Svelte', 'web'], [/^@angular\/core$/, 'Angular', 'web'], [/^vite$/, 'Vite', 'web'],
  [/^bullmq$|^celery$/i, 'Background jobs', 'worker'], [/^commander$|^yargs$|^click$|^typer$|^cobra$/, 'CLI', 'cli'],
];

interface Unit {
  dir: string;
  name: string;
  language: string;
  deps: string[];
  manifest: string;
  bin: boolean;
  binName?: string;
  scripts: Record<string, string>;
  main?: string;
}

const slug = (s: string): string => s.toLowerCase().replace(/^@/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'app';
const inDir = (p: string, dir: string): boolean => !dir || p === dir || p.startsWith(`${dir}/`);

function readUnits(files: RepoFiles, model: RepoModel): Unit[] {
  const units: Unit[] = [];
  for (const p of files.paths) {
    if (isTest(p)) continue;
    const b = baseOf(p);
    const dir = dirOf(p);
    const text = files.read(p) ?? '';
    if (b === 'package.json') {
      let pkg: Record<string, unknown>;
      try { pkg = JSON.parse(text); } catch { continue; }
      const deps = Object.keys({ ...(pkg.dependencies as object ?? {}), ...(pkg.devDependencies as object ?? {}), ...(pkg.peerDependencies as object ?? {}) });
      const runtimeDeps = Object.keys(pkg.dependencies as object ?? {});
      const workspaces = Array.isArray(pkg.workspaces) ? pkg.workspaces : (pkg.workspaces as { packages?: string[] } | undefined)?.packages;
      if (workspaces && !runtimeDeps.length && !pkg.main && !pkg.bin) continue; // a workspace root, not a unit
      const ts = deps.includes('typescript') || files.paths.some((x) => inDir(x, dir) && /\.tsx?$/.test(x));
      units.push({ dir, name: typeof pkg.name === 'string' ? pkg.name : baseOf(dir) || model.name, language: ts ? 'TypeScript' : 'JavaScript', deps: [...new Set([...runtimeDeps, ...deps])], manifest: p, bin: !!pkg.bin, ...(pkg.bin ? { binName: typeof pkg.bin === 'string' ? String(pkg.name).split('/').pop() : Object.keys(pkg.bin as object)[0] } : {}), scripts: (pkg.scripts as Record<string, string>) ?? {}, ...(typeof pkg.main === 'string' ? { main: pkg.main } : {}) });
    } else if (b === 'pyproject.toml' || b === 'requirements.txt' || b === 'setup.py' || b === 'Pipfile') {
      if (units.some((u) => u.dir === dir && u.language === 'Python')) {
        const u = units.find((x) => x.dir === dir && x.language === 'Python')!;
        u.deps.push(...pyDeps(b, text));
        continue;
      }
      const name = /^\s*name\s*=\s*["']([^"']+)["']/m.exec(text)?.[1] ?? (baseOf(dir) || model.name);
      units.push({ dir, name, language: 'Python', deps: pyDeps(b, text), manifest: p, bin: /\[project\.scripts\]|\[tool\.poetry\.scripts\]|entry_points/.test(text), scripts: {} });
    } else if (b === 'go.mod') {
      const mod = /^module\s+(\S+)/m.exec(text)?.[1] ?? dir;
      const deps = [...text.matchAll(/^\s*(?:require\s+)?([\w.-]+\.[\w]+\/[\w./-]+)\s+v[\w.+-]+/gm)].map((m) => m[1]);
      units.push({ dir, name: mod.split('/').pop() ?? mod, language: 'Go', deps, manifest: p, bin: false, scripts: {}, main: mod });
    } else if (b === 'Cargo.toml' && /^\[package\]/m.test(text)) {
      const deps = [...(/\[dependencies\]([\s\S]*?)(\n\[|$)/.exec(text)?.[1] ?? '').matchAll(/^([\w-]+)\s*=/gm)].map((m) => m[1]);
      units.push({ dir, name: /^name\s*=\s*"([^"]+)"/m.exec(text)?.[1] ?? baseOf(dir), language: 'Rust', deps, manifest: p, bin: /\[\[bin\]\]/.test(text), scripts: {} });
    } else if (b === 'pom.xml' || b === 'build.gradle' || b === 'build.gradle.kts') {
      const deps = [...text.matchAll(/<artifactId>([\w.-]+)<\/artifactId>|['"]([\w.-]+:[\w.-]+)(?::[\w.-]+)?['"]/g)].map((m) => (m[1] ?? m[2].split(':')[1]));
      units.push({ dir, name: /<artifactId>([\w.-]+)<\/artifactId>/.exec(text)?.[1] ?? baseOf(dir) ?? model.name, language: b === 'pom.xml' ? 'Java' : /\.kts$/.test(b) ? 'Kotlin' : 'Java', deps, manifest: p, bin: false, scripts: {} });
    }
  }
  return units;
}

function pyDeps(base: string, text: string): string[] {
  if (base === 'requirements.txt') return text.split('\n').map((l) => /^\s*([A-Za-z0-9_.-]+)/.exec(l)?.[1] ?? '').filter(Boolean).map((d) => d.toLowerCase());
  const out: string[] = [];
  for (const m of text.matchAll(/["']([A-Za-z0-9_.-]+)\s*(?:\[[^\]]*\])?\s*(?:[<>=~!;][^"']*)?["']/g)) out.push(m[1].toLowerCase());
  for (const m of text.matchAll(/^([A-Za-z0-9_.-]+)\s*=\s*["'{]/gm)) out.push(m[1].toLowerCase());
  return out;
}

/** Hosts called over HTTP from source: `fetch("https://api.x.com/…")`, `requests.get('https://…')`. */
const HTTP_CALL = /(?:fetch|axios(?:\.\w+)?|got(?:\.\w+)?|ky(?:\.\w+)?|request|superagent\.\w+|requests\.\w+|httpx\.\w+|http\.(?:Get|Post)|urllib\.request\.urlopen|WebSocket)\(\s*[`'"](https?|wss?):\/\/([A-Za-z0-9.-]+)/g;
const IGNORE_HOSTS = /^(localhost|127\.|0\.0\.0\.0|example\.|.*\.example\.|.*\.local$|.*\.test$|.*\.internal$|www\.w3\.org|schemas?\.)/;

function hostName(host: string): string {
  const h = host.replace(/^(api|www|app|rest|graph)\./, '');
  const base = h.split('.').slice(-2, -1)[0] ?? h;
  return `${base.charAt(0).toUpperCase()}${base.slice(1)} API`;
}

// ───────────────────────────────────────────── routes
const ROUTE_RES: { re: RegExp; m: number; p: number }[] = [
  { re: /\b(app|router|server|api|routes?|r|v\d|admin|fastify|hono|\w*Router|\w*App)\.(get|post|put|patch|delete|all)\(\s*['"`](\/[^'"`]*)['"`]/g, m: 2, p: 3 },
  { re: /@(Get|Post|Put|Patch|Delete)\(\s*(?:['"`]([^'"`]*)['"`])?\s*\)/g, m: 1, p: 2 },
  { re: /@(?:app|router|api|bp|blueprint|\w+_router)\.(get|post|put|patch|delete)\(\s*["'](\/?[^"']*)["']/g, m: 1, p: 2 },
  { re: /@(?:app|bp|blueprint|\w+)\.route\(\s*["'](\/[^"']*)["'](?:[^)]*methods\s*=\s*\[\s*["'](\w+)["'])?/g, m: 2, p: 1 },
  { re: /\b(?:r|router|e|g|api|app|mux)\.(GET|POST|PUT|PATCH|DELETE|HandleFunc|Handle)\(\s*"(\/[^"]*)"/g, m: 1, p: 2 },
  { re: /\bpath\(\s*r?["']([^"']*)["']\s*,\s*([\w.]+)/g, m: 0, p: 1 },
];

const TOUCH: [ComponentType[], RegExp][] = [
  [['database'], /\b(prisma|db|pool|knex|sequelize|getRepository|Repository|\.query\(|\.objects\.|session\.(query|add|execute|get)|\.find(One|Many|Unique)?\(|collection\(|\.insert|\.select\(|\.from\(|sql`|\.exec\()/],
  [['cache'], /\bredis\b|\bcache\.(get|set)|\bcached?\b/i],
  [['queue', 'stream'], /\b(queue|producer|publish|sendMessage|\.send\(|channel\.|\.add\(|\.delay\(|apply_async|emit\()/],
  [['storage'], /\b(s3|putObject|getObject|upload|bucket|blob)/i],
  [['search'], /\b(search|index)\(/],
];

export function analyzeCode(files: RepoFiles, model: RepoModel, allPaths: string[]): void {
  // ── languages
  const counts = new Map<string, number>();
  for (const p of allPaths) {
    if (isTest(p)) continue;
    const l = LANG[extOf(p)];
    if (l) counts.set(l, (counts.get(l) ?? 0) + 1);
  }
  model.summary.languages = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name, n]) => ({ name, files: n }));

  // ── units → components
  const units = readUnits(files, model);
  const prismaProvider = files.paths.filter((p) => extOf(p) === 'prisma').map((p) => /datasource\s+\w+\s*\{[^}]*provider\s*=\s*"(\w+)"/.exec(files.read(p) ?? '')?.[1]).find(Boolean);
  const unitComp = new Map<Unit, Component>();
  const fwSeen = new Set<string>();
  for (const u of units) {
    const fws = FRAMEWORKS.filter(([re]) => u.deps.some((d) => re.test(d)));
    for (const [, name] of fws) if (!fwSeen.has(name)) { fwSeen.add(name); model.summary.frameworks.push({ name, evidence: [{ file: u.manifest, line: lineOf(files.read(u.manifest) ?? '', name === 'MCP server' ? '@modelcontextprotocol' : name.toLowerCase().split(/[ .]/)[0]) }] }); }
    const hasServer = fws.find(([, , t]) => t === 'service');
    const hasWeb = fws.find(([, , t]) => t === 'web');
    const worker = fws.find(([, , t]) => t === 'worker');
    const wrangler = files.paths.includes(joinPath(u.dir, 'wrangler.toml'));
    const managePy = files.paths.includes(joinPath(u.dir, 'manage.py'));
    // a component library (React but no app tooling or scripts to run it) is a library, not a web app
    const runnable = Object.keys(u.scripts).some((k) => /^(dev|start|serve|build|preview)$/.test(k)) || fws.some(([, n]) => ['Next.js', 'Nuxt', 'Remix', 'SvelteKit', 'Astro', 'Vite', 'Angular'].includes(n));
    const iac = u.deps.some((d) => /^(aws-cdk-lib|@aws-cdk\/core|@pulumi\/pulumi|cdktf)$/.test(d));
    let type: ComponentType = iac ? 'library' : hasServer ? 'service' : hasWeb && runnable ? 'web' : worker ? 'worker' : u.bin ? 'cli' : managePy ? 'service' : 'library';
    if (wrangler) type = 'function';
    if (type === 'service' && nameKind(baseOf(u.dir) || u.name) === 'worker') type = 'worker';
    const tech = iac ? `${u.language} / infrastructure as code` : [u.language, (hasServer ?? hasWeb ?? worker)?.[1]].filter(Boolean).join(' / ') + (wrangler ? ' (Cloudflare Worker)' : '');
    // already declared by compose (build context) or k8s (same name): enrich, don't duplicate
    const existing = model.components.find((c) => (c.runtime === 'compose' && c.path !== undefined && (c.path === u.dir || (c.path === '.' && !u.dir))) || c.name === baseOf(u.dir) || c.name === u.name);
    const ev: Evidence[] = [{ file: u.manifest }];
    if (existing) {
      existing.tech = existing.tech === 'built from source' || !existing.tech ? tech : existing.tech;
      existing.path ??= u.dir;
      if (existing.type === 'service' && type !== 'library') existing.type = type === 'cli' ? 'service' : type;
      existing.evidence.push(...ev);
      unitComp.set(u, existing);
      continue;
    }
    const c: Component = { id: `app-${slug(baseOf(u.dir) || u.name)}`, name: humanUnit(u), type, tech, path: u.dir, runtime: 'code', evidence: ev, confidence: 0.85 };
    if (model.components.some((x) => x.id === c.id)) c.id = `${c.id}-${model.components.length}`;
    model.components.push(c);
    unitComp.set(u, c);
  }

  // ── a web app that also ships a command line (package.json "bin") is two containers
  for (const [u, comp] of [...unitComp]) {
    if (!u.bin || comp.type !== 'web') continue;
    const id = `${comp.id}-cli`;
    if (model.components.some((c) => c.id === id)) continue;
    model.components.push({ id, name: `${u.binName ?? comp.name} CLI`, type: 'cli', tech: `${u.language} / Node.js CLI`, path: u.dir, runtime: 'code', evidence: [{ file: u.manifest, line: lineOf(files.read(u.manifest) ?? '', '"bin"') }], confidence: 0.85 });
  }

  // ── where each unit is deployed, when a deploy file says so
  const deployTo = (u: Unit | undefined, where: string, ev: Evidence): void => {
    const c = u ? unitComp.get(u) : undefined;
    if (!c || c.deployedTo) return;
    c.deployedTo = where;
    c.evidence.push(ev);
  };
  for (const p of files.paths) {
    const b = baseOf(p).toLowerCase();
    const dir = dirOf(p);
    const text = files.read(p) ?? '';
    if (b === 'wrangler.toml' || b === 'wrangler.jsonc' || b === 'wrangler.json') {
      const pages = /pages_build_output_dir\W+([\w./-]+)/.exec(text);
      if (pages) deployTo(owner(units, joinPath(dir, pages[1])), 'Cloudflare Pages', { file: p, line: lineAt(text, pages.index) });
      else deployTo(owner(units, joinPath(dir, 'x')), 'Cloudflare Workers', { file: p });
    } else if (b === 'vercel.json') deployTo(owner(units, joinPath(dir, 'x')) ?? units.find((u) => unitComp.get(u)?.type === 'web'), 'Vercel', { file: p });
    else if (b === 'netlify.toml') deployTo(owner(units, joinPath(dir, 'x')) ?? units.find((u) => unitComp.get(u)?.type === 'web'), 'Netlify', { file: p });
    else if (b === 'fly.toml') deployTo(owner(units, joinPath(dir, 'x')), 'Fly.io', { file: p });
    else if (b === 'procfile') deployTo(owner(units, joinPath(dir, 'x')), 'Heroku', { file: p });
    else if (b === 'render.yaml') deployTo(owner(units, joinPath(dir, 'x')), 'Render', { file: p });
    else if (b === 'app.yaml' && /^runtime:/m.test(text)) deployTo(owner(units, joinPath(dir, 'x')), 'Google App Engine', { file: p });
    else if (b.endsWith('.service') && /ExecStart=/.test(text)) {
      const exec = /ExecStart=(.*)/.exec(text)!;
      const u = units.find((x) => x.dir && (exec[1].includes(baseOf(x.dir)) || exec[1].includes(x.name))) ?? units.find((x) => x.dir && b.includes(baseOf(x.dir)));
      deployTo(u, 'VM (systemd)', { file: p, line: lineAt(text, exec.index) });
    }
  }

  // ── entry points
  for (const u of units) {
    const add = (name: string, kind: string, ev: Evidence): void => { if (!model.summary.entryPoints.some((e) => e.name === name)) model.summary.entryPoints.push({ name, kind, evidence: [ev] }); };
    if (u.main) add(joinPath(u.dir, u.main), 'main', { file: u.manifest });
    for (const s of ['start', 'dev', 'serve']) if (u.scripts[s]) { add(`${u.name}: npm run ${s}`, 'script', { file: u.manifest, line: lineOf(files.read(u.manifest) ?? '', `"${s}"`) }); break; }
  }
  for (const p of files.paths) {
    if (isTest(p)) continue;
    const b = baseOf(p).toLowerCase();
    const text = files.read(p) ?? '';
    if (b.startsWith('dockerfile') || b.endsWith('.dockerfile')) {
      const cmd = /^\s*(CMD|ENTRYPOINT)\s+(.+)$/m.exec(text);
      if (cmd) model.summary.entryPoints.push({ name: `${p}: ${cmd[2].slice(0, 60)}`, kind: 'container', evidence: [{ file: p, line: lineAt(text, cmd.index) }] });
    } else if (b === 'manage.py' || (extOf(p) === 'py' && /if\s+__name__\s*==\s*['"]__main__['"]/.test(text) && model.summary.entryPoints.length < 24)) {
      model.summary.entryPoints.push({ name: p, kind: 'python', evidence: [{ file: p, line: lineOf(text, '__main__') }] });
    } else if (extOf(p) === 'go' && /^package main\b/m.test(text) && /func main\(\)/.test(text)) {
      model.summary.entryPoints.push({ name: p, kind: 'go', evidence: [{ file: p, line: lineOf(text, 'func main()') }] });
    } else if (b === 'wrangler.toml') {
      const main = /^main\s*=\s*"([^"]+)"/m.exec(text);
      if (main) model.summary.entryPoints.push({ name: joinPath(dirOf(p), main[1]), kind: 'worker', evidence: [{ file: p, line: lineAt(text, main.index) }] });
    }
  }

  // ── what each unit talks to
  const storeFor = (t: Talk, from: Component, ev: Evidence): Component => {
    const declared = model.components.find((c) => c !== from && c.runtime !== 'code' && c.type !== 'service' && c.type !== 'web' && c.type !== 'worker' && (c.tech ?? '').toLowerCase().includes(t.key))
      ?? model.components.find((c) => c.id === `ext-${t.key}`);
    if (declared) return declared;
    const c: Component = { id: `ext-${t.key}`, name: t.tech, type: t.type, tech: t.tech, runtime: t.type === 'external' ? undefined : 'code', evidence: [ev], confidence: 0.6 };
    model.components.push(c);
    return c;
  };
  for (const [u, comp] of unitComp) {
    if (comp.type === 'library' && !u.deps.some((d) => DEP_TALKS.some(([re]) => re.test(d)))) continue;
    const manifestText = files.read(u.manifest) ?? '';
    const talks: Talk[] = [];
    for (const d of u.deps) for (const [re, t] of DEP_TALKS) if (re.test(d)) talks.push(t);
    if (u.deps.some((d) => /^(@prisma\/client|prisma)$/.test(d)) && prismaProvider && PRISMA_PROVIDER[prismaProvider]) talks.push(PRISMA_PROVIDER[prismaProvider]);
    if (u.deps.includes('django')) {
      const settings = files.paths.find((p) => inDir(p, u.dir) && /settings(\/\w+)?\.py$/.test(p));
      const engine = settings ? /ENGINE['"]?\s*:\s*['"]django\.db\.backends\.(\w+)/.exec(files.read(settings) ?? '')?.[1] : undefined;
      if (engine === 'postgresql') talks.push(DEP_TALKS[0][1]);
      else if (engine === 'mysql') talks.push(DEP_TALKS[1][1]);
      else if (engine === 'sqlite3') talks.push(DEP_TALKS[2][1]);
    }
    const seenKeys = new Set<string>();
    for (const t of talks) {
      if (seenKeys.has(t.key)) continue;
      seenKeys.add(t.key);
      const ev: Evidence = { file: u.manifest, line: lineOf(manifestText, t.key === 'postgres' ? /"pg"|psycopg|asyncpg|postgres|lib\/pq|pgx|prisma|django/ : t.key) };
      const store = storeFor(t, comp, ev);
      if (model.relations.some((r) => r.from === comp.id && r.to === store.id)) continue;
      model.relations.push({ from: comp.id, to: store.id, kind: t.type === 'database' ? 'reads' : t.type === 'queue' || t.type === 'stream' ? 'publishes' : t.type === 'external' ? 'calls' : 'uses', label: t.label, evidence: [ev], confidence: 0.7 });
    }
  }
  // external HTTP APIs named in source
  for (const p of files.paths) {
    if (!CODE_EXT.has(extOf(p)) || isTest(p)) continue;
    const text = files.read(p) ?? '';
    for (const m of text.matchAll(HTTP_CALL)) {
      const host = m[2].toLowerCase();
      if (IGNORE_HOSTS.test(host) || !host.includes('.')) continue;
      const unit = owner(units, p);
      const from = unit ? unitComp.get(unit) : undefined;
      if (!from) continue;
      // a host an SDK dependency already named (api.stripe.com and `stripe`) is that same system
      const known = model.components.find((c) => c.type === 'external' && c.id.startsWith('ext-') && host.split('.').includes(c.id.slice(4)));
      const id = known?.id ?? `ext-${slug(host)}`;
      const ev: Evidence = { file: p, line: lineAt(text, m.index ?? 0) };
      if (known) known.evidence.push(ev);
      else if (!model.components.some((c) => c.id === id)) model.components.push({ id, name: hostName(host), type: 'external', tech: host, evidence: [ev], confidence: 0.7 });
      if (!model.relations.some((r) => r.from === from.id && r.to === id)) model.relations.push({ from: from.id, to: id, kind: 'calls', label: 'HTTPS', evidence: [ev], confidence: 0.7 });
    }
  }
  // service → service over HTTP between units: an env/default URL naming another component's host is handled by compose/k8s

  // ── routes: where a handler is mounted (`app.use('/orders', ordersRouter)`) prefixes its paths
  const mounts = new Map<string, string>();
  for (const p of files.paths) {
    if (!CODE_EXT.has(extOf(p)) || isTest(p)) continue;
    for (const m of (files.read(p) ?? '').matchAll(/\.(?:use|register|route)\(\s*['"`](\/[^'"`]*)['"`]\s*,\s*(\w+)/g)) mounts.set(m[2], m[1]);
  }
  const routes: Route[] = [];
  for (const p of files.paths) {
    if (!CODE_EXT.has(extOf(p)) || isTest(p) || routes.length > 400) continue;
    const text = files.read(p) ?? '';
    if (!/\.(get|post|put|patch|delete|route|GET|POST|HandleFunc)\(|@(Get|Post|Put|Delete|Patch)\(|\bpath\(/.test(text)) continue;
    const isDjangoUrls = /urls\.py$/.test(p);
    const prefix = /@Controller\(\s*['"`]([^'"`]*)['"`]/.exec(text)?.[1];
    const unit = owner(units, p);
    const comp = unit ? unitComp.get(unit) : undefined;
    const found: { method: string; path: string; at: number; handler?: string }[] = [];
    for (const { re, m, p: pi } of ROUTE_RES) {
      if (re.source.startsWith('\\bpath') && !isDjangoUrls) continue;
      for (const x of text.matchAll(re)) {
        let method = m ? (x[m] ?? 'GET').toUpperCase() : 'ANY';
        if (method === 'HANDLEFUNC' || method === 'HANDLE' || method === 'ALL') method = 'ANY';
        let path = x[pi] ?? '';
        if (re.source.startsWith('@(Get')) path = `/${[prefix, path].filter(Boolean).join('/')}`;
        else if (pi === 3) { const mount = mounts.get(x[1]); if (mount && mount !== '/') path = `${mount}${path === '/' ? '' : path}`; }
        if (!path.startsWith('/')) path = `/${path}`;
        path = path.replace(/\/+/g, '/');
        found.push({ method, path, at: x.index ?? 0, ...(isDjangoUrls ? { handler: x[2] } : {}) });
      }
    }
    found.sort((a, b) => a.at - b.at);
    for (const [i, r] of found.entries()) {
      if (routes.some((x) => x.method === r.method && x.path === r.path && x.component === comp?.id)) continue;
      // what the handler touches: its own body (up to the next route), or for Django the view function it names
      let body = text.slice(r.at, found[i + 1]?.at ?? Math.min(text.length, r.at + 2500));
      if (r.handler && unit) body = viewBody(files, unit, r.handler.split('.').pop()!) ?? body;
      const touched = touches(body, comp, model);
      routes.push({ method: r.method, path: r.path, ...(comp ? { component: comp.id } : {}), ...(touched.length ? { touches: touched } : {}), evidence: [{ file: p, line: lineAt(text, r.at) }] });
    }
  }
  model.routes.push(...routes);

  // ── modules: workspace packages, or the top folders of the one unit
  buildModules(files, model, units);
}

function humanUnit(u: Unit): string {
  const base = (u.name.split('/').pop() ?? u.name).replace(/[-_]+/g, ' ');
  return base.charAt(0).toUpperCase() + base.slice(1);
}

function owner(units: Unit[], p: string): Unit | undefined {
  let best: Unit | undefined;
  for (const u of units) if (inDir(p, u.dir) && (!best || u.dir.length > best.dir.length)) best = u;
  return best;
}

/** The body of a Python view function `def name(` in the unit. */
function viewBody(files: RepoFiles, unit: Unit, name: string): string | undefined {
  for (const p of files.paths) {
    if (!inDir(p, unit.dir) || extOf(p) !== 'py') continue;
    const text = files.read(p) ?? '';
    const m = new RegExp(`^(\\s*)(?:async\\s+)?def\\s+${name}\\s*\\(`, 'm').exec(text);
    if (!m) continue;
    const rest = text.slice(m.index + m[0].length);
    const next = new RegExp(`^${m[1]}(?:async\\s+)?(?:def|class)\\s`, 'm').exec(rest);
    return rest.slice(0, next ? next.index : 3000);
  }
  return undefined;
}

/** The stores, queues and APIs (linked to the component) a handler's code talks to. */
function touches(body: string, comp: Component | undefined, model: RepoModel): string[] {
  if (!comp) return [];
  const linked = model.relations.filter((r) => r.from === comp.id).map((r) => model.components.find((c) => c.id === r.to)).filter((c): c is Component => !!c && c.type !== 'service' && c.type !== 'web');
  const out: string[] = [];
  for (const c of linked) {
    const rule = TOUCH.find(([types]) => types.includes(c.type));
    const hit = c.type === 'external'
      ? new RegExp(`${(c.name).split(/[ .]/)[0]}|${(c.tech ?? '').split(/[ .]/)[0] || '^$'}`, 'i').test(body) && /fetch|axios|requests\.|httpx|http|\.create\(|client/i.test(body)
      : rule?.[1].test(body) ?? false;
    if (hit && !out.includes(c.id)) out.push(c.id);
  }
  return out;
}

/** The top folders of one source root as module nodes. */
function dirNodes(code: string[], root: string, idPrefix: string): ModuleNode[] {
  const srcRoot = ['src', 'app', 'lib', 'pkg', 'internal', ''].map((d) => joinPath(root, d)).find((d) => code.some((p) => inDir(p, d) && dirOf(p) !== d)) ?? root;
  const tops = new Map<string, number>();
  for (const p of code) {
    if (!inDir(p, srcRoot)) continue;
    const rest = srcRoot ? p.slice(srcRoot.length + 1) : p;
    if (!rest.includes('/')) continue;
    const top = rest.split('/')[0];
    tops.set(top, (tops.get(top) ?? 0) + 1);
  }
  return [...tops].map(([t, n]) => ({ id: `mod-${idPrefix}${slug(t)}`, name: t, path: joinPath(srcRoot, t), kind: 'dir' as const, files: n, evidence: [{ file: joinPath(srcRoot, t) }] }));
}

/** Import edges between `nodes` (by folder), counted, with a few examples as evidence. */
function importEdges(files: RepoFiles, code: string[], nodes: ModuleNode[], units: Unit[]): ModuleEdge[] {
  const ownerOf = (p: string): ModuleNode | undefined => {
    let best: ModuleNode | undefined;
    for (const n of nodes) if (inDir(p, n.path) && (!best || n.path.length > best.path.length)) best = n;
    return best;
  };
  const byPkgName = new Map(units.map((u) => [u.name, nodes.find((n) => n.path === u.dir)]));
  const edges = new Map<string, ModuleEdge>();
  for (const p of code) {
    const from = ownerOf(p);
    if (!from) continue;
    const text = files.read(p) ?? '';
    const specs: { spec: string; at: number }[] = [];
    for (const m of text.matchAll(/(?:import\s[^'"]*?from\s*|import\s*\(\s*|require\(\s*|export\s[^'"]*?from\s*)['"]([^'"]+)['"]/g)) specs.push({ spec: m[1], at: m.index ?? 0 });
    if (extOf(p) === 'py') for (const m of text.matchAll(/^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))/gm)) specs.push({ spec: `py:${m[1] ?? m[2]}`, at: m.index ?? 0 });
    for (const { spec, at } of specs) {
      let to: ModuleNode | undefined;
      if (spec.startsWith('.')) to = ownerOf(joinPath(dirOf(p), spec));
      else if (spec.startsWith('py:')) {
        const parts = spec.slice(3).split('.');
        to = nodes.find((n) => baseOf(n.path) === parts[0] || n.name === parts[0]);
      } else {
        const pkg = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
        to = byPkgName.get(pkg);
      }
      if (!to || to === from) continue;
      const k = `${from.id}>${to.id}`;
      const e = edges.get(k) ?? { from: from.id, to: to.id, count: 0, evidence: [] };
      e.count++;
      if (e.evidence.length < 3) e.evidence.push({ file: p, line: lineAt(text, at) });
      edges.set(k, e);
    }
  }
  return [...edges.values()].sort((a, b) => b.count - a.count);
}

/**
 * Two levels: the workspace packages (when there are several), and the top
 * folders of the main package (the largest, when it is big enough to have
 * an inside worth drawing).
 */
function buildModules(files: RepoFiles, model: RepoModel, units: Unit[]): void {
  const code = files.paths.filter((p) => CODE_EXT.has(extOf(p)) && !isTest(p));
  const trim = (ns: ModuleNode[]): ModuleNode[] => ns.filter((n) => n.files > 0).sort((a, b) => b.files - a.files).slice(0, 24);
  if (units.length >= 2) {
    const ws = trim(units.map((u) => ({ id: `mod-${slug(u.dir || u.name)}`, name: humanUnit(u), path: u.dir, kind: 'workspace' as const, language: u.language, files: code.filter((p) => owner(units, p) === u).length, evidence: [{ file: u.manifest }] })));
    model.modules.nodes.push(...ws);
    if (ws.length >= 2) model.modules.edges.push(...importEdges(files, code, ws, units));
    const main = [...units].sort((a, b) => code.filter((p) => owner(units, p) === b).length - code.filter((p) => owner(units, p) === a).length)[0];
    const mine = code.filter((p) => owner(units, p) === main);
    if (mine.length >= 40) {
      const dirs = trim(dirNodes(mine, main.dir, `${slug(main.dir || main.name)}--`));
      if (dirs.length >= 3) { model.modules.nodes.push(...dirs); model.modules.edges.push(...importEdges(files, mine, dirs, [])); }
    }
    return;
  }
  const dirs = trim(dirNodes(code, units[0]?.dir ?? '', ''));
  model.modules.nodes.push(...dirs);
  if (dirs.length >= 2) model.modules.edges.push(...importEdges(files, code, dirs, units));
}
