/**
 * Session branding — the pure model.
 *
 * Every diagram in this tool draws the same piece of chrome: a small uppercase
 * **kicker**, the diagram's **title**, and a confidentiality **badge**
 * (`Doc.kicker` / `Doc.title` / `Doc.badge`, drawn by the canvas and by
 * `docToSvg`). Those three were per-document, so a team that wanted its own
 * identity had to retype it on every diagram.
 *
 * A **branding profile** is set once for the session and applies to every
 * document — the one already open and every one opened afterwards.
 *
 * ## Precedence (the whole rule, in one place)
 *
 * For each of the four branded fields — `kicker`, `badge`, `banner`
 * (does the bar show at all) and `logo`:
 *
 * ```
 *   profile.enabled === false          → the document's own value
 *   doc.meta.branding.override[field]  → the document's own value
 *   otherwise                          → the profile's value
 * ```
 *
 * and, standing above all of it:
 *
 * > **`Doc.title` is never branded.** Nothing in this module reads or writes
 * > it. Changing the branding can never rename anybody's diagram.
 *
 * The per-document escape hatch is the explicit `override` flag. It is set two
 * ways: the Branding panel's "this diagram keeps its own …" checkbox, and
 * automatically when a hand edit is detected — every apply leaves a `stamp` of
 * what it wrote, so a later value that differs from the stamp can only have
 * come from the user (the Inspector and the Export dialog both edit
 * `doc.kicker` directly and know nothing about branding). A hand edit is
 * therefore never silently overwritten on the next apply.
 *
 * Everything here is a pure function of `(doc, profile)` so the rules can be
 * tested without a store, a canvas or a browser — see `tests/branding.test.mjs`.
 */
import type { Doc, DNode, ID, Rect } from '../engine/types.ts';
import type { TitleBarPaint } from './titleBar.ts';
import { normalizePaint, paintKey } from './titleBar.ts';

// ───────────────────────────────────────────────────────── the profile
/** A logo picture, as uploaded. `src` is a data URL (SVG or PNG). */
export interface BrandingLogo {
  src: string;
  /** natural pixel size, used for the aspect ratio — never distorted */
  w: number;
  h: number;
  name?: string;
  mime?: string;
}

/** Where the managed logo node sits. */
export type LogoPlacement = 'banner' | 'below-banner' | 'custom';

export interface BrandingProfile {
  /** master switch — off means every document keeps whatever it has */
  enabled: boolean;
  kicker: string;
  badge: string;
  /** whether the title bar is drawn at all */
  showBanner: boolean;
  logo: BrandingLogo | null;
  logoPlacement: LogoPlacement;
  /** rendered height in px; the width follows the picture's aspect ratio */
  logoHeight: number;
  /**
   * The colour of the title bar, for every diagram in the session. `null`
   * means "leave it alone" — the house navy, or whatever a document has
   * chosen for itself.
   */
  titleBar: TitleBarPaint | null;
}

export const DEFAULT_BRANDING: BrandingProfile = {
  enabled: false,
  kicker: '',
  badge: '',
  showBanner: true,
  logo: null,
  logoPlacement: 'banner',
  logoHeight: 44,
  titleBar: null,
};

export const LOGO_MIN_H = 12;
export const LOGO_MAX_H = 200;

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

function normalizeLogo(raw: unknown): BrandingLogo | null {
  if (!isObj(raw)) return null;
  const src = str(raw.src);
  if (!src) return null;
  const w = Number(raw.w), h = Number(raw.h);
  return {
    src,
    w: Number.isFinite(w) && w > 0 ? w : 240,
    h: Number.isFinite(h) && h > 0 ? h : 240,
    name: typeof raw.name === 'string' ? raw.name : undefined,
    mime: typeof raw.mime === 'string' ? raw.mime : undefined,
  };
}

