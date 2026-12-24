/**
 * The template gallery, as a left-rail panel beside Shapes / Icons / Figures.
 *
 * Every card is a DSL document, so opening one both draws the diagram and
 * fills the code pane with something readable to edit.
 */
import { useState } from 'react';
import type { JSX } from 'react';
import { Empty } from '../ui/bits';
import { TEMPLATES } from './templates.ts';
import { DSL_MODES, MODE_LABEL } from './vocab.ts';
import type { DslMode } from './vocab.ts';
import { useDsl } from './dslStore.ts';

export default function TemplatePanel(): JSX.Element {
  const [q, setQ] = useState('');
  const [mode, setMode] = useState<DslMode | 'all'>('all');
  const load = useDsl((s) => s.loadTemplate);

  const list = TEMPLATES.filter((t) =>
    (mode === 'all' || t.mode === mode)
    && (!q.trim() || `${t.name} ${t.blurb} ${t.tags.join(' ')}`.toLowerCase().includes(q.trim().toLowerCase())));

  return (
    <div className="panel-body" data-panel="templates">
      <div className="row">
        <input
          className="inp" type="search" placeholder="Search templates…" value={q}
          aria-label="Search templates"
          onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.stopPropagation()}
        />
      </div>
      <div className="dsl-modes">
        <button type="button" className={`dsl-mode${mode === 'all' ? ' on' : ''}`} onClick={() => setMode('all')}>All</button>
        {DSL_MODES.map((m) => (
          <button
            key={m} type="button" className={`dsl-mode${mode === m ? ' on' : ''}`}
            onClick={() => setMode(m)}
          >{MODE_LABEL[m]}</button>
        ))}
      </div>
      <p className="hint">
        Each template is written in the diagram language — opening one fills the code pane too.
      </p>
      <div className="dsl-tpl-grid">
        {list.map((t) => (
          <button
            key={t.id} type="button" className="dsl-tpl" data-testid={`gallery-${t.id}`}
            onClick={() => load(t.id)}
          >
            <span className="dsl-tpl-mode">{MODE_LABEL[t.mode]}</span>
            <span className="dsl-tpl-name">{t.name}</span>
            <span className="dsl-tpl-blurb">{t.blurb}</span>
          </button>
        ))}
      </div>
      {!list.length ? <Empty>No template matches that search.</Empty> : null}
    </div>
  );
}
