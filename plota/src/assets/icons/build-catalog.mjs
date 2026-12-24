/**
 * Build the curated icon catalogue.
 *
 *   node src/assets/icons/build-catalog.mjs
 *
 * Reads the three icon packages (dev dependencies only — nothing from them is
 * imported at runtime), keeps just the glyphs this document family needs, and
 * writes `catalog.ts` with optimised inline SVG strings.
 *
 * Keeping the generator in-tree means the catalogue can be regenerated when the
 * upstream packages are bumped, without ever pulling a 5 000-icon barrel into
 * the bundle.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');

const LUCIDE = resolve(root, 'node_modules/lucide-static/icons');
const TABLER = resolve(root, 'node_modules/@tabler/icons/icons/outline');
const SIMPLE = resolve(root, 'node_modules/simple-icons/icons');

/** [file, display name, extra tags] */
const lucide = [
  // cloud / compute
  ['cloud', 'Cloud', 'cloud sky hosted'],
  ['cloud-upload', 'Cloud upload', 'cloud sync push'],
  ['cloud-download', 'Cloud download', 'cloud sync pull'],
  ['cloud-off', 'Cloud offline', 'cloud offline disconnected'],
  ['cloud-cog', 'Cloud service', 'cloud gear service'],
  ['server', 'Server', 'server host rack backend'],
  ['server-cog', 'Server config', 'server gear configure'],
  ['hard-drive', 'Disk', 'disk drive storage'],
  ['cpu', 'CPU', 'cpu processor soc chip compute'],
  ['microchip', 'Microcontroller', 'mcu chip silicon embedded'],
  ['container', 'Container', 'container docker pod'],
  ['boxes', 'Cluster', 'cluster nodes fleet'],
  ['layers', 'Layers', 'layers stack tier'],
  ['component', 'Component', 'component module block'],
  // data
  ['database', 'Database', 'database db store sql'],
  ['database-zap', 'DB event', 'database event stream'],
  ['archive', 'Archive', 'archive cold storage'],
  ['folder-lock', 'Secure folder', 'folder secure encrypted'],
  ['file', 'File', 'file document blank'],
  ['file-text', 'Document', 'file document text spec'],
  ['file-check', 'Approved file', 'file approved signed check'],
  ['file-warning', 'File warning', 'file warning issue'],
  ['file-lock', 'Encrypted file', 'file encrypted sealed'],
  ['clipboard-list', 'Checklist', 'clipboard checklist procedure'],
  ['clipboard-check', 'Signed off', 'clipboard approved signoff'],
  // device / IoT
  ['smartphone', 'Phone', 'phone mobile handset device'],
  ['laptop', 'Laptop', 'laptop computer device'],
  ['monitor-smartphone', 'Config app', 'app companion device'],
  ['router', 'Router', 'router gateway network'],
  ['radio', 'Radio', 'radio rf transmit broadcast'],
  ['radio-tower', 'Tower', 'tower mast antenna basestation'],
  ['satellite-dish', 'Satcom', 'satellite dish downlink'],
  ['antenna', 'Antenna', 'antenna aerial signal'],
  ['plug-zap', 'Power on', 'power energise boot'],
  ['power', 'Power', 'power switch on off'],
  ['bluetooth', 'Bluetooth', 'bluetooth ble pairing'],
  ['qr-code', 'QR code', 'qr code label serial'],
  ['tag', 'Tag', 'tag label identifier'],
  ['thermometer', 'Sensor', 'sensor temperature telemetry'],
  ['activity', 'Telemetry', 'telemetry heartbeat health'],
  // network
  ['network', 'Network', 'network topology mesh'],
  ['wifi', 'Wi-Fi', 'wifi wireless wlan'],
  ['wifi-off', 'Wi-Fi off', 'wifi offline no signal'],
  ['signal', 'Signal', 'signal strength cellular'],
  ['globe', 'Internet', 'globe internet world public'],
  ['workflow', 'Workflow', 'workflow pipeline sequence'],
  ['arrow-down-up', 'Sync', 'sync updown transfer'],
  ['route', 'Route', 'route path itinerary'],
  // security
  ['lock', 'Lock', 'lock secure closed'],
  ['unlock', 'Unlock', 'unlock open'],
  ['shield', 'Shield', 'shield protection security'],
  ['shield-check', 'Shield verified', 'shield verified assured'],
  ['shield-alert', 'Shield alert', 'shield risk threat'],
  ['key', 'Key', 'key credential secret'],
  ['key-round', 'Private key', 'key private secret pki'],
  ['fingerprint', 'Identity', 'identity biometric attestation'],
  ['badge-check', 'Certificate', 'certificate verified trusted'],
  ['stamp', 'Signature', 'signature seal sign'],
  ['file-signature', 'Signed doc', 'signed document signature'],
  ['siren', 'Incident', 'incident alarm siren'],
  // people
  ['user', 'User', 'user person account'],
  ['users', 'Team', 'team users group'],
  ['user-cog', 'Administrator', 'admin operator root'],
  ['user-round-cog', 'Technician', 'technician engineer maintainer'],
  ['hard-hat', 'Field engineer', 'engineer installer field ppe'],
  ['headset', 'Support', 'support helpdesk service'],
  ['building-2', 'Organisation', 'organisation company office'],
  // industry / logistics
  ['factory', 'Factory', 'factory plant manufacturing'],
  ['warehouse', 'Warehouse', 'warehouse depot stock'],
  ['truck', 'Truck', 'truck delivery shipping'],
  ['package', 'Package', 'package parcel unit'],
  ['package-check', 'Package accepted', 'package accepted received'],
  ['package-open', 'Unboxing', 'package open unbox install'],
  ['boxes', 'Inventory', 'inventory stock boxes'],
  ['trash-2', 'Dispose', 'dispose decommission scrap'],
  // process / control
  ['settings', 'Settings', 'settings gear configure'],
  ['cog', 'Gear', 'gear cog mechanism'],
  ['sliders-horizontal', 'Parameters', 'parameters tuning config'],
  ['wrench', 'Maintenance', 'maintenance repair tool'],
  ['play', 'Start', 'start run execute'],
  ['refresh-cw', 'Retry', 'retry refresh reload'],
  ['rotate-ccw', 'Rollback', 'rollback revert undo'],
  ['timer', 'Timer', 'timer timeout countdown'],
  ['clock', 'Clock', 'clock time schedule'],
  ['calendar-clock', 'Scheduled', 'schedule calendar planned'],
  ['circle-check', 'Check', 'check ok pass success'],
  ['circle-x', 'Fail', 'fail reject error'],
  ['circle-alert', 'Alert', 'alert warning caution'],
  ['triangle-alert', 'Warning', 'warning hazard caution'],
  ['octagon-alert', 'Critical', 'critical severe stop'],
  ['info', 'Info', 'info note detail'],
  ['flag', 'Milestone', 'milestone flag gate'],
  ['list-checks', 'Test plan', 'test plan atp checklist'],
  ['search', 'Inspect', 'inspect search audit'],
  ['zap', 'Trigger', 'trigger event fast'],
  ['brain-circuit', 'Model', 'model ai inference'],
  ['terminal', 'Console', 'console cli shell'],
  ['code', 'Code', 'code source software'],
  ['link', 'Link', 'link reference bind'],
  // charts
  ['chart-column', 'Bar chart', 'chart bar metrics'],
  ['chart-line', 'Line chart', 'chart line trend'],
  ['trending-up', 'Trend up', 'trend up growth'],
  // aircraft / geo
  ['plane', 'Aircraft', 'aircraft plane airline flight'],
  ['plane-takeoff', 'Departure', 'aircraft takeoff departure'],
  ['plane-landing', 'Arrival', 'aircraft landing arrival'],
  ['map-pin', 'Location', 'location site position'],
  ['map', 'Map', 'map geography region'],
  ['orbit', 'Orbit', 'orbit lifecycle revolve'],
  ['armchair', 'Seat', 'seat cabin ife passenger'],
];

