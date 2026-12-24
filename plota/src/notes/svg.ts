/**
 * Notes and badges — the drawing (NOTES-BADGES-2). One SVG fragment both
 * renderers use: the export writes it into the file, the canvas injects the
 * same markup, so a note looks the same on screen, in SVG/PNG/PDF, from the
 * CLI and from the MCP server.
 *
 * Every painted box carries `data-nbox="x,y,w,h"` (and `data-note`, and the
 * anchor in `data-nanchor`) so the review's detectors can read the notes off
 * the exported file exactly as they read shapes and labels.
 */
import type { Doc, Rect } from '../engine/types.ts';
import { esc, num } from '../io/text.ts';
import { runAttrs } from '../style/labelGeometry.ts';
import type { RichRun } from '../style/richText.ts';
import { glyphFor, noteInks, panelInks } from './style.ts';
import { notePlainText } from './model.ts';
import {
  BADGE_FS, BADGE_W, BODY_FS, BODY_W, TAG_FS, TAG_LS, TAG_W, TITLE_FS, TITLE_W,
  type NotesLayout,
} from './layout.ts';

const FONT = "'Inter Display', Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const FONT_ATTR = esc(FONT);
const box = (r: Rect): string => `${num(r.x)},${num(r.y)},${num(r.w)},${num(r.h)}`;