/** Coerce anything (a parsed localStorage blob, say) into a valid profile. */
export function normalizeProfile(raw: unknown): BrandingProfile {
  if (!isObj(raw)) return { ...DEFAULT_BRANDING };
  const place = str(raw.logoPlacement, DEFAULT_BRANDING.logoPlacement);
  const height = Number(raw.logoHeight);
  return {
    enabled: bool(raw.enabled, DEFAULT_BRANDING.enabled),
    kicker: str(raw.kicker),
    badge: str(raw.badge),
    showBanner: bool(raw.showBanner, DEFAULT_BRANDING.showBanner),
    logo: normalizeLogo(raw.logo),
    logoPlacement: place === 'below-banner' || place === 'custom' ? place : 'banner',
    logoHeight: clamp(Number.isFinite(height) ? height : DEFAULT_BRANDING.logoHeight,
      LOGO_MIN_H, LOGO_MAX_H),
    titleBar: normalizePaint(raw.titleBar),
  };
}

// ───────────────────────────────────────────── the document's own state
export type BrandField = 'kicker' | 'badge' | 'banner' | 'logo';
export const BRAND_FIELDS: BrandField[] = ['kicker', 'badge', 'banner', 'logo'];

/**
 * The title bar's colour follows the same precedence as the four text fields
 * but is not one of them: it is a paint, not a string, and it has no entry in
 * `ResolvedChrome.source` (which callers deep-compare). It is therefore a
 * field a document can *own* without being a `BrandField`.
 */
export type OwnedField = BrandField | 'titleBar';
export const OWNED_FIELDS: OwnedField[] = [...BRAND_FIELDS, 'titleBar'];

/** Per-document branding state, stored under `doc.meta.branding`. */
export interface DocBrandState {
  /** fields this document has been deliberately given for itself */
  override?: Partial<Record<OwnedField, boolean>>;
  /** the last values session branding wrote, so a hand edit is detectable */
  stamp?: { kicker?: string; badge?: string; banner?: boolean; logo?: string; titleBar?: string };
}

/** Stable id of the managed logo node. One per document, never duplicated. */
export const LOGO_NODE_ID: ID = 'brand__logo';
/** Marker every managed branding node carries, so derivations can skip it. */
export const BRAND_ROLE = 'brandingRole';

export function docBrandState(doc: Doc): DocBrandState {
  const raw = (doc.meta as { branding?: unknown } | undefined)?.branding;
  if (!isObj(raw)) return {};
  const out: DocBrandState = {};
  if (isObj(raw.override)) {
    const o: Partial<Record<OwnedField, boolean>> = {};
    for (const f of OWNED_FIELDS) if (raw.override[f] === true) o[f] = true;
    out.override = o;
  }
  if (isObj(raw.stamp)) {
    out.stamp = {
      kicker: typeof raw.stamp.kicker === 'string' ? raw.stamp.kicker : undefined,
      badge: typeof raw.stamp.badge === 'string' ? raw.stamp.badge : undefined,
      banner: typeof raw.stamp.banner === 'boolean' ? raw.stamp.banner : undefined,
      logo: typeof raw.stamp.logo === 'string' ? raw.stamp.logo : undefined,
      titleBar: typeof raw.stamp.titleBar === 'string' ? raw.stamp.titleBar : undefined,
    };
  }
  return out;
}

/** True when this document keeps `field` for itself. */
export function isOverridden(doc: Doc, field: OwnedField): boolean {
  return docBrandState(doc).override?.[field] === true;
}

