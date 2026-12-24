/**
 * Slide lint: every text holder the builder placed is checked for overflow,
 * leaving the slide, overlapping another holder, a font below 9 px, and
 * contrast under 4.5:1 for text under 18 px, and WORDBREAK: one word wider
 * than its box (a long compound in a card or a step), which breaks mid-word
 * or sticks out. (Tables report their own narrow columns and code slides
 * their own long lines, in the layouts.) Connectors are routed as the slide
 * draws them: LINKBOX is one through a box, its own included, LINKTEXT one
 * through a text, a zone title or another connector's label (or that label on a box).
 *
 * OVERFLOW and OFFSLIDE are errors (the build fails); the rest are warnings.
 */
import type { LintIssue } from './types.ts';
import type { Page, TextRecord } from './page.ts';
import { PAGE_BORDER, SLIDE_H, SLIDE_W } from './workarounds.ts';
import { crosses, overlaps, type Area } from './links.ts';
import { lineWidth } from './measure.ts';
import { planLabels } from '../routing/labels.ts';
import { edgeLabelChipRect } from '../style/edgeLabelGeometry.ts';
import { textWidth } from '../style/interMetrics.ts';

function luminance(hex: string): number {
  const h = hex.replace(/^#/, '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6);
  const c = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

/** WCAG contrast ratio of two `#rrggbb` colours. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const isHex = (s: string | undefined): s is string => !!s && /^#[0-9a-f]{3,8}$/i.test(s);

const clip = (s: string, n = 40): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The widest word of a proportional text against its box. */
function longWord(tx: TextRecord, issue: Issue): void {
  const words = (tx.full ?? tx.s).split(/\s+/).filter(Boolean);
  let worst = '';
  let ww = 0;
  for (const w of words) {
    const px = textWidth(w, tx.size, (tx.weight ?? 400) as 400, tx.ls ?? 0);
    if (px > ww) { ww = px; worst = w; }
  }
  if (ww > tx.w + 1) {
    issue('WORDBREAK', 'warning', `the word "${clip(worst, 30)}" is ${Math.round(ww)} px wide at ${tx.size} px, its box ${Math.round(tx.w)} px: it breaks mid-word or sticks out`,
      clip(tx.s), 'shorten or hyphenate the word ("data-pipeline" → "data- pipeline"), or give it a wider box (fewer cards or columns)');
  }
}

type Issue = (code: LintIssue['code'], severity: LintIssue['severity'], message: string, text?: string, fix?: string) => void;

/** Where a holder's ink is: its widest line and its height, not the whole holder. */
function inkOf(t: TextRecord): Area {
  const m = { weight: t.weight, mono: t.mono, ls: t.ls };
  const w = Math.min(t.w, Math.max(...(t.full ?? t.s).split('\n').map((l) => lineWidth(l, t.size, m))));
  const h = Math.min(t.h, t.need);
  return {
    x: t.align === 'right' ? t.x + t.w - w : t.align === 'center' ? t.x + (t.w - w) / 2 : t.x,
    y: t.valign === 'bottom' ? t.y + t.h - h : t.valign === 'middle' ? t.y + (t.h - h) / 2 : t.y,
    w, h,
  };
}

/** Connectors through boxes and labels. */
function lintLinks(page: Page, issue: Issue): void {
  const edges = Object.values(page.edges);
  if (!edges.length) return;
  const paths = page.paths();
  const boxes = page.solids.filter((q) => q.kind === 'box');
  const nameAt = ([x, y]: [number, number]): string | undefined =>
    boxes.find((q) => x > q.x - 4 && x < q.x + q.w + 4 && y > q.y - 4 && y < q.y + q.h + 4)?.s;
  const lineName = (id: string): string => {
    const pts = paths[id] ?? [];
    const [a, b] = pts.length ? [nameAt(pts[0]), nameAt(pts[pts.length - 1])] : [undefined, undefined];
    return a && b ? `${clip(a, 24)} → ${clip(b, 24)}` : page.edges[id].label ? clip(page.edges[id].label!, 30) : 'a connector';
  };
  const pointsOf = (e: { id: string }) => (paths[e.id] ?? []).map(([x, y]) => ({ x: x + PAGE_BORDER, y: y + PAGE_BORDER }));
  const font = (e: { style?: { fontSize?: number; fontWeight?: number } }) => ({ fs: e.style?.fontSize ?? 11, weight: e.style?.fontWeight ?? 600 });
  const spots = planLabels({ edges, nodes: page.nodes, points: pointsOf, metrics: font });
  const chips = edges.filter((e) => e.label && spots[e.id] && (paths[e.id]?.length ?? 0) > 1).map((e) => {
    const m = font(e);
    const r = edgeLabelChipRect(pointsOf(e), spots[e.id].t, e.label!, m.fs, m.weight, spots[e.id]);
    return { id: e.id, s: e.label!, x: r.x - PAGE_BORDER, y: r.y - PAGE_BORDER, w: r.w, h: r.h };
  });
  // texts inside a box are the box's: LINKBOX says it once
  const free = page.texts.map((t) => ({ ...inkOf(t), s: t.s }))
    .filter((t) => !boxes.some((q) => t.x >= q.x - 1 && t.y >= q.y - 1 && t.x + t.w <= q.x + q.w + 1 && t.y + t.h <= q.y + q.h + 1));
  const labels = [...free, ...page.solids.filter((q) => q.kind === 'label')];
  for (const c of chips) {
    for (const q of boxes) {
      if (overlaps(c, q, 3)) issue('LINKTEXT', 'warning', `the label "${clip(c.s)}" covers "${clip(q.s)}"`, c.s, 'shorten the label, or leave more room between the boxes');
    }
  }
  for (const e of edges) {
    const pts = paths[e.id];
    if (!pts || pts.length < 2) continue;
    for (const q of boxes) {
      if (crosses(pts, q, 3)) issue('LINKBOX', 'warning', `connector ${lineName(e.id)} runs through "${clip(q.s)}"`, q.s, 'move one of the boxes, or let the layout choose the sides (leave out "sides")');
    }
    for (const q of labels) {
      if (crosses(pts, q, 2)) issue('LINKTEXT', 'warning', `connector ${lineName(e.id)} runs through "${clip(q.s)}"`, q.s, 'leave a free row or column for the connector');
    }
    for (const q of chips) {
      if (q.id !== e.id && crosses(pts, q, 2)) issue('LINKTEXT', 'warning', `connector ${lineName(e.id)} runs through the label "${clip(q.s)}"`, q.s, 'shorten the label, or leave more room between the boxes');
    }
  }
}

export function lintPage(page: Page, idx: number): LintIssue[] {
  const out: LintIssue[] = [];
  const issue: Issue = (code, severity, message, text, fix) =>
    out.push({ page: idx, code, severity, message, ...(text !== undefined ? { text } : {}), ...(fix ? { fix } : {}) });
  const ground = page.ground;
  for (const tx of page.texts) {
    if (tx.need > tx.h + 1) issue('OVERFLOW', 'error', `${Math.round(tx.need)} px needed in ${Math.round(tx.h)} px`, tx.s);
    if (tx.x < 0 || tx.y < 0 || tx.x + tx.w > SLIDE_W + 1 || tx.y + tx.h > SLIDE_H + 1) issue('OFFSLIDE', 'error', 'text leaves the slide', tx.s);
    if (tx.size < 9) issue('TINY', 'warning', `${tx.size.toFixed(1)} px font`, tx.s);
    const on = tx.on ?? ground;
    if (isHex(tx.color) && isHex(on) && tx.size < 18) {
      const r = contrast(tx.color, on);
      if (r < 4.5) issue('CONTRAST', 'warning', `${r.toFixed(2)}:1 (${tx.color} on ${on})`, tx.s);
    }
    // tables report their own narrow columns (kit.table); code its own long lines (layouts.code)
    if (!tx.mono && tx.role !== 'table-text') longWord(tx, issue);
  }
  page.settle();
  lintLinks(page, issue);
  const T = page.texts;
  for (let i = 0; i < T.length; i++) {
    for (let j = i + 1; j < T.length; j++) {
      const a = T[i];
      const b = T[j];
      const ah = Math.min(a.h, a.need);
      const bh = Math.min(b.h, b.need);
      if (a.x < b.x + b.w - 2 && b.x < a.x + a.w - 2 && a.y < b.y + bh - 2 && b.y < a.y + ah - 2) {
        issue('OVERLAP', 'warning', `"${a.s.slice(0, 30)}" overlaps "${b.s.slice(0, 30)}"`, a.s);
      }
    }
  }
  return out;
}

/** One line per issue, the way the CLI prints them: page, code, problem, text, then the fix. */
export function formatIssue(i: LintIssue): string {
  return `p${String(i.page).padStart(2, '0')} ${i.code.padEnd(9)} ${i.message}${i.text ? `: "${i.text}"` : ''}${i.fix ? ` → fix: ${i.fix}` : ''}`;
}

export function lintSummary(issues: LintIssue[]): { errors: number; warnings: number; byCode: Record<string, number> } {
  const byCode: Record<string, number> = {};
  for (const i of issues) byCode[i.code] = (byCode[i.code] ?? 0) + 1;
  return {
    errors: issues.filter((i) => i.severity === 'error').length,
    warnings: issues.filter((i) => i.severity === 'warning').length,
    byCode,
  };
}
