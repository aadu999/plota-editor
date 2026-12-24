/**
 * Right panel — context sensitive properties.
 *
 * ### What changed and why
 *
 * This file used to be 958 lines of hand-written JSX that, together with
 * `style/StyleSections.tsx`, put **29 collapsible headings** in one scroller.
 * Three measured consequences of having no index of what the panel contained:
 *
 *   • `grep -rn fillGradient src/ui src/style` returned **nothing**, while
 *     `colour/gradient.ts` held a complete, canvas/export-parity-tested
 *     gradient implementation. A whole feature was unreachable — which is what
 *     the user reported.
 *   • nine more `NodeStyle` properties (`shadow`, `opacity`, `bodySize`,
 *     `bodyInDecor`, `iconOnly`, `autoFitMin`, `autoFitMax`, plus the two
 *     gradient fields) and one `EdgeStyle` property (`opacity`) had no control.
 *   • `fontSize`, `fontWeight`, `color` and `align` each had *two* controls in
 *     different sections; the edge `bus` field was rendered twice in the same
 *     section from two identical copies of the JSX.
 *
 * So the panel's structure is now a value — `ui/inspectorModel.ts` — and this
 * file is a renderer over it. `groupsForSelection()` decides what is on screen,
 * each group opens with its `common` controls and parks the rest behind one
 * `<Disclosure>`, and `tests/inspectorModel.test.mjs` asserts that every
 * `NodeStyle`/`EdgeStyle` property is owned by exactly one control — the
 * guarantee that stops another feature going missing the way gradient did.
 *
 * Nothing here mutates the document directly: every change goes through a
 * store action (`updateNodes`, `setRouting`, `morphNode`, `mutate`, …) so the
 * whole panel is undoable.
 */
import { clearOfBanner, ensureNoteRoom } from '../io/pageFit';
import { BANNER_H } from '../branding/model';
import { routedExtent } from '../layout/routedMetrics';
import { useEffect, useMemo, useState } from 'react';
import type { JSX, ReactNode } from 'react';
import type {
  ArrowHead, DEdge, DNode, Doc, EdgeFlow, EdgeRouting, EdgeStyle, ID, LineStyle, NodeStyle, ShapeKind,
} from '../engine/types';
import { useEditor } from '../engine/store';
import { panelDoc } from '../canvas/gesture';
import { SHAPES, SHAPE_GROUPS } from '../engine/shapes';
import { EDGE_KEYS, NODE_KEYS } from '../engine/theme';
import {
  Button, Check, ColorInput, Disclosure, Empty, Field, IconButton, NumInput, Row, Section,
  SelectInput, TextArea, TextInput, Toggle,
} from './bits';
import type { Option } from './bits';
import { ShapeThumb } from './ShapePalette';
import { Icon } from './icons';
import { docActions, openExportDialogUI } from './ExportDialog';
import { common } from './util';
import { alignNodes, distributeNodes } from './arrange';
import { BackgroundTools } from './ImageTools';
import { ColourStrip } from './ColourStrip';
import { initStyleFeatures } from '../style';
import {
  FormatPainterRow, NamedStylesSection, ThemeSection,
} from '../style/StyleSections';
import { labelGeometry, DEFAULT_AUTOFIT } from '../style/labelGeometry';
import type { AutoFit } from '../style/labelGeometry';
import { STENCIL_HEADS } from '../stencils/arrowheads';
import { diagnosePage, pageNotice } from '../io/pageFit';
import { TitleBarFields } from '../branding/TitleBarFields';
import { normaliseFill } from '../colour/transparency';
import { edgeChipPaint } from '../style/edgeLabelGeometry';
import '../colour/transparency.css';
import { setConnectorsInFront } from '../view/edgeLayerActions';
import { edgesOnTop } from '../view/edgeLayers';
import { FillControl } from './FillControl';
import { BordersControl } from './BordersControl';
import {
  bordersDisabledReason, bordersPatch, controlsInGroup, fillPatch, groupsForSelection,
  panelTitle, readBorders, readFill, resetNodeStylePatch,
} from './inspectorModel';
import type { InspectorGroup } from './inspectorModel';
import { NotesSection } from '../notes/NotesPanel';
import { ChartSection } from '../chart/ChartSection';
import { isDeck } from '../present/templateKit';
import { slideOfPage, layoutLabel, layoutUse } from '../present/slideLayout';
import { openLayoutPicker } from '../present/slideLayoutActions';
import { onChartEditorFocus } from '../chart/focus';
import { isFrameNode } from '../notes/model';

// The styling feature registers its commands and shortcuts the first time the
// inspector mounts; the call is idempotent.
initStyleFeatures();

// ───────────────────────────────────────────────── mutation helpers
function patchNodeStyle(ids: ID[], patch: Partial<NodeStyle>, label = 'Style'): void {
  if (!ids.length) return;
  useEditor.getState().mutate(label, (d) => {
    for (const id of ids) {
      const n = d.nodes[id];
      if (!n) continue;
      const s: Record<string, unknown> = { ...(n.style ?? {}) };
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) delete s[k];
        else s[k] = v;
      }
      n.style = s as NodeStyle;
    }
  });
}

function patchEdges(ids: ID[], patch: Partial<DEdge>, label = 'Edit edge'): void {
  if (!ids.length) return;
  useEditor.getState().mutate(label, (d) => {
    ids.forEach((id) => { if (d.edges[id]) Object.assign(d.edges[id], patch); });
  });
}

function patchEdgeStyle(ids: ID[], patch: Partial<EdgeStyle>, label = 'Edge style'): void {
  if (!ids.length) return;
  useEditor.getState().mutate(label, (d) => {
    for (const id of ids) {
      const e = d.edges[id];
      if (!e) continue;
      const s: Record<string, unknown> = { ...(e.style ?? {}) };
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) delete s[k];
        else s[k] = v;
      }
      e.style = s as EdgeStyle;
    }
  });
}

// ───────────────────────────────────────────────── shared option lists
const LINE_STYLES: Option[] = [
  { value: 'solid', label: 'Solid' },
  { value: 'dashed', label: 'Dashed' },
  { value: 'dotted', label: 'Dotted' },
];

const ARROWS: Option[] = [
  { value: 'none', label: 'None' },
  { value: 'arrow', label: 'Arrow' },
  { value: 'open', label: 'Open' },
  { value: 'triangle', label: 'Triangle' },
  { value: 'diamond', label: 'Diamond' },
  { value: 'circle', label: 'Circle' },
  { value: 'bar', label: 'Bar' },
];

/**
 * Heads the stencil libraries add. `STENCIL_HEADS` is the source of truth for
 * which ones exist (owned by `src/stencils/arrowheads.ts`); this only supplies
 * the human labels, and anything added there without a label still shows up.
 */
const STENCIL_HEAD_LABELS: Record<string, { group: string; label: string }> = {
  generalization: { group: 'UML', label: 'Generalisation (hollow triangle)' },
  aggregation: { group: 'UML', label: 'Aggregation (hollow diamond)' },
  composition: { group: 'UML', label: 'Composition (filled diamond)' },
  crowOne: { group: 'ERD — crow’s foot', label: 'Exactly one' },
  crowMany: { group: 'ERD — crow’s foot', label: 'Many' },
  crowZeroOne: { group: 'ERD — crow’s foot', label: 'Zero or one' },
  crowOneMany: { group: 'ERD — crow’s foot', label: 'One or many' },
  crowZeroMany: { group: 'ERD — crow’s foot', label: 'Zero or many' },
};

interface OptGroup { group: string; options: Option[] }

const ARROW_GROUPS: OptGroup[] = (() => {
  const groups: OptGroup[] = [{ group: 'Basic', options: ARROWS }];
  for (const h of STENCIL_HEADS) {
    const meta = STENCIL_HEAD_LABELS[h] ?? { group: 'Other', label: h };
    let g = groups.find((x) => x.group === meta.group);
    if (!g) { g = { group: meta.group, options: [] }; groups.push(g); }
    g.options.push({ value: h, label: meta.label });
  }
  return groups;
})();

