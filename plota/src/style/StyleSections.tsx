/**
 * Inspector sections owned by the styling feature: label placement, per-node
 * typography, the format painter, the named-style library and the theme
 * editor. Every control writes through `store.mutate`, once per user action,
 * so multi-selection edits are a single undo step.
 */
import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import type {
  DEdge, DNode, EdgeStyle, ID, NamedStyleEntry, NodeStyle, Theme,
} from '../engine/types';
import { useEditor } from '../engine/store';
import { useUI } from '../ui/uiState';
import {
  Button, ColorInput, Field, NumInput, Row, Section, SelectInput,
} from '../ui/bits';
import { NODE_KEYS, THEME } from '../engine/theme';
import {
  ALIGNS, FONT_FAMILIES, FONT_WEIGHTS, PLACEMENTS, SIDES, TEXT_CASES, VALIGNS,
} from './typography';
import { canPasteStyle, copyStyle, pasteStyle, styleClip, subscribeStyleClip } from './formatPainter';
import {
  applyNamedStyle, createNamedStyle, deleteNamedStyle, listNamedStyles,
  renameNamedStyle, updateNamedStyle, usageCount,
} from './namedStyles';
import {
  BUILT_IN_THEMES, STYLE_PRESETS, THEME_BLURBS, applyFrameCaps, applySemanticEdgeStyle, applyStylePreset, applyTheme, paletteIdOf,
  resetTheme,
} from './themes';
import { frameCapsOf, presetOf } from '../engine/themeTechnical';
import { semanticEdgesOn } from '../engine/semanticEdges';
import { patchStyle } from './patch';
import './style.css';

// ───────────────────────────────────────────────── helpers
/** Common value across a selection, or the mixed marker. */
const MIXED = Symbol('mixed');
function shared<T>(values: T[]): T | typeof MIXED | undefined {
  if (!values.length) return undefined;
  const first = values[0];
  return values.every((v) => v === first) ? first : MIXED;
}

function Mixed({ on }: { on: boolean }): JSX.Element | null {
  return on ? <span className="mixed-dot" title="Mixed values across the selection">mixed</span> : null;
}

function useNodes(ids: ID[]): { nodes: DNode[]; theme: Theme } {
  const doc = useEditor((s) => s.doc);
  return { nodes: ids.map((i) => doc.nodes[i]).filter(Boolean) as DNode[], theme: doc.theme };
}

/** value readers: `ov` = explicit override, `eff` = what the renderer sees */
function readers(nodes: DNode[], theme: Theme) {
  const themeStyle = (n: DNode): NodeStyle => theme.node[n.styleKey ?? n.kind] ?? theme.node.process ?? {};
  const ov = <K extends keyof NodeStyle>(k: K) => shared(nodes.map((n) => n.style?.[k]));
  const eff = <K extends keyof NodeStyle>(k: K) => shared(nodes.map((n) => n.style?.[k] ?? themeStyle(n)[k]));
  const first = nodes[0] ? themeStyle(nodes[0]) : {};
  return { ov, eff, first };
}

const plain = <T,>(v: T | typeof MIXED | undefined): T | undefined =>
  (v === MIXED ? undefined : v as T | undefined);

// ───────────────────────────────────────────────── 1 · label placement
const CELLS: { row: number; col: number; side?: 'n' | 's' | 'e' | 'w'; centre?: boolean }[] = [
  { row: 0, col: 1, side: 'n' },
  { row: 1, col: 0, side: 'w' },
  { row: 1, col: 1, centre: true },
  { row: 1, col: 2, side: 'e' },
  { row: 2, col: 1, side: 's' },
];

