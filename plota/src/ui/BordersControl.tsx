/**
 * Side borders — the control that makes `NodeStyle.borders` reachable.
 *
 * ### Why this file exists
 *
 * The accent edge shipped complete and invisible. `src/style/borderGeometry.ts`
 * is pure and shared, `src/canvas/NodeView.tsx` and `src/io/exportSvg.ts` both
 * paint from it, `tests/borderParity.test.mjs` holds them to 0 mismatches over
 * 160 variants, and `src/io/serialize.ts` round-trips the property. And yet:
 *
 *     grep -rn "\.borders" src/ui src/style/StyleSections.tsx   →  0 hits
 *
 * No control anywhere could create one. That is the same defect as the
 * gradient — a finished engine with no way in — and it is exactly what the user
 * reported: *"adding a side border to a shape and all is not present but in the
 * bundled figures it has been used"*. The figures use it because two stencils
 * (`calloutDecor`, `phaseCardDecor`) hard-wire their own private copy of the
 * bar; nothing a user draws could have one.
 *
 * ### The split, same as `FillControl.tsx`
 *
 * Every decision lives in `ui/inspectorModel.ts` — `readBorders`,
 * `bordersPatch`, `setBorderSide`, `toggleBorderSide`, `setAllSides`,
 * `uniformSide`, `bordersSupported`, `ACCENT_LEFT` — where
 * `tests/inspectorModel.test.mjs` reaches it with no browser and no bundler.
 * This file is presentation: the box glyph, the fields, the disabled state.
 *
 * ### The disabled state is a feature, not a fallback
 *
 * `borderSegments` draws an accent only on an axis-aligned (optionally rounded)
 * rectangle, decided by parsing the outline the renderer is about to paint.
 * On a `decision`, an `ellipse`, a `store`, a `data`, a `note` or a `cloud` it
 * returns `[]`. If the control accepted the edit anyway, the user would set a
 * left border and see nothing change — *the very complaint this whole change is
 * answering*, reproduced one level down. So the control asks
 * `bordersSupported()` (which calls the same `shapePath` → `rectOutline` pair
 * the renderer does, not a hand-kept list of kinds), disables itself, and says
 * why in words.
 *
 * Nothing here has been seen rendered: `node_modules` is empty in this
 * environment, so every visual claim below is reasoning from the existing
 * `styles.css` tokens and the sibling controls, not observation.
 */
import { useState } from 'react';
import type { JSX } from 'react';
import type { BorderSide, BorderSideKey, LineStyle } from '../engine/types';
import { BORDER_SIDES } from '../engine/types';
import { Button, Check, ColorInput, Field, NumInput, Row, SelectInput } from './bits';
import type { Option } from './bits';
import {
  ACCENT_LEFT, ACCENT_LEFT_LABEL, BORDER_LINE_STYLES, BORDER_NEW_WIDTH,
  bordersSummary, litSides, setAllSides, setBorderSide, toggleBorderSide, unifySides, uniformSide,
} from './inspectorModel';
import type { BordersValue } from './inspectorModel';

const LINE_STYLE_OPTIONS: Option[] = BORDER_LINE_STYLES.map((o) => ({ value: o.value, label: o.label }));

const SIDE_LABEL: Record<BorderSideKey, string> = {
  top: 'Top', right: 'Right', bottom: 'Bottom', left: 'Left',
};

// The glyph is a 44x32 box drawn as four separate clickable edges rather than
// one <rect> with four hit areas: an edge that is lit has to be *drawn* thicker
// and in its own colour, which a single rect cannot do, and a real element per
// side gives each one its own button semantics for free.
const GLYPH_W = 44, GLYPH_H = 32, INSET = 4;
const EDGE: Record<BorderSideKey, { x: number; y: number; w: number; h: number }> = {
  top: { x: INSET, y: INSET, w: GLYPH_W - INSET * 2, h: 3 },
  bottom: { x: INSET, y: GLYPH_H - INSET - 3, w: GLYPH_W - INSET * 2, h: 3 },
  left: { x: INSET, y: INSET, w: 3, h: GLYPH_H - INSET * 2 },
  right: { x: GLYPH_W - INSET - 3, y: INSET, w: 3, h: GLYPH_H - INSET * 2 },
};

/** The four-way picker: a box whose edges light up, each one a toggle. */
function SidePicker({
  value, ink, onToggle,
}: { value: BordersValue; ink: string; onToggle: (s: BorderSideKey) => void }): JSX.Element {
  return (
    <svg
      className="bord-glyph"
      width={GLYPH_W}
      height={GLYPH_H}
      viewBox={`0 0 ${GLYPH_W} ${GLYPH_H}`}
      role="group"
      // the whole value in one line, so hovering the glyph answers "what is on
      // this shape" without reading four field rows
      aria-label={`Side borders: ${bordersSummary(value)}`}
    >
      <title>{bordersSummary(value)}</title>
      <rect
        x={INSET} y={INSET} width={GLYPH_W - INSET * 2} height={GLYPH_H - INSET * 2}
        rx={2} fill="none" stroke="currentColor" strokeOpacity={0.35} strokeWidth={1}
      />
      {BORDER_SIDES.map((s) => {
        const on = value[s] !== undefined;
        const e = EDGE[s];
        return (
          <g key={s} role="button" tabIndex={0}
            aria-label={`${SIDE_LABEL[s]} border`}
            aria-pressed={on}
            className={'bord-edge' + (on ? ' on' : '')}
            onClick={() => onToggle(s)}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onToggle(s); }
            }}
          >
            <title>{`${SIDE_LABEL[s]} border`}</title>
            {/* an invisible, generous hit area — a 3 px bar is not a click target */}
            <rect
              x={e.w > e.h ? 0 : e.x - 4} y={e.h > e.w ? 0 : e.y - 4}
              width={e.w > e.h ? GLYPH_W : e.w + 8} height={e.h > e.w ? GLYPH_H : e.h + 8}
              fill="transparent"
            />
            <rect
              x={e.x} y={e.y} width={e.w} height={e.h} rx={1}
              fill={on ? (value[s]?.color ?? ink) : 'currentColor'}
              fillOpacity={on ? 1 : 0.18}
            />
          </g>
        );
      })}
    </svg>
  );
}

