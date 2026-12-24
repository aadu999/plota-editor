// A badge of one or two characters is a circle; longer text is a pill sized to
// it, at 10px / 600 — inline, because `.badge-t` sets an 800 11px font shorthand.
import assert from 'node:assert/strict';
import test from 'node:test';
import { docToSvg } from '../src/io/exportSvg.ts';
import { tidyDoc } from '../src/ai/fixtures.ts';

function withBadge(badge) {
  const doc = structuredClone(tidyDoc());
  const id = Object.keys(doc.nodes).find((k) => doc.nodes[k].kind !== 'text');
  doc.nodes[id].badge = badge;
  return docToSvg(doc);
}

test('a short badge exports as a circle', () => {
  const svg = withBadge('3');
  assert.match(svg, /<circle [^>]*r="11" class="badge-c"\/>/);
  assert.doesNotMatch(svg, /rx="9" class="badge-c"/);
});

test('a long badge exports as a pill whose type size survives the class rule', () => {
  const svg = withBadge('Prod');
  assert.match(svg, /<rect [^>]*width="40" height="18" rx="9" class="badge-c"\/>/);
  assert.match(svg, /class="badge-t" text-anchor="middle" style="font-size:10px;font-weight:600">Prod</);
});

// A detailed note from before NOTES-BADGES-2 (shape data `Note`, numbered by `Note #`) is drawn by
// the notes layer: a numbered marker whose <title> is the note, in place of the old number chip.
test('a legacy shape-data note becomes a marker with the note as its <title>; a badge without one is unchanged', () => {
  const doc = structuredClone(tidyDoc());
  const id = Object.keys(doc.nodes).find((k) => doc.nodes[k].kind !== 'text');
  doc.nodes[id].badge = '1';
  const plain = docToSvg(doc);
  assert.doesNotMatch(plain, /pn-mark/);
  assert.match(plain, /class="badge-c"/);
  doc.nodes[id].meta = { ...(doc.nodes[id].meta ?? {}), data: { props: { Note: { type: 'string', value: 'Retries 3× & then <dead-letters>' }, 'Note #': { type: 'string', value: '1' } }, badge: 'Note #' } };
  const svg = docToSvg(doc);
  assert.match(svg, /<g class="pn-mark" data-note="[^"]+" data-nanchor="[^"]+" data-nbox="[^"]+"><title>1\. Retries 3× &amp; then &lt;dead-letters&gt;<\/title>/);
  // the number chip it replaces is not drawn twice
  assert.doesNotMatch(svg.replace(/<g data-part="notes">[\s\S]*$/, ''), /class="badge-c"/);
});

test('a glyph beside the label moves the chip to the top-right corner', () => {
  const doc = structuredClone(tidyDoc());
  const id = Object.keys(doc.nodes).find((k) => ['process', 'rect', 'card'].includes(doc.nodes[k].kind));
  const n = doc.nodes[id];
  n.badge = '2';
  const left = /<circle cx="([\d.]+)"[^>]*class="badge-c"/.exec(docToSvg(doc))[1];
  n.image = { src: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg"/%3E', fit: 'contain' };
  const right = /<circle cx="([\d.]+)"[^>]*class="badge-c"/.exec(docToSvg(doc))[1];
  assert.equal(Number(left), n.x + 15);
  assert.equal(Number(right), n.x + n.w - 15);
});
