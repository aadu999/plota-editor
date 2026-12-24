/**
 * Presentation mode, loaded the first time F5 is pressed (none of it is in
 * the editor's first chunk): all chrome hidden, the active page fitted to the
 * screen.
 *
 * Moving: → Space PageDown go forward, ← PageUp back, Home End, G the slide
 * grid. Forward first tells what the slide still holds: a story chart's next
 * step, then — when the slide's flow plays on click (`Doc.present.flow`, or S)
 * — the flow's next step in place on the canvas (connectors already told stay
 * lit, the new step's comets run once), and only then the next slide. Back
 * steps the flow back first; arriving back on a slide shows it fully told.
 *
 * Slides arrive with their transition (`present.transition`, the deck's,
 * else a fade): `morph` moves the shapes two slides share (`transition.ts`).
 *
 * Modes: P presenter console (this slide, the next, notes, timers, step
 * counter; it pops out into its own window for a second screen, leaving this
 * one the audience view), K auto-play (kiosk: each slide its `present.advance`
 * seconds, looping), R rehearse (records each slide's time into the deck),
 * L laser pointer, H highlighter (E erases), B blank screen, T the guided
 * tour of this slide, I the interactive walkthrough, N notes, F flow on/off,
 * ? the keys. Esc leaves.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import { createPortal } from 'react-dom';
import { useChartsReady } from '../../chart/useCharts';
import { chartSteps } from '../../chart/render';
import { chartPlay, playChart, resetChartSteps, setChartStep } from '../../chart/motion';
import { docToSvg } from '../../io/exportSvg';
import { useEditor } from '../../engine/store';
import type { Doc, Viewport } from '../../engine/types';
import { useUI } from '../../ui/uiState';
import { Icon } from '../../ui/icons';
import { isInteractiveStageOpen, openInteractiveStage } from '../InteractiveStage';
import { contentBounds } from '../geometry';
import { animateView, cancelViewAnimation, fitView } from '../zoom';
import { useCanvasWrap, useElementSize } from '../useCanvasRect';
import { focusFrame, frameView } from '../fitFrames';
import { formFactor } from '../../ui/responsive';
import { BANNER_H } from '../../branding/model';
import { routedExtent } from '../../layout/routedMetrics';
import { computeFlowStages } from '../../style/edgeFlow';
import { exitPresentation } from '../Presentation';
import { finishTransition, playTransition, transitionOf, transitionRunning } from './transition';
import { buildPlan, buildHidden, type BuildPlan } from '../../present/motion/build';
import { BuildStyle } from './BuildStyle';
import Ink, { type InkMode } from './Ink';
import './present.css';

const STEPS_KEY = 'plota.present.flowSteps';
const DEFAULT_ADVANCE = 8;

function readSteps(): boolean {
  try { return localStorage.getItem(STEPS_KEY) === '1'; } catch { return false; }
}

/** The last flow step of a page, or -1 when it has no flow to tell. */
function lastStep(doc: Doc): number {
  const live = Object.values(doc.edges).some((e) => !e.hidden && (e.from.node || e.to.node));
  return live ? computeFlowStages(doc).maxStage : -1;
}

/** Does this page play its flow by hand? */
function clickFlow(doc: Doc, stepsToggle: boolean): boolean {
  const f = doc.present?.flow;
  return f === 'click' || (f !== 'auto' && stepsToggle);
}

/** The chart nodes on the slide on screen. */
function slideCharts(): { id: string; steps: number }[] {
  return Object.values(useEditor.getState().doc.nodes)
    .filter((n) => n.kind === 'chart' && !n.hidden && n.chart?.animation !== false)
    .map((n) => ({ id: n.id, steps: chartSteps(n) }));
}

function playSlideCharts(): void {
  for (const c of slideCharts()) {
    if (c.steps > 1) setChartStep(c.id, 0);
    else playChart(c.id);
  }
}

function stepSlideCharts(): boolean {
  for (const c of slideCharts()) {
    if (c.steps <= 1) continue;
    const at = chartPlay(c.id).step;
    if (at >= 0 && at < c.steps - 1) { setChartStep(c.id, at + 1); return true; }
  }
  return false;
}

/** The view that fits `doc` into a `w` × `h` canvas, as the presenter shows it. */
export function presentedView(doc: Doc, w: number, h: number): Viewport {
  return formFactor() === 'desktop'
    ? fitView(contentBounds(doc), w, h, { pad: 30, max: 3 })
    : frameView(focusFrame(doc, w, h, BANNER_H, routedExtent, 12), w, h, 12, 3);
}