const tabler = [
  ['device-imac-cog', 'Ground station', 'ground station terminal operator'],
  ['device-sd-card', 'SD card', 'sdcard storage removable'],
  ['circuit-battery', 'Power rail', 'circuit power rail'],
  ['circuit-motor', 'Actuator', 'actuator motor drive'],
  ['building-factory-2', 'Production line', 'production line factory'],
  ['building-warehouse', 'Depot', 'depot warehouse store'],
  ['building-broadcast-tower', 'Broadcast tower', 'tower broadcast mast'],
  ['certificate', 'Certificate', 'certificate x509 credential pki'],
  ['certificate-off', 'Certificate revoked', 'certificate revoked crl'],
  ['license', 'Licence', 'licence permit approval'],
  ['shield-lock', 'Secure boot', 'shield lock secureboot'],
  ['shield-checkered', 'Assurance', 'assurance conformance shield'],
  ['lock-access', 'Access control', 'access control permission'],
  ['key-off', 'Key revoked', 'key revoked disabled'],
  ['password', 'Secret', 'secret password credential'],
  ['hexagon-letter-h', 'HSM', 'hsm secure element enclave'],
  ['cpu-2', 'Secure element', 'secure element tpm chip'],
  ['topology-star-3', 'Star topology', 'topology star hub'],
  ['topology-ring', 'Ring topology', 'topology ring loop'],
  ['topology-complex', 'Mesh topology', 'topology mesh complex'],
  ['access-point', 'Access point', 'access point ap wifi'],
  ['access-point-off', 'AP offline', 'ap offline unavailable'],
  ['plug-connected', 'Connected', 'connected plugged link'],
  ['plug-connected-x', 'Disconnected', 'disconnected unplugged'],
  ['api', 'API', 'api interface endpoint'],
  ['webhook', 'Webhook', 'webhook callback event'],
  ['cloud-data-connection', 'Cloud link', 'cloud connection uplink'],
  ['cloud-computing', 'Cloud compute', 'cloud compute workload'],
  ['server-2', 'Server rack', 'server rack datacentre'],
  ['sitemap', 'Sitemap', 'sitemap structure hierarchy'],
  ['git-pull-request', 'Pull request', 'pull request review'],
  ['versions', 'Versions', 'versions revisions history'],
  ['package-export', 'Release', 'release export publish'],
  ['packages', 'Bundle', 'bundle packages artefacts'],
  ['transform', 'Transform', 'transform convert map'],
  ['checkup-list', 'Acceptance test', 'acceptance test atp checklist'],
  ['clipboard-data', 'Test record', 'test record data evidence'],
  ['report-analytics', 'Report', 'report analytics summary'],
  ['gauge', 'Performance', 'performance gauge rate'],
  ['adjustments', 'Tuning', 'tuning adjust sliders'],
  ['tools', 'Toolset', 'tools kit workshop'],
  ['settings-automation', 'Rework', 'rework fix adjust'],
  ['replace', 'Replace', 'replace swap exchange'],
  ['trash-x', 'Decommission', 'decommission destroy purge'],
  ['history-toggle', 'Lifecycle', 'lifecycle history state'],
  ['refresh-alert', 'Rotation due', 'rotation renew due'],
  ['clock-exclamation', 'Expiry', 'expiry expired deadline'],
  ['plane-inflight', 'In flight', 'aircraft inflight cruise'],
  ['plane-departure', 'Line fit', 'aircraft departure linefit'],
  ['plane-arrival', 'Retrofit', 'aircraft arrival retrofit'],
  ['building-airport', 'Airport', 'airport terminal station'],
  ['engine', 'Engine', 'engine propulsion mechanical'],
  ['armchair', 'Cabin seat', 'seat cabin passenger'],
  ['users-group', 'Working group', 'group committee stakeholders'],
  ['user-shield', 'Security officer', 'security officer role'],
  ['id-badge-2', 'Badge', 'badge identity pass'],
  ['bell-ringing', 'Escalation', 'escalation alarm ring'],
  ['flag-3', 'Decision point', 'decision flag gate'],
  ['square-check', 'Done', 'done complete check'],
  ['progress-check', 'In progress', 'progress ongoing wip'],
];

