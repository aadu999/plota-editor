/**
 * ERD tools, shown inside the Stencils panel when an entity or a connector is
 * selected.
 *
 * It lives here rather than in the inspector because the registry only renders
 * left-side panels today (`Shell.tsx` → `listPanels('left')`), and the
 * inspector is owned by another module. Everything it does is also available
 * from the command palette (see `erdFeatures.ts`).
 */
import type { JSX } from 'react';
import { useEditor } from '../engine/store.ts';
import { Icon } from '../ui/icons.tsx';
import {
  addAttribute, applyCardinality, autoSizeEntities, entityAttributes, moveAttribute,
  removeAttribute, setAttribute, swapEnds, toggleAttributeMarker,
} from './erdActions.ts';
import { isErdEntityKind, parseAttribute, type ErdMarker } from './erd.ts';
import { CARDINALITIES, cardinalityOf } from './erdRelations.ts';

function AttributeRow({ id, index, line }: { id: string; index: number; line: string }): JSX.Element {
  const a = parseAttribute(line);
  return (
    <div className="erd-attr" data-erd-attr={index}>
      <input
        className="inp" value={line} aria-label={`Attribute ${index + 1}`}
        data-erd-input={index}
        onKeyDown={(e) => e.stopPropagation()}
        onChange={(e) => setAttribute(id, index, e.target.value)}
      />
      <div className="erd-attr-btns">
        {(['PK', 'FK'] as ErdMarker[]).map((m) => (
          <button
            key={m} type="button"
            className={'mini' + (a.marker === m || a.marker === 'PFK' ? ' on' : '')}
            title={m === 'PK' ? 'Primary key' : 'Foreign key'}
            data-erd-mark={`${index}:${m}`}
            onClick={() => toggleAttributeMarker(id, index, m)}
          >{m}</button>
        ))}
        <button type="button" className="mini" title="Move up" onClick={() => moveAttribute(id, index, -1)}>↑</button>
        <button type="button" className="mini" title="Move down" onClick={() => moveAttribute(id, index, 1)}>↓</button>
        <button type="button" className="mini" title="Remove attribute"
                data-erd-del={index} onClick={() => removeAttribute(id, index)}>
          <Icon name="close" size={10} />
        </button>
      </div>
    </div>
  );
}

export default function ErdPanel(): JSX.Element | null {
  const doc = useEditor((s) => s.doc);
  const sel = useEditor((s) => s.sel);

  const entity = sel.nodes.map((i) => doc.nodes[i]).find((n) => isErdEntityKind(n?.kind));
  const edges = sel.edges.map((i) => doc.edges[i]).filter(Boolean);
  if (!entity && !edges.length) return null;

  const lines = entity ? entityAttributes(entity) : [];
  const current = edges.length ? cardinalityOf(edges[0]) : undefined;

  return (
    <section className="shape-group" data-panel-section="erd">
      <h3 className="group-t">ERD</h3>

      {entity ? (
        <div className="erd-attrs">
          {lines.map((l, i) => <AttributeRow key={i} id={entity.id} index={i} line={l} />)}
          {!lines.length ? <p className="empty">No attributes yet.</p> : null}
          <div className="erd-attr-btns">
            <button type="button" className="mini" data-erd-add
                    onClick={() => addAttribute(entity.id)}>+ Attribute</button>
            <button type="button" className="mini" data-erd-fit
                    title="Size the entity to its attributes"
                    onClick={() => autoSizeEntities([entity.id])}>Fit</button>
          </div>
        </div>
      ) : null}

      {edges.length ? (
        <div className="erd-cards">
          <p className="hint">Crow’s-foot cardinality — sets both ends.</p>
          <div className="erd-attr-btns">
            {CARDINALITIES.map((c) => (
              <button
                key={c.id} type="button"
                className={'mini' + (current?.id === c.id ? ' on' : '')}
                data-erd-card={c.id} title={c.hint}
                onClick={() => applyCardinality(sel.edges, c)}
              >{c.label}</button>
            ))}
            <button type="button" className="mini" data-erd-swap title="Swap the two ends"
                    onClick={() => swapEnds(sel.edges)}>⇄</button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
