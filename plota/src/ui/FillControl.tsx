/**
 * Fill — one control for the whole decision.
 *
 * ### Why this replaces three widgets
 *
 * `NodeStyle` spells a node's interior with four properties (`fill`,
 * `fillGradient`, `fillFlat`, `fillOpacity`) that encode *one* mutually
 * exclusive choice: inherit the theme, paint nothing, paint a colour, or paint
 * a gradient. The old panel modelled that as a `ColorInput`, a separate
 * "no fill" chip and a separate opacity slider — three widgets, three of the
 * four states, and **no widget at all for the fourth**. That is how
 * `colour/gradient.ts` — a complete implementation with canvas/export parity
 * tests — ended up with `grep -rn fillGradient src/ui src/style` returning
 * zero hits, and why the user reported "i do not see options for gradient fill".
 *
 * The state machine lives in `ui/inspectorModel.ts` (`FillValue`, `readFill`,
 * `fillPatch`, `changeFillKind`) where `tests/inspectorModel.test.mjs` can
 * reach it without a browser. This file is only the rendering of it, using the
 * existing `bits.tsx` primitives and the existing CSS tokens.
 *
 * Two details that are decisions, not incidentals:
 *   • switching kind carries the colour across — flat → gradient seeds the
 *     first stop with the colour the shape already had, gradient → flat keeps
 *     `flatten()`'s *area-weighted* mean, which is the colour it read as;
 *   • the flattened fallback is shown, not hidden. It is what draw.io export,
 *     the contrast lint and every menu swatch will use, so a gradient whose
 *     mean is illegible should be visible as such while it is being authored.
 *
 * ### Why this is now the app's ONLY gradient editor
 *
 * The grep above covered `src/ui` and `src/style` only, and `src/colour` was
 * outside it: `colour/feature.tsx` already shipped a gradient section on the
 * Colour tab, so the app ended up with two gradient editors in the same right
 * rail. That one could express exactly two stops of one base colour
 * (`buildGradient()` returns two stops for every preset) and kept its state in
 * local `useState` seeded from the theme, so it could not show back the
 * gradient a selected shape already carried. This one reads the selection
 * through `readFill()` and edits stops individually, and `node.fill` is the
 * single control `tests/inspectorModel.test.mjs` holds responsible for
 * `fillGradient`/`fillFlat`. So the Colour tab's editor was deleted, its four
 * presets moved here as quick starts, and the Colour tab now points at this
 * control instead of competing with it.
 */
import type { JSX } from 'react';
import type { Gradient } from '../engine/types';
import { Button, ColorInput, Field, NumInput, Row, SelectInput } from './bits';
import type { Option } from './bits';
import { Icon } from './icons';
import {
  FILL_KINDS, addStop, changeFillKind, gradientPreviewCss, removeStop, setStop,
} from './inspectorModel';
import type { FillValue } from './inspectorModel';
import { flatten } from '../colour/gradient';
import { buildGradient, GRADIENT_PRESETS } from '../colour/gradientPresets';

const GRADIENT_TYPES: Option[] = [
  { value: 'linear', label: 'Linear' },
  { value: 'radial', label: 'Radial' },
];

