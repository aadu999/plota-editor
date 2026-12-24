/**
 * The colour feature in the editor.
 *
 * Everything is registered through `ui/commandRegistry`, so no shared chrome
 * file has to know this exists:
 *
 *   panel    Colour              the whole surface below
 *   commands colour.colourful    "Make it colourful"
 *            colour.by.*         one per available "Colour by …" strategy
 *            colour.gradient.*   gradient presets on the selection
 *            colour.cvd.*        colour-vision simulation
 *            colour.lint         run the colour check
 *   overlay  colour.gradientDefs the canvas <defs> (see `runtime.tsx`)
 *
 * The panel is deliberately ordered by how often it is used rather than by how
 * clever it is: the two one-click actions first, the picker second, and the
 * checking tools last.
 */
import { createElement, useEffect, useMemo, useReducer, useState } from 'react';
import type { JSX } from 'react';
import { useEditor } from '../engine/store.ts';
import { useUI } from '../ui/uiState.ts';
import { registerCommands, registerPanel } from '../ui/commandRegistry.ts';
import { Button, Field, Row, Section, Toggle } from '../ui/bits';
import { availableStrategies, buildPlan, type ColourPlan, type Strategy } from './assign.ts';
import { planColourful, hueCount, type ColourfulOptions } from './colourful.ts';
import {
  applyColourful, applyStrategy, applyFillToSelection, applyFillOpacityToSelection,
  applyGradientToSelection,
  cancelPreview, commitPreview, previewColourful, previewStrategy, previewActive,
  recentColours, rememberColour, removeGradientFromSelection, runLint, applyFixes,
  applyThemeObject,
} from './actions.ts';
import { extractPalette } from './extract.ts';
import { importBrandPalette, cleanHex } from './brand.ts';
import { presetOf, technicalise } from '../engine/themeTechnical.ts';
import { buildGradient, GRADIENT_PRESETS } from './gradientPresets.ts';
import { themeColours } from './ramps.ts';
import { lintSummary, type Finding } from './lint.ts';
import { setCvdMode, getCvdMode, initColourRuntime, subscribeCvd } from './runtime.tsx';
import { CVD_KINDS, CVD_LABEL } from './space.ts';
import { effectiveFill } from './gradient.ts';
import { fillAlpha, NO_FILL } from './transparency.ts';
import './transparency.css';

const ed = (): ReturnType<typeof useEditor.getState> => useEditor.getState();
const notify = (m: string): void => useUI.getState().notify(m);

// ───────────────────────────────────────────── css
const CSS_ID = 'dg-colour-css';
const CSS = `
/* These rules are injected, so they cannot rely on being loaded after the
   app's stylesheet — but they MUST use the app's own tokens. They used to
   invent \`--surface\`, \`--line\` and \`--muted\`, none of which exist here, so
   every fallback fired: white buttons, white inputs and white-on-white text
   on a dark panel. The whole panel was unreadable. */
.dg-col-panel { color:var(--c-text); }
.dg-col-sec { display:flex; flex-direction:column; gap:7px; }
.dg-col-note { font-size:11.5px; color:var(--c-text-dim); line-height:1.45; margin:0; }
.dg-col-row { display:flex; gap:6px; align-items:center; flex-wrap:wrap; }
.dg-col-strat { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:6px; }
.dg-col-strat .btn { justify-content:flex-start; }
.dg-col-legend { display:flex; flex-direction:column; gap:4px; margin-top:4px; padding:6px 8px; border-radius:8px; background:var(--c-sunken); border:1px solid var(--c-line-soft); }
.dg-col-key { display:flex; align-items:center; gap:7px; font-size:11.5px; color:var(--c-text); }
.dg-col-chip { width:18px; height:14px; border-radius:4px; border:1px solid rgba(var(--c-veil-rgb), .22); flex:none; }
.dg-col-sw { display:grid; grid-template-columns:repeat(9,minmax(0,1fr)); gap:4px; }
.dg-col-sw button { aspect-ratio:1; border-radius:5px; border:1px solid rgba(var(--c-veil-rgb), .22); cursor:pointer; padding:0; transition:transform .08s, border-color .1s; }
.dg-col-sw button:hover { transform:scale(1.1); border-color:var(--c-accent); }
.dg-col-find { border:1px solid var(--c-line-soft); border-radius:8px; padding:7px 9px; font-size:11.5px;
  line-height:1.4; display:flex; flex-direction:column; gap:5px; background:var(--c-sunken); color:var(--c-text); }
.dg-col-find .sw { display:flex; gap:3px; }
.dg-col-find .sw i { width:14px; height:14px; border-radius:3px; border:1px solid rgba(var(--c-veil-rgb), .22); }
.dg-col-meta { font-size:10.5px; color:var(--c-text-mute); }
.dg-col-bad { color:var(--c-red); font-weight:650; }
.dg-col-pick { width:30px; height:28px; padding:2px; border:1px solid var(--c-line); border-radius:7px; background:var(--c-sunken); cursor:pointer; }
`;

