/**
 * Right-click menu.
 *
 * The canvas opens it exactly as before:
 *
 *   const menu = useContextMenu();
 *   menu.openFor('node', ev.clientX, ev.clientY, { id, at: docPoint });
 *
 * What it contains is decided by `menuModel.ts` (a pure function of the
 * document, the selection and the click target) and what an entry *does* lives
 * in `menuActions.ts`. This file is only the renderer: placement and flipping
 * (`menuPlacement.ts`), submenus, hover/active states, full keyboard
 * navigation (arrows, Home/End, Enter, Escape, type-ahead) and the accessible
 * names that every row — colour swatches and style chips included — carries.
 */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { JSX, ReactNode } from 'react';
import type { ID, Vec } from '../engine/types';
import { isDeck } from '../present/templateKit';
import { useEditor } from '../engine/store';
import { listCommands } from './commandRegistry';
import { styleClip } from '../style/formatPainter';
import { Icon } from './icons';
import { useUI } from './uiState';
import { mod } from './util';
import { maxMenuHeight, placeMenu } from './menuPlacement';
import { CLOSE_DELAY_MS, OPEN_DELAY_MS, travellingToSubmenu } from './submenuIntent';
import type { Pt, Rect } from './submenuIntent';
import { recentColours } from './recentColours';
import { ColourPopover } from './ColourStrip';
import { buildContextMenu, focusableEntries, menuScope } from './menuModel';
import type { MenuActionId, MenuCtx, MenuEntry, MenuModel, MenuSection } from './menuModel';
import { hasClipboard, runMenuAction } from './menuActions';

export type { MenuEntry, MenuModel, MenuSection } from './menuModel';
export {
  copySelection, cutSelection, pasteClipboard, hasClipboard, addConnectedNode,
} from './menuActions';

export type MenuTarget = 'node' | 'edge' | 'canvas' | 'page';
export interface MenuContextInfo { id?: ID; at?: Vec; page?: { id: ID; name: string; index: number } }

interface MenuAPI {
  openFor(target: MenuTarget, x: number, y: number, info?: MenuContextInfo): void;
  openModel(model: MenuModel, x: number, y: number, at?: Vec): void;
  close(): void;
  isOpen: boolean;
}

const Ctx = createContext<MenuAPI | null>(null);

export function useContextMenu(): MenuAPI {
  const api = useContext(Ctx);
  if (!api) throw new Error('useContextMenu must be used inside <ContextMenuProvider>');
  return api;
}

// ───────────────────────────────────────────────── snapshot
/** Gather everything `buildContextMenu` needs from the live stores. */
export function menuContext(target: MenuTarget, info?: MenuContextInfo): MenuCtx {
  const st = useEditor.getState();
  const ui = useUI.getState();
  const clip = styleClip();
  return {
    source: target,
    doc: st.doc,
    sel: { nodes: [...st.sel.nodes], edges: [...st.sel.edges] },
    focusId: info?.id,
    at: info?.at,
    mod: mod(),
    hasClipboard: hasClipboard(),
    hasStyleClip: !!clip,
    styleClipFrom: clip?.from,
    canUndo: st.past.length > 0,
    canRedo: st.future.length > 0,
    showGrid: st.showGrid,
    snap: st.snap,
    darkCanvas: ui.darkCanvas,
    commands: listCommands().map((c) => ({
      id: c.id, title: c.title, group: c.group, icon: c.icon, hint: c.hint,
      enabled: c.enabled ? !!c.enabled() : true,
    })),
    page: info?.page ? { ...info.page, count: st.pages.length } : undefined,
    pages: st.pages.map((p) => ({ id: p.id, name: p.name })),
    deck: isDeck({ meta: st.fileMeta }),
    recentColours: recentColours(),
  };
}