/** Brand marks — CC0, used sparingly for third-party platforms. */
const simple = [
  // Google Cloud: the only one of the three hyperscalers whose *service* marks
  // are still in Simple Icons (CC0). AWS and Azure were withdrawn from the set
  // — `cloudMarks.ts` explains what stands in for them and why.
  ['googlecloud', 'Google Cloud', 'gcp google cloud'],
  ['googlebigquery', 'BigQuery', 'gcp bigquery analytics warehouse sql'],
  ['googlecloudstorage', 'Cloud Storage', 'gcp storage bucket object gcs'],
  ['googlecloudspanner', 'Cloud Spanner', 'gcp spanner database sql'],
  ['googlepubsub', 'Pub/Sub', 'gcp pubsub pub sub queue topic messaging'],
  ['firebase', 'Firebase', 'firebase firestore gcp google realtime'],
  ['docker', 'Docker', 'docker container'],
  ['kubernetes', 'Kubernetes', 'kubernetes k8s orchestration'],
  ['terraform', 'Terraform', 'terraform iac provisioning'],
  ['ansible', 'Ansible', 'ansible automation config'],
  ['linux', 'Linux', 'linux os kernel'],
  ['arm', 'Arm', 'arm cortex silicon'],
  ['espressif', 'Espressif', 'esp32 espressif mcu'],
  ['raspberrypi', 'Raspberry Pi', 'raspberrypi sbc board'],
  ['nordicsemiconductor', 'Nordic', 'nordic nrf ble'],
  ['eclipsemosquitto', 'MQTT broker', 'mqtt mosquitto broker'],
  ['apachekafka', 'Kafka', 'kafka stream broker'],
  ['redis', 'Redis', 'redis cache kv'],
  ['postgresql', 'PostgreSQL', 'postgres sql database'],
  ['mongodb', 'MongoDB', 'mongo nosql database'],
  ['influxdb', 'InfluxDB', 'influx timeseries database'],
  ['grafana', 'Grafana', 'grafana dashboard metrics'],
  ['prometheus', 'Prometheus', 'prometheus metrics scrape'],
  ['opentelemetry', 'OpenTelemetry', 'otel tracing observability'],
  ['github', 'GitHub', 'github repository scm'],
  ['gitlab', 'GitLab', 'gitlab repository ci'],
  ['jenkins', 'Jenkins', 'jenkins ci build'],
  ['githubactions', 'GitHub Actions', 'actions ci pipeline'],
  ['sonarqubeserver', 'SonarQube', 'sonar static analysis quality'],
  ['openssl', 'OpenSSL', 'openssl tls crypto'],
  ['letsencrypt', "Let's Encrypt", 'letsencrypt acme certificate'],
  ['keycloak', 'Keycloak', 'keycloak iam sso'],
  ['vault', 'Vault', 'vault secrets hashicorp'],
  ['python', 'Python', 'python language'],
  ['rust', 'Rust', 'rust language'],
  ['android', 'Android', 'android mobile os'],
  ['bluetooth', 'Bluetooth SIG', 'bluetooth ble brand'],
  ['wireguard', 'WireGuard', 'wireguard vpn tunnel'],
];