function injectCss(): void {
  if (typeof document === 'undefined' || document.getElementById(CSS_ID)) return;
  const tag = document.createElement('style');
  tag.id = CSS_ID;
  tag.textContent = CSS;
  document.head.appendChild(tag);
}

// ───────────────────────────────────────────── shared hooks
function useDoc(): ReturnType<typeof useEditor.getState>['doc'] {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => useEditor.subscribe((s, p) => { if (s.doc !== p.doc || s.sel !== p.sel) bump(); }), []);
  return ed().doc;
}

const Chip = ({ c }: { c: string }): JSX.Element =>
  <i className="dg-col-chip" style={{ background: c }} aria-hidden="true" />;

// ───────────────────────────────────────────── "make it colourful"
function ColourfulSection(): JSX.Element {
  const doc = useDoc();
  const [intensity, setIntensity] = useState<NonNullable<ColourfulOptions['intensity']>>('balanced');
  const [gradients, setGradients] = useState(true);
  const [live, setLive] = useState(false);

  const plan = useMemo(() => planColourful(doc, { intensity, gradients }), [doc, intensity, gradients]);

  const start = (): void => { previewColourful({ intensity, gradients }); setLive(true); };
  const keep = (): void => { commitPreview(); setLive(false); notify('Colour applied'); };
  const drop = (): void => { cancelPreview(); setLive(false); };

  return (
    <Section title="Make it colourful">
      <div className="dg-col-sec">
        <div className="seg" role="group" aria-label="Colour intensity">
          {(['calm', 'balanced', 'bold'] as const).map((k) => (
            <button
              key={k}
              type="button"
              className={'seg-b' + (intensity === k ? ' on' : '')}
              aria-pressed={intensity === k}
              onClick={() => { setIntensity(k); if (live) previewColourful({ intensity: k, gradients }); }}
            >
              {k[0].toUpperCase() + k.slice(1)}
            </button>
          ))}
        </div>
        <Toggle
          checked={gradients}
          label="Gradients on entry / exit shapes"
          onChange={(v) => { setGradients(v); if (live) previewColourful({ intensity, gradients: v }); }}
        />
        <div className="dg-col-row">
          {plan.palette.slice(0, 9).map((p) => <Chip key={p.label + p.fill} c={p.fill} />)}
          <span className="dg-col-meta">{hueCount(plan)} hues · {plan.patches.length} shapes</span>
        </div>
        {plan.notes.map((n) => <p className="dg-col-note" key={n}>{n}</p>)}
        <Row>
          {live ? (
            <>
              <Button small kind="primary" onClick={keep}>Keep</Button>
              <Button small onClick={drop}>Cancel</Button>
            </>
          ) : (
            <>
              <Button small kind="primary" onClick={() => applyColourful({ intensity, gradients })}>Apply</Button>
              <Button small onClick={start}>Preview</Button>
            </>
          )}
        </Row>
      </div>
    </Section>
  );
}