// ───────────────────────────────────────────────── flattening
/** Sections become one entry list with headers and rules between them. */
function flatten(sections: MenuSection[]): MenuEntry[] {
  const out: MenuEntry[] = [];
  sections
    .filter((s) => s.entries.length > 0)
    .forEach((s, i) => {
      if (i) out.push({ kind: 'separator', id: `sec-sep-${s.id}` });
      if (s.label) out.push({ kind: 'label', id: `sec-lbl-${s.id}`, label: s.label });
      out.push(...s.entries);
    });
  return out;
}

const entryLabel = (e: MenuEntry): string =>
  e.kind === 'item' || e.kind === 'submenu' || e.kind === 'label' || e.kind === 'swatches' || e.kind === 'chips'
    ? e.label : '';

const isDisabled = (e: MenuEntry): boolean =>
  (e.kind === 'item' || e.kind === 'submenu') && !!e.disabled;

// ───────────────────────────────────────────────── panel
interface SubState { id: string; entries: MenuEntry[]; x: number; y: number; anchorW: number; label: string }

/** Live pointer position, shared by every open panel. */
const pointer: Pt = { x: 0, y: 0 };
if (typeof window !== 'undefined') {
  window.addEventListener('pointermove', (e) => { pointer.x = e.clientX; pointer.y = e.clientY; }, true);
}

interface PanelProps {
  entries: MenuEntry[];
  x: number;
  y: number;
  anchorW?: number;
  kind: 'root' | 'sub';
  depth: number;
  label: string;
  title?: string;
  subtitle?: string;
  onDone: () => void;
  onRun: (action: MenuActionId, arg?: string) => void;
  /** ask the parent to take focus back (ArrowLeft / Escape in a submenu) */
  onBack?: () => void;
  /** report the placed box so the parent can build a safe travel triangle */
  onPlaced?: (r: Rect) => void;
}