// ── svg normalisation ───────────────────────────────────────────────
function optimise(raw, { brand } = {}) {
  let s = raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?xml[\s\S]*?\?>/g, '')
    .replace(/<title>[\s\S]*?<\/title>/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const open = s.match(/<svg\b([^>]*)>/i);
  if (!open) throw new Error('no <svg> root');
  const attrs = open[1];
  const vbMatch = attrs.match(/viewBox="([^"]+)"/i);
  const viewBox = vbMatch ? vbMatch[1] : '0 0 24 24';
  let inner = s.slice(open.index + open[0].length, s.lastIndexOf('</svg>')).trim();

  // Tabler ships a transparent 24×24 hit rect as the first path; drop it.
  inner = inner.replace(/<path stroke="none" d="M0 0h24v24H0z" fill="none"\s*\/>/g, '');
  inner = inner.replace(/\s+/g, ' ').replace(/ >/g, '>').trim();

  const shell = brand
    ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" fill="currentColor">`
    : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" fill="none" ` +
      `stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">`;
  return `${shell}${inner}</svg>`;
}

function collect(dir, list, set, brand) {
  const out = [];
  const missing = [];
  const seen = new Set();
  for (const [file, name, tags] of list) {
    const id = `${set}:${file}`;
    if (seen.has(id)) continue;
    const p = resolve(dir, `${file}.svg`);
    if (!existsSync(p)) { missing.push(file); continue; }
    seen.add(id);
    out.push({
      id,
      name,
      set,
      tags: [...new Set(`${name} ${tags} ${file.replace(/-/g, ' ')}`.toLowerCase().split(/\s+/))]
        .filter((t) => t.length > 1),
      svg: optimise(readFileSync(p, 'utf8'), { brand }),
    });
  }
  return { out, missing };
}

