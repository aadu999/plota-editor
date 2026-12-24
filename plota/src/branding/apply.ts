/**
 * Applying a branding profile to a document.
 *
 * `applyBrandingDraft` is the only writer. It is a pure-ish immer mutation
 * (draft in, nothing else touched) driven entirely by `brandingPlan`, so the
 * precedence rules live in `model.ts` and this file only moves bytes. It is
 * idempotent: running it twice changes nothing the second time, which is what
 * lets the session bootstrap run it on every store tick.
 *
 * The logo is a **real `image` node** (`LOGO_NODE_ID`) with its picture in the
 * document's asset table, exactly like any dropped image. That is deliberate:
 * a node is drawn by the canvas and by `docToSvg` through the same code path
 * every other node uses, so the banner logo cannot possibly render differently
 * in an export than it does on screen.
 */
import type { Doc } from '../engine/types.ts';
import { gcAssets, upsertAssetDraft } from '../assets/images.ts';
import type { BrandingProfile } from './model.ts';
import { BANNER_H, LOGO_NODE_ID, brandingPlan, figBanners, logoNode } from './model.ts';
import type { TitleBarPaint } from './titleBar.ts';
import { BAR_META, paintFromMeta, paintKey, titleBarInks } from './titleBar.ts';
import { clearOfBanner } from '../io/pageFit.ts';

/**
 * Apply `profile` to `draft`. Returns true when anything changed.
 *
 * `Doc.title` is never read and never written here — see the precedence note
 * in `model.ts`.
 */
export function applyBrandingDraft(draft: Doc, profile: BrandingProfile): boolean {
  const plan = brandingPlan(draft, profile);
  // The title bar's colour has to reach a `figBanner` node whether or not
  // session branding is switched on, because the *document's own* paint is
  // delivered by the same channel — see `syncTitleBarNodes`.
  const bar = syncTitleBarNodes(draft, plan.titleBar);
  if (!plan.changed) return bar;

  draft.titleBar = plan.titleBar ?? undefined;
  draft.kicker = plan.kicker || undefined;
  draft.badge = plan.badge || undefined;
  draft.banner = plan.banner;
  // a banner that appears must never sit over the drawing
  clearOfBanner(draft, BANNER_H);

  // A figure-kit document paints its own `figBanner` node over the page
  // chrome, so branding has to reach that too — its kicker and badge, and
  // whether it shows. Its **text is the diagram's own title** and is never
  // touched, which is the same rule `Doc.title` follows.
  for (const n of figBanners(draft)) {
    const node = draft.nodes[n.id];
    if (!node) continue;
    node.meta = { ...(node.meta ?? {}), figKicker: plan.kicker, figBadge: plan.badge };
    node.hidden = !plan.banner;
  }

  if (plan.logo) {
    const assetId = upsertAssetDraft(draft, {
      src: plan.logo.src, w: plan.logo.w, h: plan.logo.h,
      name: plan.logo.name ?? 'logo', mime: plan.logo.mime,
    });
    const existing = draft.nodes[LOGO_NODE_ID];
    const rect = plan.logoRect ?? { x: existing?.x ?? 0, y: existing?.y ?? 0, w: existing?.w ?? 80, h: existing?.h ?? 40 };
    const next = logoNode(rect, assetId, plan.logo);
    if (existing) {
      // keep whatever the user has done to the node by hand that branding
      // does not own (its layer, its lock, a custom position)
      Object.assign(existing, next, {
        x: plan.logoRect ? next.x : existing.x,
        y: plan.logoRect ? next.y : existing.y,
        w: plan.logoRect ? next.w : existing.w,
        h: plan.logoRect ? next.h : existing.h,
      });
    } else {
      draft.nodes[LOGO_NODE_ID] = next;
    }
    if (!draft.order.includes(LOGO_NODE_ID)) draft.order.push(LOGO_NODE_ID);
  } else if (draft.nodes[LOGO_NODE_ID]) {
    delete draft.nodes[LOGO_NODE_ID];
    draft.order = draft.order.filter((id) => id !== LOGO_NODE_ID);
  }

  if (!draft.meta) draft.meta = {};
  draft.meta.branding = { override: plan.override, stamp: plan.stamp };
  gcAssets(draft);
  return true;
}

/**
 * Push the resolved title-bar paint onto every `figBanner` node.
 *
 * `ShapeDef.decor` is handed geometry and can reach its node but never the
 * document, so a figure banner learns the document's colour the same way it
 * already learns its kicker and badge: through `meta`. The title's own ink
 * goes on `style.color`, because that is what both renderers read for a
 * node's primary label — which is what keeps the canvas and the export
 * identical.
 *
 * Writes only what actually differs, so this is safe to run on every store
 * tick (it is called from a derived, history-free pass).
 */
function syncTitleBarNodes(draft: Doc, paint: TitleBarPaint | null): boolean {
  let touched = false;
  const ink = paint ? titleBarInks(paint).title : null;
  for (const n of figBanners(draft)) {
    const node = draft.nodes[n.id];
    if (!node) continue;
    const had = paintFromMeta(node.meta);
    if (paintKey(had) !== paintKey(paint)) {
      const meta: Record<string, unknown> = { ...(node.meta ?? {}) };
      for (const key of Object.values(BAR_META)) delete meta[key];
      if (paint) {
        meta[BAR_META.from] = paint.from;
        meta[BAR_META.to] = paint.to;
        if (paint.mid) meta[BAR_META.mid] = paint.mid;
        if (paint.ink) meta[BAR_META.ink] = paint.ink;
      }
      node.meta = meta;
      touched = true;
    }
    // `style.color` is only ours while a paint is on the node: dropping the
    // paint restores the theme's white, but a colour on a bar we never painted
    // is the author's and is left exactly where it is.
    const want = ink ?? (had ? undefined : node.style?.color);
    if ((node.style?.color ?? undefined) !== (want ?? undefined)) {
      const style = { ...(node.style ?? {}) };
      if (want === undefined) delete style.color; else style.color = want;
      // an emptied style object is deleted, not left behind: the node has to
      // come back to exactly the shape it shipped in, metadata included
      if (Object.keys(style).length) node.style = style; else delete node.style;
      touched = true;
    }
  }
  return touched;
}
