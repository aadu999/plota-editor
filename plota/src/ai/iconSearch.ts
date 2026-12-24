/**
 * "Find me an icon for X" — the copilot's icon tool.
 *
 * Until now the AI could only reach icons through the DSL alias table: if a
 * word was not aliased, it got nothing, and it had no way to ask what existed.
 * This module is the single lookup that consults, in order:
 *
 *   1. the vendor-mark cache — a real AWS/GCP/Azure logo already fetched,
 *   2. the bundled cloud tier (`assets/icons/cloudMarks.ts`) — every AWS,
 *      Azure and Google Cloud word, offline, and for 79 of its 94 entries the
 *      service's own mark rather than a stand-in,
 *   3. the alias table — a curated answer for a known word,
 *   4. the bundled catalogue — 206 CC0/MIT/ISC glyphs, always available,
 *   5. Iconify — 200 000+ icons, online only, fetched on demand.
 *
 * Steps 1-4 are pure and synchronous, so the tool answers usefully with **no
 * model loaded and no network**. Step 5 is additive and best effort: if it is
 * unreachable the outcome says so in `note` instead of failing.
 *
 * Step 2 is new and is the fix for two reports at once: "icon search returns
 * nothing for cloud service names" (measured: 12 of 20 realistic queries
 * returned 0 hits) and the ~80-line CORS/429 console dump (measured: 108
 * requests per generated diagram, now 0).
 *
 * Ranking, alias resolution and the offline decision are all pure functions
 * below, which is what makes them unit-testable without touching the network.
 */
import { ICONS } from '../assets/icons/catalog.ts';
import {
  CLOUD_ICONS, cloudIcon, isOfficialAwsMark, isRealCloudMark, cloudWordOf,
} from '../assets/icons/cloudMarks.ts';
import type { IconEntry } from '../assets/icons/types.ts';
import { loadAwsArt } from '../assets/icons/awsArtStore.ts';
import {
  cachedVendorMark, isVendorWord, markCandidates, resolveVendorMark,
} from '../assets/icons/vendorMarks.ts';
import { ICON_ALIASES, normaliseIconWord } from '../dsl/vocab.ts';
import { synonymsFor } from './iconSynonyms.ts';
import {
  browserOnline, iconifyDecision, iconifySearch,
} from '../ui/iconifyFallback.ts';
import type { IconifyHit, NetOpts } from '../ui/iconifyFallback.ts';

export type IconSource = 'vendor-mark' | 'alias' | 'bundled' | 'iconify';

export interface IconHit {
  /** `lucide:zap`, `logos:aws-lambda`, `iconify:mdi:cloud` */
  id: string;
  name: string;
  /** display name of the collection */
  set: string;
  source: IconSource;
  score: number;
  /** present for anything already in hand; absent for an Iconify hit not yet fetched */
  svg?: string;
  licence?: string;
  /** honest annotation, e.g. that this is a stand-in rather than the real mark */
  note?: string;
}

export interface IconSearchOutcome {
  query: string;
  hits: IconHit[];
  /** where the answers actually came from */
  source: 'bundled' | 'iconify' | 'both' | 'none';
  /** true when the network tier was skipped or failed */
  degraded: boolean;
  /** always shown to the user; says plainly what happened */
  note: string;
}

const BY_ID = new Map(ICONS.map((i) => [i.id, i]));

/**
 * What `rankBundled` searches. Measured before this line existed: the queries
 * a user actually types — "aws", "s3", "lambda", "api gateway", "azure",
 * "sns", "cloudfront", "bigquery" — returned **0 hits each**, because the
 * catalogue held no cloud words at all. Adding the cloud tier is the whole of
 * "make icon search actually find things".
 */
const POOL: IconEntry[] = [...ICONS, ...CLOUD_ICONS];

const SET_NAME: Record<string, string> = {
  lucide: 'Lucide', tabler: 'Tabler', simple: 'Simple Icons', logos: 'SVG Logos',
  cloud: 'Cloud marks',
};
const setName = (s: string): string => SET_NAME[s] ?? (s.startsWith('aws:') ? 'AWS Architecture Icons' : s);