// ───────────────────────────────────────────── "colour by …"
function ColourBySection(): JSX.Element {
  const doc = useDoc();
  const strategies = useMemo(() => availableStrategies(doc), [doc]);
  const [chosen, setChosen] = useState<Strategy | null>(null);
  const [live, setLive] = useState(false);
  const plan: ColourPlan | null = useMemo(
    () => (chosen ? buildPlan(doc, chosen) : null), [doc, chosen]);

  const start = (s: Strategy): void => { setChosen(s); previewStrategy(s); setLive(true); };
  const keep = (): void => { commitPreview(); setLive(false); notify(`${chosen?.label ?? 'Colour'} applied`); };
  const drop = (): void => { cancelPreview(); setLive(false); };

  if (!strategies.length) {
    return (
      <Section title="Colour by">
        <p className="dg-col-note">Nothing to colour by yet — add shapes, containers or shape data.</p>
      </Section>
    );
  }

  return (
    <Section title="Colour by">
      <div className="dg-col-sec">
        <div className="dg-col-strat">
          {strategies.map((s) => (
            <Button key={s.id} small kind={chosen?.id === s.id ? 'primary' : undefined}
              onClick={() => (live && chosen?.id === s.id ? keep() : start(s))}>
              {s.label}
            </Button>
          ))}
        </div>
        {plan && (
          <>
            <p className="dg-col-note">{plan.reason}</p>
            <div className="dg-col-legend">
              {plan.groups.slice(0, 14).map((g) => (
                <span className="dg-col-key" key={g.key}>
                  <Chip c={g.swatch.fill} />
                  <span>{g.label}</span>
                  <span className="dg-col-meta">{g.nodeIds.length}</span>
                </span>
              ))}
            </div>
            <p className="dg-col-meta">
              {plan.scale} · separation ΔE {plan.floor === Infinity ? '—' : plan.floor.toFixed(1)}
              {plan.required ? ` (floor ${plan.required})` : ''}
            </p>
            {plan.warnings.map((w) => <p className="dg-col-note dg-col-bad" key={w}>{w}</p>)}
            {live && (
              <Row>
                <Button small kind="primary" onClick={keep}>Keep</Button>
                <Button small onClick={drop}>Cancel</Button>
              </Row>
            )}
          </>
        )}
      </div>
    </Section>
  );
}

// ───────────────────────────────────────────── gradients
/**
 * There is no gradient editor here any more, and that is the fix, not an
 * omission.
 *
 * Two of them shipped. This tab had `GradientSection`: four presets, ONE
 * colour input and an angle slider, so the only gradients it could author were
 * two-stop ramps of a single base colour — `buildGradient()` returns exactly
 * two stops for every preset — and its state was local `useState` seeded from
 * the theme, so opening it on an already-gradient-filled shape showed `sheen`
 * and the theme primary rather than what that shape actually carries. The
 * Inspector's Fill control (`ui/FillControl.tsx`) has the other one: it reads
 * the selection back through `readFill()`, expresses linear *and* radial, and
 * edits stops individually — add, remove, recolour, reposition — through
 * `addStop`/`removeStop`/`setStop`.
 *
 * Only one can own `NodeStyle.fillGradient`: `tests/inspectorModel.test.mjs`
 * asserts every style property has exactly one control, and `node.fill` is
 * that control. So the editor that can round-trip the selection and author
 * more than two stops is the one that stayed, the four presets moved there as
 * quick starts, and this tab keeps the colour-system work — palette, contrast,
 * CVD — plus the `colour.gradient.*` commands, which are one-click
 * applications of those same presets and not a second editor.
 */
function GradientPointer(): JSX.Element {
  return (
    <Section title="Gradient fill" defaultOpen={false}>
      <p className="dg-col-note">
        Select a shape and open <strong>Inspect › Style › Fill</strong>, then pick
        <strong> Gradient</strong>. The four presets are there as quick starts, and
        every stop can be recoloured, moved or removed from the same place.
      </p>
    </Section>
  );
}