const a = collect(LUCIDE, lucide, 'lucide', false);
const b = collect(TABLER, tabler, 'tabler', false);
const c = collect(SIMPLE, simple, 'simple', true);

const missing = [...a.missing.map((m) => `lucide/${m}`), ...b.missing.map((m) => `tabler/${m}`),
  ...c.missing.map((m) => `simple/${m}`)];
if (missing.length) console.warn('MISSING:', missing.join(', '));

const icons = [...a.out, ...b.out, ...c.out];

const q = (s) => JSON.stringify(s);
const body = icons
  .map((i) => `  { id: ${q(i.id)}, name: ${q(i.name)}, set: ${q(i.set)}, tags: ${JSON.stringify(i.tags)}, svg: ${q(i.svg)} },`)
  .join('\n');

const ts = `/**
 * GENERATED — do not edit by hand.
 * Regenerate with: node src/assets/icons/build-catalog.mjs
 *
 * A curated, offline slice of three open-source icon sets. Licences are
 * recorded in ./LICENSES.md. Only the glyphs listed in the generator are
 * bundled, so the app never ships a 5 000-icon barrel.
 */
import type { IconEntry } from './types';

export const ICONS: IconEntry[] = [
${body}
];

export const ICON_COUNT = ${icons.length};
`;

writeFileSync(resolve(here, 'catalog.ts'), ts);
console.log(`wrote catalog.ts — ${icons.length} icons ` +
  `(lucide ${a.out.length}, tabler ${b.out.length}, simple ${c.out.length})`);

