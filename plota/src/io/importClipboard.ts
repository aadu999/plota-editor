/**
 * One entry point for "the user pressed ⌘V and the clipboard is a diagram".
 *
 * The heavier readers (Mermaid, SVG, JSON) are imported lazily so the pure
 * draw.io / Lucid / PlantUML paths stay usable in a plain node process.
 *
 * Sniffs the `text/plain` + `text/html` flavours, picks a reader and returns a
 * mergeable `ImportedDiagram` (plus, for a full `.diagram.json`, the whole
 * `Doc` so the caller can offer the replace-document flow).
 *
 * Supported sources
 *   drawio     — <mxGraphModel>, <mxfile>(plain | deflate-raw+base64), <mxlibrary>
 *   lucid      — text/html clipboard payload (JSON, URI- or base64-encoded)
 *   svg        — our own export (semantic round-trip) or foreign SVG (image node)
 *   mermaid    — flowchart / sequence source
 *   plantuml   — @startuml … @enduml
 *   json       — our own .diagram.json / Doc JSON
 *   markdown   — an indented Markdown outline (markmap), read as a mind map
 */
import { chartFromCsv, looksLikeChartData } from '../chart/data.ts';
import { chartNode, chartSize } from '../chart/doc.ts';
import { PRODUCT } from '../product';
import type { DNode, Doc } from '../engine/types.ts';
import type { AssetTable } from '../assets/images';
import { drawioTextToDiagram, isDrawioPayload } from './importDrawio.ts';
import { lucidHtmlToDiagram } from './importLucid.ts';
import { isPlantuml, plantumlToDiagram } from './importPlantuml.ts';
import { looksLikeSqlDdl, sqlDdlToDiagram } from './importSqlDdl.ts';
import { iacToDoc, looksLikeIac } from './importIac.ts';
import { emptyDiagram, fitDiagram } from './importedDiagram.ts';
import { looksLikeMarkdownMindmap } from './sniffDiagram.ts';
import type { ViewsSuggestion } from './mermaid.ts';
import type { ImportedDiagram } from './importedDiagram.ts';

export type ClipboardSource =
  'drawio' | 'lucid' | 'svg' | 'svg-image' | 'mermaid' | 'plantuml' | 'sql' | 'iac' | 'json' | 'markdown' | 'csv';

export interface ClipboardImportOk {
  ok: true;
  source: ClipboardSource;
  /** human label used in toasts and the undo entry, e.g. "draw.io" */
  label: string;
  diagram: ImportedDiagram;
  /** present only when the payload is a complete document */
  doc?: Doc;
  warnings: string[];
  /** a Mermaid flowchart the planner would split: the app offers "Split into overview + details" (nothing is split here) */
  viewsOffer?: ViewsSuggestion;
}
export type ClipboardImportResult = ClipboardImportOk | { ok: false; error: string };

export const SOURCE_LABEL: Record<ClipboardSource, string> = {
  drawio: 'draw.io', lucid: 'Lucidchart', svg: 'SVG', 'svg-image': 'SVG image',
  mermaid: 'Mermaid', plantuml: 'PlantUML', sql: 'SQL DDL', iac: 'Infrastructure (Terraform/Compose)', json: PRODUCT.jsonLabel,
  markdown: 'Markdown mind map', csv: 'spreadsheet data (chart)',
};

/**
 * Doc → mergeable diagram (theme, layers and page metadata are dropped).
 *
 * Assets are the exception to "metadata is dropped": they are not decoration,
 * they are the only copy of what the nodes display. Dropping them here is what
 * made an imported AWS diagram arrive as captions with no service marks.
 * `gcAssets` prunes any that no merged node references.
 */