// ───────────────────────────────────────────── picker + swatches
function PickerSection(): JSX.Element {
  const doc = useDoc();
  const [value, setValue] = useState('#0F4C81');
  const docSwatches = useMemo(() => extractPalette(doc, 9).map((e) => e.colour), [doc]);
  const recent = recentColours();
  const themePalette = doc.theme?.palette ?? [];
  const hasEyeDropper = typeof window !== 'undefined' && 'EyeDropper' in window;

  const pick = (c: string): void => {
    setValue(c);
    rememberColour(c);
    const n = applyFillToSelection(c);
    notify(n ? `Filled ${n} shape${n === 1 ? '' : 's'}` : 'Select a shape to fill');
  };

  // the alpha the first selected shape is painting at, so the slider opens
  // where the shape actually is rather than at 100%
  const first = ed().sel.nodes.map((i) => doc.nodes[i]).find(Boolean);
  const alpha = first
    ? fillAlpha({ ...(doc.theme.node[first.styleKey ?? first.kind] ?? {}), ...(first.style ?? {}) })
    : 1;

  const eyedrop = async (): Promise<void> => {
    try {
      const Ctor = (window as unknown as { EyeDropper: new () => { open(): Promise<{ sRGBHex: string }> } }).EyeDropper;
      const res = await new Ctor().open();
      const c = cleanHex(res.sRGBHex);
      if (c) pick(c);
    } catch { /* the user pressed Escape — not an error */ }
  };

  const row = (label: string, colours: string[]): JSX.Element | null => (colours.length ? (
    <div className="dg-col-sec" style={{ gap: 4 }}>
      <span className="dg-col-meta">{label}</span>
      <div className="dg-col-sw">
        {colours.slice(0, 18).map((c, i) => (
          <button key={c + i} type="button" title={c} aria-label={`${label} ${c}`}
            style={{ background: c }} onClick={() => pick(c)} />
        ))}
      </div>
    </div>
  ) : null);

  return (
    <Section title="Colour">
      <div className="dg-col-sec">
        <div className="dg-col-row">
          <input type="color" className="dg-col-pick" value={value} aria-label="Fill colour"
            onChange={(e) => setValue(e.target.value.toUpperCase())} />
          <input className="inp mono" style={{ flex: 1, minWidth: 68 }} value={value} aria-label="Fill hex"
            onChange={(e) => setValue(e.target.value.toUpperCase())}
            onBlur={(e) => { const c = cleanHex(e.target.value); if (c) setValue(c); }} />
          <Button small kind="primary" onClick={() => pick(value)}>Fill</Button>
          {/* "no fill" is a fill, and it has to look like one: the chequer chip,
              not an empty square that reads as white paint */}
          <button type="button" className="btn btn-s tf-none-chip" aria-label="No fill — transparent"
            title="No fill — transparent" style={{ width: 28, padding: 0 }}
            onClick={() => {
              const n = applyFillToSelection(NO_FILL, 'No fill');
              notify(n ? `${n} shape${n === 1 ? '' : 's'} made transparent` : 'Select a shape');
            }}><span style={{ opacity: 0 }}>·</span></button>
          {hasEyeDropper && (
            <Button small onClick={() => void eyedrop()}
              title="Pick a colour from anywhere on screen">Eyedrop</Button>
          )}
        </div>
        <Field label="Fill opacity" wide>
          <div className="tf-row" style={{ padding: 0 }}>
            <input type="range" className="tf-range" min={0} max={100} step={5}
              value={Math.round(alpha * 100)} aria-label="Fill opacity"
              onChange={(e) => applyFillOpacityToSelection(Number(e.target.value) / 100)} />
            <span className="tf-val">{Math.round(alpha * 100)}%</span>
          </div>
        </Field>
        {row('Theme', themePalette)}
        {row('In this document', docSwatches)}
        {row('Recent', recent)}
      </div>
    </Section>
  );
}

// ───────────────────────────────────────────── vision + check
function CheckSection(): JSX.Element {
  const doc = useDoc();
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => subscribeCvd(bump), []);
  const mode = getCvdMode();
  const [findings, setFindings] = useState<Finding[] | null>(null);

  return (
    <Section title="Accessibility & check" defaultOpen={false}>
      <div className="dg-col-sec">
        <div className="seg" role="group" aria-label="Colour-vision simulation">
          <button
            type="button"
            className={'seg-b' + (mode === null ? ' on' : '')}
            aria-pressed={mode === null}
            onClick={() => setCvdMode(null)}
          >
            Normal
          </button>
          {CVD_KINDS.map((k) => (
            <button
              key={k}
              type="button"
              className={'seg-b' + (mode === k ? ' on' : '')}
              aria-pressed={mode === k}
              title={CVD_LABEL[k]}
              onClick={() => setCvdMode(k)}
            >
              {k.slice(0, 4)}.
            </button>
          ))}
        </div>
        {mode && <p className="dg-col-note">Simulating {CVD_LABEL[mode]}. View only — exports are unaffected.</p>}
        <Button small onClick={() => setFindings(runLint(doc))}>
          Run colour check
        </Button>
        {findings && <p className="dg-col-note">{lintSummary(findings)}</p>}
        {findings?.slice(0, 8).map((f, i) => (
          <div className="dg-col-find" key={i}>
            <span className="sw">{f.colours.map((c, j) => <i key={j} style={{ background: c }} />)}</span>
            <span>{f.message}</span>
          </div>
        ))}
        {!!findings?.some((f) => f.fix?.length) && (
          <Button small kind="primary" onClick={() => {
            const n = applyFixes(findings);
            notify(`${n} shape${n === 1 ? '' : 's'} fixed`);
            setFindings(runLint());
          }}>Fix what can be fixed</Button>
        )}
      </div>
    </Section>
  );
}