// ───────────────────────────────────────────────── pure ranking

/**
 * Score one catalogue entry against the query terms. Exact name beats prefix
 * beats substring beats tag beats id; a term that matches nothing at all
 * disqualifies the entry, so "cloud database" cannot match a plain cloud.
 */
function scoreSingleTerm(entry: IconEntry, t: string): number {
  const name = entry.name.toLowerCase();
  if (name === t) return 100;
  if (name.startsWith(t)) return 60;
  if (name.includes(t)) return 40;
  if (entry.tags.includes(t)) return 30;
  if (entry.tags.some((g) => g.startsWith(t))) return 18;
  if (entry.id.includes(t)) return 10;
  return -1;
}

export function scoreEntry(entry: IconEntry, terms: string[]): number {
  let s = 0;
  for (const t of terms) {
    let best = scoreSingleTerm(entry, t);
    if (best < 0) {
      // Cross-cloud synonym / typo fallback at reduced weight so direct hits always win.
      for (const alt of synonymsFor(t)) {
        const altTerms = alt.split(/\s+/);
        const altScore = altTerms.length === 1
          ? scoreSingleTerm(entry, altTerms[0])
          : Math.min(...altTerms.map((w) => scoreSingleTerm(entry, w)));
        if (altScore > 0) best = Math.max(best, Math.round(altScore * 0.7));
      }
    }
    if (best < 0) return -1;
    s += best;
  }
  return s;
}

export const queryTerms = (q: string): string[] =>
  q.trim().toLowerCase().split(/[\s_/]+/).filter(Boolean);

/** The bundled catalogue, ranked. Pure, offline, always available. */
export function rankBundled(query: string, limit = 12): IconHit[] {
  const terms = queryTerms(query);
  if (!terms.length) return [];
  const scored: IconHit[] = [];
  for (const e of POOL) {
    const s = scoreEntry(e, terms);
    if (s <= 0) continue;
    // an AWS icon whose artwork is still downloading (`awsArtStore.ts`) is left
    // out rather than handed back without a picture; `findIcons` waits for it
    const svg = e.svg;
    if (!svg) continue;
    scored.push({ id: e.id, name: e.name, set: setName(e.set), source: 'bundled', score: s, svg });
  }
  scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return scored.slice(0, limit);
}

/**
 * The bundled cloud mark for a word — the answer for anything an AWS, Azure or
 * Google Cloud diagram names. Ranked above the alias table because the alias
 * table's answer for `aws-s3` is a grey Lucide archive box and this one is the
 * real Amazon S3 mark, inlined at build time (see `assets/icons/cloudArt.ts`).
 */
export function cloudMarkHit(query: string): IconHit | undefined {
  let entry = cloudIcon(query);
  let matchedWord = query;
  if (!entry) {
    for (const alt of synonymsFor(query)) {
      const candidate = cloudIcon(alt);
      if (candidate) { entry = candidate; matchedWord = alt; break; }
    }
  }
  if (!entry) return undefined;
  const word = cloudWordOf(matchedWord) ?? '';
  const genuine = isRealCloudMark(word);
  if (isOfficialAwsMark(word)) {
    return {
      id: entry.id,
      name: entry.name,
      set: 'AWS Architecture Icons',
      source: 'bundled',
      score: 960,
      svg: entry.svg,
      licence: 'AWS Architecture Icons — provided by AWS for architecture diagrams (see LICENSES.md)',
      note: entry.svg
        ? `${entry.name} — AWS's own Architecture Icon, bundled.`
        : `${entry.name} — AWS's own Architecture Icon; its artwork is still loading.`,
    };
  }
  return {
    id: entry.id,
    name: entry.name,
    set: 'Cloud marks',
    source: 'bundled',
    score: genuine ? 950 : 800,
    svg: entry.svg,
    licence: genuine ? 'CC0-1.0 / MIT — Iconify logos, devicon, Simple Icons' : 'ISC/MIT glyph on a vendor-badge tile',
    note: genuine
      ? `${entry.name} — the service's own mark, inlined at build time from a CC0/MIT Iconify set.`
      : `${entry.name} — no permissively licensed mark exists for this service, `
        + "so this is the vendor's own mark badged onto a tile with a service glyph.",
  };
}