export function docToImported(doc: Doc, title?: string): ImportedDiagram {
  const assets = doc.meta?.assets as AssetTable | undefined;
  return fitDiagram({
    title: title ?? doc.title ?? 'Pasted diagram',
    width: doc.width ?? 1280,
    height: doc.height ?? 800,
    nodes: { ...(doc.nodes ?? {}) },
    edges: { ...(doc.edges ?? {}) },
    order: doc.order?.length ? [...doc.order] : Object.keys(doc.nodes ?? {}),
    warnings: [],
    // A frame's opaque fill hides every connector drawn under it, so a source
    // that draws frames has to say so — see `ImportedDiagram.edgesOnTop`.
    ...(doc.edgesOnTop ? { edgesOnTop: true } : {}),
    // Everything else in `meta` is deliberately dropped — see the note above —
    // but the reading axis is authorial intent, not presentation, and nothing
    // downstream can recover it once it is gone.
    ...(typeof doc.meta?.direction === 'string' ? { direction: doc.meta.direction } : {}),
    ...(assets && Object.keys(assets).length ? { assets: { ...assets } } : {}),
  });
}

const svgDataUrl = (svg: string): string => {
  const g = globalThis as { btoa?: (s: string) => string; Buffer?: { from(s: string, e: string): { toString(e: string): string } } };
  const bytes = new TextEncoder().encode(svg);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const b64 = g.btoa ? g.btoa(binary) : g.Buffer!.from(svg, 'utf8').toString('base64');
  return `data:image/svg+xml;base64,${b64}`;
};

/** Foreign SVG → a single image node holding a data URL. */
export function foreignSvgToDiagram(svg: string, width: number, height: number, title = 'Pasted SVG'): ImportedDiagram {
  const node: DNode = {
    id: 'svg_paste', kind: 'image', styleKey: 'image', layer: 'base',
    x: 0, y: 0, w: Math.round(width), h: Math.round(height),
    text: '',
    image: { src: svgDataUrl(svg), fit: 'contain', alt: title, naturalW: width, naturalH: height },
    meta: { source: 'clipboard-svg' },
  };
  const diagram = emptyDiagram(title);
  diagram.nodes[node.id] = node;
  diagram.order.push(node.id);
  diagram.warnings = ['foreign SVG pasted as a single image — shapes were not decomposed'];
  return fitDiagram(diagram);
}

const firstSvg = (value: string): string | undefined => /<svg[\s\S]*?<\/svg>/i.exec(value ?? '')?.[0];

/**
 * Read whatever is on the clipboard. Async because draw.io payloads may need
 * inflating. Never throws — every failure comes back as `{ ok:false }`.
 */
