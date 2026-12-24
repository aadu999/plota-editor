/**
 * Assets — one searchable library over every droppable thing.
 *
 * The specialised panels (Shapes, Icons, Images, Figures, Stencils) all still
 * exist and are still the right place for deep browsing; this panel is the
 * cross-library search the Assets button now opens: type once and see matching
 * shapes, stencils, icons, document images, named styles, bundled figures and
 * saved diagrams together, each with a preview, each draggable onto the canvas,
 * with the things you used last pinned at the top.
 */
import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import type { JSX } from 'react';
import type { ShapeKind } from '../engine/types';
import { useEditor } from '../engine/store';
import { searchIcons, iconNodeInit, placeIconNode, findIcon } from '../assets/icons';
import { viewCentre } from '../assets/images';
import { FIGURE_INDEX } from '../figures';
import { docFigureCached, prefetchDocFigures } from '../docFigures';
import { docFigureBox, openVectorForDocFigure, placeDocFigureNode, placeDocFigureUnderlay } from '../docFigures/place';
import { SAVED_DIAGRAMS_EVENT } from '../io/savedDiagrams';
import { librarySnapshot } from '../io/savedLibrary';
import { applyNamedStyle } from '../style/namedStyles';
import { armStencilDrag, insertStencil } from '../data/actions';
import { Icon } from './icons';
import { useUI } from './uiState';
import { ShapeThumb, SHAPE_DND_TYPE, ICON_DND_TYPE } from './ShapePalette';
import { loadFigure } from './FigureBrowser';
import {
  ASSET_RECENTS_EVENT, coreShapeAssets, docImageAssets, imageAssets, namedStyleAssets, noteRecent,
  readRecents, searchAssets, stencilAssets, KIND_LABEL,
} from './assetLibrary';
import type { AssetItem, AssetKind } from './assetLibrary';

const KIND_ICON: Record<AssetKind, 'shape' | 'grid' | 'ai' | 'copy' | 'save' | 'upload' | 'info'> = {
  shape: 'shape', stencil: 'grid', icon: 'ai', figure: 'copy', docimage: 'upload', saved: 'save', image: 'upload', style: 'info',
};

/** Everything except icons, which are searched by their own scorer. */
function staticPool(doc: ReturnType<typeof useEditor.getState>['doc']): AssetItem[] {
  return [
    ...coreShapeAssets(),
    ...stencilAssets(),
    ...imageAssets(doc),
    ...docImageAssets(),
    ...namedStyleAssets(doc),
    ...FIGURE_INDEX.map((f) => ({
      id: `figure:${f.slug}`, kind: 'figure' as const, label: f.title,
      group: 'Bundled figures', ref: f.slug,
      keywords: `figure ${f.num} ${f.slug} ${f.kicker ?? ''}`,
      meta: { num: f.num, nodeCount: f.nodeCount, edgeCount: f.edgeCount },
    })),
  ];
}

function savedPool(): AssetItem[] {
  try {
    return librarySnapshot().map((s) => ({
      id: `saved:${s.id}`, kind: 'saved' as const, label: s.title,
      group: 'Saved in this browser', ref: s.id,
      keywords: 'saved diagram my document',
      meta: { pageCount: s.pageCount, updatedAt: s.updatedAt },
    }));
  } catch { return []; }
}

/** Place an asset at the viewport centre, and remember it. */
export function placeAsset(item: AssetItem): void {
  const ui = useUI.getState();
  const at = viewCentre();
  switch (item.kind) {
    case 'shape': {
      const id = useEditor.getState().addNode(item.ref as ShapeKind, at);
      useEditor.getState().select({ nodes: [id], edges: [] });
      break;
    }
    case 'stencil':
      insertStencil(item.ref as ShapeKind, at);
      break;
    case 'icon': {
      const entry = findIcon(item.ref);
      if (!entry) { ui.notify('That icon is no longer in the catalogue'); return; }
      const id = placeIconNode(entry, at);
      useEditor.getState().select({ nodes: [id], edges: [] });
      break;
    }
    case 'image': {
      const table = (useEditor.getState().doc.meta?.assets ?? {}) as Record<string, { src?: string; w?: number; h?: number; name?: string }>;
      const a = table[item.ref];
      if (!a?.src) { ui.notify('That image is no longer in the document'); return; }
      const st = useEditor.getState();
      const w = Math.min(320, a.w || 200);
      const h = Math.round((a.h || 140) * (w / (a.w || 200)));
      const id = st.addNode('image', at);
      st.updateNode(id, {
        w, h, text: '',
        image: { src: `asset:${item.ref}`, assetId: item.ref, fit: 'contain', alt: a.name ?? 'Image' },
      }, 'Place image');
      st.select({ nodes: [id], edges: [] });
      break;
    }
    case 'style': {
      const n = applyNamedStyle(item.ref);
      ui.notify(n ? `“${item.label}” applied to ${n} object${n === 1 ? '' : 's'}` : 'Select something to apply this style to');
      break;
    }
    case 'figure': {
      const entry = FIGURE_INDEX.find((f) => f.slug === item.ref);
      if (entry) void loadFigure(entry as never);
      break;
    }
    case 'docimage':
      void placeDocFigureNode(Number(item.ref));
      break;
    case 'saved':
      ui.setLeftTab('figures');
      ui.notify(`Open “${item.label}” from Figures › My diagrams`);
      break;
    default: break;
  }
  noteRecent({ id: item.id, kind: item.kind, label: item.label, ref: item.ref });
}

