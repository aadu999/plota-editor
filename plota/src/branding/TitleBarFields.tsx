/**
 * The title bar's colour control, shared by the Branding panel (session-wide)
 * and the Inspector's Document section (this diagram only).
 *
 * One component for both so the two can never drift, and so the *derived* ink
 * is visible where the colour is chosen: the preview strip below the swatches
 * is drawn with the very gradient and the very three inks the canvas and the
 * exporter will use (`branding/titleBar.ts`), so an unreadable choice shows
 * itself before it reaches the page.
 *
 * `null` means "no paint" — the house navy. Touching a swatch materialises the
 * house paint first, so the two-stop editor always has something to edit and
 * the first click never changes anything the user did not ask for.
 */
import type { JSX } from 'react';
import { Button, ColorInput, Field, Row } from '../ui/bits';
import type { TitleBarPaint } from './titleBar';
import { HOUSE_TITLE_BAR, titleBarInks, titleBarStops } from './titleBar';
import './titleBar.css';

export function TitleBarPreview({ paint }: { paint: TitleBarPaint }): JSX.Element {
  const ink = titleBarInks(paint);
  const css = titleBarStops(paint).map(([off, c]) => `${c} ${Math.round(off * 100)}%`).join(', ');
  return (
    <div className="tbar-prev" style={{ background: `linear-gradient(100deg, ${css})` }}>
      <span className="tbar-kick" style={{ color: ink.kicker }}>KICKER</span>
      <span className="tbar-ttl" style={{ color: ink.title }}>Title</span>
      <span className="tbar-badge" style={{ color: ink.badge, borderColor: ink.pill }}>BADGE</span>
    </div>
  );
}

export function TitleBarFields({
  paint, onChange,
}: { paint: TitleBarPaint | null; onChange: (p: TitleBarPaint | null) => void }): JSX.Element {
  const shown = paint ?? HOUSE_TITLE_BAR;
  const set = (patch: Partial<TitleBarPaint>): void => onChange({ ...shown, ...patch });
  return (
    <>
      <TitleBarPreview paint={shown} />
      <Row>
        <Field label="Bar from">
          <ColorInput value={shown.from} onChange={(v) => set({ from: v })} title="Left end of the title bar" />
        </Field>
        <Field label="Bar to">
          <ColorInput value={shown.to} onChange={(v) => set({ to: v })} title="Right end of the title bar" />
        </Field>
      </Row>
      <Field label="Title ink" wide>
        <ColorInput
          value={paint?.ink}
          fallback={titleBarInks(shown).title}
          title="Leave empty to derive a readable ink from the bar"
          onChange={(v) => set({ ink: v })}
          onClear={paint?.ink ? () => {
            const { ink: _drop, ...rest } = shown;
            onChange(rest);
          } : undefined}
        />
      </Field>
      <Row>
        <Button
          small
          disabled={!paint}
          title="Back to the house navy every diagram starts with"
          onClick={() => onChange(null)}
        >
          Default bar
        </Button>
      </Row>
    </>
  );
}
