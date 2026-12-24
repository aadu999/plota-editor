/**
 * The template's own PowerPoint parts, kept for the way back.
 *
 * An imported template (`convertPptx`) is redrawn in Plota, but a deck built
 * on it is handed over as a .pptx, and that file should use the company's
 * real slide masters, layouts and theme — its placeholders, its fonts, its
 * colour scheme — not a look-alike. So at import the masters, layouts and
 * themes (with everything they reference: logos, background pictures, tags)
 * are kept as they were, and the exporter re-emits them unchanged.
 */
import type { Layout, Pkg } from '../package.ts';
import { kid, kids, parse } from '../xml.ts';
import { bytesToBase64 } from '../draw.ts';

export interface TemplateOoxml {
  v: 1;
  /** XML parts by path (masters, layouts, themes, their `.rels`, and what they reference) */
  parts: Record<string, string>;
  /** binary parts by path, base64 */
  bin: Record<string, string>;
  /** content type of each part (overrides) and of each extension (defaults) */
  types: Record<string, string>;
  defaults: Record<string, string>;
  /** masters in order, with their `p:sldMasterId` ids */
  masters: { path: string; id: string }[];
  /** the layout part of each template layout page */
  layouts: Record<string, string>;
  /** the layout part a sample slide page was built on */
  samples: Record<string, string>;
  /** a layout with nothing on it (type blank), for slides drawn without one */
  blank?: string;
  /** slide size, EMU */
  sldSz: [number, number];
  notesSz?: [number, number];
  /** the presentation's `p:defaultTextStyle`, as XML */
  defaultTextStyle?: string;
}

const SKIP_TYPES = new Set(['slide', 'notesSlide', 'notesMaster', 'handoutMaster', 'commentAuthors', 'comments', 'presProps', 'viewProps']);
const MAX_BYTES = 40 * 1024 * 1024;

function rawElement(xml: string, tag: string): string | undefined {
  const i = xml.indexOf(`<${tag}`);
  if (i < 0) return undefined;
  const close = `</${tag}>`;
  const j = xml.indexOf(close, i);
  if (j < 0) return undefined;
  return xml.slice(i, j + close.length);
}

/** Keep the masters, layouts and themes of an opened package. Undefined when they are too big to keep. */
export async function captureOoxml(pkg: Pkg, layoutPage: Map<Layout, string>, samples: { pageId: string; layout: Layout }[]): Promise<TemplateOoxml | undefined> {
  const zip = pkg.zip;
  const typesXml = await zip.text('[Content_Types].xml').catch(() => undefined);
  const presXml = await zip.text('ppt/presentation.xml').catch(() => undefined);
  if (!typesXml || !presXml) return undefined;
  const types: Record<string, string> = {};
  const defaults: Record<string, string> = {};
  const tdoc = kid(parse(typesXml), 'Types');
  for (const d of kids(tdoc, 'Default')) if (d.a.Extension && d.a.ContentType) defaults[d.a.Extension.toLowerCase()] = d.a.ContentType;
  for (const o of kids(tdoc, 'Override')) if (o.a.PartName && o.a.ContentType) types[o.a.PartName.replace(/^\//, '')] = o.a.ContentType;

  const presRels = await zip.text('ppt/_rels/presentation.xml.rels').catch(() => undefined);
  const relMap = new Map<string, string>();
  for (const r of kids(kid(parse(presRels ?? ''), 'Relationships'), 'Relationship')) if (r.a.Id && r.a.Target) relMap.set(r.a.Id, r.a.Target);
  const pe = kid(parse(presXml), 'p:presentation');
  const masters: { path: string; id: string }[] = [];
  for (const m of kids(kid(pe, 'p:sldMasterIdLst'), 'p:sldMasterId')) {
    const t = relMap.get(m.a['r:id'] ?? '');
    if (!t) continue;
    masters.push({ path: t.startsWith('/') ? t.slice(1) : `ppt/${t.replace(/^\.\//, '')}`, id: m.a.id ?? '' });
  }
  if (!masters.length) return undefined;

  const parts: Record<string, string> = {};
  const bin: Record<string, string> = {};
  let bytes = 0;
  const queue = masters.map((m) => m.path);
  const seen = new Set<string>();
  const isText = (p: string): boolean => /\.(xml|rels|vml)$/i.test(p);
  while (queue.length) {
    const path = queue.shift()!;
    if (seen.has(path)) continue;
    seen.add(path);
    const data = await zip.read(path).catch(() => undefined);
    if (!data) continue;
    bytes += data.length;
    if (bytes > MAX_BYTES) return undefined;
    if (isText(path)) parts[path] = new TextDecoder().decode(data);
    else bin[path] = bytesToBase64(data);
    const slash = path.lastIndexOf('/');
    const relPath = `${path.slice(0, slash + 1)}_rels/${path.slice(slash + 1)}.rels`;
    const rels = await zip.text(relPath).catch(() => undefined);
    if (!rels) continue;
    parts[relPath] = rels;
    for (const r of kids(kid(parse(rels), 'Relationships'), 'Relationship')) {
      if (r.a.TargetMode === 'External' || !r.a.Target) continue;
      const type = (r.a.Type ?? '').split('/').pop() ?? '';
      if (SKIP_TYPES.has(type)) continue;
      const dir = path.slice(0, slash + 1);
      const out: string[] = [];
      for (const seg of (r.a.Target.startsWith('/') ? r.a.Target.slice(1) : dir + r.a.Target).split('/')) {
        if (seg === '..') out.pop();
        else if (seg && seg !== '.') out.push(seg);
      }
      queue.push(out.join('/'));
    }
  }
  const layouts: Record<string, string> = {};
  for (const [l, pageId] of layoutPage) if (!layouts[pageId]) layouts[pageId] = l.part.path;
  const sampleMap: Record<string, string> = {};
  for (const s of samples) sampleMap[s.pageId] = s.layout.part.path;
  let blank: string | undefined;
  for (const m of pkg.masters) for (const l of m.layouts) if (!blank && l.type === 'blank') blank = l.part.path;
  const nsz = kid(pe, 'p:notesSz');
  return {
    v: 1, parts, bin, types, defaults, masters, layouts, samples: sampleMap, ...(blank ? { blank } : {}),
    sldSz: [pkg.cx, pkg.cy],
    ...(nsz ? { notesSz: [Number(nsz.a.cx) || 6858000, Number(nsz.a.cy) || 9144000] as [number, number] } : {}),
    ...(rawElement(presXml, 'p:defaultTextStyle') ? { defaultTextStyle: rawElement(presXml, 'p:defaultTextStyle') } : {}),
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A stored `TemplateOoxml`, or undefined when the value is not one. */
export function readOoxml(v: unknown): TemplateOoxml | undefined {
  if (!isObj(v) || v.v !== 1 || !isObj(v.parts) || !Array.isArray(v.masters) || !isObj(v.layouts)) return undefined;
  return v as unknown as TemplateOoxml;
}