// ───────────────────────────────────────────── brand import
function BrandSection(): JSX.Element {
  const doc = useDoc();
  const [text, setText] = useState('');
  const preview = useMemo(() => (text.trim() ? importBrandPalette(text, doc.theme, 'Brand') : null), [text, doc.theme]);

  return (
    <Section title="Brand palette" defaultOpen={false}>
      <div className="dg-col-sec">
        <p className="dg-col-note">
          Paste hexes, a CSS variable block or a token dump. Whatever is understood becomes a complete,
          contrast-checked theme; families nothing matches keep the current theme’s colour.
        </p>
        <textarea className="area mono" rows={3} value={text} spellCheck={false}
          aria-label="Brand colours" placeholder="#0F4C81  #5EDCF5  #B91C1C …"
          onChange={(e) => setText(e.target.value)} />
        {preview && (
          <>
            <div className="dg-col-row">{preview.colours.slice(0, 12).map((c) => <Chip key={c} c={c} />)}</div>
            {preview.notes.map((n) => <p className="dg-col-note" key={n}>{n}</p>)}
            <Button small kind="primary" onClick={() => {
              // a brand palette changes the colours, not how heavily they are
              // drawn: a Technical document stays Technical
              applyThemeObject(presetOf(doc.theme) === 'technical' ? technicalise(preview.theme) : preview.theme,
                'Theme · brand palette');
              notify(`Theme built from ${preview.colours.length} brand colours`);
            }}>Use these colours</Button>
          </>
        )}
      </div>
    </Section>
  );
}

function ColourPanel(): JSX.Element {
  return (
    <div className="panel-scroll dg-col-panel" data-panel="colour">
      <ColourfulSection />
      <ColourBySection />
      <PickerSection />
      <GradientPointer />
      <CheckSection />
      <BrandSection />
    </div>
  );
}

// ───────────────────────────────────────────── registration
let ready = false;

/**
 * `registerPanel` is called twice, once now and once on the next tick — the
 * same trick `layout/feature.tsx` uses. The right rail may not have subscribed
 * to the registry at the moment a lazily-imported feature registers, and a
 * panel that registers into nothing is a panel that never appears.
 */
function addPanel(p: Parameters<typeof registerPanel>[0]): void {
  registerPanel(p);
  if (typeof setTimeout === 'function') setTimeout(() => registerPanel(p), 0);
}