export async function importClipboardDiagram(text: string, html = ''): Promise<ClipboardImportResult> {
  const plain = (text ?? '').trim();
  const markup = html ?? '';

  // ── draw.io: the XML can arrive on either flavour
  const drawioText = isDrawioPayload(plain) ? plain
    : isDrawioPayload(markup) ? markup
      : null;
  if (drawioText) {
    const r = await drawioTextToDiagram(drawioText);
    if (r.ok) return { ok: true, source: 'drawio', label: SOURCE_LABEL.drawio, diagram: r.diagram, warnings: r.diagram.warnings };
    if (!firstSvg(markup)) return r;
  }

  // ── Lucidchart: structured payload hidden in the text/html flavour
  if (markup && /lucid/i.test(markup)) {
    const r = lucidHtmlToDiagram(markup);
    if (r.ok) return { ok: true, source: 'lucid', label: SOURCE_LABEL.lucid, diagram: r.diagram, warnings: r.diagram.warnings };
  }

  // ── SVG (our own export round-trips; anything else becomes an image)
  const svg = firstSvg(markup) ?? firstSvg(plain);
  if (svg) {
    const { svgToDoc } = await import('./importSvg.ts');
    const r = svgToDoc(svg);
    if (r.ok && r.source === 'roundtrip') {
      return { ok: true, source: 'svg', label: SOURCE_LABEL.svg, diagram: docToImported(r.doc), doc: r.doc, warnings: r.warnings };
    }
    const box = r.ok ? { w: r.doc.width, h: r.doc.height } : { w: 640, h: 480 };
    const diagram = foreignSvgToDiagram(svg, box.w, box.h);
    return { ok: true, source: 'svg-image', label: SOURCE_LABEL['svg-image'], diagram, warnings: diagram.warnings };
  }

  if (!plain) return { ok: false, error: 'clipboard has no diagram content' };

  // ── a table of numbers (CSV / TSV, a spreadsheet copy): one chart
  if (!plain.startsWith('{') && looksLikeChartData(plain)) {
    const spec = chartFromCsv(plain);
    const [w, h] = chartSize(spec);
    // no title: a pasted table names nothing, so the page keeps its own
    const diagram = emptyDiagram('');
    diagram.nodes.chart_paste = { ...chartNode('chart_paste', spec, { x: 0, y: 0, w, h }), meta: { source: 'clipboard-csv' } };
    diagram.order.push('chart_paste');
    return { ok: true, source: 'csv', label: SOURCE_LABEL.csv, diagram: fitDiagram(diagram), warnings: [] };
  }

  // ── PlantUML
  if (isPlantuml(plain)) {
    const r = plantumlToDiagram(plain);
    if (r.ok) return { ok: true, source: 'plantuml', label: SOURCE_LABEL.plantuml, diagram: r.diagram, warnings: r.diagram.warnings };
    return r;
  }

  // ── SQL DDL (CREATE TABLE -> ERD)
  if (looksLikeSqlDdl(plain)) {
    const r = sqlDdlToDiagram(plain);
    if (r.ok) return { ok: true, source: 'sql', label: SOURCE_LABEL.sql, diagram: r.diagram, warnings: r.warnings };
    return r;
  }

  // ── Terraform HCL / Docker Compose YAML -> tiered AWS/service diagram
  if (looksLikeIac(plain)) {
    const r = iacToDoc(plain);
    if (r.ok) return { ok: true, source: 'iac', label: SOURCE_LABEL.iac, diagram: docToImported(r.doc), doc: r.doc, warnings: r.warnings };
    return r;
  }

  // ── our own document JSON
  if (plain.startsWith('{')) {
    const { jsonToDoc } = await import('./serialize.ts');
    const r = jsonToDoc(plain);
    if (r.ok) {
      return { ok: true, source: 'json', label: SOURCE_LABEL.json, diagram: docToImported(r.doc), doc: r.doc, warnings: r.warnings };
    }
    return { ok: false, error: r.error };
  }

  // ── Mermaid: its sniffer is the loosest of the keyword ones
  const { mermaidToDocAsync } = await import('./mermaidAsync.ts');
  // pasted and imported flowcharts lay out horizontally by default; in a
  // worker, so a large chart never freezes the page
  const mermaid = await mermaidToDocAsync(plain, { direction: 'LR' });
  if (mermaid.ok) {
    const { viewsSuggestion } = await import('./mermaid.ts');
    const viewsOffer = viewsSuggestion(plain) ?? undefined;
    return { ok: true, source: 'mermaid', label: SOURCE_LABEL.mermaid, diagram: docToImported(mermaid.doc), warnings: mermaid.warnings, ...(viewsOffer ? { viewsOffer } : {}) };
  }

  // ── indented Markdown (markmap) absolutely last: it is the only reader with
  // no keyword to key off, so it must never get a payload another reader wants
  if (looksLikeMarkdownMindmap(plain)) {
    const { docOfMindTree, parseMarkdownMindmap } = await import('./mindmap.ts');
    const tree = parseMarkdownMindmap(plain);
    if (tree.nodes.length) {
      const doc = docOfMindTree(tree, 'Imported mind map', 'markmap');
      return { ok: true, source: 'markdown', label: SOURCE_LABEL.markdown, diagram: docToImported(doc), warnings: tree.warnings };
    }
  }
  return { ok: false, error: mermaid.error };
}
