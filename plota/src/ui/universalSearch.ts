/**
 * Everything the command palette can find that is not a command.
 *
 * The palette started as a command list, and that is what it stayed: it could
 * find "Insert process" but not the Server stencil, not the PostgreSQL icon,
 * not page 2, and — most surprisingly — not a shape in the diagram the user is
 * looking at. Typing the text on a box found nothing. A search that answers
 * "no" about things it can see is worse than no search, so these sources make
 * the palette cover the whole product: the shape libraries, the icon catalog,
 * the panels, the pages, and the document's own contents.
 *
 * Everything here is derived, never stored: the sources are read at the moment
 * the palette opens, so a shape renamed a second ago is findable by its new
 * name.
 */
import type { Doc, ID, Vec } from '../engine/types';
import { useEditor } from '../engine/store';
import {
  STENCIL_KINDS, STENCIL_CATEGORIES, STENCIL_KEYWORDS, stencilLabel, stencilDropPatch,
} from '../stencils/catalog';
import { insertStencil } from '../data/actions';
import { ICONS, placeIconNode } from '../assets/icons';
import { listPanels } from './commandRegistry';
import { useUI } from './uiState';
import { centreOnNode } from './util';
import type { IconName } from './icons';

/** The shape of a palette entry, kept structurally identical to `Command`. */
export interface SearchEntry {
  id: string;
  title: string;
  group: string;
  hint?: string;
  keywords?: string;
  icon?: IconName;
  disabled?: boolean;
  run(): void;
}

const ed = (): ReturnType<typeof useEditor.getState> => useEditor.getState();

/** Which stencil category a kind belongs to, for the group label. */
function stencilCategory(kind: string): string {
  for (const c of STENCIL_CATEGORIES) {
    if ((c.kinds as readonly string[]).includes(kind)) return c.title;
  }
  return 'Stencils';
}

/** Every stencil shape, insertable by name. */
export function stencilEntries(centre: () => Vec): SearchEntry[] {
  return STENCIL_KINDS.map((k) => ({
    id: `insert.stencil.${k}`,
    title: `Insert ${stencilLabel(k).toLowerCase()}`,
    group: `Insert · ${stencilCategory(k)}`,
    icon: 'stencil' as IconName,
    keywords: `stencil ${STENCIL_KEYWORDS[k] ?? ''}`,
    // the same entry point the stencil panel's drop uses, so a stencil
    // inserted from the palette carries the identical default style and body
    run: () => { insertStencil(k as never, centre(), stencilDropPatch(k)); },
  }));
}

/**
 * Every bundled icon, by name and by tag.
 *
 * This is what made "postgres" return "Change shape to Start": with no icon
 * source the query fell through to a scattered subsequence match on unrelated
 * commands. 201 entries is small enough to hand to the palette whole and let
 * its own ranking decide.
 */
export function iconEntries(centre: () => Vec): SearchEntry[] {
  return ICONS.map((e) => ({
    id: `insert.icon.${e.id}`,
    title: `Insert icon: ${e.name}`,
    group: 'Icons',
    hint: e.set,
    keywords: `icon ${e.set} ${e.tags.join(' ')}`,
    icon: 'star' as IconName,
    run: () => {
      const id = placeIconNode({ id: e.id, name: e.name, svg: e.svg }, centre());
      ed().select({ nodes: [id], edges: [] });
    },
  }));
}

/** Open a library panel by name — the rail, reachable from the keyboard. */
export function panelEntries(): SearchEntry[] {
  const leftBuilt: { id: string; title: string }[] = [
    { id: 'shapes', title: 'Shapes' }, { id: 'icons', title: 'Icons' },
    { id: 'images', title: 'Images' }, { id: 'figures', title: 'Figures' },
  ];
  const leftRest = listPanels('left').map((p) => ({ id: p.id, title: p.title }));
  const leftEntries: SearchEntry[] = [...leftBuilt, ...leftRest].map((p) => ({
    id: `panel.left.${p.id}`,
    title: `Open ${p.title} panel`,
    group: 'Panels · Left',
    keywords: `panel library tool sidebar ${p.title}`,
    icon: 'chevronRight' as IconName,
    run: () => useUI.getState().setLeftTab(p.id as never),
  }));

  const rightBuilt: { id: string; title: string }[] = [{ id: 'inspector', title: 'Inspector' }];
  const rightRest = listPanels('right').map((p) => ({ id: p.id, title: p.title }));
  const rightEntries: SearchEntry[] = [...rightBuilt, ...rightRest].map((p) => ({
    id: `panel.right.${p.id}`,
    title: `Open ${p.title} tab`,
    group: 'Panels · Right',
    keywords: `panel right sidebar tab tool ${p.title}`,
    icon: 'chevronLeft' as IconName,
    run: () => useUI.getState().setRightTab(p.id),
  }));

  return [...leftEntries, ...rightEntries];
}

/** Jump to a page by number or by name. */
export function pageEntries(): SearchEntry[] {
  const st = ed();
  if (st.pages.length < 2) return [];
  return st.pages.map((p, i) => ({
    id: `page.${p.id}`,
    title: `Go to page ${i + 1} — ${p.name}`,
    group: 'Pages',
    hint: `${i + 1}/${st.pages.length}`,
    keywords: `page tab sheet ${p.name}`,
    icon: 'copy' as IconName,
    disabled: p.id === st.activePageId,
    run: () => st.switchPage(p.id),
  }));
}

/** First line of a shape's own words, trimmed to something a list can show. */
function labelOf(text: string | undefined, body: string | undefined): string {
  const raw = (text ?? '').trim() || (body ?? '').trim();
  const line = raw.split(/\r?\n/).find((l) => l.trim()) ?? '';
  const one = line.trim().replace(/\s+/g, ' ');
  return one.length > 52 ? `${one.slice(0, 51)}…` : one;
}

/**
 * The contents of the open page: every shape with words on it, and every
 * labelled connector.
 *
 * Running one selects it and centres the view, so the palette doubles as
 * "find in diagram" — on a 15-page figure that is the difference between
 * knowing a shape exists and being able to reach it.
 */
export function documentEntries(doc: Doc): SearchEntry[] {
  const out: SearchEntry[] = [];
  for (const id of Object.keys(doc.nodes)) {
    const n = doc.nodes[id];
    const label = labelOf(n.text, n.body);
    if (!label) continue;
    out.push({
      id: `goto.node.${id}`,
      title: `Go to “${label}”`,
      group: 'In this diagram',
      hint: n.kind,
      keywords: `find shape ${n.kind} ${n.text ?? ''} ${n.body ?? ''}`,
      icon: 'select' as IconName,
      run: () => reveal(id),
    });
  }
  for (const e of doc.edges ? Object.values(doc.edges) : []) {
    const label = labelOf(e.label, undefined);
    if (!label) continue;
    out.push({
      id: `goto.edge.${e.id}`,
      title: `Go to connector “${label}”`,
      group: 'In this diagram',
      hint: 'connector',
      keywords: `find connector edge label ${e.label ?? ''}`,
      icon: 'connect' as IconName,
      run: () => { ed().select({ nodes: [], edges: [e.id] }); },
    });
  }
  return out;
}

/** Select a shape and bring it into view. */
function reveal(id: ID): void {
  ed().select({ nodes: [id], edges: [] });
  centreOnNode(id);
}