// ── cloud vendor artwork ─────────────────────────────────────────────
/**
 * Bake the real AWS / Azure / Google Cloud service marks into `cloudArt.ts`.
 *
 * ## Why this pass exists
 *
 * The tier it replaces shipped **no vendor artwork at all** — 45 of 59 cloud
 * entries were an orange or blue rounded square with an interchangeable Lucide
 * glyph. Measured on a 228 px panel (the real `--w-left: 291px` minus rail and
 * padding): 48 of 59 captions were clipped and the AWS group rendered as 32
 * near-identical orange squares. The user's words: "i did not like these icons
 * … why isn't it using the iconify icons".
 *
 * The earlier conclusion that the artwork was unavailable was true only of
 * `simple-icons`, which withdrew its AWS and Azure marks. It is false in
 * general: `@iconify-json/logos` is **CC0-1.0** and carries 65 real AWS service
 * marks (verified: `Object.keys(icons).filter(n => n.startsWith('aws')).length`
 * → 65), plus google-cloud, google-cloud-run, google-cloud-functions, firebase,
 * kubernetes and azure. `@iconify-json/devicon` is **MIT** and adds Azure SQL
 * Database, Cosmos DB, Data Factory and DevOps.
 *
 * ## Why bake rather than fetch
 *
 * Iconify's HTTP API is unreachable from this build environment and, more to
 * the point, the app ships as one HTML file that must work from `file://`.
 * Reading `node_modules/@iconify-json/<set>/icons.json` at build time gives the
 * same artwork with **zero runtime requests**. The packages stay
 * devDependencies; nothing from them is imported at runtime.
 */
const ICONIFY_SETS = ['logos', 'devicon', 'skill-icons'];

function loadIconifySet(set) {
  const p = resolve(root, `node_modules/@iconify-json/${set}/icons.json`);
  if (!existsSync(p)) throw new Error(`missing devDependency @iconify-json/${set}`);
  return JSON.parse(readFileSync(p, 'utf8'));
}

const iconifySets = Object.fromEntries(ICONIFY_SETS.map((s) => [s, loadIconifySet(s)]));

/**
 * A stable, per-icon prefix for internal SVG ids.
 *
 * Measured hazard: `id="…"` values repeat across the `logos` set — 237 ids are
 * shared by two or more icons (`apache-camel`, `nextjs-icon` and four others
 * all define `SVGN5eQqeMK`). The icon panel inlines many marks into **one**
 * document, where a duplicate id makes the second gradient resolve to the
 * first. Namespacing every id per icon removes the class of bug entirely.
 */
function idPrefix(full) {
  let h = 0;
  for (let i = 0; i < full.length; i++) h = (Math.imul(h, 31) + full.charCodeAt(i)) | 0;
  return 'i' + (h >>> 0).toString(36);
}

/** One Iconify icon → a standalone, id-namespaced `<svg>` string. */
function iconifySVG(full) {
  const [set, name] = full.split(':');
  const data = iconifySets[set];
  if (!data) throw new Error(`unknown iconify set ${set}`);
  const alias = data.aliases?.[name];
  const icon = data.icons[name] ?? (alias ? data.icons[alias.parent] : undefined);
  if (!icon) throw new Error(`missing iconify icon ${full}`);
  const w = icon.width ?? data.width ?? 24;
  const h = icon.height ?? data.height ?? 24;
  const p = idPrefix(full);
  let body = icon.body
    .replace(/\s+/g, ' ')
    .replace(/id="([^"]+)"/g, (_m, id) => `id="${p}${id}"`)
    .replace(/url\(#([^)]+)\)/g, (_m, id) => `url(#${p}${id})`)
    .replace(/((?:xlink:)?href)="#([^"]+)"/g, (_m, a, id) => `${a}="#${p}${id}"`)
    .trim();
  // Vendor marks are brand-coloured artwork: they must never take the node ink,
  // or an AWS mark repainted heading-blue stops being an AWS mark.
  body = body.replace(/currentColor/g, '#000');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}">${body}</svg>`;
}

/**
 * Every mark referenced by `cloudMarks.ts`, read back out of that file so the
 * two can never drift: a `mark: 'logos:aws-s3'` there is a bake here.
 */
const cloudMarksSrc = readFileSync(resolve(here, 'cloudMarks.ts'), 'utf8');
const wanted = [...new Set(
  [...cloudMarksSrc.matchAll(/'((?:logos|devicon|skill-icons):[a-z0-9-]+)'/g)].map((m) => m[1]),
)].sort();

