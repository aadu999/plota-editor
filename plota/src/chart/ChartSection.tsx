/**
 * The Inspector's chart editor: everything about a selected chart, in the
 * right panel, as collapsible groups —
 *  - Data: title, subtitle, unit, the data grid (paste CSV/TSV, import a
 *    .csv, add/remove rows and series; Expand opens a larger editor)
 *  - Type & style: the type switcher, design preset, palette, legend,
 *    value labels and the toggles that fit the type
 *  - Annotations: target / average lines, max / min / point pins, bands, callouts
 *  - Motion: entry, duration, easing, stagger, story, Play, still
 *
 * The left rail's Charts panel is only the gallery for inserting charts; its
 * Edit button and every insert land here (`focus.ts`).
 */
import { useEffect, useRef } from 'react';
import type { JSX, RefObject } from 'react';
import type { DNode } from '../engine/types';
import { Field, Row, Section, SelectInput, TextInput, Toggle } from '../ui/bits';
import { Icon } from '../ui/icons';
import type { ChartSpec, ChartType } from './types';
import { SAMPLE_CHART } from './data';
import { chartTypeOf } from './format';
import { TYPE_LABEL } from './labels';
import { setChartSpec } from './actions';
import { playChart } from './motion';
import { onChartEditorFocus, takePendingChartFocus, clearPendingChartFocus, type ChartFocusRequest } from './focus';
import {
  AnnotationsEditor, ChartTypePicker, DataEditor, MotionControls, Palettes, PresetChips, useChartCss,
} from './ChartEditor';

