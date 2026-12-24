/**
 * AWS / Google Cloud / Azure marks: bundled first, network only if asked.
 *
 * ## What changed and why
 *
 * This module used to hold **names only** — every mark was fetched from
 * Iconify at runtime. Measured cost of that design: warming the 36 vendor words
 * one generated diagram emits cost **108 requests** (three collections probed
 * per word), and in a browser they came back as CORS refusals and 429s — the
 * ~80-line console dump the user reported. Worse, when they failed the diagram
 * fell back to a grey Lucide bolt for Lambda.
 *
 * `./cloudMarks.ts` now answers every cloud word offline (see its header for
 * what is bundled and under which licence), so the default path here makes
 * **zero requests** — and since the CC0 `logos` and MIT `devicon` sets are
 * baked into `./cloudArt.ts` at build time, 79 of its 94 browsable entries are
 * the *genuine* service mark, not a stand-in. The Iconify machinery is kept,
 * not deleted: it still reaches marks no permissive set carries (Azure's
 * per-service architecture icons, chiefly), and a user on a working network can
 * still ask for one — but only by passing `remote: true`, never as a side
 * effect of building a diagram.
 *
 * ## Why candidates rather than one id, on the remote path
 *
 * Iconify collections do not agree on how a service is spelled, and a table of
 * guesses rots. Each alias maps to an ordered list of *candidates*, and the
 * remote path asks the API which of them exist (`/{prefix}.json?icons=…`, one
 * request per collection) before fetching anything. A wrong guess costs one
 * probe, never a broken icon.
 *
 * Pure except for the two async functions: importable from `node --test`.
 */
import {
  cachedIconifySVG, iconifyProbe, primeIconifySVG, tryIconifySVG,
} from '../../ui/iconifyFallback.ts';
import type { NetOpts } from '../../ui/iconifyFallback.ts';
import {
  cloudArtPending, cloudIconOrTile, cloudWordOf, isOfficialAwsMark, isRealCloudMark,
} from './cloudMarks.ts';
import { awsArtLoaded, awsArtRevision, loadAwsArt } from './awsArtStore.ts';

/**
 * Alias → the Iconify names worth trying, best first.
 *
 * `logos` (SVG Logos) is listed first throughout: it is the collection that
 * carries per-service cloud marks. `skill-icons` and `devicon` follow as
 * vendor-level marks — an AWS cloud badge is a better answer for an
 * unrecognised AWS service than a generic lightning bolt, and honest about
 * being less specific.
 */
