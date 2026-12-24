/**
 * The copilot's editorial guidance (`src/ai/designGuide.ts`), after the MIT
 * `diagram-design` skill: type before layout, the complexity budget with an
 * overview + detail split, the remove/merge test, short connector labels and
 * 1–2 focal shapes — in the prompts, in the generation notes, and in the
 * rule-based critique (advisory findings, no ops).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  budgetAdvice, chooseVisualType, focalCandidates, mergeCandidates, shortConnectorLabel, duplicateConnectors,
  generationBudgetNote, DESIGN_PROMPT_RULES,
} from '../src/ai/designGuide.ts';
import { critiqueDoc } from '../src/ai/critique.ts';
import { SYSTEM_PLAN } from '../src/ai/copilot.ts';
import { MODE_SPECS, designNotes, generateDiagram } from '../src/ai/modes.ts';
import { mermaidToDoc } from '../src/io/mermaid.ts';

const doc = (src) => { const r = mermaidToDoc(src); assert.ok(r.ok, r.error); return r.doc; };

test('design guide: the type follows what the reader must understand', () => {
  assert.equal(chooseVisualType('the browser sends a request to the API, which responds with a token; then the client calls back').type, 'sequence');
  assert.equal(chooseVisualType('order status lifecycle: pending, paid, shipped, cancelled — the transitions between states').type, 'state');
  assert.equal(chooseVisualType('tables customers and orders; orders has a foreign key to customers').type, 'er');
  assert.equal(chooseVisualType('if the invoice is approved, pay it, otherwise reject it').type, 'flowchart');
  assert.equal(chooseVisualType('API gateway in front of three microservices and a database on AWS').type, 'architecture');
  assert.equal(chooseVisualType('who owns what: the platform team reports to the CTO').type, 'org');
});

test('design guide: within budget says so; past it, the overview + detail split names the sections', () => {
  const small = doc('flowchart TD\n  a[Start] --> b{Ok?}\n  b -->|Yes| c[Go]\n  b -->|No| d[Stop]\n');
  assert.equal(budgetAdvice(small).over, false);
  let src = 'flowchart LR\n';
  for (const s of ['Ingest', 'Process', 'Serve']) {
    src += `  subgraph ${s}\n`;
    for (let i = 0; i < 5; i++) src += `    ${s[0]}${i}[${s} step ${i}]\n`;
    src += '  end\n';
  }
  for (const s of ['I', 'P', 'S']) for (let i = 0; i < 4; i++) src += `  ${s}${i} --> ${s}${i + 1}\n`;
  src += '  I4 --> P0\n  P4 --> S0\n';
  const b = budgetAdvice(doc(src));
  assert.equal(b.over, true);
  assert.equal(b.shapes, 15);
  assert.deepEqual([...b.overview].sort(), ['Ingest', 'Process', 'Serve']);
  assert.match(b.message, /overview with one shape per section/);
  assert.match(b.message, /remove\/merge test/);
});

test('design guide: the remove/merge test finds steps that always travel together', () => {
  const d = doc('flowchart TD\n  a[Receive] --> b[Unpack] --> c[Inspect] --> e{Damaged?}\n  e -->|Yes| f[Return]\n  e -->|No| g[Shelve]\n');
  const pairs = mergeCandidates(d).map((p) => `${d.nodes[p.a].text}+${d.nodes[p.b].text}`);
  assert.ok(pairs.includes('Receive+Unpack'), pairs.join(', '));
  assert.ok(!pairs.some((p) => p.includes('Damaged?')), 'a decision is never merged');
  const dup = doc('flowchart LR\n  a[A] --> b[B]\n  a --> b\n');
  assert.equal(duplicateConnectors(dup).length, 1);
});

test('design guide: connector labels cut to 14 characters, head word kept', () => {
  assert.equal(shortConnectorLabel('approve'), 'approve');
  const s = shortConnectorLabel('Validate the payment token');
  assert.ok(s.length <= 14, s);
  assert.ok(s.startsWith('Validate'));
  assert.equal(shortConnectorLabel('Internationalisation'), 'Internationalisation', 'one long word is kept whole');
});

test('design guide: at most two focal candidates — the hub and the busiest decision', () => {
  const d = doc('flowchart TD\n  s[Start] --> h[Router]\n  h --> a[A]\n  h --> b[B]\n  h --> c{Check?}\n  c -->|Yes| x[X]\n  c -->|No| y[Y]\n  c -->|Maybe| z[Z]\n');
  const f = focalCandidates(d).map((id) => d.nodes[id].text);
  assert.deepEqual(f, ['Router', 'Check?']);
});

test('critique: the editorial findings are advisory (no ops) and quiet on a small clean diagram', () => {
  const clean = doc('flowchart TD\n  a[Start] --> b{Ok?}\n  b -->|Yes| c[Go]\n  b -->|No| d[Stop]\n');
  const rules = new Set(critiqueDoc(clean).map((f) => f.rule));
  for (const r of ['complexity-budget', 'merge-candidate', 'long-connector-label', 'focal-overuse']) assert.ok(!rules.has(r), r);

  let src = 'flowchart TD\n';
  for (let i = 0; i < 11; i++) src += `  n${i}[Step ${i}]${i ? '' : ''}\n`;
  for (let i = 0; i < 10; i++) src += `  n${i} -->${i === 3 ? '|Validate the payment token|' : ''} n${i + 1}\n`;
  const big = doc(src);
  for (const id of ['n1', 'n2', 'n3']) big.nodes[id].style = { fill: '#E8590C' };
  const found = critiqueDoc(big);
  const by = Object.fromEntries(found.map((f) => [f.rule, f]));
  assert.ok(by['complexity-budget'], 'over budget');
  assert.ok(by['merge-candidate'], 'a chain of plain steps');
  assert.ok(by['long-connector-label'], 'a long label');
  assert.match(by['long-connector-label'].detail, /→ “Validate/);
  assert.ok(by['focal-overuse'], 'three accented shapes');
  for (const r of ['complexity-budget', 'merge-candidate', 'long-connector-label', 'focal-overuse']) assert.deepEqual(by[r].ops, [], `${r} is advisory`);
});

test('prompts carry the rules; generation notes say when a diagram is past budget', async () => {
  assert.match(SYSTEM_PLAN, /14 characters or fewer/);
  assert.match(SYSTEM_PLAN, /overview plus a detail diagram/);
  for (const spec of Object.values(MODE_SPECS)) {
    assert.match(spec.system, /at most 12 connectors/);
    assert.match(spec.system, /removed or merged/);
  }
  assert.match(DESIGN_PROMPT_RULES, /remove/);
  assert.equal(generationBudgetNote(6, 7), null);
  assert.match(generationBudgetNote(14, 20, 'flowchart'), /overview plus a detail diagram/);
  assert.match(designNotes('order lifecycle: the states pending, paid and shipped, and the transitions between them', 'flowchart', 5, 4).join(' '), /state machine/);
  const out = await generateDiagram({ prompt: Array.from({ length: 14 }, (_, i) => `${i + 1}. Step number ${i + 1}`).join('\n'), mode: 'flowchart' });
  assert.ok(out.notes.some((n) => /past the 9 \/ 12 budget/.test(n)), out.notes.join(' | '));
});