function spans(runs: RichRun[], x: number, y: number, base: number, link: string, codeInk?: string): string {
  return runs.map((r, i) => {
    const a = runAttrs(r, link, base);
    const st: string[] = [];
    if (a.fontWeight) st.push(`font-weight:${a.fontWeight}`);
    if (a.fontStyle) st.push(`font-style:${a.fontStyle}`);
    if (a.textDecoration) st.push(`text-decoration:${a.textDecoration}`);
    if (a.fontFamily) st.push(`font-family:${a.fontFamily}`);
    if (a.fill) st.push(`fill:${a.fill}`);
    else if (r.code && codeInk) st.push(`fill:${codeInk}`);
    const pos = i === 0 ? ` x="${num(x, 2)}" y="${num(y, 2)}"` : '';
    const s = st.length ? ` style="${st.join(';')}"` : '';
    // the text element preserves spaces: a run boundary is often a space a renderer would strip
    const text = r.text;
    const t = `<tspan${pos}${s}>${esc(text)}</tspan>`;
    return r.href && /^(https?:|mailto:|#)/i.test(r.href.trim())
      ? `<a href="${esc(r.href)}" target="_blank" rel="noopener noreferrer">${t}</a>`
      : t;
  }).join('');
}

function glyphSvg(kind: Parameters<typeof glyphFor>[0], icon: string | undefined, x: number, y: number, size: number, ink: string): string {
  const g = glyphFor(kind, icon);
  if (g.text) {
    return `<text x="${num(x + size / 2)}" y="${num(y + size * 0.82)}" text-anchor="middle" font-family="${FONT_ATTR}" font-size="${num(size * 0.9)}" font-weight="600" fill="${ink}">${esc(g.text)}</text>`;
  }
  const k = size / 12;
  const gl = g.glyph!;
  const paint = gl.fill ? `fill="${ink}" stroke="none"` : `fill="none" stroke="${ink}" stroke-width="${num(1.4 / k, 2)}" stroke-linecap="round" stroke-linejoin="round"`;
  const dot = gl.dot ? `<circle cx="${gl.dot[0]}" cy="${gl.dot[1]}" r="${num(0.95 / k * k, 2)}" fill="${ink}"/>` : '';
  return `<g transform="translate(${num(x, 2)},${num(y, 2)}) scale(${num(k, 3)})"><path d="${gl.d}" ${paint}/>${dot}</g>`;
}

function marker(cx: number, cy: number, r: number, n: number, fill: string, ink: string, ring: string): string {
  const label = String(n);
  const fs = label.length > 2 ? 8 : label.length > 1 ? 9 : 10;
  return `<circle cx="${num(cx)}" cy="${num(cy)}" r="${num(r)}" fill="${fill}" stroke="${ring}" stroke-width="1.5"/>` +
    `<text x="${num(cx)}" y="${num(cy + fs * 0.36)}" text-anchor="middle" font-family="${FONT_ATTR}" font-size="${fs}" font-weight="600" fill="${ink}">${label}</text>`;
}

/** The notes layer as one SVG group ('' when the document has none). */
export function notesSvg(doc: Doc, L: NotesLayout, opts: { interactive?: boolean } = {}): string {
  if (!L.markers.length && !L.entries.length && !L.tags.length) return '';
  const page = doc.theme?.canvasBg ?? '#FFFFFF';
  const P = panelInks(page);
  const ptr = opts.interactive ? ' style="cursor:pointer"' : '';
  const out: string[] = [];
  const byId = new Map(L.entries.map((e) => [e.noteId, e]));

  // the side-notes panel
  if (L.panel) {
    const p = L.panel;
    let s = `<g class="pn-panel" data-nbox="${box(p)}">` +
      `<rect x="${num(p.x)}" y="${num(p.y)}" width="${num(p.w)}" height="${num(p.h)}" rx="10" fill="${P.bg}" stroke="${P.border}" stroke-width="1"/>`;
    if (L.header) {
      s += `<text x="${num(L.header.x)}" y="${num(L.header.y)}" font-family="${FONT_ATTR}" font-size="10" font-weight="600" letter-spacing="1.2" fill="${P.muted}">NOTES</text>`;
    }
    if (opts.interactive) {
      const gx = p.x + p.w - 22;
      const gy = p.y + 10;
      const dots = [0, 4].flatMap((dx) => [0, 4, 8].map((dy) => `<circle cx="${num(gx + dx)}" cy="${num(gy + dy)}" r="1" fill="${P.muted}"/>`)).join('');
      s += `<g data-notes-panel-drag="1" style="cursor:grab">` +
        `<rect x="${num(p.x)}" y="${num(p.y)}" width="${num(p.w)}" height="28" rx="10" fill="transparent"/>` +
        `<g opacity="0.65">${dots}</g>` +
        `</g>`;
    }
    for (const e of L.entries) {
      const ink = noteInks(e.kind, page);
      let g = `<g class="pn-entry" data-note="${esc(e.noteId)}" data-nbox="${box(e)}"${ptr}>`;
      g += marker(e.marker.cx, e.marker.cy, e.marker.r, e.n, ink.fill, ink.onFill, P.bg);
      e.titleLines.forEach((runs, i) => {
        g += `<text xml:space="preserve" font-family="${FONT_ATTR}" font-size="${TITLE_FS}" font-weight="${TITLE_W}" fill="${P.title}">${spans(runs, e.titleX, e.titleY + i * 16, TITLE_W, P.link)}</text>`;
      });
      g += glyphSvg(e.kind, e.note.icon, e.titleX, e.tagY - 9, 10, ink.tag);
      g += `<text x="${num(e.tagX)}" y="${num(e.tagY)}" font-family="${FONT_ATTR}" font-size="${TAG_FS}" font-weight="${TAG_W}" letter-spacing="${TAG_LS}" fill="${ink.tag}">${esc(e.tag)}</text>`;
      if (e.badge) {
        const b = e.badge;
        g += `<rect x="${num(b.x)}" y="${num(b.y)}" width="${num(b.w)}" height="${num(b.h)}" rx="${num(b.h / 2)}" fill="${ink.fill}"/>` +
          `<text x="${num(b.x + b.w / 2)}" y="${num(b.y + b.h / 2 + BADGE_FS * 0.36)}" text-anchor="middle" font-family="${FONT_ATTR}" font-size="${BADGE_FS}" font-weight="${BADGE_W}" fill="${ink.onFill}">${esc(b.text)}</text>`;
      }
      if (e.about) {
        g += `<text x="${num(e.about.x)}" y="${num(e.tagY)}" font-family="${FONT_ATTR}" font-size="${TAG_FS}" font-weight="500" fill="${e.orphan ? noteInks('risk', page).tag : P.muted}">${esc(e.about.text)}</text>`;
      }
      for (const l of e.body) {
        if (l.bullet) {
          g += `<text x="${num(l.bulletX!)}" y="${num(l.y)}" font-family="${FONT_ATTR}" font-size="${BODY_FS}" font-weight="${l.bullet === '•' ? 600 : 500}" fill="${l.bullet === '•' ? ink.tag : P.muted}">${esc(l.bullet)}</text>`;
        }
        if (l.runs.length) g += `<text xml:space="preserve" font-family="${FONT_ATTR}" font-size="${BODY_FS}" font-weight="${BODY_W}" fill="${P.body}">${spans(l.runs, l.x, l.y, BODY_W, P.link, P.title)}</text>`;
      }
      g += '</g>';
      s += g;
    }
    s += '</g>';
    out.push(s);
  }
  // leader lines, under the markers
  for (const l of L.leaders) {
    const ink = noteInks(l.kind, page).leader;
    const d = l.pts.map((p, i) => `${i ? 'L' : 'M'}${num(p.x)},${num(p.y)}`).join(' ');
    out.push(`<path class="pn-leader" data-nleader="${esc(l.noteId)}" data-npts="${l.pts.map((p) => `${num(p.x)} ${num(p.y)}`).join(',')}" d="${d}" fill="none" stroke="${ink}" stroke-width="1" stroke-dasharray="3 3" opacity="0.9"/>`);
  }
  // markers on their anchors
  for (const m of L.markers) {
    const ink = noteInks(m.kind, page);
    const e = byId.get(m.noteId);
    const tip = e ? `${m.n}. ${notePlainText(e.note)}` : String(m.n);
    out.push(`<g class="pn-mark" data-note="${esc(m.noteId)}" data-nanchor="${esc(m.anchorId ?? '')}" data-nbox="${box({ x: m.cx - m.r, y: m.cy - m.r, w: 2 * m.r, h: 2 * m.r })}"${ptr}>` +
      `<title>${esc(tip)}</title>${marker(m.cx, m.cy, m.r, m.n, ink.fill, ink.onFill, page)}</g>`);
  }
  // a note shape's kind tag: glyph + kind, white on the kind's colour
  for (const t of L.tags) {
    const ink = noteInks(t.kind, page);
    out.push(`<g class="pn-badge" data-note="${esc(t.noteId)}" data-nanchor="${esc(t.anchorId ?? '')}" data-nbox="${box(t)}"${ptr}>` +
      `<rect x="${num(t.x)}" y="${num(t.y)}" width="${num(t.w)}" height="${num(t.h)}" rx="${num(t.h / 2)}" fill="${ink.fill}" stroke="${page}" stroke-width="1.5"/>` +
      glyphSvg(t.kind, undefined, t.x + 6, t.y + 3, 10, ink.onFill) +
      `<text x="${num(t.x + 19)}" y="${num(t.y + t.h / 2 + TAG_FS * 0.36)}" font-family="${FONT_ATTR}" font-size="${TAG_FS}" font-weight="${TAG_W}" letter-spacing="${TAG_LS}" fill="${ink.onFill}">${esc(t.text)}</text></g>`);
  }
  for (const b of L.badges) {
    const ink = noteInks(b.kind, page);
    out.push(`<g class="pn-badge" data-note="${esc(b.noteId)}" data-nanchor="${esc(b.anchorId ?? '')}" data-nbox="${box(b)}"${ptr}>` +
      `<rect x="${num(b.x)}" y="${num(b.y)}" width="${num(b.w)}" height="${num(b.h)}" rx="${num(b.h / 2)}" fill="${ink.fill}" stroke="${page}" stroke-width="1.5"/>` +
      `<text x="${num(b.x + b.w / 2)}" y="${num(b.y + b.h / 2 + BADGE_FS * 0.36)}" text-anchor="middle" font-family="${FONT_ATTR}" font-size="${BADGE_FS}" font-weight="${BADGE_W}" fill="${ink.onFill}">${esc(b.text)}</text></g>`);
  }

  return `<g data-part="notes">${out.join('')}</g>`;
}
