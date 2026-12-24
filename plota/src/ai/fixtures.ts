/**
 * A deliberately messy sample document.
 *
 * Used by the unit tests and by the `ai.sample.messy` command so the critique
 * can be exercised by hand (and in the browser) against known problems:
 * overlap, near-miss alignment, inconsistent sizes, an unlabelled decision
 * branch, a decision with one branch, a rectangle phrased as a question,
 * terminology drift (validate/verify/check), trailing punctuation, mixed
 * capitalisation, a duplicate label, a dangling connector, an orphan, and a
 * low-contrast label.
 */
import type { Doc, DEdge, DNode } from '../engine/types';
import { THEME } from '../engine/theme.ts';

const node = (id: string, kind: DNode['kind'], x: number, y: number, w: number, h: number, text: string, extra: Partial<DNode> = {}): DNode =>
  ({ id, kind, x, y, w, h, text, styleKey: kind, layer: 'base', ...extra });

const edge = (id: string, from: string, to: string, label?: string): DEdge =>
  ({ id, from: { node: from }, to: { node: to }, routing: 'orthogonal', ...(label ? { label } : {}), styleKey: 'default', layer: 'base' });

/** Build the messy document. Fresh object every call. */
export function messyDoc(): Doc {
  const nodes: DNode[] = [
    node('n_start', 'start', 400, 60, 180, 56, 'Request received'),
    node('n_validate', 'process', 380, 180, 200, 64, 'Validate the certificate.'),
    // near-miss alignment with n_validate (6px off) + a different size
    node('n_verify', 'process', 640, 186, 240, 80, 'Verify the signature'),
    // overlapping n_verify
    node('n_check', 'process', 700, 230, 200, 64, 'check the serial number'),
    // a question drawn as a rectangle
    node('n_q', 'process', 380, 320, 200, 64, 'Is the device known?'),
    // decision with a single, unlabelled branch
    node('n_d', 'decision', 380, 440, 180, 96, 'Certificate valid?'),
    node('n_provision', 'process', 380, 590, 200, 64, 'Provision credentials'),
    // duplicate label
    node('n_provision2', 'process', 640, 590, 200, 64, 'Provision credentials'),
    // low contrast label
    node('n_log', 'store', 940, 590, 200, 64, 'Write audit log', { style: { fill: '#F1F5F9', color: '#E2E8F0' } }),
    // a decision whose two branches carry no condition
    node('n_d2', 'decision', 940, 440, 180, 96, 'Serial matches?'),
    // orphan
    node('n_orphan', 'process', 1080, 120, 180, 60, 'Legacy retry path'),
    node('n_end', 'end', 400, 720, 160, 56, 'Released'),
  ];
  const edges: DEdge[] = [
    edge('e1', 'n_start', 'n_validate'),
    edge('e2', 'n_validate', 'n_verify'),
    edge('e3', 'n_verify', 'n_q'),
    edge('e4', 'n_q', 'n_d'),
    edge('e5', 'n_d', 'n_provision'),            // unlabelled branch out of a decision
    edge('e6', 'n_provision', 'n_end'),
    edge('e7', 'n_check', 'n_d2'),
    edge('e8', 'n_d2', 'n_log'),                 // unlabelled branch #1
    edge('e9', 'n_d2', 'n_provision2'),          // unlabelled branch #2
    { id: 'e_dangle', from: { node: 'n_log' }, to: { node: 'n_missing' }, routing: 'orthogonal', styleKey: 'default', layer: 'base' },
  ];

  return {
    id: 'doc_messy', version: 1, title: 'Messy sample', banner: false,
    width: 1400, height: 900,
    nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
    edges: Object.fromEntries(edges.map((e) => [e.id, e])),
    order: nodes.map((n) => n.id),
    layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    theme: THEME,
  };
}

/** A tidy little document, for tests that need a clean baseline. */
export function tidyDoc(): Doc {
  const nodes: DNode[] = [
    node('a', 'start', 100, 100, 180, 56, 'Start'),
    node('b', 'process', 100, 220, 180, 64, 'Do the thing'),
    node('c', 'end', 100, 340, 180, 56, 'Done'),
  ];
  return {
    id: 'doc_tidy', version: 1, title: 'Tidy sample', banner: false,
    width: 800, height: 600,
    nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
    edges: {
      e1: edge('e1', 'a', 'b'),
      e2: edge('e2', 'b', 'c'),
    },
    order: nodes.map((n) => n.id),
    layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    theme: THEME,
  };
}