export function initColourFeatures(): void {
  if (ready) return;
  ready = true;
  injectCss();
  initColourRuntime();

  addPanel({
    id: 'colour',
    title: 'Colour',
    side: 'right',
    order: 25,
    icon: 'shape',
    render: () => createElement(ColourPanel),
  });

  registerCommands([
    {
      id: 'colour.colourful',
      title: 'Make it colourful',
      group: 'Colour',
      icon: 'shape',
      keywords: 'colour color palette recolour brighten gradient theme',
      run: () => applyColourful(),
    },
    {
      id: 'colour.colourful.calm',
      title: 'Make it colourful (calm)',
      group: 'Colour',
      keywords: 'colour subtle quiet tint',
      run: () => applyColourful({ intensity: 'calm' }),
    },
    {
      id: 'colour.by.role',
      title: 'Colour by role',
      group: 'Colour',
      keywords: 'colour semantic start decision error assign',
      enabled: () => availableStrategies(ed().doc).some((s) => s.kind === 'role'),
      run: () => {
        const s = availableStrategies(ed().doc).find((x) => x.kind === 'role');
        if (!s) return;
        const p = applyStrategy(s);
        if (p) notify(`${p.groups.length} roles coloured · ΔE floor ${p.floor.toFixed(1)}`);
      },
    },
    {
      id: 'colour.by.container',
      title: 'Colour by container',
      group: 'Colour',
      keywords: 'colour lane pool group swimlane',
      enabled: () => availableStrategies(ed().doc).some((s) => s.kind === 'container'),
      run: () => {
        const s = availableStrategies(ed().doc).find((x) => x.kind === 'container');
        if (s) applyStrategy(s);
      },
    },
    {
      id: 'colour.by.kind',
      title: 'Colour by shape kind',
      group: 'Colour',
      keywords: 'colour shape type categorical',
      enabled: () => availableStrategies(ed().doc).some((s) => s.kind === 'kind'),
      run: () => {
        const s = availableStrategies(ed().doc).find((x) => x.kind === 'kind');
        if (s) applyStrategy(s);
      },
    },
    {
      id: 'colour.by.depth',
      title: 'Colour by flow depth',
      group: 'Colour',
      keywords: 'colour rank sequential distance flow',
      enabled: () => availableStrategies(ed().doc).some((s) => s.kind === 'depth'),
      run: () => {
        const s = availableStrategies(ed().doc).find((x) => x.kind === 'depth');
        if (s) applyStrategy(s);
      },
    },
    ...GRADIENT_PRESETS.map((p) => ({
      id: `colour.gradient.${p.id}`,
      title: `Gradient: ${p.label}`,
      group: 'Colour',
      keywords: 'gradient fill linear radial sheen',
      enabled: () => ed().sel.nodes.length > 0,
      run: () => {
        const doc = ed().doc;
        const tc = themeColours(doc.theme);
        const first = ed().sel.nodes[0];
        const node = doc.nodes?.[first];
        const base = (node && effectiveFill({ ...(doc.theme.node[node.styleKey ?? node.kind] ?? {}), ...(node.style ?? {}) }, tc.paper)) ?? tc.primary;
        const n = applyGradientToSelection(buildGradient(base, p.id), `Gradient · ${p.label}`);
        if (n) notify(`${p.label} gradient on ${n} shape${n === 1 ? '' : 's'}`);
      },
    })),
    {
      id: 'colour.gradient.remove',
      title: 'Remove gradient',
      group: 'Colour',
      keywords: 'gradient flat fill remove',
      enabled: () => ed().sel.nodes.length > 0,
      run: () => notify(`${removeGradientFromSelection()} gradient(s) removed`),
    },
    ...CVD_KINDS.map((k) => ({
      id: `colour.cvd.${k}`,
      title: `Simulate ${CVD_LABEL[k].split(' (')[0]}`,
      group: 'Colour',
      keywords: 'colour blind vision deficiency simulate accessibility',
      run: () => { setCvdMode(getCvdMode() === k ? null : k); notify(getCvdMode() ? `Simulating ${k}` : 'Simulation off'); },
    })),
    {
      id: 'colour.cvd.off',
      title: 'Colour-vision simulation off',
      group: 'Colour',
      keywords: 'colour blind normal vision off',
      enabled: () => getCvdMode() !== null,
      run: () => { setCvdMode(null); notify('Simulation off'); },
    },
    {
      id: 'colour.lint',
      title: 'Check colours',
      group: 'Colour',
      icon: 'search',
      keywords: 'colour contrast lint accessibility duplicate check',
      run: () => notify(lintSummary(runLint())),
    },
    {
      id: 'colour.lint.fix',
      title: 'Fix colour issues',
      group: 'Colour',
      keywords: 'colour contrast fix repair accessibility',
      run: () => {
        const n = applyFixes(runLint());
        notify(n ? `${n} shape${n === 1 ? '' : 's'} fixed` : 'Nothing needed fixing');
      },
    },
    {
      id: 'colour.preview.cancel',
      title: 'Cancel colour preview',
      group: 'Colour',
      enabled: previewActive,
      run: () => cancelPreview(),
    },
  ]);
}
