import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ID, PortSide, ShapeKind, Vec } from '../engine/types';
import { SHAPES, SHAPE_LIST } from '../engine/shapes';
import { useEditor } from '../engine/store';
import { iconNodeInit } from '../assets/icons';
import { cloudMarkHit, rankBundled } from '../ai/iconSearch';
import {
  STENCIL_KINDS, STENCIL_KEYWORDS, stencilDropPatch, stencilLabel,
} from '../stencils/catalog';
import { insertStencil } from '../data/actions';
import { listCommands } from '../ui/commandRegistry';
import { ICON_DND_TYPE, SHAPE_DND_TYPE, ShapeThumb } from '../ui/ShapePalette';
import {
  browserOnline, cachedIconifySVG, iconifySearch, iconifySVG,
  shouldAutoSearchIconify, type IconifyHit,
} from '../ui/iconifyFallback';
import { useUI } from '../ui/uiState';
import { findMatches, type FindHit } from '../view/find';
import { revealHit } from '../view/FindBar';
import { useFind } from '../view/findStore';

export interface QuickInsertState {
  screenX: number;
  screenY: number;
  docPoint: Vec;
  /** When opened by releasing a dragged connector on empty canvas, connect from this endpoint. */
  connectFrom?: { node: ID; port: PortSide };
}

type QuickItem =
  | { kind: 'text'; id: string; label: string; short: string; initialText?: string }
  | { kind: 'shape'; id: string; shape: ShapeKind; label: string; short: string }
  | { kind: 'stencil'; id: string; stencil: string; label: string; short: string }
  | { kind: 'icon'; id: string; iconId: string; label: string; short: string; svg: string }
  | { kind: 'iconify'; id: string; iconifyId: string; fullSlug: string; label: string; short: string; svg?: string }
  | { kind: 'feature'; id: string; cmdId: string; label: string; short: string; group: string }
  | { kind: 'hit'; id: string; hit: FindHit; label: string; short: string }
  | { kind: 'findAll'; id: string; query: string; label: string; short: string };

/** `#query` searches only the current diagram (no shapes, icons or commands). */
const FIND_PREFIX = '#';
const MAX_HITS = 3;

/** Canvas size for centring a revealed hit; falls back to the window. */
function canvasSize(): { w: number; h: number } {
  const r = document.querySelector('.canvas-wrap')?.getBoundingClientRect();
  return { w: r?.width || window.innerWidth, h: r?.height || window.innerHeight };
}

const RECENT_KEY = 'plota.quickInsert.recent.v1';
const MAX_RECENT = 5;

const DEFAULT_SHAPES: Array<{ shape: ShapeKind; label: string; short: string }> = [
  { shape: 'process', label: 'Process / Box', short: 'Box' },
  { shape: 'decision', label: 'Decision', short: 'Decision' },
  { shape: 'start', label: 'Start / End', short: 'Terminal' },
  { shape: 'store', label: 'Database / Store', short: 'Database' },
  { shape: 'document', label: 'Document', short: 'Doc' },
  { shape: 'group', label: 'Group / Container', short: 'Group' },
  { shape: 'note', label: 'Sticky Note', short: 'Note' },
  { shape: 'ellipse', label: 'Ellipse / Circle', short: 'Ellipse' },
];

const DEFAULT_ICON_QUERIES = ['aws-lambda', 'aws-s3', 'aws-api-gateway', 'aws-dynamodb', 'kubernetes', 'postgres', 'redis', 'docker'];