const art = [];
const artMissing = [];
for (const full of wanted) {
  try { art.push([full, iconifySVG(full)]); } catch { artMissing.push(full); }
}
if (artMissing.length) console.warn('MISSING ART:', artMissing.join(', '));

const artBytes = art.reduce((n, [, svg]) => n + svg.length, 0);
const artTs = `/**
 * GENERATED — do not edit by hand.
 * Regenerate with: node src/assets/icons/build-catalog.mjs
 *
 * Real AWS / Azure / Google Cloud service marks, inlined at build time so the
 * shipped single HTML file makes **zero network requests** for them and works
 * from \`file://\`. Sources and licences are recorded in ./LICENSES.md; every
 * set here is CC0-1.0 or MIT. Internal SVG ids are namespaced per icon because
 * 237 ids repeat across the \`logos\` set and the panel inlines many marks into
 * one document.
 *
 * ${art.length} marks, ${artBytes} bytes of SVG.
 */
export const CLOUD_ART: Record<string, string> = {
${art.map(([k, v]) => `  ${q(k)}: ${q(v)},`).join('\n')}
};

export const CLOUD_ART_COUNT = ${art.length};
`;

writeFileSync(resolve(here, 'cloudArt.ts'), artTs);
console.log(`wrote cloudArt.ts — ${art.length} vendor marks, ${artBytes} bytes of SVG`);

// ── the official AWS Architecture Icons ──────────────────────────────
/**
 * Bake `vendor/aws-architecture-icons/` (copied out of AWS's own download by
 * `scripts/import-aws-icons.mjs`) into three modules:
 *
 *  - `awsIndex.ts` — every icon's key, kind, category, name, caption and
 *    words. No artwork; small, and part of the main bundle, so search and
 *    word resolution are synchronous and complete from the first frame.
 *  - `awsCoreArt.ts` — the artwork for the icons the app itself names: every
 *    `'aws:…'` key in `cloudMarks.ts` (the words the templates, the cloud
 *    builder and the DSL vocabulary use) plus the 15 group icons that badge a
 *    frame. Main bundle: a template never waits for a download.
 *  - `awsArt.ts` — the artwork for everything else. Loaded with `import()`
 *    (`awsArtStore.ts`), so it is its own chunk in the code-split build and
 *    costs nothing until the icon panel, a search, or a DSL word asks for it.
 *
 * Measured, `npm run build`, before → after: see `LICENSES.md`.
 */
const AWS_DIR = resolve(root, 'vendor/aws-architecture-icons');
const { awsCatalogue, captionFault, CATEGORY_LABEL } = await import('./awsNames.mjs');
const awsManifest = JSON.parse(readFileSync(resolve(AWS_DIR, 'manifest.json'), 'utf8'));
const aws = awsCatalogue(awsManifest);

const faults = aws.map((e) => [e, captionFault(e.short)]).filter(([, f]) => f);
if (faults.length) {
  throw new Error('AWS captions break the 228 px grid rule (see awsNames.mjs):\n'
    + faults.map(([e, f]) => `  ${e.key}: "${e.short}" — ${f}`).join('\n'));
}
const keys = new Set();
for (const e of aws) {
  if (keys.has(e.key)) throw new Error(`duplicate AWS key ${e.key}`);
  keys.add(e.key);
}

const coreWanted = new Set([
  ...[...cloudMarksSrc.matchAll(/'aws:((?:svc|res|grp|cat)\/[^']+)'/g)].map((m) => m[1]),
  ...aws.filter((e) => e.kind === 'group').map((e) => e.key),
]);
const coreMissing = [...coreWanted].filter((k) => !keys.has(k));
if (coreMissing.length) throw new Error(`cloudMarks.ts names AWS icons that are not vendored: ${coreMissing.join(', ')}`);