function MenuPanel({
  entries, x, y, anchorW = 0, kind, depth, label, title, subtitle, onDone, onRun, onBack, onPlaced,
}: PanelProps): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y, ready: false });
  const [sub, setSub] = useState<SubState | null>(null);
  const [active, setActive] = useState(0);
  const typed = useRef({ buf: '', at: 0 });
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** the open submenu's box, and where the pointer left its parent row */
  const subBox = useRef<Rect | null>(null);
  /** the row that owns the open submenu, so we can tell when the pointer is on it */
  const subParent = useRef<Rect | null>(null);
  const travel = useRef<{ origin: Pt; leftAt: number } | null>(null);
  // stable identity: the placement effect depends on it
  const handleSubPlaced = useCallback((box: Rect) => { subBox.current = box; }, []);

  const rows = useMemo(() => focusableEntries(entries), [entries]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const p = placeMenu({
      x, y, anchorW, w: r.width, h: r.height,
      vw: window.innerWidth, vh: window.innerHeight, kind,
    });
    setPos({ x: p.x, y: p.y, ready: true });
    onPlaced?.({ left: p.x, top: p.y, right: p.x + r.width, bottom: p.y + r.height });
  }, [x, y, anchorW, kind, entries, onPlaced]);

  // the freshly opened panel takes the keyboard
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const first = el.querySelector<HTMLElement>('[data-row="0"]');
    (first ?? el).focus({ preventScroll: true });
  }, []);

  const focusRow = useCallback((i: number, col = 0) => {
    const el = ref.current;
    if (!el) return;
    const n = rows.length;
    if (!n) return;
    const idx = ((i % n) + n) % n;
    setActive(idx);
    const target = el.querySelector<HTMLElement>(`[data-row="${idx}"][data-col="${col}"]`)
      ?? el.querySelector<HTMLElement>(`[data-row="${idx}"]`);
    target?.focus({ preventScroll: true });
  }, [rows.length]);

  const step = useCallback((dir: 1 | -1) => {
    let i = active;
    for (let n = 0; n < rows.length; n++) {
      i += dir;
      const idx = ((i % rows.length) + rows.length) % rows.length;
      if (!isDisabled(rows[idx])) { focusRow(idx); return; }
    }
  }, [active, rows, focusRow]);

  const openSub = useCallback((entry: MenuEntry, el: HTMLElement) => {
    if (entry.kind !== 'submenu' || entry.disabled) return;
    const parent = ref.current?.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    subParent.current = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    travel.current = { origin: { x: pointer.x, y: pointer.y }, leftAt: Date.now() };
    setSub({
      id: entry.id,
      entries: entry.entries,
      x: parent?.left ?? r.left,
      y: r.top - 6,
      anchorW: parent?.width ?? r.width,
      label: entry.label,
    });
  }, []);

  const activate = useCallback((entry: MenuEntry, el: HTMLElement) => {
    if (entry.kind === 'submenu') { openSub(entry, el); return; }
    if (entry.kind !== 'item' || entry.disabled) return;
    onRun(entry.action, entry.arg);
    onDone();
  }, [onRun, onDone, openSub]);

  const onKeyDown = (e: React.KeyboardEvent): void => {
    const entry = rows[active];
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); e.stopPropagation(); step(1); return;
      case 'ArrowUp': e.preventDefault(); e.stopPropagation(); step(-1); return;
      case 'Home': e.preventDefault(); focusRow(0); return;
      case 'End': e.preventDefault(); focusRow(rows.length - 1); return;
      case 'ArrowRight': {
        e.preventDefault(); e.stopPropagation();
        if (entry?.kind === 'submenu') {
          const el = ref.current?.querySelector<HTMLElement>(`[data-row="${active}"]`);
          if (el) openSub(entry, el);
        }
        return;
      }
      case 'ArrowLeft': {
        if (kind === 'sub') { e.preventDefault(); e.stopPropagation(); onBack?.(); }
        return;
      }
      case 'Escape': {
        e.preventDefault(); e.stopPropagation();
        if (sub) { setSub(null); focusRow(active); return; }
        if (kind === 'sub') { onBack?.(); return; }
        onDone();
        return;
      }
      case 'Tab': e.preventDefault(); step(e.shiftKey ? -1 : 1); return;
      case 'Enter':
      case ' ': {
        // handled here rather than left to the button's native activation, so
        // the canvas never also sees the Enter as "edit the selected shape"
        e.preventDefault(); e.stopPropagation();
        const el = ref.current?.querySelector<HTMLElement>(`[data-row="${active}"]`);
        if (entry && el) activate(entry, el);
        return;
      }
      default: break;
    }
    // type-ahead
    if (e.key.length !== 1 || e.metaKey || e.ctrlKey || e.altKey) return;
    const now = Date.now();
    const t = typed.current;
    t.buf = now - t.at > 800 ? e.key.toLowerCase() : t.buf + e.key.toLowerCase();
    t.at = now;
    const from = t.buf.length === 1 ? active + 1 : active;
    for (let n = 0; n < rows.length; n++) {
      const idx = (from + n) % rows.length;
      if (!isDisabled(rows[idx]) && entryLabel(rows[idx]).toLowerCase().startsWith(t.buf)) {
        e.preventDefault();
        focusRow(idx);
        return;
      }
    }
  };

  let row = -1;
  const nextRow = (): number => { row += 1; return row; };

  // ── submenu intent ──────────────────────────────────────────────────────
  // The pointer that leaves `Arrange ▸` heading north-east towards its open
  // submenu crosses two or three unrelated rows on the way. `submenuIntent`
  // decides whether that path is still plausibly aimed at the panel; while it
  // is, hovering those rows does nothing at all.
  const keepSub = (): void => {
    if (closeTimer.current) { clearTimeout(closeTimer.current); closeTimer.current = null; }
  };
  const scheduleSubClose = (): void => {
    keepSub();
    closeTimer.current = setTimeout(() => { setSub(null); subBox.current = null; subParent.current = null; }, CLOSE_DELAY_MS);
  };
  /**
   * `at` is the pointer position *from the event being handled*, not the global
   * one: boundary events (mouseover/mouseenter) are dispatched before the
   * matching pointermove, so the global position is still one sample stale at
   * exactly the moment the decision has to be made.
   */
  const isTravellingAt = (at: Pt): boolean => {
    const box = subBox.current;
    const t = travel.current;
    if (!sub || !box || !t) return false;
    return travellingToSubmenu({ origin: t.origin, pointer: at, sub: box, elapsedMs: Date.now() - t.leftAt });
  };
  const isTravelling = (): boolean => isTravellingAt(pointer);
  const cancelOpen = (): void => {
    if (openTimer.current) { clearTimeout(openTimer.current); openTimer.current = null; }
  };
  const armOpen = (entry: MenuEntry, el: HTMLElement): void => {
    cancelOpen();
    if (sub?.id === entry.id) { keepSub(); return; }
    openTimer.current = setTimeout(() => { subBox.current = null; openSub(entry, el); }, OPEN_DELAY_MS);
  };
  /** A row was entered. Returns true when the safe triangle swallowed it. */
  const guardedEnter = (at: Pt): boolean => {
    if (!isTravellingAt(at)) return false;
    cancelOpen();
    keepSub();
    return true;
  };
  /**
   * Called on every pointer sample over this panel. While the pointer is still
   * on the row that owns the open submenu we keep re-stamping the wedge's apex,
   * so the moment it leaves, `travel` already holds exactly where and when —
   * no reliance on mouseleave firing before the next row's mouseenter, which
   * is the ordering that makes naive implementations flaky.
   */
  const sampleTravel = (at: Pt): void => {
    const p = subParent.current;
    if (!sub || !p) return;
    const onRow = at.x >= p.left && at.x <= p.right && at.y >= p.top && at.y <= p.bottom;
    if (onRow) { travel.current = { origin: { x: at.x, y: at.y }, leftAt: Date.now() }; keepSub(); }
    else if (isTravellingAt(at)) keepSub();
  };

  useEffect(() => () => { cancelOpen(); keepSub(); }, []);

  return (
    <>
      <div
        ref={ref}
        className={`ctxmenu ctx-${kind}${pos.ready ? ' ready' : ''}`}
        style={{ left: pos.x, top: pos.y, maxHeight: maxMenuHeight(typeof window === 'undefined' ? 900 : window.innerHeight) }}
        role="menu"
        aria-label={label}
        tabIndex={-1}
        data-depth={depth}
        onKeyDown={onKeyDown}
        onMouseMove={(ev) => sampleTravel({ x: ev.clientX, y: ev.clientY })}
        onMouseLeave={() => { if (!isTravelling()) scheduleSubClose(); }}
      >
        {title ? (
          <header className="ctx-head">
            <span className="ctx-head-t">{title}</span>
            {subtitle ? <span className="ctx-head-s">{subtitle}</span> : null}
          </header>
        ) : null}

        {entries.map((e) => {
          if (e.kind === 'separator') return <div key={e.id} className="ctx-sep" role="separator" />;
          if (e.kind === 'label') return <div key={e.id} className="ctx-group-label">{e.label}</div>;

          if (e.kind === 'swatches') {
            const r = nextRow();
            return (
              <div key={e.id} className="ctx-swatch-row" role="group" aria-label={e.label}>
                <div className="ctx-swatch-lbl">{e.label}</div>
                <div
                  className="ctx-swatch-grid"
                  style={{ gridTemplateColumns: `repeat(${e.columns ?? e.swatches.length}, 1fr)` }}
                >
                  {e.swatches.map((sw, ci) => {
                    const common = {
                      'data-row': r,
                      'data-col': ci,
                      'data-menu-id': sw.id,
                      tabIndex: r === active && ci === 0 ? 0 : -1,
                      onFocus: () => setActive(r),
                      onMouseEnter: (ev: React.MouseEvent) => {
                        if (!guardedEnter({ x: ev.clientX, y: ev.clientY })) { cancelOpen(); scheduleSubClose(); }
                      },
                      onKeyDown: (ev: React.KeyboardEvent) => {
                        if (ev.key === 'ArrowRight' && ci < e.swatches.length - 1) {
                          ev.preventDefault(); ev.stopPropagation(); focusRow(r, ci + 1);
                        } else if (ev.key === 'ArrowLeft' && ci > 0) {
                          ev.preventDefault(); ev.stopPropagation(); focusRow(r, ci - 1);
                        }
                      },
                    };
                    if (sw.custom) {
                      // a real colour picker, seeded with what is on the shape
                      return (
                        <span key={sw.id} className="ctx-swatch ctx-swatch-custom" title={sw.name}>
                          <input
                            {...common}
                            type="color"
                            role="menuitemradio"
                            aria-checked={false}
                            aria-label={sw.name}
                            defaultValue={sw.value}
                            className="ctx-colour-input"
                            onChange={(ev) => { onRun(sw.action, ev.target.value); onDone(); }}
                          />
                          <span className="ctx-swatch-name">{sw.name}</span>
                        </span>
                      );
                    }
                    return (
                      <button
                        key={sw.id}
                        {...common}
                        type="button"
                        role="menuitemradio"
                        aria-checked={!!sw.active}
                        aria-label={sw.name}
                        title={sw.name}
                        className={'ctx-swatch' + (sw.active ? ' on' : '') + (sw.none ? ' none' : '')}
                        style={sw.none ? undefined : { background: sw.value }}
                        onClick={() => { onRun(sw.action, sw.value); onDone(); }}
                      >
                        <span className="ctx-swatch-name">{sw.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          }

          if (e.kind === 'chips') {
            const r = nextRow();
            return (
              <div
                key={e.id}
                className={'ctx-chip-row' + (e.wrap ? ' wrap' : '')}
                role="group"
                aria-label={e.label}
              >
                {e.chips.map((c, ci) => (
                  <button
                    key={c.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={!!c.active}
                    aria-label={c.name ?? c.label}
                    title={c.name ?? c.label}
                    data-row={r}
                    data-col={ci}
                    data-menu-id={c.id}
                    tabIndex={r === active && ci === 0 ? 0 : -1}
                    className={'ctx-chip' + (c.active ? ' on' : '')}
                    onFocus={() => setActive(r)}
                    onMouseEnter={(ev) => { if (!guardedEnter({ x: ev.clientX, y: ev.clientY })) { cancelOpen(); scheduleSubClose(); } }}
                    onKeyDown={(ev) => {
                      if (ev.key === 'ArrowRight' && ci < e.chips.length - 1) {
                        ev.preventDefault(); ev.stopPropagation(); focusRow(r, ci + 1);
                      } else if (ev.key === 'ArrowLeft' && ci > 0) {
                        ev.preventDefault(); ev.stopPropagation(); focusRow(r, ci - 1);
                      }
                    }}
                    onClick={() => { onRun(c.action, c.arg); onDone(); }}
                  >
                    {c.sample ? <span className={`ctx-line-sample ${c.sample}`} aria-hidden="true" /> : null}
                    <span>{c.label}</span>
                  </button>
                ))}
              </div>
            );
          }

          const r = nextRow();
          const isSub = e.kind === 'submenu';
          return (
            <button
              key={e.id}
              type="button"
              role={isSub ? 'menuitem' : e.kind === 'item' && e.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
              aria-haspopup={isSub ? 'menu' : undefined}
              aria-expanded={isSub ? sub?.id === e.id : undefined}
              aria-checked={e.kind === 'item' && e.checked !== undefined ? e.checked : undefined}
              aria-disabled={e.disabled ? true : undefined}
              aria-label={e.label}
              title={e.kind === 'item' && e.description ? `${e.label} — ${e.description}` : e.label}
              data-row={r}
              data-col={0}
              data-menu-id={e.id}
              tabIndex={r === active ? 0 : -1}
              disabled={e.disabled}
              className={
                'ctx-item'
                + (e.kind === 'item' && e.danger ? ' danger' : '')
                + (isSub ? ' has-sub' : '')
                + (sub?.id === e.id ? ' sub-open' : '')
                + (e.kind === 'item' && e.checked ? ' checked' : '')
              }
              onFocus={() => setActive(r)}
              onMouseEnter={(ev) => {
                if (guardedEnter({ x: ev.clientX, y: ev.clientY })) return;
                setActive(r);
                if (isSub) armOpen(e, ev.currentTarget);
                else { cancelOpen(); scheduleSubClose(); }
              }}
              onClick={(ev) => { cancelOpen(); activate(e, ev.currentTarget); }}
            >
              <span className="ctx-i" aria-hidden="true">
                {e.kind === 'item' && e.checked ? <Icon name="check" size={13} />
                  : e.icon ? <Icon name={e.icon} size={14} /> : null}
              </span>
              <span className="ctx-l">
                {e.label}
                {e.kind === 'item' && e.description ? <span className="ctx-d">{e.description}</span> : null}
              </span>
              {e.kind === 'item' && e.hint ? <span className="ctx-h">{e.hint}</span> : null}
              {isSub ? <span className="ctx-arrow" aria-hidden="true"><Icon name="chevronRight" size={12} /></span> : null}
            </button>
          );
        })}
      </div>

      {sub ? (
        <div onMouseEnter={() => { cancelOpen(); keepSub(); }} onMouseLeave={scheduleSubClose}>
          <MenuPanel
            key={sub.id}
            entries={sub.entries}
            x={sub.x}
            y={sub.y}
            anchorW={sub.anchorW}
            kind="sub"
            depth={depth + 1}
            label={sub.label}
            onDone={onDone}
            onRun={onRun}
            onBack={() => { setSub(null); subBox.current = null; subParent.current = null; focusRow(active); }}
            onPlaced={handleSubPlaced}
          />
        </div>
      ) : null}
    </>
  );
}

// ───────────────────────────────────────────────── provider
interface OpenState {
  model: MenuModel;
  x: number;
  y: number;
  at?: Vec;
  pageId?: ID;
  scope: { nodes: ID[]; edges: ID[] };
}

export function ContextMenuProvider({ children }: { children: ReactNode }): JSX.Element {
  const [menu, setMenu] = useState<OpenState | null>(null);
  const close = useCallback(() => setMenu(null), []);

  const api = useMemo<MenuAPI>(() => ({
    openFor: (target, x, y, info) => {
      const ctx = menuContext(target, info);
      setMenu({
        model: buildContextMenu(ctx),
        scope: menuScope(ctx),
        x, y, at: info?.at, pageId: info?.page?.id,
      });
    },
    openModel: (model, x, y, at) => setMenu({ model, x, y, at, scope: { nodes: [], edges: [] } }),
    close,
    isOpen: !!menu,
  }), [menu, close]);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: Event) => {
      const t = e.target as HTMLElement | null;
      if (t && typeof t.closest === 'function' && t.closest('.ctxmenu')) return;
      close();
    };
    const onResize = () => close();
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('blur', onResize);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('blur', onResize);
    };
  }, [menu, close]);

  const run = useCallback((action: MenuActionId, arg?: string) => {
    if (!menu) return;
    runMenuAction(action, { ...menu.scope, at: menu.at, arg, pageId: menu.pageId });
  }, [menu]);

  const entries = useMemo(() => (menu ? flatten(menu.model.sections) : []), [menu]);

  return (
    <Ctx.Provider value={api}>
      {children}
      <ColourPopover />
      {menu ? (
        <div className="ctx-layer" data-target={menu.model.target} onContextMenu={(e) => e.preventDefault()}>
          <MenuPanel
            entries={entries}
            x={menu.x}
            y={menu.y}
            kind="root"
            depth={0}
            label={`${menu.model.title} menu`}
            title={menu.model.title}
            subtitle={menu.model.subtitle}
            onDone={close}
            onRun={run}
          />
        </div>
      ) : null}
    </Ctx.Provider>
  );
}