function armDrag(item: AssetItem, dt: DataTransfer): boolean {
  if (item.kind === 'shape') {
    dt.setData(SHAPE_DND_TYPE, item.ref);
    dt.setData('text/plain', item.label);
    return true;
  }
  if (item.kind === 'stencil') {
    armStencilDrag(item.ref as ShapeKind);
    dt.setData(SHAPE_DND_TYPE, item.ref);
    dt.setData('text/plain', item.label);
    return true;
  }
  if (item.kind === 'docimage') {
    // The node needs real pixels at drop time and `dragstart` cannot wait, so
    // the drag is only armed once the full-resolution copy is in memory. The
    // panel prefetches the whole pack, so in practice it always is.
    const num = Number(item.ref);
    const src = docFigureCached(num);
    if (!src) { useUI.getState().notify('Still loading the full-resolution document images — try the drag again in a moment.'); return false; }
    const box = docFigureBox(num);
    useEditor.getState().armNodeInit({
      kind: 'image', styleKey: 'image', silent: true, w: box.w, h: box.h, text: '',
      image: { src, fit: 'contain', alt: item.label },
    });
    dt.setData(SHAPE_DND_TYPE, 'image');
    dt.setData('text/plain', item.label);
    return true;
  }
  if (item.kind === 'icon') {
    const entry = findIcon(item.ref);
    if (!entry?.svg) return false;
    useEditor.getState().armNodeInit({ ...iconNodeInit(entry), silent: true });
    dt.setData(SHAPE_DND_TYPE, 'icon');
    dt.setData(ICON_DND_TYPE, item.ref);
    dt.setData('text/plain', entry.name);
    return true;
  }
  return false;
}

function Preview({ item }: { item: AssetItem }): JSX.Element {
  if (item.kind === 'shape' || item.kind === 'stencil') {
    return <ShapeThumb kind={item.ref as ShapeKind} w={44} h={28} />;
  }
  if (item.kind === 'icon') {
    const entry = findIcon(item.ref);
    return entry
      ? <span className="asset-glyph" aria-hidden="true" dangerouslySetInnerHTML={{ __html: entry.svg }} />
      : <span className="asset-glyph" aria-hidden="true" />;
  }
  if ((item.kind === 'image' || item.kind === 'docimage') && item.preview) {
    return <img className="asset-img" src={item.preview} alt="" aria-hidden="true" />;
  }
  return (
    <span className="asset-glyph" aria-hidden="true">
      <Icon name={KIND_ICON[item.kind]} size={16} />
    </span>
  );
}

/**
 * A document image is three affordances, not one — place it, trace over it, or
 * jump to its editable twin — so it gets a real container with real buttons
 * rather than clickable spans nested inside one.
 */
function DocImageTile({ item }: { item: AssetItem }): JSX.Element {
  const num = Number(item.ref);
  const vectorSlug = item.meta?.vectorSlug as string | null | undefined;
  const vectorTitle = (item.meta?.vectorTitle as string | undefined) ?? vectorSlug ?? '';
  return (
    <div className="asset-tile kind-docimage" data-doc-figure={num}>
      <button
        type="button"
        className="asset-main"
        title={`${item.label}\nClick to place the document's own picture, or drag it onto the canvas`}
        aria-label={`${item.label} — document image`}
        draggable
        onDragStart={(e) => {
          if (!armDrag(item, e.dataTransfer)) { e.preventDefault(); return; }
          e.dataTransfer.effectAllowed = 'copy';
        }}
        onDragEnd={() => useEditor.getState().armNodeInit(null)}
        onClick={() => placeAsset(item)}
      >
        <span className="asset-pv"><Preview item={item} /></span>
        <span className="asset-l">{item.label}</span>
        <span className="asset-g">Figure {num} · {String(item.meta?.w ?? '')}×{String(item.meta?.h ?? '')}</span>
      </button>
      <div className="asset-actions">
        <button
          type="button"
          className="asset-act"
          title="Place it locked, dimmed and behind everything at the document's own size, to redraw over"
          onClick={() => { void placeDocFigureUnderlay(num); }}
        >Underlay</button>
        {vectorSlug ? (
          <button
            type="button"
            className="asset-act primary"
            data-vector={vectorSlug}
            title={`Open the editable version — ${vectorTitle}`}
            onClick={() => { void openVectorForDocFigure(num); }}
          >Open the editable version</button>
        ) : null}
      </div>
    </div>
  );
}

