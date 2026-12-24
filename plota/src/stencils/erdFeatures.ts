/**
 * ERD feature registration: command-palette entries for the cardinality
 * presets and the entity helpers, the CSS the ERD panel section needs, and the
 * watcher that upgrades a connector dragged off an entity into empty space.
 *
 * Called once from `data/features.ts`, next to the other stencil features.
 */
import { useEditor } from '../engine/store.ts';
import { useUI } from '../ui/uiState.ts';
import { registerCommands } from '../ui/commandRegistry.ts';
import {
  applyCardinality, autoSizeEntities, addAttribute, normaliseEntities, swapEnds,
  watchConnectToEmpty, watchDocumentLoad,
} from './erdActions.ts';
import { CARDINALITIES } from './erdRelations.ts';
import { isErdEntityKind } from './erd.ts';

const ed = () => useEditor.getState();
const ui = () => useUI.getState();

const selectedEntityIds = (): string[] =>
  ed().sel.nodes.filter((id) => isErdEntityKind(ed().doc.nodes[id]?.kind));

let ready = false;

function injectCss(): void {
  if (typeof document === 'undefined' || document.getElementById('dg-erd-css')) return;
  const el = document.createElement('style');
  el.id = 'dg-erd-css';
  el.textContent =
    '[data-panel-section="erd"] .erd-attr{display:flex;gap:4px;align-items:center;margin:3px 0}' +
    '[data-panel-section="erd"] .erd-attr .inp{flex:1;min-width:0;font-size:11px;padding:2px 5px}' +
    '[data-panel-section="erd"] .erd-attr-btns{display:flex;gap:3px;flex-wrap:wrap;align-items:center}' +
    '[data-panel-section="erd"] .erd-attr-btns .mini{font-size:10px;padding:1px 5px;line-height:16px;white-space:nowrap}' +
    '[data-panel-section="erd"] .erd-attr-btns .mini.on{background:#0F4C81;color:#fff}' +
    '[data-panel-section="erd"] .hint{font-size:10px;opacity:.7;margin:6px 0 3px}' +
    '[data-panel-section="erd"] .erd-cards{margin-top:6px}';
  document.head.appendChild(el);
}

export function initErdFeatures(): void {
  if (ready) return;
  ready = true;
  injectCss();
  watchConnectToEmpty();
  watchDocumentLoad();

  registerCommands(CARDINALITIES.map((c) => ({
    id: `erd.card.${c.id}`,
    title: `ERD cardinality ${c.label} — ${c.hint}`,
    group: 'ERD',
    keywords: `erd crow foot cardinality relationship ${c.label} ${c.hint}`,
    enabled: () => ed().sel.edges.length > 0,
    run: () => {
      const n = applyCardinality(ed().sel.edges, c);
      ui().notify(`Crow's foot ${c.label} on ${n} connector${n === 1 ? '' : 's'}`);
    },
  })));

  registerCommands([
    { id: 'erd.swapEnds', title: 'ERD: swap connector ends', group: 'ERD',
      keywords: 'erd cardinality swap reverse crow foot',
      enabled: () => ed().sel.edges.length > 0,
      run: () => { swapEnds(ed().sel.edges); } },
    { id: 'erd.attribute.add', title: 'ERD: add attribute', group: 'ERD',
      keywords: 'erd entity attribute column field add pk fk',
      enabled: () => selectedEntityIds().length > 0,
      run: () => { selectedEntityIds().forEach((id) => addAttribute(id)); } },
    { id: 'erd.fit', title: 'ERD: fit entity to its attributes', group: 'ERD',
      keywords: 'erd entity autosize fit attributes size',
      enabled: () => selectedEntityIds().length > 0,
      run: () => {
        const n = autoSizeEntities(selectedEntityIds());
        ui().notify(`Sized ${n} entit${n === 1 ? 'y' : 'ies'} to their attributes`);
      } },
    { id: 'erd.normalise', title: 'ERD: repair entities on this page', group: 'ERD',
      keywords: 'erd entity repair fix attributes duplicate body rows',
      run: () => {
        const n = normaliseEntities();
        ui().notify(n ? `Repaired ${n} ERD entit${n === 1 ? 'y' : 'ies'}` : 'Every ERD entity is already fine');
      } },
  ]);
}