function loadRecent(): QuickItem[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

function saveRecent(item: QuickItem): void {
  if ((item.kind === 'text' && item.initialText) || item.kind === 'feature' || item.kind === 'hit' || item.kind === 'findAll') return;
  try {
    const cur = loadRecent().filter((r) => r.id !== item.id);
    localStorage.setItem(RECENT_KEY, JSON.stringify([item, ...cur].slice(0, MAX_RECENT)));
  } catch { /* ignore storage quota */ }
}

export const QuickInsertPopover: React.FC<{
  state: QuickInsertState;
  onClose: () => void;
}> = ({ state, onClose }) => {
  const [query, setQuery] = useState('');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [recent] = useState<QuickItem[]>(() => loadRecent());
  const [iconifyHits, setIconifyHits] = useState<IconifyHit[]>([]);
  const [iconifyBusy, setIconifyBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const doc = useEditor((s) => s.doc);
  const findOnly = query.trimStart().startsWith(FIND_PREFIX);
  const searchText = findOnly ? query.trimStart().slice(FIND_PREFIX.length).trim() : query.trim();

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [onClose]);

  // Debounced live Iconify search when the user types 2+ characters
  useEffect(() => {
    const q = query.trim();
    if (findOnly || q.length < 2 || !browserOnline() || !shouldAutoSearchIconify(q, 0)) {
      setIconifyHits([]);
      setIconifyBusy(false);
      return;
    }
    const ac = new AbortController();
    setIconifyBusy(true);
    const timer = window.setTimeout(() => {
      void iconifySearch(q, { signal: ac.signal, limit: 8 })
        .then((hits) => {
          if (!ac.signal.aborted) {
            setIconifyHits(hits);
            setIconifyBusy(false);
          }
        })
        .catch(() => {
          if (!ac.signal.aborted) {
            setIconifyHits([]);
            setIconifyBusy(false);
          }
        });
    }, 220);
    return () => {
      window.clearTimeout(timer);
      ac.abort();
    };
  }, [query, findOnly]);

  const { hitItems, hitTotal } = useMemo(() => {
    const all = findMatches(doc, searchText);
    const items: QuickItem[] = all.slice(0, findOnly ? MAX_HITS * 2 : MAX_HITS).map((hit) => ({
      kind: 'hit', id: `q-hit-${hit.id}`, hit, label: hit.value, short: hit.value,
    }));
    if (all.length > items.length || (findOnly && all.length > 0)) {
      items.push({
        kind: 'findAll', id: 'q-find-all', query: searchText,
        label: `Step through all ${all.length} match${all.length === 1 ? '' : 'es'}`, short: 'Find all',
      });
    }
    return { hitItems: items, hitTotal: all.length };
  }, [doc, searchText, findOnly]);

  const {
    recentItems, shapeItems, iconItems, featureItems, literalTextItem, flatItems: baseItems,
  } = useMemo(() => {
    const q = query.trim();
    const ql = q.toLowerCase();

    if (!q || findOnly) {
      if (findOnly) {
        return {
          recentItems: [] as QuickItem[], shapeItems: [] as QuickItem[], iconItems: [] as QuickItem[],
          featureItems: [] as QuickItem[], literalTextItem: null as QuickItem | null, flatItems: [] as QuickItem[],
        };
      }
      const rItems = recent;
      const sItems: QuickItem[] = [
        { kind: 'text', id: 'q-text', label: 'Text', short: 'Text' },
        ...DEFAULT_SHAPES.map((s) => ({
          kind: 'shape' as const, id: `q-shape-${s.shape}`, shape: s.shape, label: s.label, short: s.short,
        })),
      ];
      const iItems: QuickItem[] = [];
      for (const iq of DEFAULT_ICON_QUERIES) {
        const hit = cloudMarkHit(iq) ?? rankBundled(iq, 1)[0];
        if (hit?.svg) {
          iItems.push({
            kind: 'icon',
            id: `q-icon-${hit.id}`,
            iconId: hit.id,
            label: hit.name,
            short: hit.name.replace(/^(Amazon|AWS|Azure|Google Cloud|GCP)\s+/i, ''),
            svg: hit.svg,
          });
        }
      }
      return {
        recentItems: rItems,
        shapeItems: sItems,
        iconItems: iItems,
        featureItems: [] as QuickItem[],
        literalTextItem: null as QuickItem | null,
        flatItems: [...rItems, ...sItems, ...iItems],
      };
    }

    const literal: QuickItem = {
      kind: 'text', id: 'q-text-literal', label: `Text: “${q}”`, short: q, initialText: q,
    };

    // 1) Shapes + inbuilt Stencils (UML, ERD, C4, BPMN, Network, Containers)
    const sItems: QuickItem[] = [];
    if ('text'.includes(ql) || 'label'.includes(ql)) {
      sItems.push({ kind: 'text', id: 'q-text', label: 'Text', short: 'Text' });
    }
    // "bar", "pie chart", "graph", "plot", "kpi" … all mean the data chart
    if (ql.length >= 3 && /^(chart|graph|plot|data ?viz|bar|column|line|area|pie|donut|doughnut|scatter|radar|funnel|gauge|heat|treemap|sankey|sunburst|candle|waterfall|combo|kpi)/.test(ql)) {
      sItems.push({ kind: 'shape', id: 'q-shape-chart', shape: 'chart', label: 'Chart', short: 'Chart' });
    }
    for (const sk of SHAPE_LIST) {
      if (sk === 'chart' && sItems.some((i) => i.id === 'q-shape-chart')) continue;
      const def = SHAPES[sk];
      const label = def?.label ?? sk;
      const group = def?.group ?? 'Shape';
      if (`${label} ${sk} ${group}`.toLowerCase().includes(ql)) {
        sItems.push({ kind: 'shape', id: `q-shape-${sk}`, shape: sk, label, short: label.split('/')[0].trim() });
      }
      if (sItems.length >= 6) break;
    }
    for (const stKind of STENCIL_KINDS) {
      if (sItems.length >= 10) break;
      const label = stencilLabel(stKind);
      const kw = STENCIL_KEYWORDS[stKind] ?? '';
      if (`${label} ${stKind} ${kw}`.toLowerCase().includes(ql)) {
        sItems.push({
          kind: 'stencil',
          id: `q-stencil-${stKind}`,
          stencil: stKind,
          label,
          short: label.split('/')[0].trim(),
        });
      }
    }

    // 2) Bundled + Cross-Cloud Synonym Icons + Iconify Online Hits
    const seenIcons = new Set<string>();
    const iItems: QuickItem[] = [];
    const cloudHit = cloudMarkHit(q);
    if (cloudHit?.svg) {
      seenIcons.add(cloudHit.id);
      iItems.push({
        kind: 'icon', id: `q-icon-${cloudHit.id}`, iconId: cloudHit.id,
        label: cloudHit.name, short: cloudHit.name.replace(/^(Amazon|AWS|Azure|Google Cloud|GCP)\s+/i, ''), svg: cloudHit.svg,
      });
    }
    for (const hit of rankBundled(q, 8)) {
      if (!hit.svg || seenIcons.has(hit.id)) continue;
      seenIcons.add(hit.id);
      iItems.push({
        kind: 'icon', id: `q-icon-${hit.id}`, iconId: hit.id,
        label: hit.name, short: hit.name.replace(/^(Amazon|AWS|Azure|Google Cloud|GCP)\s+/i, ''), svg: hit.svg,
      });
      if (iItems.length >= 8) break;
    }
    for (const ih of iconifyHits) {
      if (seenIcons.has(ih.id) || iItems.length >= 12) break;
      seenIcons.add(ih.id);
      const cached = cachedIconifySVG(ih.full);
      iItems.push({
        kind: 'iconify',
        id: `q-iconify-${ih.id}`,
        iconifyId: ih.id,
        fullSlug: ih.full,
        label: `${ih.name} (${ih.set})`,
        short: ih.name,
        svg: cached ?? undefined,
      });
    }

    // 3) App Features / Commands
    const fItems: QuickItem[] = [];
    for (const cmd of listCommands()) {
      if (cmd.enabled && !cmd.enabled()) continue;
      const grp = cmd.group ?? 'Command';
      const hay = `${cmd.title} ${grp} ${cmd.keywords ?? ''}`.toLowerCase();
      if (hay.includes(ql)) {
        fItems.push({
          kind: 'feature',
          id: `q-feat-${cmd.id}`,
          cmdId: cmd.id,
          label: cmd.title,
          short: cmd.title,
          group: grp,
        });
        if (fItems.length >= 4) break;
      }
    }

    return {
      recentItems: [] as QuickItem[],
      shapeItems: sItems,
      iconItems: iItems,
      featureItems: fItems,
      literalTextItem: literal,
      flatItems: [...sItems, ...iItems, ...fItems, literal],
    };
  }, [query, recent, iconifyHits, findOnly]);

  // diagram hits sit on top; Enter goes to one only when it names a drawn shape outright
  const flatItems = useMemo(() => (findOnly ? hitItems : [...hitItems, ...baseItems]), [hitItems, baseItems, findOnly]);
  const strongHit = hitItems[0]?.kind === 'hit' && hitItems[0].hit.score >= 380;
  const defaultId = findOnly || strongHit ? flatItems[0]?.id : (baseItems[0] ?? flatItems[0])?.id;

  useEffect(() => {
    setActiveId(defaultId ?? null);
  }, [query, defaultId]);

  const activeIdx = useMemo(() => {
    if (!flatItems.length) return -1;
    const found = activeId ? flatItems.findIndex((it) => it.id === activeId) : -1;
    return found >= 0 ? found : 0;
  }, [flatItems, activeId]);

  useEffect(() => {
    const cur = flatItems[activeIdx];
    if (!cur || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(`[data-qi-id="${CSS.escape(cur.id)}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx, flatItems]);

  const finishPlaced = (id: ID | undefined, editText: boolean) => {
    if (!id) return;
    const st = useEditor.getState();
    const n = st.doc.nodes[id];
    if (state.connectFrom && n) {
      st.updateNode(id, {
        x: Math.round(state.docPoint.x - n.w / 2),
        y: Math.round(state.docPoint.y - n.h / 2),
      }, 'Position connected node');
      st.addEdge({ ...state.connectFrom, soft: true }, { node: id, soft: true });
    }
    st.select({ nodes: [id], edges: [] });
    if (editText) st.setEditingText(id);
  };

  const placeItem = async (item: QuickItem) => {
    const st = useEditor.getState();
    if (item.kind === 'text') {
      saveRecent(item);
      const id = st.addNode('text', state.docPoint, item.initialText ?? '');
      finishPlaced(id, !item.initialText);
    } else if (item.kind === 'shape') {
      saveRecent(item);
      const id = st.addNode(item.shape, state.docPoint);
      finishPlaced(id, true);
    } else if (item.kind === 'stencil') {
      saveRecent(item);
      insertStencil(item.stencil as never, state.docPoint, stencilDropPatch(item.stencil as never));
      finishPlaced(useEditor.getState().sel.nodes[0], true);
    } else if (item.kind === 'icon') {
      saveRecent(item);
      st.armNodeInit({ ...iconNodeInit({ id: item.iconId, name: item.label, svg: item.svg }), silent: true });
      const id = st.addNode('icon', state.docPoint);
      finishPlaced(id, false);
    } else if (item.kind === 'iconify') {
      onClose();
      const svg = item.svg ?? await iconifySVG(item.fullSlug).catch(() => null);
      if (svg) {
        const resolved: QuickItem = {
          kind: 'icon', id: `q-icon-${item.iconifyId}`, iconId: item.iconifyId, label: item.label, short: item.short, svg,
        };
        saveRecent(resolved);
        st.armNodeInit({ ...iconNodeInit({ id: item.iconifyId, name: item.short, svg }), silent: true });
        const id = st.addNode('icon', state.docPoint);
        finishPlaced(id, false);
      }
      return;
    } else if (item.kind === 'hit') {
      onClose();
      revealHit(item.hit, canvasSize());
      return;
    } else if (item.kind === 'findAll') {
      onClose();
      useFind.getState().set({ query: item.query });
      useUI.getState().setFindOpen(true);
      return;
    } else if (item.kind === 'feature') {
      const cmd = listCommands().find((c) => c.id === item.cmdId);
      cmd?.run();
    }
    onClose();
  };

  const w = 348;
  const maxH = 400;
  const left = typeof window === 'undefined' ? state.screenX : Math.max(12, Math.min(state.screenX - 28, window.innerWidth - w - 12));
  const top = typeof window === 'undefined' ? state.screenY : Math.max(12, Math.min(state.screenY + 8, window.innerHeight - maxH - 12));

  const indexById = new Map<string, number>();
  flatItems.forEach((it, i) => indexById.set(it.id, i));

  const startDrag = (e: React.DragEvent, item: QuickItem) => {
    const st = useEditor.getState();
    e.dataTransfer.effectAllowed = 'copy';
    if (item.kind === 'text') {
      e.dataTransfer.setData(SHAPE_DND_TYPE, 'text');
      if (item.initialText) e.dataTransfer.setData('text/plain', item.initialText);
    } else if (item.kind === 'shape') {
      e.dataTransfer.setData(SHAPE_DND_TYPE, item.shape);
    } else if (item.kind === 'stencil') {
      e.dataTransfer.setData(SHAPE_DND_TYPE, item.stencil);
      st.armNodeInit(stencilDropPatch(item.stencil as never));
    } else if (item.kind === 'icon') {
      e.dataTransfer.setData(SHAPE_DND_TYPE, 'icon');
      e.dataTransfer.setData(ICON_DND_TYPE, item.iconId);
      e.dataTransfer.setData('text/plain', item.short);
      st.armNodeInit({ ...iconNodeInit({ id: item.iconId, name: item.label, svg: item.svg }), silent: true });
    } else if (item.kind === 'iconify' && item.svg) {
      e.dataTransfer.setData(SHAPE_DND_TYPE, 'icon');
      e.dataTransfer.setData(ICON_DND_TYPE, item.iconifyId);
      e.dataTransfer.setData('text/plain', item.short);
      st.armNodeInit({ ...iconNodeInit({ id: item.iconifyId, name: item.short, svg: item.svg }), silent: true });
    } else {
      e.preventDefault();
    }
  };

  const moveVertical = (curId: string | undefined, dir: -1 | 1, rows: Array<{ ids: string[]; cols: number }>): string | null => {
    if (!rows.length) return null;
    let r = 0, c = 0;
    if (curId) {
      for (let ri = 0; ri < rows.length; ri++) {
        const ci = rows[ri].ids.indexOf(curId);
        if (ci !== -1) { r = ri; c = ci; break; }
      }
    }
    const nextR = Math.max(0, Math.min(rows.length - 1, r + dir));
    if (nextR === r) return rows[r].ids[c] ?? null;
    const frac = (c + 0.5) / rows[r].cols;
    const targetRow = rows[nextR];
    const targetCol = Math.min(targetRow.ids.length - 1, Math.floor(frac * targetRow.cols));
    return targetRow.ids[targetCol] ?? null;
  };

  const gridRows = useMemo(() => {
    const out: Array<{ ids: string[]; cols: number }> = [];
    const pushChunks = (arr: QuickItem[], cols: number) => {
      for (let i = 0; i < arr.length; i += cols) {
        out.push({ ids: arr.slice(i, i + cols).map((x) => x.id), cols });
      }
    };
    hitItems.forEach((h) => out.push({ ids: [h.id], cols: 1 }));
    pushChunks(recentItems, 5);
    pushChunks(shapeItems, 5);
    pushChunks(iconItems, 4);
    pushChunks(featureItems, 2);
    if (literalTextItem) out.push({ ids: [literalTextItem.id], cols: 1 });
    return out;
  }, [recentItems, shapeItems, iconItems, featureItems, literalTextItem, hitItems]);

  const activeItem = flatItems[activeIdx];

  const renderTile = (item: QuickItem, keyPrefix = '') => {
    const isAct = activeItem?.id === item.id;
    const isPic = item.kind === 'icon' || item.kind === 'iconify';
    const canDrag = item.kind !== 'iconify' || Boolean(item.svg);
    return (
      <button
        key={`${keyPrefix}${item.id}`}
        id={`qi-opt-${item.id}`}
        data-qi-id={item.id}
        role="option"
        aria-selected={isAct}
        tabIndex={-1}
        type="button"
        title={item.label}
        draggable={canDrag}
        onDragStart={(e) => startDrag(e, item)}
        onDragEnd={() => { useEditor.getState().armNodeInit(null); onClose(); }}
        onPointerMove={() => { if (activeId !== item.id) setActiveId(item.id); }}
        onClick={() => void placeItem(item)}
        className={'qi-tile' + (isAct ? ' active' : '')}
      >
        <span className={'qi-tile-thumb' + (isPic ? ' pic' : '')}>
          {isPic && item.svg ? (
            <span style={{ width: 18, height: 18, display: 'inline-flex' }} dangerouslySetInnerHTML={{ __html: item.svg }} />
          ) : item.kind === 'iconify' ? '✦' : item.kind === 'text' ? 'Aa' : item.kind === 'shape' ? <ShapeThumb kind={item.shape} w={22} h={16} /> : '❖'}
        </span>
        <span className="qi-tile-lbl">{item.short}</span>
      </button>
    );
  };

  const sectionLabel = (text: string) => (
    <div className="qi-sec">{text}</div>
  );

  /** The matched span of a hit, emphasised inside its field text. */
  const hitText = (hit: FindHit) => {
    const v = hit.value.replace(/\s+/g, ' ');
    const start = Math.max(0, hit.index - 18);
    const pre = (start > 0 ? '…' : '') + v.slice(start, hit.index);
    const qlen = searchText.length;
    return <>{pre}<mark className="qi-mark">{v.slice(hit.index, hit.index + qlen)}</mark>{v.slice(hit.index + qlen)}</>;
  };

  const hitSection = hitItems.length > 0 ? (
    <>
      {sectionLabel(`In this diagram · ${hitTotal}`)}
      {hitItems.map((it) => {
        const isAct = activeItem?.id === it.id;
        const node = it.kind === 'hit' && it.hit.kind === 'node' ? doc.nodes[it.hit.id] : undefined;
        return (
          <button
            key={it.id}
            id={`qi-opt-${it.id}`}
            data-qi-id={it.id}
            role="option"
            aria-selected={isAct}
            tabIndex={-1}
            type="button"
            onPointerMove={() => { if (activeId !== it.id) setActiveId(it.id); }}
            onClick={() => void placeItem(it)}
            className={'qi-row' + (isAct ? ' active' : '')}
            title={it.label}
          >
            <span className="qi-thumb">
              {it.kind === 'findAll' ? '⌕' : node ? <ShapeThumb kind={node.kind} w={20} h={14} /> : '↝'}
            </span>
            <span className="qi-label">{it.kind === 'hit' ? hitText(it.hit) : it.label}</span>
            <span className="qi-meta">
              {it.kind === 'hit'
                ? (it.hit.kind === 'node' ? (SHAPES[node?.kind ?? 'process']?.label ?? 'Node').split('/')[0].trim() : 'Connector')
                : 'Ctrl F'}
            </span>
            {isAct ? <span className="qi-enter">↵</span> : null}
          </button>
        );
      })}
    </>
  ) : null;

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-label="Quick insert"
      className="qi-pop dg-quick-insert"
      style={{ left, top, width: w, maxHeight: maxH }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
        else if (e.key === 'ArrowRight') {
          e.preventDefault(); e.stopPropagation();
          if (!flatItems.length) return;
          setActiveId(flatItems[(activeIdx + 1) % flatItems.length].id);
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault(); e.stopPropagation();
          if (!flatItems.length) return;
          setActiveId(flatItems[(activeIdx - 1 + flatItems.length) % flatItems.length].id);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault(); e.stopPropagation();
          const nextId = moveVertical(activeItem?.id, 1, gridRows);
          if (nextId) setActiveId(nextId);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault(); e.stopPropagation();
          const prevId = moveVertical(activeItem?.id, -1, gridRows);
          if (prevId) setActiveId(prevId);
        } else if (e.key === 'Enter' && activeItem) {
          e.preventDefault(); e.stopPropagation();
          void placeItem(activeItem);
        }
      }}
    >
      <div className="qi-head">
        {state.connectFrom ? (
          <div className="qi-conn">Connect to new node…</div>
        ) : null}
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label="Insert shapes, icons or features, or find in this diagram"
          aria-expanded="true"
          aria-controls="qi-listbox"
          aria-activedescendant={activeItem ? `qi-opt-${activeItem.id}` : undefined}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Insert shapes, icons, features — or # to find in diagram…"
          className="qi-inp"
        />
      </div>
      <div ref={listRef} id="qi-listbox" role="listbox" className="qi-grid-scroll">
        {hitSection}
        {findOnly && !hitItems.length ? (
          <div className="qi-empty">{searchText ? `Nothing in this diagram matches “${searchText}”` : 'Type to find a shape or connector label in this diagram'}</div>
        ) : null}
        {recentItems.length > 0 && (
          <>
            {sectionLabel('Recent')}
            <div className="qi-grid qi-cols-5">
              {recentItems.map((it) => renderTile(it, 'r-'))}
            </div>
          </>
        )}
        {shapeItems.length > 0 && (
          <>
            {sectionLabel('Shapes & Components')}
            <div className="qi-grid qi-cols-5">
              {shapeItems.map((it) => renderTile(it, 's-'))}
            </div>
          </>
        )}
        {(iconItems.length > 0 || iconifyBusy) && (
          <>
            {sectionLabel(iconifyBusy ? 'Icons · searching…' : 'Icons')}
            <div className="qi-grid qi-cols-4">
              {iconItems.map((it) => renderTile(it, 'i-'))}
            </div>
          </>
        )}
        {featureItems.length > 0 && (
          <>
            {sectionLabel('Features')}
            <div className="qi-grid qi-cols-2">
              {featureItems.map((it) => {
                const isAct = activeItem?.id === it.id;
                return (
                  <button
                    key={it.id}
                    id={`qi-opt-${it.id}`}
                    data-qi-id={it.id}
                    role="option"
                    aria-selected={isAct}
                    tabIndex={-1}
                    type="button"
                    onPointerMove={() => { if (activeId !== it.id) setActiveId(it.id); }}
                    onClick={() => void placeItem(it)}
                    className={'qi-feat' + (isAct ? ' active' : '')}
                    title={it.kind === 'feature' ? `${it.group}: ${it.label}` : it.label}
                  >
                    {it.label}
                  </button>
                );
              })}
            </div>
          </>
        )}
        {literalTextItem && (
          <button
            id={`qi-opt-${literalTextItem.id}`}
            data-qi-id={literalTextItem.id}
            role="option"
            aria-selected={activeItem?.id === literalTextItem.id}
            tabIndex={-1}
            type="button"
            onPointerMove={() => { if (activeId !== literalTextItem.id) setActiveId(literalTextItem.id); }}
            onClick={() => void placeItem(literalTextItem)}
            className={'qi-feat' + (activeItem?.id === literalTextItem.id ? ' active' : '')}
            style={{ width: '100%', marginTop: 4 }}
          >
            {literalTextItem.label}
          </button>
        )}
      </div>
      <div className="qi-foot">
        <span><kbd>↑↓←→</kbd> Move · <kbd>↵</kbd> {activeItem?.kind === 'hit' || activeItem?.kind === 'findAll' ? 'Go to' : 'Place'} · <kbd>#</kbd> Find</span>
        <span><kbd>Esc</kbd> Close</span>
      </div>
    </div>
  );
};
