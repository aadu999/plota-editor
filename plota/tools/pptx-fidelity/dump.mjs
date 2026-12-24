/** dump.mjs <deck.pptx> <pageId> — print a converted page's nodes (kind, box, role, pptx name, style bits). */
import { readFileSync } from 'node:fs';
import { convertPptx } from '../../src/present/pptx/index.ts';
const [file, pid] = process.argv.slice(2);
const b = readFileSync(file);
const conv = await convertPptx(new Uint8Array(b.buffer, b.byteOffset, b.byteLength), { dedupe: false });
const p = conv.file.pages.find((x) => x.id === pid);
for (const id of p.doc.order) {
  const n = p.doc.nodes[id];
  const st = n.style ?? {};
  console.log(id, n.kind, [n.x - 60, n.y - 60, n.w, n.h].map((v) => Math.round(v)).join(','), n.meta?.role, JSON.stringify(n.meta?.pptx ?? ''), st.opacity ?? '', st.fill ?? '', st.stroke ?? '', st.strokeWidth ?? '', st.fontSize ?? '', st.fontFamily ?? '', (n.text ?? '').slice(0, 40).replace(/\n/g, '⏎'), n.rotation ?? '');
}
console.log(conv.notes.join('\n'));
