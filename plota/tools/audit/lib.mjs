// Shared builder for the defect audit and the review sheet. ROOT env selects the source
// tree (default: the live repo); the detectors and archetypes always come from this tree.
// Builds a diagram exactly as fxsvg.mjs / tplsvg.mjs do.
export const ROOT = process.env.ROOT ?? decodeURIComponent(new URL('../..', import.meta.url).pathname).replace(/\/$/, '');
const { mermaidToDoc } = await import(ROOT + '/src/io/mermaid.ts');
const { docToSvg } = await import(ROOT + '/src/io/exportSvg.ts');
const { keepArrivalsOnPage, growPageForNodes } = await import(ROOT + '/src/io/pageFit.ts');
const { BANNER_H } = await import(ROOT + '/src/branding/model.ts');
const { FIXTURES } = await import(ROOT + '/tests/corpus/fixtures.mjs');
const { TEMPLATES } = await import(ROOT + '/src/dsl/templates.ts');
const { codeToDoc } = await import(ROOT + '/src/dsl/index.ts');
export const iconTile = await import(ROOT + '/src/style/iconTileGeometry.ts');

export { FIXTURES, TEMPLATES, docToSvg };
export const ALL = [
  ...FIXTURES.map((f) => ({ id: f.id, kind: 'fixture' })),
  ...TEMPLATES.map((t) => ({ id: t.id, kind: 'template' })),
];

/** Declared reading direction: R, L, D, U, or null when the source does not say. */
export function declaredDir(id) {
  const f = FIXTURES.find((x) => x.id === id);
  if (f) return mermaidDir(f.src);
  const t = TEMPLATES.find((x) => x.id === id);
  const d = t?.code.match(/^direction:\s*(\w+)/m)?.[1];
  if (d) return ({ right: 'R', left: 'L', down: 'D', up: 'U' })[d] ?? null;
  return /^mode:\s*flowchart/m.test(t?.code ?? '') ? 'D' : null;
}

/** A Mermaid source built the way a paste is: read, arrivals kept on the page, page grown. */
export function buildMermaid(src) {
  // Unset: the reader's own default — what a paste ships (compact sections up to 16
  // sections since 43b5a3f). AUDIT_COMPACT=1 forces compact sections, =0 the plain layout.
  // (This used to pass `false` whenever the variable was unset, which stopped measuring
  // the shipped default once the default changed.)
  const env = process.env.AUDIT_COMPACT;
  const r = mermaidToDoc(src, env === '1' ? { compactSections: true } : env === '0' ? { compactSections: false } : {});
  if (!r.ok) throw new Error(r.error);
  const doc = r.doc;
  const ids = Object.keys(doc.nodes);
  keepArrivalsOnPage(doc, { nodes: ids, edges: Object.keys(doc.edges) }, BANNER_H);
  growPageForNodes(doc, ids);
  return doc;
}

/** Declared direction of a Mermaid source: R, L, D, U, or null. */
export const mermaidDir = (src) => {
  const m = src.match(/^\s*(?:flowchart|graph)\s+(LR|RL|TD|TB|BT)/m);
  return m ? ({ LR: 'R', RL: 'L', TD: 'D', TB: 'D', BT: 'U' })[m[1]] : null;
};

export function build(id) {
  const f = FIXTURES.find((x) => x.id === id);
  let doc;
  if (f) {
    doc = buildMermaid(f.src);
  } else {
    const t = TEMPLATES.find((x) => x.id === id);
    if (!t) throw new Error('no diagram ' + id);
    doc = codeToDoc(t.code).doc;
  }
  return { doc, svg: docToSvg(doc) };
}