export const VENDOR_MARKS: Record<string, string[]> = {
  // ── AWS ───────────────────────────────────────────────
  'aws-lambda': ['logos:aws-lambda'],
  'aws-ec2': ['logos:aws-ec2'],
  'aws-s3': ['logos:aws-s3'],
  'aws-rds': ['logos:aws-rds'],
  'aws-aurora': ['logos:aws-aurora', 'logos:aws-rds'],
  'aws-dynamodb': ['logos:aws-dynamodb'],
  'aws-elasticache': ['logos:aws-elasticache'],
  'aws-redshift': ['logos:aws-redshift'],
  'aws-sqs': ['logos:aws-sqs'],
  'aws-sns': ['logos:aws-sns'],
  'aws-eventbridge': ['logos:aws-eventbridge', 'logos:aws-cloudwatch'],
  'aws-kinesis': ['logos:aws-kinesis'],
  'aws-api-gateway': ['logos:aws-api-gateway'],
  'aws-apigateway': ['logos:aws-api-gateway'],
  'aws-cloudfront': ['logos:aws-cloudfront'],
  'aws-route53': ['logos:aws-route53'],
  'aws-alb': ['logos:aws-elb', 'logos:aws-elastic-load-balancing'],
  'aws-elb': ['logos:aws-elb', 'logos:aws-elastic-load-balancing'],
  'aws-vpc': ['logos:aws-vpc'],
  'aws-ecs': ['logos:aws-ecs'],
  'aws-fargate': ['logos:aws-fargate', 'logos:aws-ecs'],
  'aws-eks': ['logos:aws-eks', 'logos:kubernetes'],
  'aws-cognito': ['logos:aws-cognito'],
  'aws-iam': ['logos:aws-iam'],
  'aws-kms': ['logos:aws-kms'],
  'aws-secrets-manager': ['logos:aws-secrets-manager'],
  'aws-cloudwatch': ['logos:aws-cloudwatch'],
  'aws-step-functions': ['logos:aws-step-functions'],
  'aws-sagemaker': ['logos:aws-sagemaker'],
  'aws-glue': ['logos:aws-glue'],
  'aws-iot-core': ['logos:aws-iot-core', 'logos:aws-iot'],
  aws: ['logos:aws', 'skill-icons:aws-light', 'devicon:amazonwebservices'],
  // ── Google Cloud ──────────────────────────────────────
  'gcp-run': ['logos:google-cloud-run', 'logos:google-cloud'],
  'gcp-functions': ['logos:google-cloud-functions', 'logos:firebase-functions', 'logos:google-cloud'],
  'gcp-storage': ['logos:google-cloud-storage', 'logos:google-cloud'],
  'gcp-bigquery': ['logos:google-bigquery', 'logos:google-cloud'],
  'gcp-pubsub': ['logos:google-cloud-pubsub', 'logos:google-cloud'],
  'gcp-sql': ['logos:google-cloud-sql', 'logos:google-cloud'],
  'gcp-spanner': ['logos:google-cloud-spanner', 'logos:google-cloud'],
  'gcp-gke': ['logos:google-kubernetes-engine', 'logos:kubernetes'],
  'gcp-lb': ['logos:google-cloud-load-balancing', 'logos:google-cloud'],
  'gcp-iam': ['logos:google-cloud-iam', 'logos:google-cloud'],
  'gcp-cloud': ['logos:google-cloud'],
  gcp: ['logos:google-cloud', 'skill-icons:gcp-light', 'devicon:googlecloud'],
  // ── Azure ─────────────────────────────────────────────
  'azure-functions': ['logos:azure-functions', 'logos:microsoft-azure'],
  'azure-vm': ['logos:azure-virtual-machine', 'logos:microsoft-azure'],
  'azure-blob': ['logos:azure-blob-storage', 'logos:microsoft-azure'],
  'azure-sql': ['logos:azure-sql-database', 'logos:microsoft-azure'],
  'azure-cosmosdb': ['logos:azure-cosmos-db', 'logos:microsoft-azure'],
  'azure-aks': ['logos:azure-kubernetes-service', 'logos:kubernetes', 'logos:microsoft-azure'],
  'azure-service-bus': ['logos:azure-service-bus', 'logos:microsoft-azure'],
  'azure-event-hub': ['logos:azure-event-hubs', 'logos:microsoft-azure'],
  'azure-cdn': ['logos:azure-cdn', 'logos:microsoft-azure'],
  'azure-apim': ['logos:azure-api-management', 'logos:microsoft-azure'],
  'azure-key-vault': ['logos:azure-key-vault', 'logos:microsoft-azure'],
  'azure-ad': ['logos:microsoft-entra-id', 'logos:microsoft-azure'],
  'azure-monitor': ['logos:azure-monitor', 'logos:microsoft-azure'],
  azure: ['logos:microsoft-azure', 'skill-icons:azure-light', 'devicon:azure'],
};

/** The vendor family a word belongs to, or undefined for a neutral word. */
export function vendorOfWord(word: string): 'aws' | 'gcp' | 'azure' | undefined {
  const w = word.trim().toLowerCase();
  if (/^aws(-|$)/.test(w)) return 'aws';
  if (/^(gcp|google-cloud)(-|$)/.test(w)) return 'gcp';
  if (/^azure(-|$)/.test(w)) return 'azure';
  return undefined;
}

/** True when this alias names a trademarked cloud service mark. */
export const isVendorWord = (word: string): boolean => !!vendorOfWord(word);

/**
 * Candidates for a word, best first — the table entry, then a spelling derived
 * from the word itself, then the vendor-level badge. Pure and total: an
 * unknown `aws-*` word still gets sensible things to probe.
 */