/** width / colour / line style for one side — or, when linked, for all lit sides. */
function SideFields({
  label, side, ink, onPatch,
}: {
  label: string; side: BorderSide; ink: string | undefined;
  onPatch: (p: Partial<BorderSide>) => void;
}): JSX.Element {
  return (
    <div className="bord-side">
      <Row>
        <Field label={`${label} width`}>
          <NumInput
            value={side.width ?? BORDER_NEW_WIDTH}
            min={0}
            max={200}
            step={0.5}
            title="Pixels, drawn inside the outline. 0 removes this side."
            onCommit={(v) => onPatch({ width: v })}
          />
        </Field>
        <Field label="Style">
          <SelectInput
            value={side.style ?? 'solid'}
            options={LINE_STYLE_OPTIONS}
            onChange={(v) => onPatch({ style: v as LineStyle })}
          />
        </Field>
      </Row>
      <Field label="Colour" wide>
        <ColorInput
          value={side.color}
          fallback={ink}
          title="Blank follows the shape's own stroke colour"
          onChange={(v) => onPatch({ color: v })}
          onClear={() => onPatch({ color: '' })}
        />
      </Field>
    </div>
  );
}

export function BordersControl({
  value, ink, mixed, disabledReason, onChange,
}: {
  value: BordersValue;
  /** the node's resolved `stroke` — what a side with no colour of its own paints */
  ink: string | undefined;
  /** the selection disagrees about `borders`, so the value shown is the first node's */
  mixed?: boolean;
  /** set when the shape cannot carry side borders; the control disables and says this */
  disabledReason?: string;
  onChange: (v: BordersValue) => void;
}): JSX.Element {
  const lit = litSides(value);
  const uniform = uniformSide(value);
  // View state, not document state: whether the fields edit every lit side at
  // once. It starts linked when the sides already agree, which is the common
  // case (one side, or four matching ones).
  const [linked, setLinked] = useState(true);
  const together = linked && uniform !== undefined && lit.length > 1;

  if (disabledReason) {
    return (
      <div className="bordc is-off">
        <Row>
          <SidePicker value={{}} ink={ink ?? 'currentColor'} onToggle={() => {}} />
          <span className="hint">{disabledReason}</span>
        </Row>
      </div>
    );
  }

  const patchAll = (p: Partial<BorderSide>) => {
    let next = value;
    for (const s of lit) next = setBorderSide(next, s, p);
    onChange(next);
  };

  return (
    <div className="bordc">
      <Row>
        <SidePicker value={value} ink={ink ?? '#0F4C81'} onToggle={(s) => onChange(toggleBorderSide(value, s))} />
        <span className="bordc-btns">
          <Button small title="An accent on all four edges" onClick={() => onChange(setAllSides(value, true))}>All</Button>
          <Button small title="Remove every side border" onClick={() => onChange(setAllSides(value, false))}>None</Button>
        </span>
      </Row>

      {mixed ? (
        <p className="hint">The selection differs; showing the first shape. Any change below applies to all of them.</p>
      ) : null}

      {/* The house style, one press. This exact combination — 3 px, #0F4C81,
          left — is what `calloutDecor` and `phaseCardDecor` hard-wire and what
          the bug report is asking for, so it is a button and not a recipe. */}
      <Row wrap>
        <Button small title="The Plota accent edge: a 3 px #0F4C81 bar down the left side" onClick={() => onChange(ACCENT_LEFT)}>
          {ACCENT_LEFT_LABEL}
        </Button>
      </Row>

      {!lit.length ? (
        <p className="hint">No accent. Click an edge of the box, or press a preset.</p>
      ) : null}

      {lit.length > 1 ? (
        <Check
          checked={together}
          label="Same on all sides"
          onChange={(v) => {
            setLinked(v);
            // Ticking it has to *make* them the same, not merely promise to:
            // the fields below would otherwise show one side's numbers while
            // the others kept theirs. `unifySides` replaces rather than merges,
            // so a side that names no colour of its own clears the others' too.
            if (v && !uniform) onChange(unifySides(value));
          }}
        />
      ) : null}

      {together ? (
        <SideFields label="Border" side={uniform as BorderSide} ink={ink} onPatch={patchAll} />
      ) : (
        lit.map((s) => (
          <SideFields
            key={s}
            label={SIDE_LABEL[s]}
            side={value[s] as BorderSide}
            ink={ink}
            onPatch={(p) => onChange(setBorderSide(value, s, p))}
          />
        ))
      )}
    </div>
  );
}