function canvasSize(): { w: number; h: number } {
  const el = document.querySelector('.dg-canvas') as HTMLElement | null;
  const r = el?.getBoundingClientRect();
  return { w: r?.width || window.innerWidth, h: r?.height || window.innerHeight };
}

/** Fit the active page into the current canvas box. */
export function fitPresentedPage(animate = true): void {
  const { w, h } = canvasSize();
  const ed = useEditor.getState();
  const target = presentedView(ed.doc, w, h);
  if (animate) animateView(ed.view, target, (v) => useEditor.getState().setView(v), 260);
  else ed.setView(target);
}

const fmt = (s: number): string => {
  const t = Math.max(0, Math.floor(s));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), x = t % 60;
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(x).padStart(2, '0')}`;
};

/** Seconds since `since`, ticking once a second. */
function useClock(since: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()), 500); return () => window.clearInterval(id); }, []);
  return (now - since) / 1000;
}

export default function PresentationMode(): JSX.Element {
  const pages = useEditor((s) => s.pages);
  const activePageId = useEditor((s) => s.activePageId);
  const wrap = useCanvasWrap();
  const size = useElementSize(wrap);
  const index = Math.max(0, pages.findIndex((p) => p.id === activePageId));
  const speakerNotes = useEditor((s) => s.doc.speakerNotes ?? '');
  const flowOn = useEditor((s) => !!s.doc.flow);
  const step = useUI((s) => s.presentStep);
  const [notesOpen, setNotesOpen] = useState(false);
  const [overview, setOverview] = useState(false);
  const [help, setHelp] = useState(false);
  const [blank, setBlank] = useState(false);
  const [ink, setInk] = useState<InkMode>('off');
  const [inkClear, setInkClear] = useState(0);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [popout, setPopout] = useState<Window | null>(null);
  const [kiosk, setKiosk] = useState(false);
  const [rehearse, setRehearse] = useState<{ since: number; times: Map<string, number> } | null>(null);
  const [startedAt] = useState(() => Date.now());
  const [slideAt, setSlideAt] = useState(() => Date.now());
  const [steps, setStepsState] = useState(readSteps);
  // click builds on the slide on screen: the last group shown (-1: none yet), whether it just arrived
  const [build, setBuildState] = useState<{ at: number; anim: boolean } | null>(null);
  const buildRef = useRef(build);
  buildRef.current = build;
  const plan = useMemo<BuildPlan | null>(() => buildPlan(useEditor.getState().doc), [activePageId]);
  const planRef = useRef(plan);
  planRef.current = plan;
  const [fs, setFs] = useState(() => !!document.fullscreenElement);
  const fsToggling = useRef(false);
  const st = useRef({ steps, overview, kiosk, rehearse, help, consoleOpen });
  st.current = { steps, overview, kiosk, rehearse, help, consoleOpen };
  const arrivedBack = useRef(false);

  const setSteps = (on: boolean) => {
    setStepsState(on);
    try { localStorage.setItem(STEPS_KEY, on ? '1' : '0'); } catch { /* private window */ }
  };

  // ── a slide arrives: its flow, its charts, its transition, its clocks
  useEffect(() => {
    const ed = useEditor.getState();
    ed.clearSel();
    ed.setEditingText(null);
    const doc = ed.doc;
    const last = lastStep(doc);
    const byHand = !st.current.kiosk && clickFlow(doc, st.current.steps) && last >= 0;
    useUI.getState().setPresentStep(byHand ? (arrivedBack.current ? last : -1) : null);
    // builds: nothing yet on arrival; everything when coming back (or on auto-play)
    const p = buildPlan(doc);
    const b = p && !st.current.kiosk ? { at: arrivedBack.current ? p.groups.length - 1 : -1, anim: false } : null;
    buildRef.current = b;
    setBuildState(b);
    arrivedBack.current = false;
    setSlideAt(Date.now());
    setInkClear((n) => n + 1);
    const raf = requestAnimationFrame(playSlideCharts);
    return () => cancelAnimationFrame(raf);
  }, [activePageId]);

  // the click-flow toggle (S) applies to the slide on screen at once
  useEffect(() => {
    const doc = useEditor.getState().doc;
    const last = lastStep(doc);
    const byHand = !kiosk && clickFlow(doc, steps) && last >= 0;
    const cur = useUI.getState().presentStep;
    if (byHand && cur === null) useUI.getState().setPresentStep(-1);
    if (!byHand && cur !== null) useUI.getState().setPresentStep(null);
  }, [steps, kiosk]);

  // transitions: the store says which page left and which arrived
  useEffect(() => useEditor.subscribe((s, prev) => {
    if (s.activePageId === prev.activePageId || !useUI.getState().presenting) return;
    const i = s.pages.findIndex((p) => p.id === s.activePageId);
    const j = s.pages.findIndex((p) => p.id === prev.activePageId);
    const { w, h } = canvasSize();
    // the arriving slide as it will show: a build not yet told is not there (coming back, it is all there)
    const p = i > j && !st.current.kiosk ? buildPlan(s.doc) : null;
    const hide = p ? [...p.groups.flatMap((g) => [...g.nodes, ...g.edges])] : undefined;
    const b = buildRef.current, pp = planRef.current;
    const hideA = b && pp ? (() => { const x = buildHidden(pp, b.at); return [...x.nodes, ...x.edges]; })() : undefined;
    void playTransition(transitionOf(s.doc, s.fileMeta), prev.doc, prev.view, s.doc, presentedView(s.doc, w, h), i < j, { hide, hideA });
  }), []);

  // leaving the show: charts whole again, the flow back to its own pace
  useEffect(() => () => {
    resetChartSteps();
    useUI.getState().setPresentStep(null);
    finishTransition();
    cancelViewAnimation();
  }, []);

  // refit when the page changes or the window resizes
  useEffect(() => {
    const id = requestAnimationFrame(() => fitPresentedPage(false));
    // the console opening or closing moves the canvas box after this frame: fit again once it has settled
    const late = window.setTimeout(() => fitPresentedPage(false), 160);
    return () => { cancelAnimationFrame(id); window.clearTimeout(late); };
  }, [activePageId, size.w, size.h, consoleOpen]);

  // ── rehearse: the time on each slide, summed over visits
  const leaveSlide = (id: string) => {
    const r = st.current.rehearse;
    if (!r) return;
    r.times.set(id, (r.times.get(id) ?? 0) + (Date.now() - r.since) / 1000);
    r.since = Date.now();
  };
  const prevPage = useRef(activePageId);
  useEffect(() => {
    if (prevPage.current !== activePageId) leaveSlide(prevPage.current);
    prevPage.current = activePageId;
  }, [activePageId]);
  const toggleRehearse = () => {
    const r = st.current.rehearse;
    if (!r) {
      setRehearse({ since: Date.now(), times: new Map() });
      useUI.getState().notify('Rehearsing: each slide\'s time is recorded. R again to save the timings');
      return;
    }
    leaveSlide(useEditor.getState().activePageId);
    saveTimings(r.times);
    setRehearse(null);
  };

  // ── kiosk: each slide its time, then the next, round and round
  useEffect(() => {
    if (!kiosk) return;
    setBuild(null);
    const doc = useEditor.getState().doc;
    const secs = doc.present?.advance ?? DEFAULT_ADVANCE;
    const id = window.setTimeout(() => go(1, true), secs * 1000);
    return () => window.clearTimeout(id);
  }, [kiosk, activePageId]);

  const go = (dir: 1 | -1, wrapAround = false) => {
    const s = useEditor.getState();
    const i = s.pages.findIndex((p) => p.id === s.activePageId);
    let next = i + dir;
    if (wrapAround && next >= s.pages.length) next = 0;
    if (next < 0 || next >= s.pages.length) return;
    if (dir < 0) arrivedBack.current = true;
    s.switchPage(s.pages[next].id);
  };
  const setBuild = (b: { at: number; anim: boolean } | null) => { buildRef.current = b; setBuildState(b); };
  const forward = () => {
    if (finishTransition()) return;
    // the slide's builds first, then its chart's story, then its flow, then the next slide
    const b = buildRef.current, p = planRef.current;
    if (b && p && b.at < p.groups.length - 1) {
      const next = p.groups[b.at + 1];
      setBuild({ at: b.at + 1, anim: true });
      // a chart arriving plays its entry (its story from the first step)
      for (const id of next.nodes) {
        const n = useEditor.getState().doc.nodes[id];
        if (n?.kind === 'chart' && n.chart?.animation !== false) { if (chartSteps(n) > 1) setChartStep(id, 0); else playChart(id); }
      }
      return;
    }
    if (stepSlideCharts()) return;
    const at = useUI.getState().presentStep;
    if (at !== null && at < lastStep(useEditor.getState().doc)) { useUI.getState().setPresentStep(at + 1); return; }
    const tour = useEditor.getState().doc.present?.tour;
    if (tour?.autoplay && !isInteractiveStageOpen()) { startTour(); return; }
    go(1);
  };
  const backward = () => {
    if (finishTransition()) return;
    const at = useUI.getState().presentStep;
    if (at !== null && at > -1) { useUI.getState().setPresentStep(at - 1); return; }
    const b = buildRef.current;
    if (b && b.at > -1) { setBuild({ at: b.at - 1, anim: false }); return; }
    go(-1);
  };
  const startTour = () => {
    void openInteractiveStage({ tour: true, onExit: (how) => { if (how === 'end') go(1); } });
  };

  const goRef = useRef({ forward, backward, go, startTour, toggleRehearse });
  goRef.current = { forward, backward, go, startTour, toggleRehearse };

  // ── keys
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isInteractiveStageOpen()) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const g = goRef.current;
      const stop = () => { e.preventDefault(); e.stopPropagation(); };
      if (st.current.overview && e.key === 'Escape') { stop(); setOverview(false); return; }
      if (st.current.help && (e.key === 'Escape' || e.key === '?')) { stop(); setHelp(false); return; }
      switch (e.key) {
        case 'Escape': stop(); if (ink !== 'off') setInk('off'); else exitPresentation(); break;
        case 'ArrowRight': case 'ArrowDown': case 'PageDown': case ' ': case 'Spacebar': case 'Enter':
          stop(); setBlank(false); g.forward(); break;
        case 'ArrowLeft': case 'ArrowUp': case 'PageUp': case 'Backspace':
          stop(); setBlank(false); g.backward(); break;
        case 's': case 'S': stop(); setSteps(!st.current.steps); break;
        case 'n': case 'N': stop(); setNotesOpen((v) => !v); break;
        case 'g': case 'G': stop(); setOverview((v) => !v); break;
        case 'f': case 'F': stop(); toggleFlow(); break;
        case 'i': case 'I': stop(); void openInteractiveStage(); break;
        case 't': case 'T': stop(); g.startTour(); break;
        case 'p': case 'P': stop(); setConsoleOpen((v) => !v); break;
        case 'k': case 'K': stop(); setKiosk((v) => !v); break;
        case 'r': case 'R': stop(); g.toggleRehearse(); break;
        case 'l': case 'L': stop(); setInk((m) => (m === 'laser' ? 'off' : 'laser')); break;
        case 'h': case 'H': stop(); setInk((m) => (m === 'pen' ? 'off' : 'pen')); break;
        case 'e': case 'E': stop(); setInkClear((n) => n + 1); break;
        case 'b': case 'B': case '.': stop(); setBlank((v) => !v); break;
        case '?': case '/': stop(); setHelp((v) => !v); break;
        case 'w': case 'W': stop(); void openWebDeck(); break;
        case 'Home': stop(); useEditor.getState().switchPage(useEditor.getState().pages[0].id); break;
        case 'End': { stop(); const ps = useEditor.getState().pages; useEditor.getState().switchPage(ps[ps.length - 1].id); break; }
        default: break;
      }
    };
    const onFsChange = () => {
      setFs(!!document.fullscreenElement);
      // leaving full screen with Esc leaves the show; the full-screen button only leaves full screen
      if (fsToggling.current) { fsToggling.current = false; return; }
      if (!document.fullscreenElement && useUI.getState().presenting && !popout) useUI.getState().setPresenting(false);
    };
    window.addEventListener('keydown', onKey, true);
    popout?.addEventListener('keydown', onKey, true);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      popout?.removeEventListener('keydown', onKey, true);
      document.removeEventListener('fullscreenchange', onFsChange);
    };
  }, [ink, popout]);

  useEffect(() => {
    document.body.classList.toggle('dg-pres-console', consoleOpen && !popout);
    return () => document.body.classList.remove('dg-pres-console');
  }, [consoleOpen, popout]);

  // a popped-out console closes with its window
  useEffect(() => {
    if (!popout) return;
    const id = window.setInterval(() => { if (popout.closed) { setPopout(null); setConsoleOpen(false); } }, 600);
    return () => window.clearInterval(id);
  }, [popout]);
  useEffect(() => () => { popout?.close(); }, [popout]);

  const openPopout = () => {
    const w = window.open('', 'plota-presenter', 'width=1000,height=640');
    if (!w) { useUI.getState().notify('The browser blocked the presenter window: allow pop-ups for this site'); return; }
    w.document.title = 'Presenter view · Plota';
    w.document.body.innerHTML = '';
    w.document.body.className = 'pres-popout';
    // the editor's own styles, so the console looks the same there
    for (const el of document.querySelectorAll('link[rel="stylesheet"], style')) w.document.head.appendChild(el.cloneNode(true));
    setPopout(w);
    setConsoleOpen(true);
  };

  const last = useMemo(() => lastStep(useEditor.getState().doc), [activePageId]);
  const consoleEl = consoleOpen ? (
    <PresenterConsole
      index={index} startedAt={startedAt} slideAt={slideAt} step={step} last={last}
      kiosk={kiosk} rehearse={!!rehearse} popped={!!popout}
      onPop={popout ? () => { popout.close(); setPopout(null); } : openPopout}
      onClose={() => { popout?.close(); setPopout(null); setConsoleOpen(false); }}
      onPrev={() => goRef.current.backward()} onNext={() => goRef.current.forward()}
    />
  ) : null;

  return (
    <>
    {overview ? <SlideOverview onClose={() => setOverview(false)} /> : null}
    {help ? <KeyHelp onClose={() => setHelp(false)} /> : null}
    {blank ? <div className="pres-blank" onClick={() => setBlank(false)} /> : null}
    <Ink mode={ink} clear={inkClear} />
    {plan && build ? <BuildStyle plan={plan} at={build.at} anim={build.anim} /> : null}
    {touchScreen() && ink === 'off' ? <TouchNav onNext={() => goRef.current.forward()} onPrev={() => goRef.current.backward()} /> : null}
    {consoleEl && popout ? createPortal(consoleEl, popout.document.body) : consoleEl}
    {rehearse ? <RehearseChip since={slideAt} total={startedAt} onStop={() => goRef.current.toggleRehearse()} /> : null}
    {notesOpen && !consoleOpen ? (
      <div className="pres-notes" role="region" aria-label="Speaker notes">
        <div className="pres-notes-head">
          <span>Speaker notes · {pages[index]?.name ?? 'Page'}</span>
          <button type="button" className="pres-btn" onClick={() => setNotesOpen(false)} title="Hide notes (N)"><Icon name="close" size={12} /></button>
        </div>
        <NotesField value={speakerNotes} />
      </div>
    ) : null}
    <div className="pres-bar" role="toolbar" aria-label="Presentation controls">
      <button type="button" className="pres-btn" title="Back (←)" disabled={index <= 0 && (step ?? -1) < 0}
              onClick={() => goRef.current.backward()}>‹</button>
      <span className="pres-page">
        <span className="pres-name">{pages[index]?.name ?? 'Page'} · </span>{index + 1}/{pages.length}
        {plan && build && build.at < plan.groups.length - 1 ? <span className="pres-step" title="Builds shown"><span className="pres-tx"> · build </span>{build.at + 1}/{plan.groups.length}</span>
          : step !== null && last >= 0 ? <span className="pres-step" title="Flow step"><span className="pres-tx"> · step </span>{Math.max(0, step + 1)}/{last + 1}</span> : null}
      </span>
      <button type="button" className="pres-btn" title="Forward (→)"
              disabled={index >= pages.length - 1 && (step === null || step >= last) && !kiosk && !(plan && build && build.at < plan.groups.length - 1)}
              onClick={() => goRef.current.forward()}>›</button>
      <button type="button" className={'pres-btn pres-wide' + (flowOn ? ' on' : '')} title="Animate the flow on this slide (F)" aria-pressed={flowOn}
              onClick={toggleFlow}>
        <Icon name="flow" size={13} /> Flow
      </button>
      <button type="button" className={'pres-btn pres-opt' + (steps ? ' on' : '')} aria-pressed={steps}
              title="Flow on click (S): → plays each slide's flow one step at a time before the next slide"
              onClick={() => setSteps(!steps)}>
        Steps
      </button>
      <button type="button" className="pres-btn pres-wide" title="Guided tour of this slide (T)" onClick={() => goRef.current.startTour()}>Tour</button>
      <button type="button" className={'pres-btn' + (consoleOpen ? ' on' : '')} aria-pressed={consoleOpen} title="Presenter view: this slide, the next, notes, timers (P)"
              aria-label="Presenter view" onClick={() => setConsoleOpen((v) => !v)}><span className="pres-ic" aria-hidden="true">▤</span><span className="pres-tx">Presenter</span></button>
      <button type="button" className={'pres-btn pres-opt' + (kiosk ? ' on' : '')} aria-pressed={kiosk} title="Auto-play, looping (K)" onClick={() => setKiosk((v) => !v)}>
        <Icon name="play" size={12} /> Auto
      </button>
      <button type="button" className={'pres-btn pres-opt' + (ink === 'laser' ? ' on' : '')} aria-pressed={ink === 'laser'} title="Laser pointer (L)"
              onClick={() => setInk((m) => (m === 'laser' ? 'off' : 'laser'))}>Laser</button>
      <button type="button" className={'pres-btn pres-opt' + (ink === 'pen' ? ' on' : '')} aria-pressed={ink === 'pen'} title="Highlighter (H; E erases)"
              onClick={() => setInk((m) => (m === 'pen' ? 'off' : 'pen'))}>Pen</button>
      <button type="button" className="pres-btn" title="All slides (G)" onClick={() => setOverview(true)}>
        <Icon name="grid" size={13} />
      </button>
      <button type="button" className="pres-btn pres-opt" title="Open as a web deck in a new window (W): present or rehearse there; its timings save back here" onClick={() => void openWebDeck()}>Web</button>
      {fullscreenAvailable() ? (
        <button type="button" className={'pres-btn' + (fs ? ' on' : '')} aria-pressed={fs} title={fs ? 'Leave full screen' : 'Full screen'} aria-label={fs ? 'Leave full screen' : 'Full screen'}
                onClick={() => { fsToggling.current = true; toggleFullscreen(); }}>⛶</button>
      ) : null}
      <button type="button" className="pres-btn pres-opt" title="Keys (?)" onClick={() => setHelp(true)}>?</button>
      <button type="button" className="pres-btn exit" title="Exit presentation (Esc)" aria-label="Exit presentation" onClick={exitPresentation}>
        <Icon name="close" size={13} /><span className="pres-tx"> Exit</span>
      </button>
    </div>
    </>
  );
}

/** Each rehearsed slide's seconds into its `present.advance`. */
function saveTimings(times: Map<string, number>): void {
  const s = useEditor.getState();
  const secs = new Map([...times].filter(([, t]) => t >= 1).map(([id, t]) => [id, Math.round(t)]));
  if (!secs.size) { useUI.getState().notify('Nothing rehearsed long enough to record'); return; }
  const apply = (d: Doc, t: number): Doc => ({ ...d, present: { ...(d.present ?? {}), advance: t } });
  useEditor.setState({ pages: s.pages.map((p) => (secs.has(p.id) && p.id !== s.activePageId ? { ...p, doc: apply(p.doc, secs.get(p.id)!) } : p)), dirty: true });
  const own = secs.get(s.activePageId);
  if (own) s.mutate('Rehearsed timings', (d) => { d.present = { ...(d.present ?? {}), advance: own }; });
  const total = [...secs.values()].reduce((a, b) => a + b, 0);
  useUI.getState().notify(`Saved timings for ${secs.size} slide${secs.size === 1 ? '' : 's'} (${fmt(total)} in all); K plays them`);
}

/** Start or stop the comet flow on the current slide. */
function toggleFlow(): void {
  const ed = useEditor.getState();
  if (ed.doc.flow) ed.setDocFlow(undefined);
  else { useUI.getState().setFlowPaused(false); ed.setDocFlow('comet', ed.doc.flowMode ?? 'sequential'); }
}

function NotesField({ value }: { value: string }): JSX.Element {
  return (
    <textarea
      className="pres-notes-text"
      value={value}
      placeholder="What to say on this slide. Only you see this, in presentation mode."
      onChange={(e) => {
        const v = e.target.value;
        useEditor.getState().mutateQuiet((d) => { if (v.trim()) d.speakerNotes = v; else delete d.speakerNotes; });
      }}
      onBlur={() => useEditor.getState().commit('Speaker notes')}
    />
  );
}

function RehearseChip({ since, total, onStop }: { since: number; total: number; onStop(): void }): JSX.Element {
  const s = useClock(since);
  const t = useClock(total);
  return (
    <button type="button" className="pres-rehearse" onClick={onStop} title="Stop rehearsing and save the timings (R)">
      <span className="dot" /> Rehearsing · this slide {fmt(s)} · total {fmt(t)}
    </button>
  );
}

/** The presenter's own screen: this slide, the next, the notes, the clocks and the step. */
function PresenterConsole({ index, startedAt, slideAt, step, last, kiosk, rehearse, popped, onPop, onClose, onPrev, onNext }: {
  index: number; startedAt: number; slideAt: number; step: number | null; last: number; kiosk: boolean; rehearse: boolean; popped: boolean;
  onPop(): void; onClose(): void; onPrev(): void; onNext(): void;
}): JSX.Element {
  const pages = useEditor((s) => s.pages);
  const activePageId = useEditor((s) => s.activePageId);
  const notes = useEditor((s) => s.doc.speakerNotes ?? '');
  const planned = useEditor((s) => s.doc.present?.advance);
  const total = useClock(startedAt);
  const here = useClock(slideAt);
  const next = pages[index + 1];
  return (
    <aside className={'pres-console' + (popped ? ' popped' : '')} aria-label="Presenter view">
      <div className="pc-head">
        <b>Presenter</b>
        <span className="pc-clock" title="Time since the show started">{fmt(total)}</span>
        <span className={'pc-clock slide' + (planned && here > planned ? ' over' : '')} title="Time on this slide (planned, when rehearsed)">
          {fmt(here)}{planned ? ` / ${fmt(planned)}` : ''}
        </span>
        {kiosk ? <span className="pc-tag">auto</span> : null}
        {rehearse ? <span className="pc-tag rec">rec</span> : null}
        <span className="sp" />
        <button type="button" className="pres-btn" onClick={onPop} title={popped ? 'Dock the presenter view' : 'Open in its own window (second screen)'}>{popped ? 'Dock' : 'Pop out'}</button>
        <button type="button" className="pres-btn" onClick={onClose} title="Close (P)"><Icon name="close" size={12} /></button>
      </div>
      <div className="pc-now">
        <SlideThumb pageId={activePageId} />
        <div className="pc-meta">
          <span>{index + 1} / {pages.length} · {pages[index]?.name}</span>
          {step !== null && last >= 0 ? <span className="pc-step">Flow step {Math.max(0, step + 1)} of {last + 1}</span> : null}
        </div>
      </div>
      <div className="pc-next">
        <span className="pc-label">Next</span>
        {next ? <><SlideThumb pageId={next.id} /><span className="pc-next-name">{next.name}</span></> : <span className="pc-end">End of the show</span>}
      </div>
      <div className="pc-notes">
        <span className="pc-label">Notes</span>
        <NotesField value={notes} />
      </div>
      <div className="pc-nav">
        <button type="button" className="pres-btn" onClick={onPrev}>‹ Back</button>
        <button type="button" className="pres-btn" onClick={onNext}>Next ›</button>
      </div>
    </aside>
  );
}

function KeyHelp({ onClose }: { onClose(): void }): JSX.Element {
  const rows: [string, string][] = [
    ['→ Space PgDn', 'Forward: the next build, chart or flow step, then the next slide'],
    ['← PgUp', 'Back'],
    ['Home / End', 'First / last slide'],
    ['G', 'All slides'],
    ['S', 'Flow on click: each step of a slide\'s flow on →'],
    ['F', 'Flow animation on or off'],
    ['T', 'Guided tour of this slide'],
    ['I', 'Interactive walkthrough'],
    ['P', 'Presenter view (pop out for a second screen)'],
    ['N', 'Speaker notes'],
    ['K', 'Auto-play, looping (each slide its rehearsed time)'],
    ['R', 'Rehearse: record each slide\'s time'],
    ['L / H / E', 'Laser pointer / highlighter / erase'],
    ['B', 'Blank screen'],
    ['W', 'Open as a web deck (its rehearsed timings save back here)'],
    ['Swipe / tap', 'On a touch screen: swipe left or tap the right two thirds for forward; swipe right or tap the left third for back'],
    ['Esc', 'Leave'],
  ];
  return (
    <div className="pres-help" role="dialog" aria-label="Presentation keys" onClick={onClose}>
      <div className="pres-help-card" onClick={(e) => e.stopPropagation()}>
        <div className="pres-help-head"><b>Keys</b><button type="button" className="pres-btn" onClick={onClose}><Icon name="close" size={12} /></button></div>
        <dl>{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      </div>
    </div>
  );
}

/** Every slide as a thumbnail; click one to go there. */
function SlideOverview({ onClose }: { onClose(): void }): JSX.Element {
  const pages = useEditor((s) => s.pages);
  const activePageId = useEditor((s) => s.activePageId);
  return (
    <div className="pres-overview" role="dialog" aria-label="All slides" onClick={onClose}>
      <div className="pres-overview-grid" onClick={(e) => e.stopPropagation()}>
        {pages.map((p, i) => (
          <button key={p.id} type="button" className={'pres-thumb' + (p.id === activePageId ? ' on' : '')}
                  onClick={() => { useEditor.getState().switchPage(p.id); onClose(); }}
                  title={`${i + 1}. ${p.name}`}>
            <SlideThumb pageId={p.id} lazy />
            <span className="pres-thumb-label"><b>{i + 1}</b> {p.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** A page as a picture, drawn when it scrolls into view (`lazy`) or at once. */
function SlideThumb({ pageId, lazy = false }: { pageId: string; lazy?: boolean }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(!lazy);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    const io = new IntersectionObserver((es) => { if (es.some((x) => x.isIntersecting)) { setSeen(true); io.disconnect(); } }, { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  const doc = useEditor((s) => (seen ? (s.activePageId === pageId ? s.doc : s.pages.find((p) => p.id === pageId)?.doc ?? null) : null));
  const charts = useChartsReady(doc);
  const src = useMemo(() => {
    if (!doc) return '';
    try {
      const svg = docToSvg(doc, { embedFonts: false, watermark: false, animateFlow: false })
        .replace(/<svg\b[^>]*>/, (open) => `${open}<style>text,tspan{font-family:'Inter Display',Inter,system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif !important}</style>`);
      return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    } catch {
      return '';
    }
  }, [doc, charts]);
  return <div ref={ref} className="pres-thumb-img">{src ? <img src={src} alt="" loading="lazy" draggable={false} /> : null}</div>;
}

/** A touch screen (phone, tablet): taps and swipes move the show. */
function touchScreen(): boolean {
  try { return matchMedia('(pointer: coarse)').matches || formFactor() !== 'desktop'; } catch { return false; }
}

function fullscreenAvailable(): boolean {
  return !!(document.fullscreenEnabled && document.documentElement.requestFullscreen);
}

function toggleFullscreen(): void {
  if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => {});
  else void document.documentElement.requestFullscreen?.().catch(() => {});
}

/**
 * The slide under a finger: tap the left third for back, the rest for forward;
 * swipe left for forward, right for back. Pinch and pan do nothing (the slide
 * stays fitted), so a stray two-finger touch never zooms the show.
 */
function TouchNav({ onNext, onPrev }: { onNext(): void; onPrev(): void }): JSX.Element {
  const start = useRef<{ x: number; y: number; t: number; id: number } | null>(null);
  const multi = useRef(false);
  return (
    <div
      className="pres-touch"
      aria-hidden="true"
      onPointerDown={(e) => {
        if (start.current) { multi.current = true; return; }
        multi.current = false;
        start.current = { x: e.clientX, y: e.clientY, t: Date.now(), id: e.pointerId };
      }}
      onPointerCancel={() => { start.current = null; }}
      onPointerUp={(e) => {
        const s0 = start.current;
        if (!s0 || s0.id !== e.pointerId) return;
        start.current = null;
        if (multi.current) return;
        const dx = e.clientX - s0.x, dy = e.clientY - s0.y;
        if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4 && Date.now() - s0.t < 800) { if (dx < 0) onNext(); else onPrev(); return; }
        if (Math.hypot(dx, dy) < 12) { if (e.clientX < window.innerWidth / 3) onPrev(); else onNext(); }
      }}
    />
  );
}

/** Deck windows opened from here, by link: their rehearsed timings come back as messages. */
const deckLinks = new Set<string>();
let deckListening = false;

/**
 * The deck as the HTML presentation, in a new window, linked to this
 * document: rehearsing there (R) offers "Save timings to the editor", which
 * writes each slide's time into this deck as `present.advance`.
 */
async function openWebDeck(): Promise<void> {
  const { deckToHtml } = await import('../../present/deckHtml');
  const ed = useEditor.getState();
  const file = ed.diagramFile();
  const live = ed.doc;
  const pages = file.pages.map((p) => (p.doc.id === live.id ? { ...p, doc: live } : p));
  const link = Math.random().toString(36).slice(2) + Date.now().toString(36);
  const html = deckToHtml({ ...file, pages }, { link });
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  const at = Math.max(0, file.pages.findIndex((p) => p.id === ed.activePageId)) + 1;
  const w = window.open(`${url}#${at}`, '_blank');
  if (!w) { URL.revokeObjectURL(url); useUI.getState().notify('The browser blocked the deck window: allow pop-ups for this site'); return; }
  deckLinks.add(link);
  if (!deckListening) {
    deckListening = true;
    window.addEventListener('message', (e: MessageEvent) => {
      const d = e.data as { type?: unknown; link?: unknown; times?: unknown } | null;
      if (!d || d.type !== 'plota-deck-timings' || typeof d.link !== 'string' || !deckLinks.has(d.link)) return;
      if (e.origin !== window.location.origin && e.origin !== 'null') return;
      const times = new Map<string, number>();
      for (const [id, v] of Object.entries((d.times ?? {}) as Record<string, unknown>)) if (typeof v === 'number' && v > 0) times.set(id, v);
      // pages by id: only this document's
      const ids = new Set(useEditor.getState().pages.map((p) => p.id));
      for (const id of [...times.keys()]) if (!ids.has(id)) times.delete(id);
      saveTimings(times);
    });
  }
}

export { transitionRunning, openWebDeck };