export function ChartSection({ node }: { node: DNode }): JSX.Element {
  useChartCss();
  const spec: ChartSpec = node.chart ?? SAMPLE_CHART;
  const type = chartTypeOf(spec);
  const set = (patch: Partial<ChartSpec>, label = 'Edit chart') => setChartSpec(node.id, patch, label);
  const tri = (v: boolean | undefined) => (v === undefined ? 'auto' : v ? 'on' : 'off');
  const fromTri = (v: string) => (v === 'auto' ? undefined : v === 'on');
  const box = useRef<HTMLDivElement>(null);
  useChartFocus(node.id, box);
  const notes = spec.annotations?.length ?? 0;
  const still = spec.animation === false;
  const play = (
    <button type="button" className="mini" title="Play the chart's entry" aria-label="Play the chart's entry" disabled={still}
            onClick={() => playChart(node.id)}>
      <Icon name="play" size={11} />
    </button>
  );

  return (
    <div ref={box} className="ce" data-chart-editor={node.id} tabIndex={-1} style={{ outline: 'none', borderRadius: 10 }}>
      <Section title="Data" right={play}>
        <div className="prop-grid" style={{ marginBottom: 6 }}>
          <div className="prop-full">
            <Field label="Title" wide>
              <TextInput value={node.text ?? spec.title ?? ''} onCommit={(v) => set({ title: v || undefined }, 'Chart title')}
                         placeholder="A sentence that states the finding" />
            </Field>
          </div>
          <div className="prop-half">
            <Field label="Subtitle">
              <TextInput value={spec.subtitle ?? ''} onCommit={(v) => set({ subtitle: v || undefined }, 'Chart subtitle')} placeholder="Units, source" />
            </Field>
          </div>
          <div className="prop-half">
            <Field label="Unit">
              <TextInput value={spec.unit ?? ''} onCommit={(v) => set({ unit: v.trim() || undefined }, 'Chart unit')}
                         placeholder="% · ms · $" title="Values print with it: a currency is a prefix ($12), anything else a suffix (12%)" />
            </Field>
          </div>
        </div>
        <DataEditor node={node} spec={spec} />
      </Section>

      <Section title="Type & style">
        <div className="ce-cur"><b>{TYPE_LABEL[type]}</b> chart</div>
        <ChartTypePicker value={type} onPick={(t: ChartType) => set({ type: t }, 'Chart type')} />
        <span className="cp-label">Design</span>
        <PresetChips value={spec.preset ?? 'clean'} onPick={(p) => set({ preset: p === 'clean' ? undefined : p }, 'Chart design')} />
        <span className="cp-label">Palette</span>
        <Palettes spec={spec} onPick={(p) => set({ palette: p === 'theme' ? undefined : p as ChartSpec['palette'] }, 'Chart palette')} />
        <div className="prop-grid" style={{ marginTop: 8 }}>
          <div className="prop-half">
            <Field label="Legend">
              <SelectInput
                value={spec.legend === undefined ? 'auto' : spec.legend === false ? 'off' : spec.legend === true ? 'top' : spec.legend}
                options={['auto', 'top', 'bottom', 'right', 'off']}
                onChange={(v) => set({ legend: v === 'auto' ? undefined : v === 'off' ? false : v as 'top' | 'bottom' | 'right' }, 'Chart legend')}
              />
            </Field>
          </div>
          <div className="prop-half">
            <Field label="Value labels">
              <SelectInput value={tri(spec.labels)} options={['auto', 'on', 'off']} onChange={(v) => set({ labels: fromTri(v) }, 'Chart labels')} />
            </Field>
          </div>
        </div>
        <Row wrap>
          {['bar', 'line', 'area', 'combo'].includes(type) ? (
            <Toggle checked={spec.stacked === true} label="Stacked" title="Stack the series on each other" onChange={(v) => set({ stacked: v || undefined }, 'Stack chart')} />
          ) : null}
          {['bar', 'area', 'combo'].includes(type) ? (
            <Toggle checked={spec.stacked === 'percent'} label="100%" title="Stack each category to 100%" onChange={(v) => set({ stacked: v ? 'percent' : undefined }, 'Stack to 100%')} />
          ) : null}
          {['bar', 'waterfall'].includes(type) ? (
            <Toggle checked={spec.horizontal === true} label="Horizontal" title="Bars run sideways: long category names read better" onChange={(v) => set({ horizontal: v || undefined }, 'Horizontal chart')} />
          ) : null}
          {['line', 'area', 'combo'].includes(type) ? (
            <Toggle checked={spec.smooth !== false} label="Smooth" title="Curved lines through the points" onChange={(v) => set({ smooth: v ? undefined : false }, 'Smooth lines')} />
          ) : null}
        </Row>
      </Section>

      <Section title={notes ? `Annotations · ${notes}` : 'Annotations'} defaultOpen={notes > 0}>
        <AnnotationsEditor spec={spec} onChange={(list) => set({ annotations: list.length ? list : undefined }, 'Chart annotations')} />
      </Section>

      <Section title={still ? 'Motion · still' : 'Motion'} defaultOpen={false}>
        <MotionControls spec={spec} onChange={(a) => set({ animation: a }, 'Chart motion')} id={node.id} />
      </Section>
    </div>
  );
}

/** Scroll the editor into view (and focus it, from a button) when asked to edit this chart. */
function useChartFocus(id: string, box: RefObject<HTMLDivElement | null>): void {
  useEffect(() => {
    const run = (r: ChartFocusRequest) => {
      if (r.id !== id) return;
      clearPendingChartFocus(r);
      // after the Inspector has laid out (it may have just opened)
      requestAnimationFrame(() => {
        const el = box.current;
        if (!el) return;
        const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
        el.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
        el.classList.remove('ce-flash');
        void el.offsetWidth;
        el.classList.add('ce-flash');
        setTimeout(() => el.classList.remove('ce-flash'), 1200);
        if (r.focus) el.querySelector<HTMLElement>('.sect-t')?.focus({ preventScroll: true });
      });
    };
    const waiting = takePendingChartFocus(id);
    if (waiting) run(waiting);
    return onChartEditorFocus(run);
  }, [id, box]);
}
