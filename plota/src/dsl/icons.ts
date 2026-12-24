/**
 * `[icon: aws-lambda]` → a drawable glyph.
 *
 * Resolution order: the explicit alias table, then a catalogue id given
 * verbatim (`lucide:server`), then a keyword search over the bundled
 * catalogue. Returns `undefined` when nothing sensible matches, which the
 * builder treats as "no icon" rather than an error — a diagram should never
 * fail to render because a logo is missing.
 *
 * This reads `assets/icons/catalog.ts` (pure data) directly rather than
 * `assets/icons/index.ts`, which pulls in the editor store: everything in
 * `src/dsl` has to stay importable from a plain `node --test` run.
 */
import { ICONS } from '../assets/icons/catalog.ts';
import type { IconEntry } from '../assets/icons/types.ts';
import {
  cachedVendorMark, isVendorWord, pendingAwsWords, vendorMarkRevision,
} from '../assets/icons/vendorMarks.ts';
import { ICON_ALIASES, normaliseIconWord } from './vocab.ts';

export interface ResolvedIcon {
  /** catalogue id actually used */
  id: string;
  name: string;
  /** inline SVG data URL, ready for `DNode.image.src` */
  src: string;
  /** true when the alias table (or a verbatim id) matched exactly */
  exact: boolean;
  /**
   * True when this is a *stand-in*, not the mark that was asked for: an
   * `aws-lambda` that came back as a neutral bolt because the real service
   * mark has not been fetched. The UI says so rather than quietly passing a
   * bolt off as Lambda.
   */
  fallback?: boolean;
  /** honest one-liner for a tooltip or the copilot log */
  note?: string;
  /** set when the glyph is a genuine vendor mark fetched from Iconify */
  source?: 'bundled' | 'iconify';
}

const BY_ID = new Map(ICONS.map((i) => [i.id, i]));

/** Same colouring rule the icon browser uses: `currentColor` → the ink. */
export const ICON_INK = '#0F4C81';

export const iconDataUrl = (svg: string, colour = ICON_INK): string =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replace(/currentColor/g, colour))}`;

/** Best single catalogue hit for a phrase — name, then tags, then id. */
export function bestIcon(phrase: string): IconEntry | undefined {
  const terms = phrase.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return undefined;
  let best: { e: IconEntry; s: number } | undefined;
  for (const e of ICONS) {
    let s = 0;
    const name = e.name.toLowerCase();
    for (const t of terms) {
      if (name === t) s += 100;
      else if (name.startsWith(t)) s += 60;
      else if (name.includes(t)) s += 40;
      else if (e.tags.includes(t)) s += 30;
      else if (e.tags.some((g) => g.startsWith(t))) s += 18;
      else if (e.id.includes(t)) s += 10;
      else { s = -1; break; }
    }
    if (s > 0 && (!best || s > best.s)) best = { e, s };
  }
  return best?.e;
}

export function resolveIconId(word: string): { id: string; exact: boolean } | undefined {
  const w = normaliseIconWord(word);
  if (!w) return undefined;
  const alias = ICON_ALIASES[w];
  if (alias && BY_ID.has(alias)) return { id: alias, exact: true };
  if (w.includes(':') && BY_ID.has(w)) return { id: w, exact: true };
  // `aws-lambda` with no alias of its own: try the bare service name
  const tail = w.replace(/^(aws|gcp|google|azure|ms)-/, '');
  if (ICON_ALIASES[tail] && BY_ID.has(ICON_ALIASES[tail])) return { id: ICON_ALIASES[tail], exact: false };
  const hit = bestIcon(tail.replace(/-/g, ' ')) ?? bestIcon(w.replace(/-/g, ' '));
  return hit ? { id: hit.id, exact: false } : undefined;
}

const cache = new Map<string, ResolvedIcon | undefined>();
let cacheRevision = vendorMarkRevision();

/**
 * `[icon: aws-lambda]` → a glyph.
 *
 * A real vendor mark wins when one has been fetched (see
 * `assets/icons/vendorMarks.ts`); otherwise the bundled neutral glyph stands
 * in and says so via `fallback`/`note`. The memo is invalidated whenever the
 * mark cache grows, so a warmed mark replaces the stand-in on the next build
 * rather than being hidden behind a stale entry.
 */
export function resolveIcon(word: string, colour?: string): ResolvedIcon | undefined {
  const rev = vendorMarkRevision();
  if (rev !== cacheRevision) { cache.clear(); cacheRevision = rev; }

  const key = `${word}|${colour ?? ''}`;
  const hit = cache.get(key);
  if (hit !== undefined || cache.has(key)) return hit;

  const out = computeIcon(word, colour);
  cache.set(key, out);
  return out;
}

function computeIcon(word: string, colour?: string): ResolvedIcon | undefined {
  const w = normaliseIconWord(word);

  const mark = w ? cachedVendorMark(w) : undefined;
  if (mark) {
    return {
      id: mark.full,
      name: w.replace(/-/g, ' '),
      // vendor marks carry their own brand colours; no ink substitution
      src: iconDataUrl(mark.svg, colour),
      exact: true,
      // AWS/Azure/GCP marks are bundled now (src/assets/icons/cloudMarks.ts), so
      // this is only 'iconify' for a mark that genuinely came off the network.
      // Reporting a bundled mark as remote made the icon provenance shown in the
      // browser wrong for all 59 cloud entries.
      source: mark.bundled ? 'bundled' : 'iconify',
    };
  }

  const found = resolveIconId(word);
  const entry = found ? BY_ID.get(found.id) : undefined;
  if (!entry || !found) return undefined;

  const vendor = isVendorWord(w);
  return {
    id: entry.id,
    name: entry.name,
    src: iconDataUrl(entry.svg, colour),
    exact: found.exact,
    ...(vendor
      ? {
        fallback: true,
        source: 'bundled' as const,
        note: pendingAwsWords().has(w)
          ? `The AWS icon for ${w.replace(/-/g, ' ')} is still loading — showing “${entry.name}” until it arrives.`
          : `No ${w.replace(/-/g, ' ')} mark available offline — showing “${entry.name}” as a stand-in.`,
      }
      : { source: 'bundled' as const }),
  };
}

/** Every alias word, for the editor's completion list. */
export const ICON_WORDS: string[] = Object.keys(ICON_ALIASES).sort();