export function markCandidates(word: string): string[] {
  const w = word.trim().toLowerCase().replace(/[\s_]+/g, '-');
  const vendor = vendorOfWord(w);
  if (!vendor) return [];
  const out: string[] = [...(VENDOR_MARKS[w] ?? [])];
  const push = (id: string): void => { if (id && !out.includes(id)) out.push(id); };

  const tail = w.replace(/^(aws|gcp|google-cloud|azure)-/, '');
  if (tail && tail !== w) {
    if (vendor === 'aws') push(`logos:aws-${tail}`);
    if (vendor === 'gcp') push(`logos:google-cloud-${tail}`);
    if (vendor === 'azure') push(`logos:azure-${tail}`);
  }
  for (const id of VENDOR_MARKS[vendor] ?? []) push(id);
  return out;
}

// ───────────────────────────────────────────────── runtime resolution

export interface VendorMark {
  /** what answered: `cloud:aws-lambda` when bundled, `logos:aws-lambda` when fetched */
  full: string;
  svg: string;
  /** true when this came from the bundle rather than the network */
  bundled?: true;
  /** true when the glyph is the service's own mark, not a vendor-coloured tile */
  genuine?: true;
}

/** word → the mark we settled on, or `null` for "asked, nothing there". */
const resolved = new Map<string, VendorMark | null>();
/**
 * Words Iconify has already been asked about and had nothing for. Separate
 * from `resolved` because a word can hold a bundled tile *and* be a remote
 * miss, and re-probing on every call is precisely the loop that produced the
 * duplicated console errors.
 */
const remoteMiss = new Set<string>();
let revision = 0;

/**
 * Bumped whenever the cache gains a mark — or the lazily loaded AWS artwork
 * arrives (`awsArtStore.ts`). Callers that memoise a resolution (the DSL
 * does) key on this so a warmed mark supersedes the neutral glyph instead of
 * being masked by a stale memo.
 */
export const vendorMarkRevision = (): number => revision + awsArtRevision();

/**
 * Words that asked for AWS artwork before its chunk had arrived. The doc
 * upgrader (`awsArtUpgrade.ts`) redraws the nodes carrying these once it does.
 */
const pendingWords = new Set<string>();
export const pendingAwsWords = (): ReadonlySet<string> => pendingWords;

/**
 * Already-known mark for a word. Synchronous, never touches the network.
 *
 * Order: a mark settled earlier this session; then, for an AWS word, the
 * official AWS Architecture Icon; then a glyph left in the Iconify SVG cache
 * by a previous session; then the rest of the bundled cloud tier. AWS's own
 * artwork ranks above the Iconify cache because it *is* the genuine mark — a
 * `logos:aws-lambda` cached last month must not keep drawing over it. For
 * Azure and Google Cloud the bundled tier stays last, so a genuine fetched
 * logo is never demoted by a tile, and it is *present* so that no caller ever
 * has to reach the network to draw a cloud box.
 *
 * An AWS icon whose artwork is in the lazy chunk and not yet loaded answers
 * `undefined` (and starts the download): the caller falls back to its
 * catalogue stand-in, flagged as one, and `vendorMarkRevision` moves on when
 * the artwork lands, so the next resolution draws the real mark.
 */
export function cachedVendorMark(word: string): VendorMark | undefined {
  const w = word.trim().toLowerCase().replace(/[\s_]+/g, '-');
  const hit = resolved.get(w);
  if (hit) return hit;

  const canonical = cloudWordOf(w);
  if (canonical && cloudArtPending(canonical)) {
    pendingWords.add(w);
    return undefined;
  }
  const settle = (mark: VendorMark): VendorMark => {
    resolved.set(w, mark);
    revision++;
    return mark;
  };
  const bundled = cloudIconOrTile(w);
  if (bundled && canonical && isOfficialAwsMark(canonical)) {
    return settle({ full: bundled.id, svg: bundled.svg, bundled: true, genuine: true });
  }

  for (const cand of markCandidates(w)) {
    const svg = cachedIconifySVG(cand);
    if (svg) return settle({ full: cand, svg, genuine: true });
  }

  if (bundled) {
    return settle({
      full: bundled.id,
      svg: bundled.svg,
      bundled: true,
      ...(isRealCloudMark(canonical ?? w) ? { genuine: true as const } : {}),
    });
  }
  return undefined;
}