export function LabelPlacementSection({ ids }: { ids: ID[] }): JSX.Element | null {
  const { nodes, theme } = useNodes(ids);
  const { ov, eff } = readers(nodes, theme);
  if (!nodes.length) return null;

  const placement = eff('labelPlacement');
  const side = eff('labelSide');
  const p = plain(placement) ?? 'inside';
  const sd = plain(side) ?? 's';

  const setCell = (cell: typeof CELLS[number]) => {
    if (cell.centre) patchStyle(ids, { labelPlacement: 'inside' }, 'Label placement');
    else patchStyle(
      ids,
      { labelPlacement: p === 'inside' ? 'border' : p, labelSide: cell.side },
      'Label placement',
    );
  };

  return (
    <Section title="Label placement">
      <div className="lp-wrap">
        <div className="lp-grid" role="group" aria-label="Label position">
          {[0, 1, 2].map((row) => [0, 1, 2].map((col) => {
            const cell = CELLS.find((c) => c.row === row && c.col === col);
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
              value={placement === MIXED ? undefined : p}
              options={PLACEMENTS}
              placeholder="Mixed"
              title="Inside the shape, straddling the outline, or clear of it"
              onChange={(v) => patchStyle(ids, { labelPlacement: v as NodeStyle['labelPlacement'] }, 'Label placement')}
            />
          </Field>
          <Field label="Side">
            <SelectInput
              value={side === MIXED ? undefined : sd}
              options={SIDES}
              placeholder="Mixed"
              onChange={(v) => patchStyle(ids, { labelSide: v as NodeStyle['labelSide'] }, 'Label side')}
            />
          </Field>
          <Field label="Offset">
            <NumInput
              value={plain(ov('labelOffset'))}
              step={1}
              placeholder={ov('labelOffset') === MIXED ? 'Mixed' : '0'}
              title="Extra distance from the outline; negative pulls it inwards"
              onCommit={(v) => patchStyle(ids, { labelOffset: v || undefined }, 'Label offset')}
            />
          </Field>
        </div>
      </div>
      <p className="hint">
        <Mixed on={placement === MIXED || side === MIXED} />
        {' '}“On border” knocks the outline out behind the text; the SVG export draws it identically.
      </p>
    </Section>
  );
}

// ───────────────────────────────────────────────── 2 · typography
export function TypographySection({ ids }: { ids: ID[] }): JSX.Element | null {
  const { nodes, theme } = useNodes(ids);
  const { ov, eff, first } = readers(nodes, theme);
  if (!nodes.length) return null;
  const many = nodes.length > 1;

  return (
    <Section title={many ? `Typography · ${nodes.length} nodes` : 'Typography'}>
      <Field label="Font" wide>
        <SelectInput
          value={eff('fontFamily') === MIXED ? undefined : (plain(eff('fontFamily')) ?? FONT_FAMILIES[0].value)}
          options={FONT_FAMILIES}
          placeholder="Mixed"
          onChange={(v) => patchStyle(ids, { fontFamily: v }, 'Font family')}
        />
      </Field>
      <Row>
        <Field label="Size">
          <NumInput
            value={plain(ov('fontSize'))}
            min={4} step={0.5}
            placeholder={ov('fontSize') === MIXED ? 'Mixed' : String(first.fontSize ?? 15.5)}
            onCommit={(v) => patchStyle(ids, { fontSize: v }, 'Font size')}
          />
        </Field>
        <Field label="Weight">
          <SelectInput
            value={eff('fontWeight') === MIXED ? undefined : String(plain(eff('fontWeight')) ?? 700)}
            options={FONT_WEIGHTS}
            placeholder="Mixed"
            onChange={(v) => patchStyle(ids, { fontWeight: Number(v) }, 'Font weight')}
          />
        </Field>
      </Row>
      <Field label="Colour" wide>
        <ColorInput
          value={plain(ov('color'))}
          fallback={first.color}
          onChange={(v) => patchStyle(ids, { color: v }, 'Text colour')}
          onClear={() => patchStyle(ids, { color: undefined }, 'Text colour')}
        />
      </Field>
      <Field label="Body colour" wide>
        <ColorInput
          value={plain(ov('bodyColor'))}
          fallback={first.bodyColor}
          onChange={(v) => patchStyle(ids, { bodyColor: v }, 'Body colour')}
          onClear={() => patchStyle(ids, { bodyColor: undefined }, 'Body colour')}
        />
      </Field>
      <Row>
        <Field label="Align">
          <SelectInput
            value={eff('align') === MIXED ? undefined : (plain(eff('align')) ?? 'center')}
            options={ALIGNS}
            placeholder="Mixed"
            onChange={(v) => patchStyle(ids, { align: v as NodeStyle['align'] }, 'Alignment')}
          />
        </Field>
        <Field label="Vertical">
          <SelectInput
            value={eff('valign') === MIXED ? undefined : (plain(eff('valign')) ?? 'middle')}
            options={VALIGNS}
            placeholder="Mixed"
            onChange={(v) => patchStyle(ids, { valign: v as NodeStyle['valign'] }, 'Vertical alignment')}
          />
        </Field>
      </Row>
      <Row>
        <Field label="Line height">
          <NumInput
            value={plain(ov('lineHeight'))}
            min={0.6} max={4} step={0.05}
            placeholder={ov('lineHeight') === MIXED ? 'Mixed' : '1'}
            title="Multiplier on the default line spacing"
            onCommit={(v) => patchStyle(ids, { lineHeight: v === 1 ? undefined : v }, 'Line height')}
          />
        </Field>
        <Field label="Tracking">
          <NumInput
            value={plain(ov('letterSpacing'))}
            min={-3} max={12} step={0.1}
            placeholder={ov('letterSpacing') === MIXED ? 'Mixed' : '0'}
            title="Letter spacing in px"
            onCommit={(v) => patchStyle(ids, { letterSpacing: v || undefined }, 'Letter spacing')}
          />
        </Field>
      </Row>
      <Row>
        <Field label="Case">
          <SelectInput
            value={eff('textCase') === MIXED ? undefined : (plain(eff('textCase')) ?? 'none')}
            options={TEXT_CASES}
            placeholder="Mixed"
            onChange={(v) => patchStyle(ids, { textCase: v === 'none' ? undefined : v as NodeStyle['textCase'] }, 'Text case')}
          />
        </Field>
        <Field label="Padding">
          <NumInput
            value={plain(ov('padding'))}
            min={0} max={60} step={1}
            placeholder={ov('padding') === MIXED ? 'Mixed' : String(first.padding ?? 12)}
            onCommit={(v) => patchStyle(ids, { padding: v }, 'Padding')}
          />
        </Field>
      </Row>
      {many ? (
        <p className="hint">
          <Mixed on={[ov('fontSize'), ov('color'), ov('fontFamily'), ov('fontWeight')].includes(MIXED)} />
          {' '}Edits apply to all {nodes.length} selected nodes as one undo step.
        </p>
      ) : null}
      <Row>
        <Button
          small
          title="Drop every typography override and follow the theme again"
          onClick={() => patchStyle(ids, {
            fontFamily: undefined, fontSize: undefined, fontWeight: undefined, color: undefined,
            bodyColor: undefined, align: undefined, valign: undefined, lineHeight: undefined,
            letterSpacing: undefined, textCase: undefined, padding: undefined,
          }, 'Reset typography')}
        >
          Reset typography
        </Button>
      </Row>
    </Section>
  );
}

// ───────────────────────────────────────────────── 3 · format painter
export function FormatPainterRow(): JSX.Element {
  const sel = useEditor((s) => s.sel);
  const [, bump] = useState(0);
  useEffect(() => subscribeStyleClip(() => bump((n) => n + 1)), []);
  const clip = styleClip();
  const notify = useUI((s) => s.notify);
  const has = sel.nodes.length > 0 || sel.edges.length > 0;

  return (
    <Row>
      <Button
        small
        disabled={!has}
        title="Copy this object's resolved style (Ctrl+Alt+C)"
        onClick={() => {
          const c = copyStyle();
          notify(c ? `Style copied from ${c.from}` : 'Nothing selected');
        }}
      >
        Copy style
      </Button>
      <Button
        small
        disabled={!canPasteStyle()}
        title={clip ? `Paste the style copied from ${clip.from} (Ctrl+Alt+V)` : 'Copy a style first'}
        onClick={() => {
          const n = pasteStyle();
          notify(n ? `Style pasted onto ${n} object${n === 1 ? '' : 's'}` : 'Nothing to paste onto');
        }}
      >
        Paste style
      </Button>
      {clip ? <span className="hint grow">clipboard: {clip.target} · {clip.from}</span> : null}
    </Row>
  );
}

// ───────────────────────────────────────────────── 4 · named styles
function Swatch({ entry, theme }: { entry: NamedStyleEntry; theme: Theme }): JSX.Element {
  if (entry.target === 'edge') {
    const s: EdgeStyle = theme.edge[entry.key] ?? {};
    return (
      <svg className="ns-sw" viewBox="0 0 34 20" aria-hidden>
        <line x1="3" y1="10" x2="31" y2="10" stroke={s.stroke ?? '#456079'}
              strokeWidth={s.strokeWidth ?? 2}
              strokeDasharray={s.strokeStyle === 'dashed' ? '5 3' : s.strokeStyle === 'dotted' ? '2 3' : undefined} />
      </svg>
    );
  }
  const s: NodeStyle = theme.node[entry.key] ?? {};
  return (
    <svg className="ns-sw" viewBox="0 0 34 20" aria-hidden>
      <rect x="1.5" y="1.5" width="31" height="17" rx={Math.min(8, s.radius ?? 6)}
            fill={s.fill ?? '#fff'} stroke={s.stroke ?? '#ccc'} strokeWidth={s.strokeWidth ?? 1.4} />
      <text x="17" y="14" textAnchor="middle" fontSize="10"
            fontFamily={s.fontFamily} fontWeight={s.fontWeight ?? 700}
            fill={s.color ?? '#0B1F3A'}>Aa</text>
    </svg>
  );
}

export function NamedStylesSection(): JSX.Element {
  const doc = useEditor((s) => s.doc);
  const sel = useEditor((s) => s.sel);
  const notify = useUI((s) => s.notify);
  const confirm = useUI((s) => s.confirm);
  const promptUI = useUI((s) => s.prompt);
  const [name, setName] = useState('');
  const list = listNamedStyles(doc);
  const hasSel = sel.nodes.length > 0 || sel.edges.length > 0;

  const create = () => {
    const key = createNamedStyle(name || 'New style');
    if (!key) { notify('Select a node or connector first'); return; }
    notify(`Style “${name || 'New style'}” created`);
    setName('');
  };

  return (
    <Section title="Named styles">
      <Row>
        <input
          className="inp"
          type="text"
          value={name}
          placeholder="New style name"
          data-testid="named-style-name"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') create(); }}
        />
        <Button small disabled={!hasSel} title="Capture the selection's look as a named style" onClick={create}>
          Create
        </Button>
      </Row>
      {!list.length ? (
        <p className="hint">No named styles yet. Select something you like and create one.</p>
      ) : (
        <ul className="ns-list">
          {list.map((e) => (
            <li key={e.key} className="ns-row" data-style-key={e.key}>
              <Swatch entry={e} theme={doc.theme} />
              <span className="ns-name" title={`${e.key} · used by ${usageCount(doc, e)}`}>{e.name}</span>
              <span className="ns-count">{usageCount(doc, e)}</span>
              <span className="ns-btns">
                <button type="button" className="ns-btn" title="Apply to the selection"
                        data-apply={e.key}
                        onClick={() => notify(applyNamedStyle(e.key) ? `Applied “${e.name}”` : 'Nothing to apply it to')}>
                  Apply
                </button>
                <button type="button" className="ns-btn" title="Redefine from the selection — everything using it restyles"
                        onClick={() => notify(updateNamedStyle(e.key) ? `“${e.name}” updated` : 'Select a matching object first')}>
                  Update
                </button>
                <button type="button" className="ns-btn" title="Rename"
                        onClick={() => { void promptUI('Rename style', 'New name', e.name).then((v) => { if (v) renameNamedStyle(e.key, v); }); }}>
                  Rename
                </button>
                <button type="button" className="ns-btn danger" title="Delete"
                        onClick={() => {
                          void confirm('Delete style', `Delete “${e.name}”? Objects using it fall back to their shape default.`, 'Delete')
                            .then((ok) => { if (ok) deleteNamedStyle(e.key); });
                        }}>
                  Delete
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

// ───────────────────────────────────────────────── 5 · theme editor
function ThemePreview({ theme }: { theme: Theme }): JSX.Element {
  const kinds = ['process', 'decision', 'start', 'note'];
  return (
    <svg className="th-prev" viewBox="0 0 260 46" role="img" aria-label="Theme preview">
      <rect x="0" y="0" width="260" height="46" fill={theme.canvasBg} />
      {kinds.map((k, i) => {
        const s = theme.node[k] ?? {};
        return (
          <g key={k}>
            <rect x={8 + i * 63} y="9" width="55" height="28" rx={Math.min(10, s.radius ?? 8)}
                  fill={s.fill ?? '#fff'} stroke={s.stroke ?? '#ccc'} strokeWidth={s.strokeWidth ?? 1.4} />
            <text x={35.5 + i * 63} y="27" textAnchor="middle" fontSize="9.5"
                  fontWeight={s.fontWeight ?? 700} fill={s.color ?? '#0B1F3A'}>{k}</text>
          </g>
        );
      })}
      <line x1="8" y1="42" x2="252" y2="42" stroke={theme.edge.default?.stroke ?? '#456079'}
            strokeWidth={theme.edge.default?.strokeWidth ?? 2} />
    </svg>
  );
}

export function ThemeSection(): JSX.Element {
  const doc = useEditor((s) => s.doc);
  const mutate = useEditor((s) => s.mutate);
  const notify = useUI((s) => s.notify);
  const [kind, setKind] = useState('process');
  const st: NodeStyle = doc.theme.node[kind] ?? {};

  const patchKind = (patch: Partial<NodeStyle>, label: string) => {
    mutate(label, (d) => {
      d.theme.node[kind] = { ...(d.theme.node[kind] ?? {}), ...patch };
    });
  };

  // "Theme" alone was one of three unrelated things a user could read as
  // light/dark mode; this one is the *document's* palette and travels with the
  // file, so the heading says so.
  return (
    <Section title="Document palette">
      {/* How heavily the document draws (M15): independent of the palette
          below, one undo step, and carried in the file */}
      <Field label="Style" wide>
        <SelectInput
          value={presetOf(doc.theme)}
          options={STYLE_PRESETS.map((p) => ({ value: p.id, label: p.name }))}
          title="Technical: hairline lines, small type, no shadows. Classic: the original heavier look"
          onChange={(v) => {
            applyStylePreset(v as 'technical' | 'classic');
            notify(`Style · ${STYLE_PRESETS.find((p) => p.id === v)?.name ?? v}`);
          }}
        />
      </Field>
      <p className="hint">{STYLE_PRESETS.find((p) => p.id === presetOf(doc.theme))?.blurb}</p>
      <Field label="Frame titles" wide>
        <SelectInput
          value={frameCapsOf(doc.theme) ? 'caps' : 'written'}
          options={[{ value: 'written', label: 'As written' }, { value: 'caps', label: 'SMALL CAPITALS' }]}
          title="Frame and section titles as written, or small upper-case letter-spaced capitals"
          onChange={(v) => applyFrameCaps(v === 'caps')}
        />
      </Field>
      {/* Technical option: connectors styled by meaning (engine/semanticEdges.ts) */}
      {presetOf(doc.theme) === 'technical' ? (
        <Field label="Connectors" wide>
          <SelectInput
            value={semanticEdgesOn(doc.theme) ? 'meaning' : 'drawn'}
            options={[{ value: 'drawn', label: 'As drawn' }, { value: 'meaning', label: 'By meaning' }]}
            title="By meaning: returns, retries and async calls dashed, API and external calls in the link colour, the headline path in the accent"
            onChange={(v) => applySemanticEdgeStyle(v === 'meaning')}
          />
        </Field>
      ) : null}
      <Field label="Preset" wide>
        <SelectInput
          value={BUILT_IN_THEMES.some((t) => t.id === paletteIdOf(doc.theme)) ? paletteIdOf(doc.theme) : undefined}
          options={BUILT_IN_THEMES.map((t) => ({ value: t.id, label: t.name }))}
          placeholder="Custom"
          title="Swap the whole palette; your named styles are carried across"
          onChange={(v) => { applyTheme(v); notify('Theme applied'); }}
        />
      </Field>
      {THEME_BLURBS[doc.theme.id] ? <p className="hint">{THEME_BLURBS[doc.theme.id]}</p> : null}
      <ThemePreview theme={doc.theme} />
      <Row>
        <Field label="Canvas">
          <ColorInput value={doc.theme.canvasBg}
                      onChange={(v) => mutate('Canvas colour', (d) => { d.theme.canvasBg = v; })} />
        </Field>
        <Field label="Grid">
          <ColorInput value={doc.theme.gridColor}
                      onChange={(v) => mutate('Grid colour', (d) => { d.theme.gridColor = v; })} />
        </Field>
      </Row>
      <Field label="Palette" wide>
        <span className="th-pal">
          {doc.theme.palette.map((c, i) => (
            <input key={i} type="color" className="th-swatch" value={/^#[0-9a-f]{6}$/i.test(c) ? c : '#ffffff'}
                   title={`Palette ${i + 1}`}
                   onChange={(e) => mutate('Palette', (d) => { d.theme.palette[i] = e.target.value; })} />
          ))}
        </span>
      </Field>

      <Field label="Defaults for" wide>
        <SelectInput value={kind} options={NODE_KEYS} onChange={setKind} />
      </Field>
      <Row>
        <Field label="Fill">
          <ColorInput value={st.fill} onChange={(v) => patchKind({ fill: v }, 'Theme fill')} />
        </Field>
        <Field label="Stroke">
          <ColorInput value={st.stroke} onChange={(v) => patchKind({ stroke: v }, 'Theme stroke')} />
        </Field>
      </Row>
      <Row>
        <Field label="Text">
          <ColorInput value={st.color} onChange={(v) => patchKind({ color: v }, 'Theme text colour')} />
        </Field>
        <Field label="Size">
          <NumInput value={st.fontSize} min={4} step={0.5}
                    onCommit={(v) => patchKind({ fontSize: v }, 'Theme font size')} />
        </Field>
      </Row>
      <Row>
        <Button small title={`Restore the reference ${THEME.name} palette and defaults`}
                onClick={() => { resetTheme(); notify(`Theme reset to ${THEME.name}`); }}>
          Reset to {THEME.name}
        </Button>
      </Row>
    </Section>
  );
}

/** Everything the node inspector adds, in order. */
export function NodeStyleSections({ ids }: { ids: ID[] }): JSX.Element {
  return (
    <>
      <LabelPlacementSection ids={ids} />
      <TypographySection ids={ids} />
      <Section title="Format painter">
        <FormatPainterRow />
        <p className="hint">Copies fill, stroke, typography and label placement — never geometry or text.</p>
      </Section>
      <NamedStylesSection />
    </>
  );
}

/** What the edge inspector adds. */
export function EdgeStyleSections({ ids }: { ids: ID[] }): JSX.Element {
  const doc = useEditor((s) => s.doc);
  const edges = ids.map((i) => doc.edges[i]).filter(Boolean) as DEdge[];
  return (
    <>
      <Section title="Format painter">
        <FormatPainterRow />
        <p className="hint">
          {edges.length} connector{edges.length === 1 ? '' : 's'} selected · paste applies to connectors only.
        </p>
      </Section>
      <NamedStylesSection />
    </>
  );
}