function AssetTile({ item }: { item: AssetItem }): JSX.Element {
  if (item.kind === 'docimage') return <DocImageTile item={item} />;
  const draggable = item.kind === 'shape' || item.kind === 'stencil' || item.kind === 'icon';
  const verb = item.kind === 'figure' ? 'open'
    : item.kind === 'saved' ? 'find in My diagrams'
    : item.kind === 'style' ? 'apply to the selection'
    : 'place on the canvas';
  return (
    <button
      type="button"
      className={'asset-tile kind-' + item.kind}
      title={`${item.label} — ${KIND_LABEL[item.kind]} · ${item.group}\nClick to ${verb}${draggable ? ', or drag onto the canvas' : ''}`}
      aria-label={`${item.label} — ${KIND_LABEL[item.kind]}`}
      draggable={draggable}
      onDragStart={(e) => {
        if (!armDrag(item, e.dataTransfer)) { e.preventDefault(); return; }
        e.dataTransfer.effectAllowed = 'copy';
      }}
      onDragEnd={() => useEditor.getState().armNodeInit(null)}
      onClick={() => placeAsset(item)}
    >
      <span className="asset-pv"><Preview item={item} /></span>
      <span className="asset-l">{item.label}</span>
      <span className="asset-g">{item.group}</span>
    </button>
  );
}

export default function AssetsPanel(): JSX.Element {
  const [q, setQ] = useState('');
  const doc = useEditor((s) => s.doc);
  const setLeftTab = useUI((s) => s.setLeftTab);
  const [tick, bump] = useReducer((n: number) => n + 1, 0);

  useEffect(() => { prefetchDocFigures(); }, []);

  useEffect(() => {
    const refresh = (): void => bump();
    globalThis.addEventListener(ASSET_RECENTS_EVENT, refresh);
    globalThis.addEventListener(SAVED_DIAGRAMS_EVENT, refresh);
    return () => {
      globalThis.removeEventListener(ASSET_RECENTS_EVENT, refresh);
      globalThis.removeEventListener(SAVED_DIAGRAMS_EVENT, refresh);
    };
  }, []);

  const pool = useMemo(() => [...staticPool(doc), ...savedPool()], [doc]);

  const iconItems = useMemo<AssetItem[]>(() => searchIcons(q, q.trim() ? 48 : 24).map((e) => ({
    id: `icon:${e.id}`, kind: 'icon' as const, label: e.name,
    group: e.set.startsWith('aws:') ? 'AWS' : e.set.charAt(0).toUpperCase() + e.set.slice(1), ref: e.id,
    keywords: e.tags.join(' '),
  })), [q]);

  const groups = useMemo(() => searchAssets([...pool, ...iconItems], q), [pool, iconItems, q]);
  const recents = useMemo(() => readRecents(), [tick]);
  const total = groups.reduce((n, g) => n + g.items.length, 0);

  const byId = useCallback((id: string): AssetItem | undefined =>
    [...pool, ...iconItems].find((a) => a.id === id), [pool, iconItems]);

  return (
    <div className="assets-panel" data-panel="assets">
      <div className="panel-search">
        <Icon name="search" size={13} />
        <input
          className="inp"
          placeholder="Search every library"
          aria-label="Search assets"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.stopPropagation()}
        />
        {q ? (
          <button type="button" className="mini" onClick={() => setQ('')} title="Clear search" aria-label="Clear search">
            <Icon name="close" size={11} />
          </button>
        ) : null}
      </div>

      <div className="panel-scroll">
        {!q && recents.length ? (
          <section className="asset-section">
            <h3 className="group-t">Recently used</h3>
            <div className="asset-grid">
              {recents.map((r) => {
                const item = byId(r.id) ?? { id: r.id, kind: r.kind, label: r.label, group: 'Recent', ref: r.ref };
                return <AssetTile key={`recent-${r.id}`} item={item} />;
              })}
            </div>
          </section>
        ) : null}

        {groups.map((g) => (
          <section className="asset-section" key={g.kind}>
            <h3 className="group-t">
              <span>{g.label}</span>
              <span className="group-n">{g.items.length}</span>
            </h3>
            <div className="asset-grid">
              {g.items.map((item) => <AssetTile key={item.id} item={item} />)}
            </div>
          </section>
        ))}

        {!total ? <p className="empty">Nothing in the libraries matches “{q}”.</p> : null}
      </div>

      <footer className="panel-foot">
        <span>{total} asset{total === 1 ? '' : 's'} shown.</span>{' '}
        <button type="button" className="link-btn" onClick={() => setLeftTab('images')}>Upload an image…</button>
      </footer>
    </div>
  );
}
