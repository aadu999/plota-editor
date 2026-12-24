/**
 * The split-pane code editor.
 *
 * A plain `<textarea>` with a highlighted `<pre>` behind it — no editor
 * dependency, which keeps the single-file build honest. The two layers share a
 * font, a line height and a scroll offset, so the caret always sits on the
 * glyph it is drawn over.
 *
 * The pane is mounted on `document.body` and positioned over the canvas area,
 * and it shrinks the canvas by setting `--dg-dsl-w` (see `feature.ts`), so it
 * is a real split rather than an overlay.
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import { Button } from '../ui/bits';
import { Icon } from '../ui/icons';
import { useUI } from '../ui/uiState';
import { useDsl } from './dslStore.ts';
import { highlight } from './highlight.ts';
import { DSL_MODES, MODE_LABEL } from './vocab.ts';
import { TEMPLATES } from './templates.ts';
// the prompt modes (with their system prompts) and the code readers are only
// needed once someone opens those tabs, so they load then — the code editor
// itself must not wait for them
const PromptTab = lazy(() => import('./PromptTab.tsx'));
const ImportTab = lazy(() => import('./ImportTab.tsx'));

type Tab = 'code' | 'prompt' | 'import' | 'templates';

import { createTextHistory, type TextState } from './textHistory.ts';

const LINE_H = 18;

function Editor(): JSX.Element {
  const code = useDsl((s) => s.code);
  const origin = useDsl((s) => s.origin);
  const diagnostics = useDsl((s) => s.diagnostics);
  const setCode = useDsl((s) => s.setCode);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const preRef = useRef<HTMLPreElement>(null);
  const gutRef = useRef<HTMLDivElement>(null);

  const errorLines = useMemo(
    () => diagnostics.filter((d) => d.severity === 'error').map((d) => d.line), [diagnostics]);
  const warnLines = useMemo(
    () => diagnostics.filter((d) => d.severity === 'warning').map((d) => d.line), [diagnostics]);
  const html = useMemo(() => highlight(code, errorLines, warnLines), [code, errorLines, warnLines]);
  const lines = useMemo(() => code.split('\n').length, [code]);

  const sync = useCallback(() => {
    const ta = taRef.current;
    if (!ta) return;
    if (preRef.current) {
      preRef.current.scrollTop = ta.scrollTop;
      preRef.current.scrollLeft = ta.scrollLeft;
    }
    if (gutRef.current) gutRef.current.scrollTop = ta.scrollTop;
  }, []);

  useEffect(() => { sync(); }, [code, sync]);

  // Text undo. See `textHistory.ts` for why the browser's own stack is gone.
  const history = useRef(createTextHistory(code));
  // A rewrite from anywhere but the keyboard — "From canvas", a template, a
  // generated program — replaces the buffer wholesale; that is a new document
  // to edit, not a step the user can walk back into.
  useEffect(() => {
    if (origin !== 'you') history.current.reset(useDsl.getState().code);
  }, [origin, code]);

  /** Put a history state back into the textarea, caret and all. */
  const restore = useCallback((s: TextState) => {
    setCode(s.text);
    const ta = taRef.current;
    if (!ta) return;
    // after React has written the new value, or the range lands on the old one
    requestAnimationFrame(() => { ta.setSelectionRange(s.start, s.end); });
  }, [setCode]);

  const nowState = useCallback((): TextState => {
    const ta = taRef.current;
    return {
      text: useDsl.getState().code,
      start: ta?.selectionStart ?? 0,
      end: ta?.selectionEnd ?? 0,
    };
  }, []);

  return (
    <div className="dsl-ed">
      <div className="dsl-gut" ref={gutRef} aria-hidden="true">
        {Array.from({ length: lines }, (_, i) => (
          <div key={i} className={errorLines.includes(i + 1) ? 'dsl-gl err' : warnLines.includes(i + 1) ? 'dsl-gl warn' : 'dsl-gl'}>
            {i + 1}
          </div>
        ))}
      </div>
      <div className="dsl-code">
        <pre className="dsl-hl" ref={preRef} aria-hidden="true" dangerouslySetInnerHTML={{ __html: html }} />
        <textarea
          ref={taRef}
          className="dsl-ta"
          data-testid="dsl-editor"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          wrap="off"
          value={code}
          onScroll={sync}
          onChange={(e) => {
            history.current.record({
              text: e.target.value,
              start: e.target.selectionStart,
              end: e.target.selectionEnd,
            });
            setCode(e.target.value);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            const meta = e.metaKey || e.ctrlKey;
            const k = e.key.toLowerCase();
            if (meta && (k === 'z' || k === 'y')) {
              // Own it explicitly: the native stack is dead here, and letting
              // this reach the app would undo the *diagram* while the caret is
              // in the editor.
              e.preventDefault();
              const wantRedo = k === 'y' || (k === 'z' && e.shiftKey);
              const next = wantRedo ? history.current.redo() : history.current.undo(nowState());
              if (next) restore(next);
              return;
            }
            if (e.key === 'Tab') {
              e.preventDefault();
              const ta = e.currentTarget;
              const { selectionStart: a, selectionEnd: b } = ta;
              const next = `${code.slice(0, a)}  ${code.slice(b)}`;
              history.current.record({ text: next, start: a + 2, end: a + 2 });
              setCode(next);
              requestAnimationFrame(() => { ta.selectionStart = ta.selectionEnd = a + 2; });
            }
          }}
          aria-label="Diagram source"
        />
      </div>
    </div>
  );
}