function GradientEditor({ g, onChange }: { g: Gradient; onChange: (g: Gradient) => void }): JSX.Element {
  const flat = flatten(g);
  return (
    <div className="fillc-grad">
      <div
        className="fillc-preview"
        style={{ background: gradientPreviewCss(g) }}
        title="What the canvas and the SVG export both paint — they read the same paint server"
      />
      <Row>
        <Field label="Type">
          <SelectInput
            value={g.type}
            options={GRADIENT_TYPES}
            onChange={(v) => onChange(v === 'radial'
              ? { type: 'radial', cx: 0.5, cy: 0.5, r: 0.72, stops: g.stops }
              : { type: 'linear', angle: 90, stops: g.stops })}
          />
        </Field>
        {g.type === 'linear' ? (
          <Field label="Angle">
            <NumInput
              value={g.angle ?? 90}
              min={0}
              max={359}
              step={15}
              title="0° paints left to right, 90° top to bottom — the SVG convention, anchored at the shape's centre so it does not shift on resize"
              onCommit={(v) => onChange({ ...g, angle: v })}
            />
          </Field>
        ) : (
          <Field label="Radius">
            <NumInput
              value={g.r ?? 0.72}
              min={0.05}
              max={2}
              step={0.05}
              title="Radius in bounding-box units"
              onCommit={(v) => onChange({ ...g, r: v })}
            />
          </Field>
        )}
      </Row>
      {g.type === 'radial' ? (
        <Row>
          <Field label="Centre X">
            <NumInput value={g.cx ?? 0.5} min={0} max={1} step={0.05} onCommit={(v) => onChange({ ...g, cx: v })} />
          </Field>
          <Field label="Centre Y">
            <NumInput value={g.cy ?? 0.5} min={0} max={1} step={0.05} onCommit={(v) => onChange({ ...g, cy: v })} />
          </Field>
        </Row>
      ) : null}
      {/* The four guardrail-safe presets, which used to be the whole of the
          Colour tab's gradient section — kept as quick starts because they are
          the only generators here that clamp both ends into one legibility
          band (`colour/gradientPresets.ts`). They seed from `flatten(g)`, the
          gradient's own area-weighted mean, so pressing one re-ramps the
          colour already on the shape instead of jumping to an unrelated
          default. Everything below is then editable stop by stop, which is
          what the presets alone could never express: `buildGradient()` returns
          exactly two stops, always. */}
      <Row wrap>
        {GRADIENT_PRESETS.map((pr) => (
          <Button key={pr.id} small title={pr.hint} onClick={() => onChange(buildGradient(flat, pr.id))}>
            {pr.label}
          </Button>
        ))}
      </Row>
      <div className="fillc-stops">
        {g.stops.map((s, i) => (
          <div className="fillc-stop" key={`${i}-${s.offset}`}>
            <ColorInput value={s.color} onChange={(v) => onChange(setStop(g, i, { color: v }))} />
            <input
              type="range"
              className="tf-range"
              min={0}
              max={100}
              step={1}
              value={Math.round(s.offset * 100)}
              aria-label={`Stop ${i + 1} position`}
              onChange={(e) => onChange(setStop(g, i, { offset: Number(e.target.value) / 100 }))}
            />
            <span className="tf-val">{Math.round(s.offset * 100)}%</span>
            <button
              type="button"
              className="mini"
              title={g.stops.length <= 2 ? 'A gradient needs two stops' : 'Remove this stop'}
              disabled={g.stops.length <= 2}
              onClick={() => onChange(removeStop(g, i))}
            >
              <Icon name="close" size={11} />
            </button>
          </div>
        ))}
      </div>
      <Row>
        <Button small title="Add a stop in the middle, coloured with what is already painted there" onClick={() => onChange(addStop(g, 0.5))}>
          Add stop
        </Button>
        <span className="fillc-flat" title="The area-weighted mean this gradient degrades to — used by the draw.io export, the contrast lint and every swatch">
          <span className="fillc-chip" style={{ background: flat }} />
          <em>flattens to {flat}</em>
        </span>
      </Row>
    </div>
  );
}

export function FillControl({
  value, themeFill, onChange,
}: {
  value: FillValue;
  /** what the theme paints when the override is cleared — the `theme` swatch */
  themeFill: string | undefined;
  onChange: (v: FillValue) => void;
}): JSX.Element {
  const opacity = value.kind === 'flat' || value.kind === 'gradient' ? value.opacity : 1;
  const setOpacity = (a: number) => {
    if (value.kind === 'flat' || value.kind === 'gradient') onChange({ ...value, opacity: a });
  };

  return (
    <div className="fillc">
      <div className="seg" role="radiogroup" aria-label="Fill type">
        {FILL_KINDS.map((k) => (
          <button
            key={k.value}
            type="button"
            role="radio"
            aria-checked={value.kind === k.value}
            className={'seg-b' + (value.kind === k.value ? ' on' : '')}
            onClick={() => onChange(changeFillKind(value, k.value, themeFill ?? '#2A7DE1'))}
          >
            {k.label}
          </button>
        ))}
      </div>

      {value.kind === 'theme' ? (
        <p className="hint">
          Following the theme{themeFill ? <> — <span className="fillc-chip" style={{ background: themeFill }} /> {themeFill}</> : null}.
        </p>
      ) : null}

      {value.kind === 'none' ? (
        <p className="hint">No interior at all; whatever is behind the shape shows through. The border and label stay.</p>
      ) : null}

      {value.kind === 'flat' ? (
        <Field label="Colour" wide>
          <ColorInput
            value={value.color}
            fallback={themeFill}
            onChange={(v) => onChange({ ...value, color: v })}
          />
        </Field>
      ) : null}

      {value.kind === 'gradient' ? (
        <GradientEditor g={value.gradient} onChange={(g) => onChange({ ...value, gradient: g })} />
      ) : null}

      {value.kind === 'flat' || value.kind === 'gradient' ? (
        // transparency belongs with the fill it applies to — it fades only the
        // interior, never the border or the label (see colour/transparency.ts)
        <Field label="Opacity" wide>
          <span className="tf-inline">
            <input
              type="range"
              className="tf-range"
              min={0}
              max={100}
              step={5}
              value={Math.round(opacity * 100)}
              aria-label="Fill opacity"
              title="How much of the fill lands on the page — the border and label stay solid"
              onChange={(e) => setOpacity(Number(e.target.value) / 100)}
            />
            <span className="tf-val">{Math.round(opacity * 100)}%</span>
          </span>
        </Field>
      ) : null}
    </div>
  );
}