/**
 * The curated answer for a word, if the alias table has one.
 *
 * Still flagged as a stand-in for a cloud word, but it is no longer the best
 * answer available: `cloudMarkHit` outranks it, and this survives only as a
 * neutral monochrome alternative.
 */
export function aliasHit(query: string): IconHit | undefined {
  const w = normaliseIconWord(query);
  if (!w) return undefined;
  const id = ICON_ALIASES[w];
  const entry = id ? BY_ID.get(id) : undefined;
  if (!entry) return undefined;
  const stand = isVendorWord(w);
  return {
    id: entry.id,
    name: entry.name,
    set: setName(entry.set),
    source: 'alias',
    score: stand ? 400 : 900,
    svg: entry.svg,
    ...(stand
      ? { note: `Stand-in for ${w.replace(/-/g, ' ')} — the real service mark is trademarked and is not bundled.` }
      : {}),
  };
}

/**
 * A genuine per-service logo fetched from Iconify earlier this session.
 *
 * Deliberately ignores the bundled tier even though `cachedVendorMark` now
 * serves it too: a tile is not a "genuine vendor mark", and `cloudMarkHit` is
 * the honest place for it.
 */
export function vendorHit(query: string): IconHit | undefined {
  const w = normaliseIconWord(query);
  const mark = w && isVendorWord(w) ? cachedVendorMark(w) : undefined;
  if (!mark || mark.bundled) return undefined;
  return {
    id: mark.full,
    name: w.replace(/-/g, ' '),
    set: setName(mark.full.split(':')[0]),
    source: 'vendor-mark',
    score: 1000,
    svg: mark.svg,
    note: 'Genuine vendor mark, fetched from Iconify and cached for this session.',
  };
}

/** Iconify search hits, mapped and ranked below anything already in hand. */
export function rankRemote(query: string, hits: IconifyHit[], limit = 24): IconHit[] {
  const terms = queryTerms(query);
  const out = hits.map((h) => {
    const slug = h.slug.toLowerCase();
    let s = 120;
    for (const t of terms) {
      if (slug === t) s += 80;
      else if (slug.startsWith(t)) s += 40;
      else if (slug.includes(t)) s += 20;
    }
    // a per-service logo beats a generic pictogram of the same word
    if (h.prefix === 'logos') s += 60;
    else if (h.prefix === 'skill-icons' || h.prefix === 'devicon') s += 30;
    return {
      id: h.id, name: h.name, set: h.set, source: 'iconify' as const, score: s,
      ...(h.licence ? { licence: h.licence } : {}),
    };
  });
  out.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return out.slice(0, limit);
}