/**
 * Arrow-head picker.
 *
 * Grouped, and — this is the point — it always contains the value it is
 * showing. A UML or crow's-foot head used to fall outside the option list, so
 * the `<select>` rendered blank/“None” and the first interaction silently
 * rewrote a deliberate relationship arrow into a plain one.
 */
function ArrowSelect({ value, mixed, onChange, title }: {
  value: string | undefined; mixed?: boolean; onChange: (v: string) => void; title?: string;
}): JSX.Element {
  const known = ARROW_GROUPS.some((g) => g.options.some((o) => o.value === value));
  return (
    <select
      className="inp sel"
      title={title}
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => e.stopPropagation()}
    >
      {mixed || value === undefined ? <option value="">Mixed</option> : null}
      {value !== undefined && !known
        ? <optgroup label="Current"><option value={value}>{value}</option></optgroup>
        : null}
      {ARROW_GROUPS.map((g) => (
        <optgroup key={g.group} label={g.group}>
          {g.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </optgroup>
      ))}
    </select>
  );
}

const AUTOFIT_OPTIONS: Option[] = [
  { value: 'off', label: 'Off — fixed size' },
  { value: 'shrink', label: 'Shrink to fit' },
  { value: 'fit', label: 'Fill the shape' },
];

const ROUTINGS: Option[] = [
  // `smart` avoids shapes whatever the document's Smart Route toggle says;
  // `orthogonal` keeps following that toggle, so old documents are unchanged
  { value: 'smart', label: 'Smart' },
  { value: 'orthogonal', label: 'Orthogonal' },
  { value: 'elbow', label: 'Elbow' },
  { value: 'straight', label: 'Straight' },
  { value: 'curved', label: 'Curved' },
];

const TEXT_CASES: Option[] = [
  { value: 'none', label: 'As typed' },
  { value: 'upper', label: 'UPPERCASE' },
  { value: 'lower', label: 'lowercase' },
  { value: 'title', label: 'Title Case' },
];

const PLACEMENTS: Option[] = [
  { value: 'inside', label: 'Inside' },
  { value: 'border', label: 'On border' },
  { value: 'outside', label: 'Outside' },
];

/** The five reachable cells of the 3x3 label-position picker. */
const LP_CELLS: { row: number; col: number; side?: 'n' | 's' | 'e' | 'w'; centre?: boolean }[] = [
  { row: 0, col: 1, side: 'n' },
  { row: 1, col: 0, side: 'w' },
  { row: 1, col: 1, centre: true },
  { row: 1, col: 2, side: 'e' },
  { row: 2, col: 1, side: 's' },
];

const FONT_FAMILIES: Option[] = [
  { value: 'Inter, system-ui, sans-serif', label: 'Inter (default)' },
  { value: 'system-ui, sans-serif', label: 'System' },
  { value: 'Georgia, serif', label: 'Georgia' },
  { value: '"IBM Plex Mono", ui-monospace, monospace', label: 'Mono' },
];

const WEIGHT_NAMES: Record<number, string> = {
  400: '400 Regular',
  500: '500 Medium',
  600: '600 Semibold',
  700: '700 Bold',
  800: '800 Extra Bold',
};
const WEIGHTS: Option[] = [400, 500, 600, 700, 800].map((w) => ({ value: String(w), label: WEIGHT_NAMES[w] ?? String(w) }));

const ALL_SHAPES: ShapeKind[] = Object.values(SHAPE_GROUPS).flat();

/** The document-wide default, read off the theme's node styles. */
function docAutoFit(theme: { node: Record<string, NodeStyle> }): AutoFit {
  const seen = new Set<AutoFit>();
  for (const st of Object.values(theme.node)) seen.add(st.autoFit ?? DEFAULT_AUTOFIT);
  return seen.size === 1 ? [...seen][0] : DEFAULT_AUTOFIT;
}

/**
 * The page, measured against what is on it.
 *
 * The declared page size and the shapes drift apart in both directions, and
 * both are invisible until the file is opened: a page bigger than its content
 * exports the empty remainder, and a shape past the page is simply dropped.
 * `diagnosePage` states which is happening; the button ends it in one
 * undoable step. Silent when the page already fits.
 */
function PageFitRow(): JSX.Element | null {
  const doc = useEditor(panelDoc);
  const mutate = useEditor((s) => s.mutate);
  const d = diagnosePage(doc);
  const notice = pageNotice(d);
  if (!notice && !d.fits) return null;
  return (
    <div className="page-fit">
      {notice ? <p className={'hint' + (d.clipped ? ' warn' : '')}>{notice}</p> : null}
      {d.suggestion && d.fits ? (
        <Button
          small
          onClick={() => mutate('Fit page to content', (x) => {
            x.width = d.suggestion!.w;
            x.height = d.suggestion!.h;
          })}
        >
          Fit page to content ({d.suggestion.w}×{d.suggestion.h})
        </Button>
      ) : null}
    </div>
  );
}

// ───────────────────────────────────────────────── group shell
const HALF_IDS = new Set([
  'doc.kicker', 'doc.badge', 'doc.gridSize', 'doc.gridColor',
  'node.styleKey', 'node.radius', 'node.stroke', 'node.strokeWidth',
  'node.fontSize', 'node.fontWeight', 'node.colour', 'node.align',
  'node.valign', 'node.textCase', 'node.lineHeight', 'node.letterSpacing',
  'node.bodyColor', 'node.bodySize', 'node.autoFitMin', 'node.autoFitMax',
  'edge.stroke', 'edge.strokeWidth', 'edge.start', 'edge.end',
  'edge.labelColor', 'edge.labelSize', 'edge.flow', 'edge.flowStage',
  'edge.styleKey', 'edge.bus',
]);