function Diagnostics(): JSX.Element | null {
  const diagnostics = useDsl((s) => s.diagnostics);
  const stale = useDsl((s) => s.stale);
  if (!diagnostics.length) return null;
  const errors = diagnostics.filter((d) => d.severity === 'error');
  return (
    <div className={`dsl-diags${errors.length ? ' has-err' : ''}`} data-testid="dsl-diagnostics">
      {stale ? (
        <p className="dsl-stale" data-testid="dsl-stale">
          The canvas is still showing the last version that parsed.
        </p>
      ) : null}
      <ul>
        {diagnostics.slice(0, 12).map((d, i) => (
          <li key={i} className={d.severity}>
            <b>{d.severity === 'error' ? 'error' : 'warning'}</b> line {d.line}:{d.col} — {d.message}
          </li>
        ))}
      </ul>
    </div>
  );
}

function TemplatesTab(): JSX.Element {
  const load = useDsl((s) => s.loadTemplate);
  const [q, setQ] = useState('');
  const list = TEMPLATES.filter((t) =>
    !q.trim() || `${t.name} ${t.blurb} ${t.tags.join(' ')} ${t.mode}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="dsl-body" data-testid="dsl-templates">
      <input
        className="inp" type="search" placeholder="Search templates…" value={q}
        onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.stopPropagation()}
      />
      <div className="dsl-tpl-grid">
        {list.map((t) => (
          <button
            key={t.id} type="button" className="dsl-tpl" data-testid={`template-${t.id}`}
            onClick={() => load(t.id)}
          >
            <span className="dsl-tpl-mode">{MODE_LABEL[t.mode]}</span>
            <span className="dsl-tpl-name">{t.name}</span>
            <span className="dsl-tpl-blurb">{t.blurb}</span>
          </button>
        ))}
        {!list.length ? <p className="hint">No template matches “{q}”.</p> : null}
      </div>
    </div>
  );
}

/** The canvas keeps at least this much width beside the popped-out pane. */
const MIN_CANVAS = 320;
/** Narrower than this, the pane is not worth popping out: it docks in the right sidebar. */
const MIN_PANE = 280;

export default function CodePane({ embedded = false }: { embedded?: boolean }): JSX.Element | null {
  const open = useDsl((s) => s.open);
  const width = useDsl((s) => s.width);
  const setWidth = useDsl((s) => s.setWidth);
  const setOpen = useDsl((s) => s.setOpen);
  const mode = useDsl((s) => s.mode);
  const origin = useDsl((s) => s.origin);
  const notes = useDsl((s) => s.notes);
  const code = useDsl((s) => s.code);
  const [tab, setTab] = useState<Tab>('code');
  const [box, setBox] = useState<{ top: number; right: number; height: number; wrapW: number } | null>(null);
  const notify = useUI((s) => s.notify);

  useEffect(() => {
    const onTab = (e: Event): void => {
      const detail = (e as CustomEvent<string>).detail;
      if (detail === 'code' || detail === 'prompt' || detail === 'import' || detail === 'templates') setTab(detail);
    };
    window.addEventListener('plota:dsl-tab', onTab);
    return () => window.removeEventListener('plota:dsl-tab', onTab);
  }, []);

  // track the canvas area so the pane docks to its right edge
  useEffect(() => {
    const measure = (): void => {
      const el = document.querySelector('.canvas-wrap');
      if (!el) { setBox({ top: 96, right: 0, height: window.innerHeight - 130, wrapW: window.innerWidth }); return; }
      const r = el.getBoundingClientRect();
      setBox({ top: r.top, right: Math.max(0, window.innerWidth - r.right), height: r.height, wrapW: r.width });
    };
    measure();
    const ro = new ResizeObserver(measure);
    const el = document.querySelector('.canvas-wrap');
    if (el) ro.observe(el);
    window.addEventListener('resize', measure);
    const t = setInterval(measure, 500);
    return () => { ro.disconnect(); window.removeEventListener('resize', measure); clearInterval(t); };
  }, [open]);

  // the pane splits the canvas area: it never grows over the left panel or the rail, and the
  // canvas keeps at least MIN_CANVAS px (a too-narrow area sends the pane back to the sidebar)
  const room = box ? Math.max(0, box.wrapW - MIN_CANVAS) : width;
  const shown = Math.min(width, room);
  useEffect(() => {
    if (embedded || !open || !box) return;
    if (room < MIN_PANE) {
      setOpen(false);
      useUI.getState().setRightTab('code');
      return;
    }
    document.body.style.setProperty('--dg-dsl-w', `${shown}px`);
  }, [embedded, open, box, room, shown, setOpen]);

  const drag = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = Math.min(width, room);
    const move = (ev: PointerEvent): void => setWidth(Math.min(room, startW + (startX - ev.clientX)));
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }, [width, room, setWidth]);

  // Floating split-pane only renders when explicitly popped out; by default Code lives in the right sidebar tab.
  if (!embedded && !open) {
    return null;
  }
  const style = embedded ? undefined : {
    top: box ? `${box.top}px` : '96px',
    right: box ? `${box.right}px` : '0px',
    height: box ? `${box.height}px` : 'auto',
    width: `${shown}px`,
  };

  return (
    <aside
      className={embedded ? 'dsl-pane dsl-embedded' : 'dsl-pane'}
      style={style}
      data-testid="dsl-pane"
      aria-label="Diagram code"
    >
      {!embedded ? <div className="dsl-grip" onPointerDown={drag} title="Drag to resize" /> : null}
      <header className="dsl-head">
        <span className="dsl-title">Code</span>
        <span className="pill" data-testid="dsl-mode">{MODE_LABEL[mode]}</span>
        <span className="grow" />
        {embedded ? (
          <button
            type="button"
            className="mini"
            title="Pop out as wide split pane"
            onClick={() => { setOpen(true); useUI.getState().setRightTab('inspector'); }}
          >
            <Icon name="fit" size={13} />
          </button>
        ) : (
          <button
            type="button"
            className="mini"
            title="Dock back to right sidebar"
            onClick={() => { setOpen(false); useUI.getState().setRightTab('code'); }}
          >
            <Icon name="close" size={13} />
          </button>
        )}
      </header>
      <nav className="dsl-tabs">
        {(['code', 'prompt', 'import', 'templates'] as Tab[]).map((t) => (
          <button
            key={t} type="button" className={`tab${tab === t ? ' on' : ''}`}
            data-testid={`dsl-tab-${t}`} onClick={() => setTab(t)}
          >
            {t === 'code' ? 'Code' : t === 'prompt' ? 'Prompt' : t === 'import' ? 'From code' : 'Templates'}
          </button>
        ))}
      </nav>

      {tab === 'code' ? (
        <>
          <div className="dsl-bar">
            <select
              className="inp sel" value={mode} aria-label="Diagram mode"
              onChange={(e) => {
                const next = e.target.value;
                const cur = useDsl.getState().code;
                useDsl.getState().setCode(
                  /^\s*mode\s*:.*$/m.test(cur)
                    ? cur.replace(/^\s*mode\s*:.*$/m, `mode: ${next}`)
                    : `mode: ${next}\n${cur}`,
                );
              }}
            >
              {DSL_MODES.map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
            </select>
            <Button small onClick={() => useDsl.getState().format()} title="Re-print the source canonically">Format</Button>
            <Button small onClick={() => useDsl.getState().pullFromCanvas()} title="Rebuild the source from the canvas">From canvas</Button>
            <Button
              small
              onClick={() => {
                void navigator.clipboard?.writeText(code).then(
                  () => notify('Diagram source copied'),
                  () => notify('The clipboard is not available here'));
              }}
            >Copy</Button>
          </div>
          <Editor />
          <Diagnostics />
          {origin ? <p className="hint dsl-origin">source: {origin}{notes.length ? ` — ${notes[0]}` : ''}</p> : null}
        </>
      ) : tab === 'prompt' ? (
        <Suspense fallback={<p className="hint dsl-body">Loading…</p>}><PromptTab /></Suspense>
      ) : tab === 'import' ? (
        <Suspense fallback={<p className="hint dsl-body">Loading…</p>}><ImportTab /></Suspense>
      ) : <TemplatesTab />}
    </aside>
  );
}

export { LINE_H };
