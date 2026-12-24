/**
 * The Legend panel — the controls for an element that lives on the canvas.
 *
 * The panel itself draws nothing. Every switch here edits
 * `doc.meta.legendPanel`; `sync.ts` turns that plus the drawing into real
 * nodes. Renaming a row therefore renames the caption in the exported SVG, and
 * closing this panel changes nothing about the picture.
 */
import type { JSX } from 'react';
import { useEditor } from '../engine/store';
import { Button, Check, Empty, Field, IconButton, Section, TextInput, Toggle } from '../ui/bits';
import type { LegendConfig } from './derive';
import { deriveLegendEntries, legendConfig, visibleEntries } from './derive';

function edit(label: string, fn: (c: LegendConfig) => void): void {
  useEditor.getState().mutate(label, (d) => {
    const cfg = legendConfig(d);
    fn(cfg);
    if (!d.meta) d.meta = {};
    d.meta.legendPanel = cfg;
  });
}

export default function LegendPanel(): JSX.Element {
  const doc = useEditor((s) => s.doc);
  const cfg = legendConfig(doc);
  const all = deriveLegendEntries(doc);
  const shown = visibleEntries(doc, cfg);
  const order = shown.map((e) => e.key);

  const move = (key: string, delta: number): void => {
    const i = order.indexOf(key);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= order.length) return;
    const next = [...order];
    next.splice(j, 0, next.splice(i, 1)[0]);
    edit('Reorder legend', (c) => { c.order = next; });
  };

  return (
    <div className="palette">
      <div className="panel-scroll" data-panel="legend">
        <Section title="Live legend">
          <Field label="Show on the canvas" wide>
            <Toggle
              checked={cfg.enabled}
              onChange={(v) => edit(v ? 'Show legend' : 'Hide legend', (c) => { c.enabled = v; })}
              title="The legend is a real element of the diagram — it moves, it exports."
            />
          </Field>
          <Field label="Heading" wide>
            <TextInput value={cfg.title} onCommit={(v) => edit('Legend heading', (c) => { c.title = v || 'Legend'; })} />
          </Field>
          <p className="hint">
            Entries build themselves from what is on the page: one row per distinct
            shape style and per distinct connector style. Drag the panel on the canvas
            to move it — it exports exactly where you leave it.
          </p>
        </Section>

        <Section title={`Entries (${all.length})`}>
          {all.length === 0
            ? <Empty>Draw something and the legend will fill itself in.</Empty>
            : (
              <ul className="legend-rows">
                {all.map((e) => {
                  const hidden = cfg.hidden[e.key] === true;
                  return (
                    <li key={e.key} className="legend-row">
                      <span
                        className="legend-sw"
                        aria-hidden="true"
                        style={{
                          background: e.kind === 'edge' ? 'transparent' : e.fill,
                          border: `2px ${e.dash === 'solid' ? 'solid' : e.dash} ${e.stroke === 'none' ? '#CBD8E5' : e.stroke}`,
                        }}
                      />
                      <TextInput
                        value={cfg.labels[e.key] ?? e.label}
                        title={`${e.kind === 'edge' ? 'Connector' : 'Shape'} style “${e.styleKey}” — ${e.count} in use`}
                        onCommit={(v) => edit('Rename legend entry', (c) => {
                          if (v.trim()) c.labels[e.key] = v.trim(); else delete c.labels[e.key];
                        })}
                      />
                      <IconButton
                        icon="chevronUp" title="Move up" onClick={() => move(e.key, -1)} />
                      <IconButton
                        icon="chevronDown" title="Move down" onClick={() => move(e.key, 1)} />
                      <Check
                        checked={!hidden}
                        label=""
                        onChange={(v) => edit(v ? 'Show legend entry' : 'Hide legend entry', (c) => {
                          if (v) delete c.hidden[e.key]; else c.hidden[e.key] = true;
                        })}
                      />
                    </li>
                  );
                })}
              </ul>
            )}
          <div className="row-btns">
            <Button small onClick={() => edit('Reset legend captions', (c) => {
              c.labels = {}; c.hidden = {}; c.order = [];
            })}>Reset captions</Button>
          </div>
        </Section>
      </div>
      <footer className="panel-foot">
        {shown.length} row{shown.length === 1 ? '' : 's'} on the canvas.
      </footer>
    </div>
  );
}