function ShapeMorphPicker({ kind, count, onPick }: { kind?: ShapeKind; count: number; onPick: (k: ShapeKind) => void }): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <div className="morph-picker">
      <button
        type="button"
        className="morph-trigger"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {kind ? <ShapeThumb kind={kind} w={24} h={16} /> : <Icon name="shape" size={14} />}
        <span className="morph-trigger-l">{kind ? SHAPES[kind].label : `Mixed (${count} shapes)`}</span>
        <Icon name="chevronDown" size={12} />
      </button>
      {open ? (
        <div className="morph-grid" role="listbox" aria-label="Change shape">
          {ALL_SHAPES.map((k) => (
            <button
              key={k}
              type="button"
              className={'morph-btn' + (kind === k ? ' active' : '')}
              title={`Morph to ${SHAPES[k].label}`}
              onClick={() => { onPick(k); setOpen(false); }}
            >
              <ShapeThumb kind={k} w={30} h={20} />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function QuickPaintBar({ palette, onPick }: { palette: readonly string[]; onPick: (c: string) => void }): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <div className="qpaint">
      <div className="qpaint-row">
        <span className="qpaint-lbl">Quick palette</span>
        <div className="qpaint-dots">
          {palette.slice(0, 6).map((c) => (
            <button
              key={c}
              type="button"
              className="qpaint-dot"
              style={{ background: c }}
              title={c}
              aria-label={`Apply colour ${c}`}
              onClick={() => onPick(c)}
            />
          ))}
        </div>
        <button
          type="button"
          className="qpaint-more"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? 'Less' : 'More'}
        </button>
      </div>
      {open ? <ColourStrip /> : null}
    </div>
  );
}

/**
 * One group, rendered from the model.
 *
 * `common` controls go straight into the section body; `advanced` ones go
 * behind a single `<Disclosure>`. A group with no advanced controls gets no
 * disclosure at all, so the affordance never appears empty.
 */
function Group({ g, render }: {
  g: InspectorGroup;
  render: (id: string) => ReactNode;
}): JSX.Element | null {
  const commonC = controlsInGroup(g.id, 'common');
  const advanced = controlsInGroup(g.id, 'advanced');
  const body = (
    <>
      <div className="prop-grid">
        {commonC.map((c) => (
          <div key={c.id} className={HALF_IDS.has(c.id) ? 'prop-half' : 'prop-full'}>
            {render(c.id)}
          </div>
        ))}
      </div>
      {advanced.length ? (
        <Disclosure count={advanced.length}>
          <div className="prop-grid">
            {advanced.map((c) => (
              <div key={c.id} className={HALF_IDS.has(c.id) ? 'prop-half' : 'prop-full'}>
                {render(c.id)}
              </div>
            ))}
          </div>
        </Disclosure>
      ) : null}
    </>
  );
  // A `bare` group delegates to a component that draws its own heading
  // (`ThemeSection`, `NamedStylesSection`); wrapping it would double the title.
  if (g.bare) return <>{body}</>;
  return <Section title={g.label} defaultOpen={!g.collapsed}>{body}</Section>;
}

function SubTabs<T extends string>({
  tabs,
  active,
  onChange,
}: {
  tabs: ReadonlyArray<{ id: T; label: string }>;
  active: T;
  onChange: (id: T) => void;
}): JSX.Element {
  return (
    <div
      role="tablist"
      className="subtabs"
      style={{ gridTemplateColumns: `repeat(${tabs.length}, 1fr)` }}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        const idx = tabs.findIndex((t) => t.id === active);
        if (idx < 0) return;
        const next = e.key === 'ArrowRight'
          ? (idx + 1) % tabs.length
          : (idx - 1 + tabs.length) % tabs.length;
        onChange(tabs[next].id);
      }}
    >
      {tabs.map((t) => {
        const sel = t.id === active;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            className="subtab"
            aria-selected={sel}
            tabIndex={sel ? 0 : -1}
            onClick={() => onChange(t.id)}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

// ───────────────────────────────────────────────── document
function DocumentInspector(): JSX.Element {
  const [tab, setTab] = useState<'page' | 'theme' | 'outline'>('page');
  const doc = useEditor(panelDoc);
  const setTitle = useEditor((s) => s.setTitle);
  const mutate = useEditor((s) => s.mutate);
  const gridSize = useEditor((s) => s.gridSize);

  const render = (id: string): ReactNode => {
    switch (id) {
      case 'doc.title':
        return <Field label="Title" wide><TextInput value={doc.title} onCommit={setTitle} /></Field>;
      case 'doc.kicker':
        return (
          <Field label="Kicker" wide>
            <TextInput value={doc.kicker ?? ''} onCommit={(v) => mutate('Kicker', (d) => { d.kicker = v || undefined; })} />
          </Field>
        );
      case 'doc.note':
        return (
          <Field label="Note" wide>
            <TextArea value={doc.note ?? ''} rows={3} onCommit={(v) => mutate('Note', (d) => { d.note = v || undefined; ensureNoteRoom(d, routedExtent); })} />
          </Field>
        );
      case 'doc.badge':
        return (
          <Field label="Badge" wide>
            <TextInput
              value={doc.badge ?? ''}
              placeholder="INTERNAL"
              onCommit={(v) => mutate('Badge', (d) => { d.badge = v || undefined; })}
            />
          </Field>
        );
      case 'doc.banner':
        return (
          <Row>
            <Toggle
              checked={!!doc.banner}
              label="Title banner"
              title="Draw the gradient title bar at the top of the page"
              onChange={(v) => mutate('Banner', (d) => { d.banner = v; clearOfBanner(d, BANNER_H); })}
            />
          </Row>
        );
      case 'doc.titleBar':
        // The bar's colour, for this diagram. It is saved with the document and
        // beats the session profile from the moment it is touched — see
        // `branding/model.ts`. The ink is derived, so the title stays readable.
        return (
          <TitleBarFields
            paint={doc.titleBar ?? null}
            onChange={(p) => mutate('Title bar colour', (d) => { d.titleBar = p ?? undefined; })}
          />
        );
      case 'doc.export':
        return (
          <Row>
            <Button small title="Export options, metadata and preview" onClick={openExportDialogUI}>Export…</Button>
          </Row>
        );
      case 'doc.pageFit':
        return <PageFitRow />;
      case 'doc.size':
        return (
          <Row>
            <Field label="Width">
              <NumInput value={doc.width} min={200} step={10} onCommit={(v) => mutate('Canvas size', (d) => { d.width = v; })} />
            </Field>
            <Field label="Height">
              <NumInput value={doc.height} min={200} step={10} onCommit={(v) => mutate('Canvas size', (d) => { d.height = v; })} />
            </Field>
          </Row>
        );
      case 'doc.canvasBg':
        return (
          <Field label="Background" wide>
            <ColorInput value={doc.theme.canvasBg} onChange={(v) => mutate('Canvas colour', (d) => { d.theme.canvasBg = v; })} />
          </Field>
        );
      case 'doc.autoPage':
        // Off for anything that arrived with a page of its own (the figure
        // library, an imported file) so a hand-tuned layout is never resized
        // under its author; on for new diagrams. Rule lives in `io/pageFit.ts`.
        return (
          <Row>
            <Toggle
              checked={!!doc.autoPage?.on}
              label="Auto-size page"
              title="Grow the page to keep shapes on it, and return it to this size when they move back"
              onChange={(v) => mutate('Auto-size page', (d) => {
                d.autoPage = { on: v, baseW: Math.round(d.width), baseH: Math.round(d.height) };
              })}
            />
          </Row>
        );
      case 'doc.edgesOnTop':
        // "there is no option to bring all connectors to front over the shape":
        // a `group`/`lane`/`plane` fill is opaque and paints over any connector
        // crossing it, and per-edge `z` only rescued one at a time. On unless
        // the document says `false`; `exportSvg.ts` reads the same flag.
        return (
          <Row>
            <Toggle
              checked={edgesOnTop(doc)}
              label="Connectors in front"
              title="Paint every connector above every shape, on screen and in exports"
              onChange={(v) => setConnectorsInFront(v, false)}
            />
          </Row>
        );
      case 'doc.grid':
        return (
          <Field label="Grid" wide>
            <NumInput
              value={gridSize}
              min={1}
              max={200}
              onCommit={(v) => useEditor.setState({ gridSize: v })}
              title="Grid spacing in document units"
            />
          </Field>
        );
      case 'doc.gridColor':
        return (
          <Field label="Grid colour" wide>
            <ColorInput value={doc.theme.gridColor} onChange={(v) => mutate('Grid colour', (d) => { d.theme.gridColor = v; })} />
          </Field>
        );
      case 'doc.autoFit':
        return (
          <>
            <Field label="Auto-fit text" wide>
              <SelectInput
                value={docAutoFit(doc.theme)}
                options={AUTOFIT_OPTIONS}
                title="Default for every shape in this document; a shape can still override it"
                onChange={(v) => mutate('Auto-fit default', (d) => {
                  // written onto the theme's node styles, which every renderer
                  // already merges into a node's effective style — so the
                  // default travels with the document and costs no new plumbing
                  for (const k of Object.keys(d.theme.node)) {
                    d.theme.node[k] = { ...d.theme.node[k], autoFit: v as AutoFit };
                  }
                })}
              />
            </Field>
            <p className="hint">
              <strong>Shrink to fit</strong> keeps the authored size as a ceiling and only scales text
              down when it would spill out of its shape. <strong>Fill the shape</strong> also scales
              text up. Title and body always scale together, between 6 and 48px.
            </p>
          </>
        );
      case 'doc.theme':
        return <ThemeSection />;
      case 'doc.counts':
        return (
          <p className="hint">
            {Object.keys(doc.nodes).length} nodes · {Object.keys(doc.edges).length} edges ·
            {' '}{doc.layers.length} layer{doc.layers.length === 1 ? '' : 's'} · theme “{doc.theme.name}”
          </p>
        );
      default:
        return null;
    }
  };

  const docGroups = groupsForSelection({ nodes: 0, edges: 0 }).filter((g) => {
    if (tab === 'page') return g.id === 'doc.document' || g.id === 'doc.canvas';
    if (tab === 'theme') return g.id === 'doc.theme' || g.id === 'doc.defaults';
    return g.id === 'doc.contents';
  });

  return (
    <>
      <SubTabs
        tabs={[
          { id: 'page', label: 'Page' },
          { id: 'theme', label: 'Theme' },
          { id: 'outline', label: 'Outline' },
        ]}
        active={tab}
        onChange={setTab}
      />
      {docGroups.map((g) => <Group key={g.id} g={tab === 'outline' ? { ...g, collapsed: false } : g} render={render} />)}
    </>
  );
}

// ───────────────────────────────────────────────── nodes
function NodeInspector({ ids }: { ids: ID[] }): JSX.Element {
  const [tab, setTab] = useState<'style' | 'text' | 'arrange'>('style');
  const doc = useEditor(panelDoc) as Doc;
  const updateNodes = useEditor((s) => s.updateNodes);
  const morphNode = useEditor((s) => s.morphNode);
  const mutate = useEditor((s) => s.mutate);
  const bringToFront = useEditor((s) => s.bringToFront);
  const sendToBack = useEditor((s) => s.sendToBack);

  const nodes = useMemo(() => ids.map((i) => doc.nodes[i]).filter(Boolean) as DNode[], [ids, doc.nodes]);
  // a chart's editor is on the Style tab: selecting one, or asking to edit it, lands there
  const chartId = nodes.length === 1 && nodes[0].kind === 'chart' ? nodes[0].id : undefined;
  useEffect(() => { if (chartId) setTab('style'); }, [chartId]);
  useEffect(() => onChartEditorFocus(() => setTab('style')), []);
  if (!nodes.length) return <Empty>The selected nodes no longer exist.</Empty>;

  const one = nodes.length === 1 ? nodes[0] : undefined;
  const kind = common(nodes.map((n) => n.kind));
  const styleKey = common(nodes.map((n) => n.styleKey));
  const themeStyle: NodeStyle = (styleKey && doc.theme.node[styleKey]) || doc.theme.node[kind ?? 'process'] || {};
  const ov = <K extends keyof NodeStyle>(k: K): NodeStyle[K] | undefined => common(nodes.map((n) => n.style?.[k]));
  const eff = <K extends keyof NodeStyle>(k: K): NodeStyle[K] | undefined => ov(k) ?? themeStyle[k];

  // ── auto-fit ────────────────────────────────────────────────
  // The size field has to tell the truth: with auto-fit on, the number the
  // canvas is actually drawing at is the solved one, not the authored one. It
  // comes from the same `labelGeometry` pass the renderer and the exporter
  // use, so what the panel reports is what is on screen, to the pixel.
  const autoFit: AutoFit = common(nodes.map(
    (n) => n.style?.autoFit ?? doc.theme.node[n.styleKey ?? n.kind]?.autoFit ?? docAutoFit(doc.theme),
  )) ?? DEFAULT_AUTOFIT;
  const solvedSize = common(nodes.map((n) => {
    const st: NodeStyle = { ...(doc.theme.node[n.styleKey ?? n.kind] ?? doc.theme.node.process ?? {}), ...(n.style ?? {}) };
    const badge = n.image && n.kind !== 'image' && n.kind !== 'icon' && st.iconOnly !== true;
    const g = labelGeometry(n, st, { gutter: badge ? 27 : 0, canvasBg: doc.theme.canvasBg });
    return Math.round(g.titleSize * 100) / 100;
  }));
  const fitted = autoFit !== 'off' && solvedSize !== undefined
    && Math.abs(solvedSize - (eff('fontSize') ?? 15.5)) > 0.01;

  const morph = (k: ShapeKind) => {
    if (one) { morphNode(one.id, k); return; }
    mutate('Change shape', (d) => {
      ids.forEach((i) => {
        const n = d.nodes[i];
        if (!n) return;
        n.kind = k;
        if (!n.style || Object.keys(n.style).length === 0) n.styleKey = k;
      });
    });
  };

  // The override style the fill control reads. Multi-selection: the first
  // node's, because `readFill` needs a coherent object and a half-merged one
  // would show a gradient's angle against another node's colour.
  const fillValue = readFill(nodes[0]?.style);

  // Side borders read the same way and for the same reason: `readBorders`
  // needs one coherent object, and half-merging two nodes' borders would show
  // a left bar's width against another node's colour. `bordersMixed` is how
  // the control says so instead of pretending the first node speaks for all.
  const bordersValue = readBorders(nodes[0]?.style);
  const bordersMixed = nodes.length > 1
    && !nodes.every((n) => JSON.stringify(n.style?.borders ?? null) === JSON.stringify(nodes[0]?.style?.borders ?? null));

  const render = (id: string): ReactNode => {
    switch (id) {
      // ── shape
      case 'node.morph':
        return <ShapeMorphPicker kind={kind} count={nodes.length} onPick={morph} />;
      case 'node.styleKey':
        return (
          <Field label="Style key" wide>
            <SelectInput
              value={styleKey}
              options={Array.from(new Set([...NODE_KEYS, ...Object.keys(doc.theme.node)]))}
              placeholder="Mixed"
              title="Named theme style this node inherits"
              onChange={(v) => updateNodes(ids, { styleKey: v }, 'Style key')}
            />
          </Field>
        );
      case 'node.radius':
        return (
          <Field label="Corner radius" wide>
            <NumInput
              value={ov('radius')}
              min={0}
              placeholder={String(themeStyle.radius ?? 10)}
              onCommit={(v) => patchNodeStyle(ids, { radius: v }, 'Corner radius')}
            />
          </Field>
        );
      case 'node.shadow':
        return (
          <Row>
            <Toggle
              checked={eff('shadow') === true}
              label="Drop shadow"
              title="Soft shadow under the shape; the SVG export draws the same one"
              onChange={(v) => patchNodeStyle(ids, { shadow: v || undefined }, 'Shadow')}
            />
          </Row>
        );
      case 'node.opacity':
        return (
          <Field label="Shape opacity" wide>
            <span className="tf-inline">
              <input
                type="range" className="tf-range" min={0} max={100} step={5}
                value={Math.round((eff('opacity') ?? 1) * 100)}
                aria-label="Shape opacity"
                title="Fades the whole shape — border, label and picture. Fill opacity, under Fill, fades only the interior."
                onChange={(e) => {
                  const a = Number(e.target.value) / 100;
                  patchNodeStyle(ids, { opacity: a >= 1 ? undefined : a }, 'Opacity');
                }}
              />
              <span className="tf-val">{Math.round((eff('opacity') ?? 1) * 100)}%</span>
            </span>
          </Field>
        );
      case 'node.iconOnly':
        return (
          <Row>
            <Toggle
              checked={eff('iconOnly') === true}
              label="Picture fills shape"
              title="Draw the attached picture as the whole graphic instead of a small badge"
              onChange={(v) => patchNodeStyle(ids, { iconOnly: v || undefined }, 'Picture mode')}
            />
          </Row>
        );

      // ── fill & stroke
      case 'node.paintStrip':
        return (
          <QuickPaintBar
            palette={doc.theme.palette}
            onPick={(c) => patchNodeStyle(ids, { fill: c }, 'Quick fill')}
          />
        );
      case 'node.fill':
        return (
          <FillControl
            value={fillValue}
            themeFill={themeStyle.fill}
            onChange={(v) => patchNodeStyle(ids, fillPatch(v), 'Fill')}
          />
        );
      case 'node.stroke':
        return (
          <Field label="Stroke" wide>
            <ColorInput
              value={ov('stroke')}
              fallback={themeStyle.stroke}
              onChange={(v) => patchNodeStyle(ids, { stroke: v }, 'Stroke')}
              onClear={() => patchNodeStyle(ids, { stroke: undefined }, 'Stroke')}
            />
          </Field>
        );
      case 'node.strokeWidth':
        return (
          <Field label="Stroke width" wide>
            <NumInput
              value={ov('strokeWidth')}
              min={0}
              step={0.1}
              placeholder={String(themeStyle.strokeWidth ?? 1.6)}
              onCommit={(v) => patchNodeStyle(ids, { strokeWidth: v }, 'Stroke width')}
            />
          </Field>
        );
      case 'node.strokeStyle':
        return (
          <Field label="Line style" wide>
            <SelectInput
              value={eff('strokeStyle') ?? 'solid'}
              options={LINE_STYLES}
              onChange={(v) => patchNodeStyle(ids, { strokeStyle: v as LineStyle }, 'Line style')}
            />
          </Field>
        );
      case 'node.borders':
        // `bordersDisabledReason` asks `shapePath` → `rectOutline`, the exact
        // pair `borderSegments` uses to decide whether it will paint anything,
        // so the control is enabled on precisely the shapes that would show a
        // bar and disabled — with the reason in words — on the rest.
        return (
          <BordersControl
            value={bordersValue}
            ink={eff('stroke')}
            mixed={bordersMixed}
            disabledReason={bordersDisabledReason(kind, eff('radius'))}
            onChange={(v) => patchNodeStyle(ids, bordersPatch(v), 'Side borders')}
          />
        );

      // ── text
      case 'node.text':
        return (
          <Field label="Text" wide>
            <TextInput
              value={common(nodes.map((n) => n.text ?? '')) ?? ''}
              placeholder={nodes.length > 1 ? 'Mixed' : ''}
              onCommit={(v) => updateNodes(ids, { text: v }, 'Edit text')}
            />
          </Field>
        );
      case 'node.body':
        return (
          <Field label="Body" wide>
            <TextArea
              value={common(nodes.map((n) => n.body ?? '')) ?? ''}
              rows={2}
              placeholder={nodes.length > 1 ? 'Mixed' : 'Secondary line'}
              onCommit={(v) => updateNodes(ids, { body: v || undefined }, 'Edit body')}
            />
          </Field>
        );
      case 'node.colour':
        return (
          <Field label="Colour" wide>
            <ColorInput
              value={ov('color')}
              fallback={themeStyle.color}
              onChange={(v) => patchNodeStyle(ids, { color: v }, 'Text colour')}
              onClear={() => patchNodeStyle(ids, { color: undefined }, 'Text colour')}
            />
          </Field>
        );
      case 'node.fontSize':
        return (
          <Row>
            <Field label="Size">
              <NumInput
                value={autoFit === 'off' ? ov('fontSize') : solvedSize}
                min={4}
                step={0.5}
                placeholder={String(themeStyle.fontSize ?? 15.5)}
                title={autoFit === 'off'
                  ? 'Font size in px'
                  : 'The size auto-fit solved for this shape — type a size to pin it and switch this node to manual'}
                onCommit={(v) => patchNodeStyle(
                  ids,
                  autoFit === 'off' ? { fontSize: v } : { fontSize: v, autoFit: 'off' },
                  'Font size',
                )}
              />
            </Field>
            {autoFit !== 'off' && fitted
              ? <span className="hint">drawn at {solvedSize}px by auto-fit</span>
              : null}
          </Row>
        );
      case 'node.fontWeight':
        return (
          <Field label="Weight" wide>
            <SelectInput
              value={String(eff('fontWeight') ?? 700)}
              options={WEIGHTS}
              onChange={(v) => patchNodeStyle(ids, { fontWeight: Number(v) }, 'Font weight')}
            />
          </Field>
        );
      case 'node.align': {
        const curAlign = eff('align') ?? 'center';
        const alignOpts = [
          ['left', 'alignLeft', 'Left'],
          ['center', 'alignCenterH', 'Centre'],
          ['right', 'alignRight', 'Right'],
        ] as const;
        return (
          <Field label="Align" wide>
            <div className="seg" role="radiogroup" aria-label="Horizontal alignment">
              {alignOpts.map(([val, ic, tip]) => (
                <button
                  key={val}
                  type="button"
                  role="radio"
                  aria-checked={curAlign === val}
                  className={'seg-btn' + (curAlign === val ? ' active' : '')}
                  title={tip}
                  onClick={() => patchNodeStyle(ids, { align: val }, 'Alignment')}
                >
                  <Icon name={ic} size={14} />
                </button>
              ))}
            </div>
          </Field>
        );
      }
      case 'node.fontFamily':
        return (
          <Field label="Font" wide>
            <SelectInput
              value={eff('fontFamily') ?? FONT_FAMILIES[0].value}
              options={FONT_FAMILIES}
              onChange={(v) => patchNodeStyle(ids, { fontFamily: v }, 'Font family')}
            />
          </Field>
        );
      case 'node.valign': {
        const curValign = eff('valign') ?? 'middle';
        const valignOpts = [
          ['top', 'alignTop', 'Top'],
          ['middle', 'alignMiddleV', 'Middle'],
          ['bottom', 'alignBottom', 'Bottom'],
        ] as const;
        return (
          <Field label="Vertical align" wide>
            <div className="seg" role="radiogroup" aria-label="Vertical alignment">
              {valignOpts.map(([val, ic, tip]) => (
                <button
                  key={val}
                  type="button"
                  role="radio"
                  aria-checked={curValign === val}
                  className={'seg-btn' + (curValign === val ? ' active' : '')}
                  title={tip}
                  onClick={() => patchNodeStyle(ids, { valign: val }, 'Vertical alignment')}
                >
                  <Icon name={ic} size={14} />
                </button>
              ))}
            </div>
          </Field>
        );
      }
      case 'node.bodyColor':
        return (
          <Field label="Body colour" wide>
            <ColorInput
              value={ov('bodyColor')}
              fallback={themeStyle.bodyColor}
              onChange={(v) => patchNodeStyle(ids, { bodyColor: v }, 'Body colour')}
              onClear={() => patchNodeStyle(ids, { bodyColor: undefined }, 'Body colour')}
            />
          </Field>
        );
      case 'node.bodySize':
        return (
          <Field label="Body size" wide>
            <NumInput
              value={ov('bodySize')}
              min={4}
              step={0.5}
              placeholder={String(themeStyle.bodySize ?? 12)}
              onCommit={(v) => patchNodeStyle(ids, { bodySize: v }, 'Body size')}
            />
          </Field>
        );
      case 'node.bodyInDecor':
        return (
          <Row>
            <Toggle
              checked={eff('bodyInDecor') === true}
              label="Body drawn by shape"
              title="A few primitives lay the body line out themselves; the shared text pass must then leave it alone"
              onChange={(v) => patchNodeStyle(ids, { bodyInDecor: v || undefined }, 'Body layout')}
            />
          </Row>
        );
      case 'node.lineHeight':
        return (
          <Field label="Line height" wide>
            <NumInput
              value={ov('lineHeight')}
              min={0.6} max={4} step={0.05}
              placeholder="1"
              title="Multiplier on the default line spacing"
              onCommit={(v) => patchNodeStyle(ids, { lineHeight: v === 1 ? undefined : v }, 'Line height')}
            />
          </Field>
        );
      case 'node.letterSpacing':
        return (
          <Field label="Tracking" wide>
            <NumInput
              value={ov('letterSpacing')}
              min={-3} max={12} step={0.1}
              placeholder="0"
              title="Letter spacing in px"
              onCommit={(v) => patchNodeStyle(ids, { letterSpacing: v || undefined }, 'Letter spacing')}
            />
          </Field>
        );
      case 'node.textCase':
        return (
          <Field label="Case" wide>
            <SelectInput
              value={eff('textCase') ?? 'none'}
              options={TEXT_CASES}
              title="Rendering only — the stored text is never rewritten"
              onChange={(v) => patchNodeStyle(ids, { textCase: v === 'none' ? undefined : v as NodeStyle['textCase'] }, 'Text case')}
            />
          </Field>
        );
      case 'node.padding':
        return (
          <Field label="Padding" wide>
            <NumInput
              value={ov('padding')}
              min={0} max={60} step={1}
              placeholder={String(themeStyle.padding ?? 12)}
              onCommit={(v) => patchNodeStyle(ids, { padding: v }, 'Padding')}
            />
          </Field>
        );
      case 'node.nodeBadge':
        return (
          <Field label="Badge" wide>
            <TextInput
              value={common(nodes.map((n) => n.badge ?? '')) ?? ''}
              onCommit={(v) => updateNodes(ids, { badge: v || undefined }, 'Edit badge')}
            />
          </Field>
        );
      case 'node.flag':
        return (
          <>
            <Field label="Flag" wide>
              <TextInput
                value={common(nodes.map((n) => n.flag?.text ?? '')) ?? ''}
                placeholder="D-03 open"
                onCommit={(v) => updateNodes(
                  ids,
                  { flag: v ? { text: v, critical: common(nodes.map((n) => n.flag?.critical)) ?? false } : undefined },
                  'Edit flag',
                )}
              />
            </Field>
            <Row>
              <Check
                label="Critical flag"
                checked={!!common(nodes.map((n) => n.flag?.critical ?? false))}
                onChange={(v) => mutate('Flag', (d) => {
                  ids.forEach((i) => {
                    const n = d.nodes[i];
                    if (n?.flag) n.flag = { ...n.flag, critical: v };
                  });
                })}
              />
            </Row>
          </>
        );

      // ── label & fit
      case 'node.labelPlacement': {
        // One spatial control, not two fields. The 3x3 picker writes
        // `labelPlacement` *and* `labelSide` together, because "side: top" with
        // "placement: inside" is a combination the renderer ignores and the
        // panel should therefore never let a user build.
        const p = eff('labelPlacement') ?? 'inside';
        const sd = eff('labelSide') ?? 's';
        const setCell = (cell: typeof LP_CELLS[number]) => {
          if (cell.centre) patchNodeStyle(ids, { labelPlacement: 'inside', labelSide: undefined }, 'Label placement');
          else patchNodeStyle(
            ids,
            { labelPlacement: p === 'inside' ? 'border' : p, labelSide: cell.side },
            'Label placement',
          );
        };
        return (
          <>
            <div className="lp-wrap">
              <div className="lp-grid" role="group" aria-label="Label position">
                {[0, 1, 2].map((row) => [0, 1, 2].map((col) => {
                  const cell = LP_CELLS.find((c) => c.row === row && c.col === col);
                  if (!cell) return <span key={`${row}${col}`} className="lp-cell empty" />;
                  const active = cell.centre ? p === 'inside' : (p !== 'inside' && sd === cell.side);
                  return (
                    <button
                      key={`${row}${col}`}
                      type="button"
                      className={'lp-cell' + (active ? ' active' : '')}
                      data-lp-cell={cell.centre ? 'inside' : cell.side}
                      title={cell.centre ? 'Label inside the shape' : `Label on the ${
                        { n: 'top', s: 'bottom', e: 'right', w: 'left' }[cell.side!]} edge`}
                      onClick={() => setCell(cell)}
                    >
                      <span />
                    </button>
                  );
                }))}
              </div>
              <div className="lp-fields">
                <Field label="Placement">
                  <SelectInput
                    value={p}
                    options={PLACEMENTS}
                    title="Inside the shape, straddling the outline, or clear of it"
                    onChange={(v) => patchNodeStyle(ids, { labelPlacement: v as NodeStyle['labelPlacement'] }, 'Label placement')}
                  />
                </Field>
              </div>
            </div>
            <p className="hint">“On border” knocks the outline out behind the text; the SVG export draws it identically.</p>
          </>
        );
      }
      case 'node.labelOffset':
        return (
          <Field label="Offset" wide>
            <NumInput
              value={ov('labelOffset')}
              step={1}
              placeholder="0"
              title="Extra distance from the outline; negative pulls it inwards"
              onCommit={(v) => patchNodeStyle(ids, { labelOffset: v || undefined }, 'Label offset')}
            />
          </Field>
        );
      case 'node.autoFit':
        return (
          <>
            <Field label="Auto-fit" wide>
              <SelectInput
                value={autoFit}
                options={AUTOFIT_OPTIONS}
                title="Scale the label with the shape. Title and body always scale together."
                onChange={(v) => patchNodeStyle(ids, { autoFit: v as AutoFit }, 'Auto-fit')}
              />
            </Field>
            {autoFit !== 'off' ? (
              <p className="hint">
                {fitted
                  ? `Auto-fit is drawing this at ${solvedSize}px (authored ${eff('fontSize') ?? 15.5}px).`
                  : 'Auto-fit is on; the label already fits at its authored size.'}
              </p>
            ) : null}
          </>
        );
      case 'node.autoFitMin':
        return (
          <Field label="Smallest size" wide>
            <NumInput
              value={ov('autoFitMin')}
              min={2} max={48} step={0.5}
              placeholder="6"
              title="Auto-fit will not scale the title below this"
              onCommit={(v) => patchNodeStyle(ids, { autoFitMin: v }, 'Auto-fit floor')}
            />
          </Field>
        );
      case 'node.autoFitMax':
        return (
          <Field label="Largest size" wide>
            <NumInput
              value={ov('autoFitMax')}
              min={4} max={200} step={0.5}
              placeholder="48"
              title="Auto-fit will not scale the title above this"
              onCommit={(v) => patchNodeStyle(ids, { autoFitMax: v }, 'Auto-fit ceiling')}
            />
          </Field>
        );

      // ── position & size
      case 'node.xy':
        return (
          <Row>
            <Field label="X">
              <NumInput value={common(nodes.map((n) => n.x))} onCommit={(v) => updateNodes(ids, { x: v }, 'Move')} />
            </Field>
            <Field label="Y">
              <NumInput value={common(nodes.map((n) => n.y))} onCommit={(v) => updateNodes(ids, { y: v }, 'Move')} />
            </Field>
          </Row>
        );
      case 'node.wh':
        return (
          <Row>
            <Field label="W">
              <NumInput value={common(nodes.map((n) => n.w))} min={2} onCommit={(v) => updateNodes(ids, { w: v }, 'Resize')} />
            </Field>
            <Field label="H">
              <NumInput value={common(nodes.map((n) => n.h))} min={2} onCommit={(v) => updateNodes(ids, { h: v }, 'Resize')} />
            </Field>
          </Row>
        );
      case 'node.arrange':
        // only meaningful for a multi-selection; a single node shows nothing
        // rather than a row of disabled buttons
        if (nodes.length < 2) return null;
        return (
          <>
            <div className="align-bar">
              <IconButton icon="alignLeft" title="Align left edges" onClick={() => alignNodes(ids, 'left')} />
              <IconButton icon="alignCenterH" title="Align horizontal centres" onClick={() => alignNodes(ids, 'centreH')} />
              <IconButton icon="alignRight" title="Align right edges" onClick={() => alignNodes(ids, 'right')} />
              <span className="tb-sep" />
              <IconButton icon="alignTop" title="Align top edges" onClick={() => alignNodes(ids, 'top')} />
              <IconButton icon="alignMiddleV" title="Align vertical centres" onClick={() => alignNodes(ids, 'middleV')} />
              <IconButton icon="alignBottom" title="Align bottom edges" onClick={() => alignNodes(ids, 'bottom')} />
              <span className="tb-sep" />
              <IconButton icon="distH" title="Distribute horizontally" disabled={nodes.length < 3} onClick={() => distributeNodes(ids, 'h')} />
              <IconButton icon="distV" title="Distribute vertically" disabled={nodes.length < 3} onClick={() => distributeNodes(ids, 'v')} />
            </div>
            <p className="hint">Align and distribute apply to all {nodes.length} nodes in one undo step.</p>
          </>
        );
      case 'node.autoSize':
        return (
          <Row>
            <Button
              small
              disabled={!ids.length}
              title="Shrink or grow the selection to the smallest box its text fits in"
              onClick={() => docActions.autoSizeSelection()}
            >
              Auto size to content
            </Button>
          </Row>
        );
      case 'node.zOrder':
        return (
          <Row>
            <Button small onClick={() => bringToFront(ids)}>Bring to front</Button>
            <Button small onClick={() => sendToBack(ids)}>Send to back</Button>
          </Row>
        );
      case 'node.locked':
        return (
          <Row>
            <Check
              label="Locked"
              checked={!!common(nodes.map((n) => n.locked ?? false))}
              onChange={(v) => updateNodes(ids, { locked: v }, v ? 'Lock' : 'Unlock')}
            />
          </Row>
        );

      case 'node.picture':
        return one?.image ? <BackgroundTools node={one} /> : null;

      case 'node.painter':
        return (
          <Section title="Format painter">
            <FormatPainterRow />
            <p className="hint">Copies fill, stroke, typography and label placement — never geometry or text.</p>
          </Section>
        );
      case 'node.named':
        return <NamedStylesSection />;
      case 'node.reset':
        return (
          <Row>
            <Button
              small
              title="Drop every style override on the selection and follow the theme again"
              // derived from NODE_STYLE_KEYS, not hand-listed: the literal that
              // used to sit here named 30 properties and was already one short
              // the moment `borders` was added, so "Reset to theme" quietly
              // left the accent edge on the shape.
              onClick={() => patchNodeStyle(ids, resetNodeStylePatch(), 'Clear overrides')}
            >
              Reset to theme
            </Button>
          </Row>
        );
      default:
        return null;
    }
  };

  const groups = groupsForSelection({ nodes: nodes.length, edges: 0 })
    .filter((g) => g.conditional !== 'hasImage' || !!one?.image)
    .filter((g) => {
      if (tab === 'style') return g.id === 'node.shape' || g.id === 'node.fill' || g.id === 'node.picture';
      if (tab === 'text') return g.id === 'node.text' || g.id === 'node.label';
      return g.id === 'node.layout' || g.id === 'node.reuse';
    });

  return (
    <>
      <p className="panel-sub">{one ? SHAPES[one.kind].label : `${nodes.length} nodes selected`}</p>
      <SubTabs
        tabs={[
          { id: 'style', label: 'Style' },
          { id: 'text', label: 'Text' },
          { id: 'arrange', label: 'Arrange' },
        ]}
        active={tab}
        onChange={setTab}
      />
      {one?.kind === 'chart' && tab === 'style' ? <ChartSection node={one} /> : null}
      {groups.map((g) => <Group key={g.id} g={tab === 'text' ? { ...g, collapsed: false } : g} render={render} />)}
    </>
  );
}

// ───────────────────────────────────────────────── edges
function EdgeInspector({ ids }: { ids: ID[] }): JSX.Element {
  const [tab, setTab] = useState<'style' | 'label'>('style');
  const doc = useEditor(panelDoc) as Doc;
  const setRouting = useEditor((s) => s.setRouting);
  const edges = useMemo(() => ids.map((i) => doc.edges[i]).filter(Boolean) as DEdge[], [ids, doc.edges]);
  if (!edges.length) return <Empty>The selected edges no longer exist.</Empty>;

  const styleKey = common(edges.map((e) => e.styleKey));
  const themeStyle: EdgeStyle = (styleKey && doc.theme.edge[styleKey]) || doc.theme.edge.default || {};
  const ov = <K extends keyof EdgeStyle>(k: K): EdgeStyle[K] | undefined => common(edges.map((e) => e.style?.[k]));
  const eff = <K extends keyof EdgeStyle>(k: K): EdgeStyle[K] | undefined => ov(k) ?? themeStyle[k];
  const hasWaypoints = edges.some((e) => (e.waypoints?.length ?? 0) > 0);
  // an arrow head is "mixed" only when the *resolved* heads differ, so a
  // multi-selection of identically-styled edges still shows its real head
  const mixedStart = new Set(edges.map((e) => e.style?.start ?? themeStyle.start ?? 'none')).size > 1;
  const mixedEnd = new Set(edges.map((e) => e.style?.end ?? themeStyle.end ?? 'arrow')).size > 1;
  const chipPaint = edgeChipPaint({ ...themeStyle, ...(edges[0]?.style ?? {}) }, doc.theme.canvasBg);
  const chipAlpha = chipPaint?.opacity ?? 0;

  const render = (id: string): ReactNode => {
    switch (id) {
      case 'edge.routing':
        return (
          <Field label="Routing" wide>
            <SelectInput
              value={common(edges.map((e) => e.routing))}
              options={ROUTINGS}
              placeholder="Mixed"
              onChange={(v) => setRouting(ids, v as EdgeRouting)}
            />
          </Field>
        );
      case 'edge.styleKey':
        return (
          <Field label="Style key" wide>
            <SelectInput
              value={styleKey}
              options={Array.from(new Set([...EDGE_KEYS, ...Object.keys(doc.theme.edge)]))}
              placeholder="Mixed"
              onChange={(v) => patchEdges(ids, { styleKey: v }, 'Edge style key')}
            />
          </Field>
        );
      case 'edge.bus':
        // rendered exactly once — this field used to appear twice in the same
        // section, from two identical copies of the JSX
        return (
          <Field label="Bus" wide>
            <TextInput
              value={common(edges.map((e) => e.bus ?? '')) ?? ''}
              placeholder="none"
              onCommit={(v) => patchEdges(ids, { bus: v.trim() || undefined }, 'Edge bus')}
            />
          </Field>
        );
      case 'edge.waypoints':
        return (
          <Row>
            <Button small disabled={!hasWaypoints} onClick={() => patchEdges(ids, { waypoints: [] }, 'Clear waypoints')}>
              Clear waypoints
            </Button>
          </Row>
        );

      case 'edge.paintStrip':
        return (
          <QuickPaintBar
            palette={doc.theme.palette}
            onPick={(c) => patchEdgeStyle(ids, { stroke: c }, 'Quick stroke')}
          />
        );
      case 'edge.stroke':
        return (
          <Field label="Stroke" wide>
            <ColorInput
              value={ov('stroke')}
              fallback={themeStyle.stroke}
              onChange={(v) => patchEdgeStyle(ids, { stroke: v }, 'Edge colour')}
              onClear={() => patchEdgeStyle(ids, { stroke: undefined }, 'Edge colour')}
            />
          </Field>
        );
      case 'edge.strokeWidth':
        return (
          <Row>
            <Field label="Width">
              <NumInput
                value={ov('strokeWidth')}
                min={0.1}
                step={0.1}
                placeholder={String(themeStyle.strokeWidth ?? 2)}
                onCommit={(v) => patchEdgeStyle(ids, { strokeWidth: v }, 'Edge width')}
              />
            </Field>
          </Row>
        );
      case 'edge.strokeStyle':
        return (
          <Field label="Dash" wide>
            <SelectInput
              value={eff('strokeStyle') ?? 'solid'}
              options={LINE_STYLES}
              onChange={(v) => patchEdgeStyle(ids, { strokeStyle: v as LineStyle }, 'Edge dash')}
            />
          </Field>
        );
      case 'edge.flow':
        return (
          <Field label="Flow" wide>
            <SelectInput
              value={eff('flow') ?? 'inherit'}
              options={[
                { value: 'inherit', label: 'Auto (diagram)' },
                { value: 'off', label: 'Off' },
                { value: 'packets', label: 'Packets' },
                { value: 'dash', label: 'Marching dash' },
                { value: 'pulse', label: 'Pulse wave' },
              ]}
              onChange={(v) => patchEdgeStyle(ids, { flow: v === 'inherit' ? undefined : (v as EdgeFlow) }, 'Edge flow')}
            />
          </Field>
        );
      case 'edge.flowStage':
        return (
          <Field label="Stage" wide>
            <NumInput
              value={eff('flowStage')}
              min={0} max={99} step={1} placeholder="Auto"
              onCommit={(v) => patchEdgeStyle(ids, { flowStage: Math.max(0, Math.round(v)) }, 'Edge flow stage')}
            />
          </Field>
        );
      case 'edge.start':
        return (
          <Field label="Start" wide>
            <ArrowSelect
              value={mixedStart ? undefined : eff('start') ?? 'none'}
              mixed={mixedStart}
              title="Head drawn at the source end"
              onChange={(v) => patchEdgeStyle(ids, { start: v as ArrowHead }, 'Arrowhead')}
            />
          </Field>
        );
      case 'edge.end':
        return (
          <Field label="End" wide>
            <ArrowSelect
              value={mixedEnd ? undefined : eff('end') ?? 'arrow'}
              mixed={mixedEnd}
              title="Head drawn at the target end"
              onChange={(v) => patchEdgeStyle(ids, { end: v as ArrowHead }, 'Arrowhead')}
            />
          </Field>
        );
      case 'edge.opacity':
        return (
          <Field label="Opacity" wide>
            <span className="tf-inline">
              <input
                type="range" className="tf-range" min={0} max={100} step={5}
                value={Math.round((eff('opacity') ?? 1) * 100)}
                aria-label="Connector opacity"
                title="Fades the whole connector, line and label together"
                onChange={(e) => {
                  const a = Number(e.target.value) / 100;
                  patchEdgeStyle(ids, { opacity: a >= 1 ? undefined : a }, 'Edge opacity');
                }}
              />
              <span className="tf-val">{Math.round((eff('opacity') ?? 1) * 100)}%</span>
            </span>
          </Field>
        );

      case 'edge.label':
        return (
          <Field label="Text" wide>
            <TextInput
              value={common(edges.map((e) => e.label ?? '')) ?? ''}
              placeholder={edges.length > 1 ? 'Mixed' : 'Edge label'}
              onCommit={(v) => patchEdges(ids, { label: v || undefined }, 'Edge label')}
            />
          </Field>
        );
      case 'edge.labelPos':
        return (
          <Field label="Position" wide>
            <span className="slider">
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={common(edges.map((e) => e.labelPos ?? 0.5)) ?? 0.5}
                onChange={(e) => patchEdges(ids, { labelPos: Number(e.target.value) }, 'Label position')}
              />
              <em>{Math.round((common(edges.map((e) => e.labelPos ?? 0.5)) ?? 0.5) * 100)}%</em>
            </span>
          </Field>
        );
      case 'edge.color':
        return (
          <Field label="Colour" wide>
            <ColorInput
              value={ov('color')}
              fallback={themeStyle.color}
              onChange={(v) => patchEdgeStyle(ids, { color: v }, 'Label colour')}
              onClear={() => patchEdgeStyle(ids, { color: undefined }, 'Label colour')}
            />
          </Field>
        );
      case 'edge.fontSize':
        return (
          <Field label="Size" wide>
            <NumInput
              value={ov('fontSize')}
              min={4}
              step={0.5}
              placeholder={String(themeStyle.fontSize ?? 11.5)}
              onCommit={(v) => patchEdgeStyle(ids, { fontSize: v }, 'Label size')}
            />
          </Field>
        );
      case 'edge.chip':
        // The knock-out chip is the only fill a connector has, so colour and
        // alpha are one control here for the same reason node fill and fill
        // opacity are one control.
        return (
          <>
            <Field label="Chip" wide>
              <ColorInput
                value={ov('labelFill')}
                fallback={doc.theme.canvasBg}
                onChange={(v) => {
                  const spec = normaliseFill(v);
                  patchEdgeStyle(ids, spec
                    ? { labelFill: spec.fill, labelFillOpacity: spec.fillOpacity }
                    : { labelFill: v }, 'Label chip');
                }}
                onClear={() => patchEdgeStyle(ids, { labelFill: undefined, labelFillOpacity: undefined }, 'Label chip')}
              />
            </Field>
            <Field label="Chip opacity" wide>
              <span className="tf-inline">
                <input
                  type="range" className="tf-range" min={0} max={100} step={2}
                  value={Math.round(chipAlpha * 100)}
                  aria-label="Label chip opacity"
                  title="0% drops the chip entirely, so the line shows through the label"
                  onChange={(ev) => {
                    const a = Number(ev.target.value) / 100;
                    patchEdgeStyle(ids, a <= 0
                      ? { labelFill: 'none', labelFillOpacity: undefined }
                      : { labelFill: ov('labelFill'), labelFillOpacity: a },
                      'Label chip opacity');
                  }}
                />
                <span className="tf-val">{Math.round(chipAlpha * 100)}%</span>
              </span>
            </Field>
          </>
        );

      case 'edge.painter':
        return (
          <Section title="Format painter">
            <FormatPainterRow />
            <p className="hint">
              {edges.length} connector{edges.length === 1 ? '' : 's'} selected · paste applies to connectors only.
            </p>
          </Section>
        );
      case 'edge.named':
        return <NamedStylesSection />;
      default:
        return null;
    }
  };

  const edgeGroups = groupsForSelection({ nodes: 0, edges: edges.length }).filter((g) =>
    tab === 'style' ? (g.id === 'edge.route' || g.id === 'edge.line') : (g.id === 'edge.label' || g.id === 'edge.reuse'),
  );

  return (
    <>
      <SubTabs
        tabs={[
          { id: 'style', label: 'Style' },
          { id: 'label', label: 'Label' },
        ]}
        active={tab}
        onChange={setTab}
      />
      {edgeGroups.map((g) => <Group key={g.id} g={g} render={render} />)}
    </>
  );
}

// ───────────────────────────────────────────────── shell
/** The notes on what is selected: one shape, frame or connector, or the page (NOTES-BADGES-2). */
function SelectionNotes({ nodes, edges }: { nodes: ID[]; edges: ID[] }): JSX.Element | null {
  const doc = useEditor((s) => s.doc);
  if (nodes.length + edges.length > 1) return null;
  if (nodes.length === 1) {
    const n = doc.nodes[nodes[0]];
    if (!n) return null;
    return <NotesSection anchor={{ type: isFrameNode(n) ? 'group' : 'node', id: n.id }} />;
  }
  if (edges.length === 1) return doc.edges[edges[0]] ? <NotesSection anchor={{ type: 'edge', id: edges[0] }} /> : null;
  return <NotesSection anchor={{ type: 'page' }} />;
}

/** A deck's slide in view: its layout, change it, add a slide after it (present/SlideLayoutDialog.tsx). */
function SlideLayoutSection(): JSX.Element | null {
  const deck = useEditor((s) => isDeck({ meta: s.fileMeta }));
  const layout = useEditor((s) => (isDeck({ meta: s.fileMeta }) ? slideOfPage(s.diagramFile(), s.activePageId)?.layout : undefined));
  if (!deck) return null;
  return (
    <Section title="Slide">
      <p className="hint" data-testid="slide-layout-current">
        {layout ? <>Layout: <b>{layoutLabel(layout)}</b> · {layoutUse(layout)}</> : 'Drawn by hand (no layout)'}
      </p>
      <Row>
        <Button small kind="primary" title="Re-lay out this slide: its title, notes and list carry over" onClick={() => openLayoutPicker('change')}>Change layout…</Button>
        <Button small title="Add a slide after this one" onClick={() => openLayoutPicker('add')}>Add slide…</Button>
      </Row>
    </Section>
  );
}

export default function Inspector(): JSX.Element {
  const sel = useEditor((s) => s.sel);
  const hasNodes = sel.nodes.length > 0;
  const hasEdges = sel.edges.length > 0;
  const [mixedTab, setMixedTab] = useState<'nodes' | 'edges'>('nodes');

  return (
    <div className="inspector">
      <header className="panel-h">
        <span className="panel-t">{panelTitle({ nodes: sel.nodes.length, edges: sel.edges.length })}</span>
        <span className="panel-m">
          {hasNodes || hasEdges
            ? `${sel.nodes.length ? `${sel.nodes.length}N` : ''}${sel.nodes.length && sel.edges.length ? ' · ' : ''}${sel.edges.length ? `${sel.edges.length}E` : ''}`
            : 'nothing selected'}
        </span>
      </header>
      <div className="panel-scroll">
        {!hasNodes && !hasEdges ? <><SlideLayoutSection /><DocumentInspector /></> : null}
        {hasNodes && hasEdges ? (
          <>
            <SubTabs
              tabs={[
                { id: 'nodes', label: `Nodes (${sel.nodes.length})` },
                { id: 'edges', label: `Edges (${sel.edges.length})` },
              ]}
              active={mixedTab}
              onChange={setMixedTab}
            />
            {mixedTab === 'nodes' ? <NodeInspector ids={sel.nodes} /> : <EdgeInspector ids={sel.edges} />}
          </>
        ) : (
          <>
            {hasNodes ? <NodeInspector ids={sel.nodes} /> : null}
            {hasEdges ? <EdgeInspector ids={sel.edges} /> : null}
          </>
        )}
        <SelectionNotes nodes={sel.nodes} edges={sel.edges} />
      </div>
    </div>
  );
}
