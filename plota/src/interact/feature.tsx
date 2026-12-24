/**
 * Bootstrap for the direct-manipulation features.
 *
 * Everything reaches the editor through `ui/commandRegistry`, so no shared
 * chrome file has to know these exist:
 *
 *   overlay   interact-handles   quick-add ghosts + spacing grips
 *   commands  interact.*         tidy, insert-between, quick add, select
 *                                connected / similar, and shape swap
 *
 * The floating toolbar is the one exception: it is DOM, not SVG, and has to
 * live inside the canvas wrapper to be positioned against it, so `Canvas.tsx`
 * mounts it directly.
 */
import { createElement } from 'react';
import { registerCommands, registerOverlay } from '../ui/commandRegistry.ts';
import { useEditor } from '../engine/store.ts';
import { SHAPES } from '../engine/shapes.ts';
import type { ShapeKind } from '../engine/types.ts';
import { GhostHandles } from './GhostHandles.tsx';
import {
  insertBetweenNodes, insertTarget, quickAdd, selectConnected, selectSimilar,
  swapSelectedKind, tidySelection, setOrientation,
} from './actions.ts';
import type { Dir } from './geometry.ts';
import '../ui/interaction.css';

const ed = (): ReturnType<typeof useEditor.getState> => useEditor.getState();

/** Kinds the palette offers as a swap target. */
const SWAP_KINDS: ShapeKind[] = [
  'process', 'start', 'end', 'decision', 'gate', 'data', 'store', 'document',
  'note', 'card', 'rect', 'ellipse', 'cloud', 'database', 'queue', 'component', 'person',
];

const DIR_WORD: Record<Dir, string> = { n: 'above', e: 'to the right', s: 'below', w: 'to the left' };
const DIR_KEY: Record<Dir, string> = { n: 'Alt+↑', e: 'Alt+→', s: 'Alt+↓', w: 'Alt+←' };

let ready = false;

/** Idempotent. Safe to call from more than one entry point. */
export function initInteractionFeatures(): void {
  if (ready) return;
  ready = true;

  registerOverlay({
    id: 'interact-handles',
    layer: 'canvas',
    order: 90,
    render: () => createElement(GhostHandles),
  });

  registerCommands([
    {
      id: 'interact.tidySelection',
      title: 'Tidy Up the selection',
      group: 'Arrange',
      icon: 'distV',
      hint: 'Runs the layout engine over the selected shapes only',
      keywords: 'tidy layout arrange selection clean space',
      run: () => tidySelection(),
    },
    {
      id: 'interact.layoutVertical',
      title: 'Lay out top to bottom (vertical)',
      group: 'Arrange',
      icon: 'distV',
      hint: 'Re-lays the whole diagram so it reads from top to bottom',
      keywords: 'vertical orientation portrait top bottom down direction flip rotate layout TD',
      run: () => setOrientation('vertical'),
    },
    {
      id: 'interact.layoutHorizontal',
      title: 'Lay out left to right (horizontal)',
      group: 'Arrange',
      icon: 'distH',
      hint: 'Re-lays the whole diagram so it reads from left to right',
      keywords: 'horizontal orientation landscape left right direction flip rotate layout LR',
      run: () => setOrientation('horizontal'),
    },
    {
      id: 'interact.tidyCompact',
      title: 'Tidy Up — compact sections',
      group: 'Arrange',
      icon: 'distV',
      hint: 'Tidies the whole diagram, wrapping a long chain of sections into lines when that adds no crossing',
      keywords: 'tidy compact sections groups subgraphs wrap page smaller layout',
      run: () => tidySelection({ compactSections: true }),
    },
    {
      id: 'interact.insertBetween',
      title: 'Insert a shape between two connected shapes',
      group: 'Arrange',
      icon: 'plus',
      hint: 'Select two connected shapes, or one connector',
      keywords: 'insert between split connector rewire middle',
      enabled: () => !!insertTarget(ed().doc, ed().sel),
      run: () => {
        const t = insertTarget(ed().doc, ed().sel);
        if (t) insertBetweenNodes(t.a, t.b, ed().pendingShape);
      },
    },
    {
      id: 'interact.selectConnected',
      title: 'Select connected shapes',
      group: 'Select',
      icon: 'connect',
      hint: 'Everything reachable from the selection',
      keywords: 'select connected component reachable graph flood',
      enabled: () => ed().sel.nodes.length > 0,
      run: () => selectConnected(),
    },
    {
      id: 'interact.selectSimilar',
      title: 'Select similar shapes',
      group: 'Select',
      icon: 'copy',
      hint: 'Same kind and same style as the selection',
      keywords: 'select similar same kind style alike matching',
      enabled: () => ed().sel.nodes.length > 0,
      run: () => selectSimilar('both'),
    },
    {
      id: 'interact.selectSameKind',
      title: 'Select every shape of this kind',
      group: 'Select',
      icon: 'shape',
      keywords: 'select similar same kind type all',
      enabled: () => ed().sel.nodes.length > 0,
      run: () => selectSimilar('kind'),
    },
    {
      id: 'interact.selectSameStyle',
      title: 'Select every shape with this style',
      group: 'Select',
      icon: 'brand',
      keywords: 'select similar same style colour fill matching',
      enabled: () => ed().sel.nodes.length > 0,
      run: () => selectSimilar('style'),
    },
    ...(['n', 'e', 's', 'w'] as Dir[]).map((dir) => ({
      id: `interact.quickAdd.${dir}`,
      title: `Add a connected shape ${DIR_WORD[dir]}`,
      group: 'Insert',
      icon: 'plus' as const,
      hint: DIR_KEY[dir],
      keywords: `quick add sibling ghost connected ${DIR_WORD[dir]}`,
      enabled: () => ed().sel.nodes.length === 1,
      run: () => { const id = ed().sel.nodes[0]; if (id) quickAdd(id, dir); },
    })),
    ...SWAP_KINDS.map((kind) => ({
      id: `interact.swap.${kind}`,
      title: `Change shape to ${SHAPES[kind].label}`,
      group: 'Shape',
      icon: 'shape' as const,
      hint: 'Keeps connectors, labels, style and position',
      keywords: `swap change morph shape kind ${kind} ${SHAPES[kind].label}`,
      enabled: () => ed().sel.nodes.length > 0,
      run: () => swapSelectedKind(kind),
    })),
  ]);
}