/** Merge, de-duplicate by id, sort. Pure — the whole outcome shape is testable. */
export function mergeHits(...groups: (IconHit | undefined)[][]): IconHit[] {
  const seen = new Map<string, IconHit>();
  for (const g of groups) {
    for (const h of g) {
      if (!h) continue;
      const prev = seen.get(h.id);
      if (!prev || h.score > prev.score) seen.set(h.id, h);
    }
  }
  return [...seen.values()].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

/** Everything that can be answered with no network at all. */
export function findIconsOffline(query: string, limit = 12): IconHit[] {
  return mergeHits(
    [vendorHit(query)], [cloudMarkHit(query)], [aliasHit(query)], rankBundled(query, limit),
  ).slice(0, limit);
}

// ───────────────────────────────────────────────── the tool

export interface FindIconsOpts extends NetOpts {
  limit?: number;
  /** override the online check (tests, and the network-blocked Playwright run) */
  online?: boolean;
  /** skip the network tier entirely */
  offlineOnly?: boolean;
  /**
   * Chase the genuine per-service logo on Iconify even though the bundle
   * already answers this cloud word. Off by default — turning it on by default
   * is what produced the request storm.
   */
  remote?: boolean;
}

/**
 * The copilot-facing entry point. Always resolves; never throws. The bundled
 * answers are computed first and returned even when the network tier fails,
 * so a blocked proxy costs latency, not results.
 */
export async function findIcons(query: string, opts: FindIconsOpts = {}): Promise<IconSearchOutcome> {
  const limit = opts.limit ?? 12;
  const q = query.trim();
  // the rest of the AWS artwork, if the idle prefetch has not brought it yet —
  // a bundled chunk, not the network tier, so it is not gated on `offlineOnly`
  await loadAwsArt();
  const local = findIconsOffline(q, limit);

  if (!q) {
    return { query: q, hits: [], source: 'none', degraded: false, note: 'Say what the icon is for.' };
  }

  const online = opts.online ?? browserOnline();
  // A cloud word used to force an Iconify round trip here — "the stand-in is
  // exactly the thing to replace". It no longer is: the bundle answers the word
  // with a vendor-coloured mark, and forcing the trip anyway is a third of the
  // measured request storm. Only a cloud word the bundle *cannot* answer, or an
  // explicit `online: true` from the caller, reaches the network now.
  const wantsVendorMark = isVendorWord(normaliseIconWord(q))
    && (opts.remote === true || !cloudIcon(q))
    && markCandidates(normaliseIconWord(q)).length > 0;
  const decision = iconifyDecision({
    query: q,
    bundledCount: local.length,
    // `online` is a test/environment override, not a user preference: treating
    // it as "the user turned Iconify on" is what made every AWS lookup fire a
    // /search request as well as its probes.
    enabled: wantsVendorMark || opts.remote === true,
    online,
  });

  if (opts.offlineOnly || !decision.search) {
    return {
      query: q,
      hits: local,
      source: local.length ? 'bundled' : 'none',
      degraded: decision.reason === 'offline' || !!opts.offlineOnly,
      note: local.length
        ? `${local.length} bundled match${local.length === 1 ? '' : 'es'}. ${opts.offlineOnly ? 'Iconify not consulted.' : decision.message}`
        : `Nothing bundled matches “${q}”. ${decision.message}`,
    };
  }

  // A cloud word: settle the real mark first, then broaden with a search.
  let mark: IconHit | undefined;
  if (wantsVendorMark) {
    const found = await resolveVendorMark(normaliseIconWord(q), { ...opts, remote: true }).catch(() => undefined);
    if (found) mark = vendorHit(q);
  }

  let remote: IconHit[] = [];
  let reached = false;
  try {
    remote = rankRemote(q, await iconifySearch(q, { ...opts, limit: 48 }), limit);
    reached = true;
  } catch { /* offline, blocked, slow — the bundled answers still stand */ }

  const hits = mergeHits([mark], findIconsOffline(q, limit), remote).slice(0, limit);
  const hasRemote = hits.some((h) => h.source === 'iconify' || h.source === 'vendor-mark');
  const source = hasRemote ? (local.length ? 'both' : 'iconify') : local.length ? 'bundled' : 'none';

  const note = !reached && !mark
    ? `Iconify is unreachable — ${local.length ? `${local.length} bundled match${local.length === 1 ? '' : 'es'} only.` : `and nothing bundled matches “${q}”.`}`
    : mark
      ? `Found the real ${normaliseIconWord(q).replace(/-/g, ' ')} mark (${mark.id}) and cached it; ${hits.length} result${hits.length === 1 ? '' : 's'} in total.`
      : `${hits.length} result${hits.length === 1 ? '' : 's'} — bundled catalogue plus Iconify.`;

  return { query: q, hits, source, degraded: !reached, note };
}

/** One-line summary of an outcome, for the copilot log. */
export function describeOutcome(o: IconSearchOutcome): string {
  if (!o.hits.length) return `No icon found for “${o.query}”. ${o.note}`;
  const top = o.hits.slice(0, 5).map((h) => `${h.id}${h.note ? '*' : ''}`).join(', ');
  return `${o.note} Top: ${top}.`;
}