/** Fingerprint of a logo, so "same picture" is cheap to decide. */
export function logoKey(logo: BrandingLogo | null): string {
  if (!logo) return '';
  let h = 0x811c9dc5;
  for (let i = 0; i < logo.src.length; i++) {
    h ^= logo.src.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return 'l_' + h.toString(36) + '_' + (logo.src.length % 46656).toString(36);
}

/**
 * Fields the user has edited by hand since the last apply.
 *
 * Only meaningful once a stamp exists: before the first apply the document's
 * values are simply its own, and the *first* apply is what claims them.
 */
export function manualEdits(doc: Doc): BrandField[] {
  const { stamp } = docBrandState(doc);
  if (!stamp) return [];
  const out: BrandField[] = [];
  if (stamp.kicker !== undefined && (doc.kicker ?? '') !== stamp.kicker) out.push('kicker');
  if (stamp.badge !== undefined && (doc.badge ?? '') !== stamp.badge) out.push('badge');
  if (stamp.banner !== undefined && !!doc.banner !== stamp.banner) out.push('banner');
  return out;
}

/**
 * Has the title bar been recoloured by hand since the last apply?
 *
 * Same rule as `manualEdits`, kept separate because the paint is not a
 * `BrandField`: a colour the user picked in the Inspector is never silently
 * repainted by the session profile on the next tick.
 */
export function titleBarEdited(doc: Doc): boolean {
  const { stamp } = docBrandState(doc);
  return stamp?.titleBar !== undefined && paintKey(doc.titleBar) !== stamp.titleBar;
}

/**
 * The paint this document should carry: the session's when branding owns the
 * bar, the document's own otherwise. `null` means the house navy.
 */
export function resolveTitleBar(doc: Doc, profile: BrandingProfile): TitleBarPaint | null {
  const owned = isOverridden(doc, 'titleBar') || titleBarEdited(doc);
  if (!profile.enabled || !profile.titleBar || owned) return doc.titleBar ?? null;
  return profile.titleBar;
}

// ───────────────────────────────────────────────────────── precedence
export interface ResolvedChrome {
  /** always the document's own — branding never touches it */
  title: string;
  kicker: string;
  badge: string;
  banner: boolean;
  logo: BrandingLogo | null;
  /** which side of the precedence rule won, per field */
  source: Record<BrandField, 'session' | 'document'>;
}

/**
 * The one precedence rule, applied. Pure: no store, no side effects.
 *
 * `manual` may name extra fields to treat as document-owned for this call —
 * that is how a hand edit wins on the very apply that discovers it.
 */
export function resolveBranding(
  doc: Doc,
  profile: BrandingProfile,
  manual: BrandField[] = [],
): ResolvedChrome {
  const st = docBrandState(doc);
  const owned = new Set<BrandField>(manual);
  for (const f of BRAND_FIELDS) if (st.override?.[f]) owned.add(f);

  const from = (f: BrandField): 'session' | 'document' =>
    (!profile.enabled || owned.has(f) ? 'document' : 'session');

  const docLogo = docLogoOf(doc);
  return {
    title: doc.title,
    kicker: from('kicker') === 'session' ? profile.kicker : (doc.kicker ?? ''),
    badge: from('badge') === 'session' ? profile.badge : (doc.badge ?? ''),
    banner: from('banner') === 'session' ? profile.showBanner : !!doc.banner,
    logo: from('logo') === 'session' ? profile.logo : docLogo,
    source: {
      kicker: from('kicker'), badge: from('badge'), banner: from('banner'), logo: from('logo'),
    },
  };
}

/** The logo the document already carries, read back off its managed node. */
export function docLogoOf(doc: Doc): BrandingLogo | null {
  const n = doc.nodes?.[LOGO_NODE_ID];
  const im = n?.image;
  if (!n || !im) return null;
  const assets = (doc.meta?.assets ?? {}) as Record<string, { src?: string; name?: string; mime?: string }>;
  const id = im.assetId ?? (im.src.startsWith('asset:') ? im.src.slice(6) : '');
  const src = (id && assets[id]?.src) || (im.src.startsWith('asset:') ? '' : im.src);
  if (!src) return null;
  return {
    src,
    w: im.naturalW ?? n.w,
    h: im.naturalH ?? n.h,
    name: assets[id]?.name ?? im.alt,
    mime: assets[id]?.mime,
  };
}

// ───────────────────────────────────────────────────────── logo geometry
/** The banner strip both renderers draw: `Canvas.tsx` and `exportSvg.ts`. */
export const BANNER_H = 92;
export const BANNER_GUTTER = 34;

/**
 * Top edge of the confidentiality pill inside a banner rect.
 *
 * The two banners put it in different places: the page chrome draws a 24 px
 * pill at `y = 34`, and a `figBanner` node puts a 26 px one a fixed 24 px off
 * its own bottom edge. Both are read off the renderers, not guessed.
 */
export function badgeTop(host: Rect): number {
  return host.h >= 100 ? host.y + host.h - 50 : host.y + 34;
}

/** What `exportSvg` reserves for the confidentiality pill. */
export const badgeWidth = (badge: string): number => (badge ? badge.length * 6.6 + 26 : 0);

/**
 * The rectangle the branded bar actually occupies.
 *
 * There are two banners in this codebase and branding has to cover both. A
 * plain document draws `Doc.kicker` / `Doc.title` / `Doc.badge` as page chrome
 * (the strip the canvas and `docToSvg` paint at `y = 0`). A document built
 * from the figure library instead carries a real **`figBanner` node**, which
 * paints over that strip and reads its kicker and badge out of
 * `meta.figKicker` / `meta.figBadge`. Whichever is in front is the one the
 * logo has to sit inside.
 */
export function bannerHost(doc: Doc, chrome: Pick<ResolvedChrome, 'banner'>): Rect | null {
  const order = doc.order?.length ? doc.order : Object.keys(doc.nodes ?? {});
  for (const id of order) {
    const n = doc.nodes?.[id];
    if (n && n.kind === 'figBanner' && !n.hidden) return { x: n.x, y: n.y, w: n.w, h: n.h };
  }
  return chrome.banner ? { x: 0, y: 0, w: Math.max(1, doc.width || 1400), h: BANNER_H } : null;
}

/** Every `figBanner` node in the document, in paint order. */
export function figBanners(doc: Doc): DNode[] {
  const order = doc.order?.length ? doc.order : Object.keys(doc.nodes ?? {});
  return order.map((id) => doc.nodes?.[id]).filter((n): n is DNode => !!n && n.kind === 'figBanner');
}

/**
 * Where the managed logo node goes, for a resolved chrome.
 *
 * The width always follows the picture's aspect ratio, so nothing is ever
 * stretched: the height is what the user sets, the width is derived.
 *
 * `banner` tucks the logo into the title bar, clear of the badge pill;
 * `below-banner` parks it under the bar at the right margin. `custom` is
 * handled by the caller, which leaves an existing node where the user put it.
 */
export function logoRect(
  doc: Doc,
  chrome: Pick<ResolvedChrome, 'banner' | 'badge'>,
  logo: BrandingLogo,
  placement: LogoPlacement,
  heightPx: number,
): Rect {
  const h = clamp(heightPx, LOGO_MIN_H, LOGO_MAX_H);
  const aspect = logo.w > 0 && logo.h > 0 ? logo.w / logo.h : 1;
  const w = Math.max(8, Math.round(h * aspect));
  const pageW = Math.max(1, doc.width || 1400);
  const host = bannerHost(doc, chrome);

  if (placement === 'banner' && host) {
    // Where the free space is depends on which bar we are in, and the bar
    // itself says which one that is.
    //
    // A tall `figBanner` (105 px) sizes its **title box** to run right up to
    // the badge, so there is nothing to the badge's left to take — the logo
    // goes in the corner *above* it, its height capped to that gap so an
    // oversized logo shrinks (keeping its aspect ratio) instead of colliding.
    //
    // The 92 px page chrome draws its title as free text with no box, so the
    // strip to the left of the badge is genuinely free: the logo sits there,
    // centred, at the height the user asked for.
    const bw = badgeWidth(chrome.badge);
    if (chrome.badge && host.h >= 100) {
      const gap = Math.max(LOGO_MIN_H, badgeTop(host) - host.y - 12);
      const fh = Math.min(h, gap);
      const fw = Math.max(8, Math.round(fh * aspect));
      return {
        x: Math.max(host.x, Math.round(host.x + host.w - BANNER_GUTTER - fw)),
        y: Math.round(host.y + 6), w: fw, h: Math.round(fh),
      };
    }
    const right = host.x + host.w - BANNER_GUTTER - (bw ? bw + 18 : 0);
    return {
      x: Math.max(host.x, Math.round(right - w)),
      y: Math.round(host.y + (host.h - h) / 2), w, h: Math.round(h),
    };
  }
  // below the bar (and the fallback when there is no bar to sit in)
  const top = host ? Math.round(host.y + host.h + 14) : 14;
  return { x: Math.max(0, Math.round(pageW - BANNER_GUTTER - w)), y: top, w, h: Math.round(h) };
}

// ───────────────────────────────────────────────────────── the plan
/**
 * Everything an apply would do to one document, as data.
 *
 * Split out from the mutation so the rules can be asserted without immer, a
 * store or a DOM. `changed` is false when the document already matches, which
 * is what makes applying idempotent (and safe to run on every store tick).
 */
export interface BrandingPlan {
  kicker: string;
  badge: string;
  banner: boolean;
  /** the title bar's colour; null = the house navy */
  titleBar: TitleBarPaint | null;
  /** null means "remove the managed logo node" */
  logo: BrandingLogo | null;
  /** absolute rect for the logo node; undefined for `custom` placement */
  logoRect?: Rect;
  /** overrides to write back (hand edits promoted to explicit ownership) */
  override: Partial<Record<OwnedField, boolean>>;
  stamp: DocBrandState['stamp'];
  changed: boolean;
  source: Record<BrandField, 'session' | 'document'>;
}

export function brandingPlan(doc: Doc, profile: BrandingProfile): BrandingPlan {
  // A profile that is switched off is not "apply the empty profile", it is
  // "do not touch this document at all" — no stamp, no overrides, no logo.
  if (!profile.enabled) {
    const own = resolveBranding(doc, profile);
    return {
      kicker: own.kicker, badge: own.badge, banner: own.banner, logo: own.logo,
      titleBar: doc.titleBar ?? null,
      override: docBrandState(doc).override ?? {}, stamp: docBrandState(doc).stamp,
      changed: false, source: own.source,
    };
  }
  const manual = manualEdits(doc);
  const chrome = resolveBranding(doc, profile, manual);
  const st = docBrandState(doc);

  const override: Partial<Record<OwnedField, boolean>> = { ...(st.override ?? {}) };
  for (const f of manual) override[f] = true;
  // a bar the user recoloured by hand becomes the document's own, for good
  if (titleBarEdited(doc)) override.titleBar = true;
  const bar = resolveTitleBar(doc, profile);

  const stamp: DocBrandState['stamp'] = {
    kicker: chrome.kicker,
    badge: chrome.badge,
    banner: chrome.banner,
    logo: logoKey(chrome.logo),
    titleBar: paintKey(bar),
  };

  const existing = doc.nodes?.[LOGO_NODE_ID];
  const rect = chrome.logo
    ? (profile.logoPlacement === 'custom' && existing
      ? undefined
      : logoRect(doc, chrome, chrome.logo, profile.logoPlacement, profile.logoHeight))
    : undefined;

  const sameLogo = logoKey(docLogoOf(doc)) === logoKey(chrome.logo);
  const sameRect = !rect || (existing
    ? existing.x === rect.x && existing.y === rect.y && existing.w === rect.w && existing.h === rect.h
    : false);

  const staleBanner = figBanners(doc).some((n) => {
    const m = (n.meta ?? {}) as Record<string, unknown>;
    return (typeof m.figKicker === 'string' ? m.figKicker : '') !== chrome.kicker
      || (typeof m.figBadge === 'string' ? m.figBadge : '') !== chrome.badge
      || !!n.hidden === chrome.banner;
  });

  const changed = staleBanner ||
    paintKey(doc.titleBar) !== paintKey(bar) ||
    (doc.kicker ?? '') !== chrome.kicker ||
    (doc.badge ?? '') !== chrome.badge ||
    !!doc.banner !== chrome.banner ||
    !sameLogo || !sameRect ||
    !sameOverride(st.override, override) ||
    !sameStamp(st.stamp, stamp);

  return { ...chrome, titleBar: bar, logoRect: rect, override, stamp, changed, source: chrome.source };
}

function sameOverride(
  a: Partial<Record<OwnedField, boolean>> | undefined,
  b: Partial<Record<OwnedField, boolean>>,
): boolean {
  return OWNED_FIELDS.every((f) => (a?.[f] === true) === (b[f] === true));
}

function sameStamp(a: DocBrandState['stamp'], b: DocBrandState['stamp']): boolean {
  return !!a && a.kicker === b?.kicker && a.badge === b?.badge
    && a.banner === b?.banner && a.logo === b?.logo && a.titleBar === b?.titleBar;
}

/** A managed logo node, built from a plan. Shape only — no store involved. */
export function logoNode(rect: Rect, assetId: ID, logo: BrandingLogo): DNode {
  return {
    id: LOGO_NODE_ID,
    kind: 'image',
    styleKey: 'image',
    layer: 'base',
    x: rect.x, y: rect.y, w: rect.w, h: rect.h,
    text: '',
    // `contain` is what keeps the aspect ratio honest even if the user
    // resizes the node by hand afterwards
    image: {
      src: 'asset:' + assetId, assetId, fit: 'contain',
      alt: logo.name ?? 'Logo', naturalW: logo.w, naturalH: logo.h,
    },
    meta: { [BRAND_ROLE]: 'logo' },
  };
}