const awsSvg = (e) => readFileSync(resolve(AWS_DIR, e.file), 'utf8').trim();
const core = aws.filter((e) => coreWanted.has(e.key));
const rest = aws.filter((e) => !coreWanted.has(e.key));
const bytesOf = (list) => list.reduce((n, e) => n + awsSvg(e).length, 0);

const awsHeader = (what) => `/**
 * GENERATED — do not edit by hand.
 * Regenerate with: node src/assets/icons/build-catalog.mjs
 *
 * ${what}
 *
 * Source: AWS Architecture Icons, package ${awsManifest.version}
 * (${awsManifest.url}), vendored under \`vendor/aws-architecture-icons/\`.
 * Terms and trademark notice: ./LICENSES.md. The artwork is AWS's own,
 * unaltered apart from lossless minification (\`scripts/import-aws-icons.mjs\`).
 */`;

// `cloudMarks.ts` already registers a word's vendor-prefixed spellings
// (`aws-x`, `amazon-x`, `amazonaws-x`), so an alternate that is only one of
// those is left out of the index — it is part of the main bundle, and this
// halves it
const derivable = (word, a) => {
  const tail = word.replace(/^aws-/, '');
  return a === word || a === tail || /^(aws|amazon|amazonaws)-/.test(a) && a.replace(/^(aws|amazon|amazonaws)-/, '') === tail;
};
const idx = aws.map((e) => {
  const alt = [...new Set(e.alt)].filter((a) => a && !derivable(e.word, a));
  return `  { key: ${q(e.key)}, kind: ${q(e.kind)}, category: ${q(e.category)}, name: ${q(e.name)}, `
    + `short: ${q(e.short)}, word: ${q(e.word)}${alt.length ? `, alt: ${JSON.stringify(alt)}` : ''} },`;
});
writeFileSync(resolve(here, 'awsIndex.ts'), `${awsHeader(`Every bundled AWS icon, without its artwork: ${aws.length} entries.`)}
export type AwsKind = 'service' | 'resource' | 'group' | 'category';

export interface AwsIcon {
  /** \`svc/…\`, \`res/…\`, \`grp/…\` or \`cat/…\` — the package's own file stem */
  key: string;
  kind: AwsKind;
  /** the AWS category folder, \`Groups\` or \`Categories\` */
  category: string;
  name: string;
  /** the grid caption — at most 16 characters, see awsNames.mjs */
  short: string;
  /** the canonical \`[icon: …]\` word */
  word: string;
  /** further words that resolve to it */
  alt?: string[];
}

export const AWS_PACKAGE_VERSION = ${q(awsManifest.version)};

export const AWS_CATEGORY_LABEL: Record<string, string> = ${JSON.stringify({ ...CATEGORY_LABEL, Groups: 'Groups', Categories: 'Categories' }, null, 2)};

export const AWS_ICONS: AwsIcon[] = [
${idx.join('\n')}
];
`);

const artModule = (name, list, what) => `${awsHeader(what)}
export const ${name}: Record<string, string> = {
${list.map((e) => `  ${q(e.key)}: ${q(awsSvg(e))},`).join('\n')}
};
`;
writeFileSync(resolve(here, 'awsCoreArt.ts'), artModule('AWS_CORE_ART', core,
  `Artwork for the ${core.length} AWS icons the app names itself (main bundle), ${bytesOf(core)} bytes.`));
writeFileSync(resolve(here, 'awsArt.ts'), artModule('AWS_ART', rest,
  `Artwork for the other ${rest.length} AWS icons — loaded on demand by awsArtStore.ts, ${bytesOf(rest)} bytes.`));
const count = (k) => aws.filter((e) => e.kind === k).length;
console.log(`wrote awsIndex.ts / awsCoreArt.ts / awsArt.ts — ${aws.length} AWS icons `
  + `(services ${count('service')}, resources ${count('resource')}, groups ${count('group')}, `
  + `categories ${count('category')}); core ${core.length} (${bytesOf(core)} B), lazy ${rest.length} (${bytesOf(rest)} B)`);