/** Seed a mark without a network — tests, and offline warm starts. */
export function primeVendorMark(word: string, full: string, svg: string): void {
  const w = word.trim().toLowerCase().replace(/[\s_]+/g, '-');
  primeIconifySVG(full, svg);
  resolved.set(w, { full, svg, genuine: true });
  revision++;
}

export function clearVendorMarks(): void {
  resolved.clear();
  remoteMiss.clear();
  revision++;
}

export interface MarkOpts extends NetOpts {
  /**
   * Ask Iconify for a genuine per-service logo even though the bundle already
   * answers this word. Off by default, and that default is the whole fix: the
   * builder warms 36 vendor words per diagram and used to spend 108 requests
   * doing it.
   */
  remote?: boolean;
}

/**
 * The best mark for a word.
 *
 * Default (`remote` unset): the bundled answer, synchronously, **zero
 * requests**. With `remote: true`: probe Iconify for a genuine logo first and
 * fall back to the bundle if the network says no. Resolves to `undefined` only
 * for a word that is not a cloud word at all. Never throws, never hangs past
 * the client's timeout.
 */
export async function resolveVendorMark(word: string, opts: MarkOpts = {}): Promise<VendorMark | undefined> {
  const w = word.trim().toLowerCase().replace(/[\s_]+/g, '-');
  const known = cachedVendorMark(w);
  if (known && (!opts.remote || known.genuine)) return known;
  if (!opts.remote) return undefined;
  if (remoteMiss.has(w) || resolved.get(w) === null) return known;

  const cands = markCandidates(w);
  if (!cands.length) return known;

  // group by collection so each collection costs one existence probe
  const byPrefix = new Map<string, string[]>();
  for (const c of cands) {
    const i = c.indexOf(':');
    const p = c.slice(0, i);
    const list = byPrefix.get(p);
    if (list) list.push(c.slice(i + 1)); else byPrefix.set(p, [c.slice(i + 1)]);
  }

  const exists = new Set<string>();
  for (const [prefix, names] of byPrefix) {
    try {
      for (const n of await iconifyProbe(prefix, names, opts)) exists.add(`${prefix}:${n}`);
    } catch { /* this collection is unreachable; try the next */ }
  }

  for (const cand of cands) {
    if (!exists.has(cand)) continue;
    const svg = await tryIconifySVG(cand, opts);
    if (svg) {
      const mark: VendorMark = { full: cand, svg, genuine: true };
      resolved.set(w, mark);
      revision++;
      return mark;
    }
  }
  // Nothing remote. Remember the miss so a second ask is free, but hand back
  // the bundled tile rather than nothing — a diagram must never lose its icon.
  remoteMiss.add(w);
  if (!known) resolved.set(w, null);
  return known;
}

/**
 * Warm several words at once. Returns how many marks the cache now holds for
 * them. Called before the deterministic cloud builder compiles its DSL.
 *
 * Measured: 55 builder words (36 of them vendor words) now cost **0 requests**;
 * the same call used to cost 108.
 */
export async function warmVendorMarks(words: string[], opts: MarkOpts = {}): Promise<number> {
  const want = [...new Set(words.map((w) => w.trim().toLowerCase()).filter(isVendorWord))];
  if (!want.length) return 0;
  // an AWS word whose artwork is in the lazy chunk: fetch the chunk first, so
  // the plan this warms is applied with the real icon rather than a stand-in
  if (!awsArtLoaded() && want.some((w) => { const c = cloudWordOf(w); return !!c && cloudArtPending(c); })) {
    await loadAwsArt();
  }
  if (!opts.remote) return want.filter((w) => !!cachedVendorMark(w)).length;
  const marks = await Promise.all(want.map((w) => resolveVendorMark(w, opts).catch(() => undefined)));
  return marks.filter(Boolean).length;
}

/** Every `[icon: …]` word in a DSL source — what to warm before compiling. */
export function iconWordsIn(dsl: string): string[] {
  const out: string[] = [];
  const re = /\bicon:\s*([A-Za-z0-9_-]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(dsl))) out.push(m[1].toLowerCase());
  return [...new Set(out)];
}
