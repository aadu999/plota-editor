/**
 * The Data panel: shape data on the selection, the table editor, conditional
 * formatting rules, and CSV/JSON import & export. Registered through
 * `commandRegistry` as an extra left tab.
 */
import { Fragment, useEffect, useMemo, useState } from 'react';
import type { CSSProperties, JSX } from 'react';
import { useEditor } from '../engine/store.ts';
import { SHAPES } from '../engine/shapes.ts';
import type { ShapeKind } from '../engine/types.ts';
import { useUI } from '../ui/uiState.ts';
import { Icon } from '../ui/icons.tsx';
import { download } from '../io/serialize.ts';
import { readTable } from '../stencils/table.ts';
import {
  DATA_TYPES, allPropKeys, deleteProp, formatValue, readData, renameProp, setBadge, setProp,
  type DataType,
} from './props.ts';
import {
  RULE_OPS, describeRule, isUnary, newRule, nextRuleId, readRules, type FormatRule, type RuleOp,
} from './rules.ts';
import { parseCsv, recordsFromJson } from './csv.ts';
import { buildImport, defaultSpec, docToCsv, type ImportSpec, type LayoutKind } from './importModel.ts';
import {
  addTableColumn, addTableRow, applyRulesNow, fitPageToContent, insertImport, insertTable,
  removeTableColumn, removeTableRow, setTableCell, setTableHeader, writeNodeData, writeRules,
} from './actions.ts';

const line: CSSProperties = { display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6, flexWrap: 'wrap' };
const btn: CSSProperties = {
  border: '1px solid var(--c-line)', background: 'var(--c-panel-3)', borderRadius: 7,
  cursor: 'pointer', padding: '4px 9px', fontSize: 11.5, fontWeight: 600, lineHeight: '16px',
  color: 'var(--c-text)', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4,
};
const input: CSSProperties = {
  border: '1px solid var(--c-line)', borderRadius: 7, padding: '4px 7px',
  fontSize: 11.5, minWidth: 0, flex: 1, background: 'var(--c-sunken)', color: 'var(--c-text)',
};

function Section({ title, children, right }: { title: string; children: JSX.Element | JSX.Element[] | null; right?: JSX.Element }): JSX.Element {
  return (
    <section className="sect">
      <div className="sect-h">
        <span className="sect-t" style={{ cursor: 'default' }}>{title}</span>{right}
      </div>
      <div className="sect-b">{children}</div>
    </section>
  );
}

// ───────────────────────────────────────────── shape data
function Properties(): JSX.Element {
  const doc = useEditor((s) => s.doc);
  const sel = useEditor((s) => s.sel.nodes);
  const node = sel.length === 1 ? doc.nodes[sel[0]] : undefined;
  const [key, setKey] = useState('');
  const [type, setType] = useState<DataType>('string');
  const [value, setValue] = useState('');

  if (!node) {
    return <p className="empty" style={{ fontSize: 11 }}>Select a single shape to edit its data.</p>;
  }
  const data = readData(node);
  const keys = Object.keys(data.props);

  const add = (): void => {
    if (!key.trim()) return;
    writeNodeData(node.id, setProp(data, key, type, value), 'Add property');
    setKey(''); setValue('');
  };

  return (
    <div data-testid="shape-data">
      {keys.map((k) => {
        const v = data.props[k];
        return (
          <div key={k} style={line} data-prop={k}>
            <input
              style={{ ...input, flex: '0 0 72px' }} defaultValue={k} title="Property name"
              onKeyDown={(e) => e.stopPropagation()}
              onBlur={(e) => { if (e.target.value.trim() && e.target.value !== k) writeNodeData(node.id, renameProp(data, k, e.target.value), 'Rename property'); }}
            />
            <select style={{ ...input, flex: '0 0 62px' }} value={v.type}
                    onChange={(e) => writeNodeData(node.id, setProp(data, k, e.target.value as DataType, v.value), 'Property type')}>
              {DATA_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            {v.type === 'boolean' ? (
              <select style={input} value={v.value ? 'true' : 'false'} data-prop-value={k}
                      onChange={(e) => writeNodeData(node.id, setProp(data, k, 'boolean', e.target.value), 'Edit property')}>
                <option value="true">true</option><option value="false">false</option>
              </select>
            ) : (
              <input style={input} data-prop-value={k} defaultValue={formatValue(v)}
                     type={v.type === 'number' ? 'number' : v.type === 'date' ? 'date' : 'text'}
                     onKeyDown={(e) => e.stopPropagation()}
                     onBlur={(e) => writeNodeData(node.id, setProp(data, k, v.type, e.target.value), 'Edit property')} />
            )}
            <button type="button" style={{ ...btn, opacity: data.badge === k ? 1 : .45 }}
                    data-badge-toggle={k}
                    title={data.badge === k ? 'Hide this badge' : 'Show as a badge on the shape'}
                    onClick={() => writeNodeData(node.id, setBadge(data, data.badge === k ? undefined : k), 'Badge')}>●</button>
            <button type="button" style={btn} title="Delete property" data-prop-delete={k}
                    onClick={() => writeNodeData(node.id, deleteProp(data, k), 'Delete property')}>
              <Icon name="trash" size={11} />
            </button>
          </div>
        );
      })}
      {!keys.length ? <p style={{ fontSize: 11, opacity: .6, margin: '2px 0 6px' }}>No properties yet.</p> : null}

      <div style={{ ...line, marginTop: 6 }}>
        <input style={{ ...input, flex: '0 0 72px' }} placeholder="name" value={key} data-testid="prop-key"
               onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') add(); }}
               onChange={(e) => setKey(e.target.value)} />
        <select style={{ ...input, flex: '0 0 62px' }} value={type} data-testid="prop-type"
                onChange={(e) => setType(e.target.value as DataType)}>
          {DATA_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <input style={input} placeholder="value" value={value} data-testid="prop-value"
               onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') add(); }}
               onChange={(e) => setValue(e.target.value)} />
        <button type="button" style={btn} data-testid="prop-add" onClick={add}><Icon name="plus" size={11} /></button>
      </div>
    </div>
  );
}

// ───────────────────────────────────────────── table
function TableEditor(): JSX.Element {
  const doc = useEditor((s) => s.doc);
  const sel = useEditor((s) => s.sel.nodes);
  const node = sel.length === 1 ? doc.nodes[sel[0]] : undefined;

  if (!node || node.kind !== 'table') {
    return (
      <div>
        <p style={{ fontSize: 11, opacity: .6, margin: '2px 0 6px' }}>Select a table to edit its cells.</p>
        <button type="button" style={btn} data-testid="table-insert" onClick={() => insertTable(3, 3)}>Insert 3 × 3 table</button>
      </div>
    );
  }
  const m = readTable(node);
  return (
    <div data-testid="table-editor">
      <div style={{ ...line, flexWrap: 'wrap' }}>
        <button type="button" style={btn} data-testid="table-add-row" onClick={() => addTableRow(node.id)}>+ row</button>
        <button type="button" style={btn} data-testid="table-del-row" onClick={() => removeTableRow(node.id)}>− row</button>
        <button type="button" style={btn} data-testid="table-add-col" onClick={() => addTableColumn(node.id)}>+ column</button>
        <button type="button" style={btn} data-testid="table-del-col" onClick={() => removeTableColumn(node.id)}>− column</button>
        <label style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 3 }}>
          <input type="checkbox" checked={m.header} onChange={(e) => setTableHeader(node.id, e.target.checked)} /> header
        </label>
      </div>
      <div style={{ display: 'grid', gap: 3, gridTemplateColumns: `repeat(${m.cols}, minmax(0, 1fr))` }}>
        {m.cells.map((row, r) => row.map((cell, c) => (
          <input key={`${r}-${c}`} style={{ ...input, fontWeight: m.header && r === 0 ? 700 : 400 }}
                 data-cell={`${r}-${c}`} defaultValue={cell}
                 onKeyDown={(e) => e.stopPropagation()}
                 onBlur={(e) => { if (e.target.value !== cell) setTableCell(node.id, r, c, e.target.value); }} />
        )))}
      </div>
      <p style={{ fontSize: 10.5, opacity: .6, marginTop: 5 }}>Drag the grips on the canvas to resize columns.</p>
    </div>
  );
}

// ───────────────────────────────────────────── rules
function Rules(): JSX.Element {
  const doc = useEditor((s) => s.doc);
  const rules = readRules(doc);
  const keys = allPropKeys(Object.values(doc.nodes));
  const notify = useUI((s) => s.notify);

  const patch = (id: string, p: Partial<FormatRule>): void =>
    writeRules(rules.map((r) => (r.id === id ? { ...r, ...p } : r)), 'Edit rule');

  return (
    <div data-testid="rules">
      {rules.map((r) => (
        <div key={r.id} data-rule={r.id}
             style={{ border: '1px solid var(--c-line, #e6ecf3)', borderRadius: 5, padding: 5, marginBottom: 5 }}>
          <div style={line}>
            <input type="checkbox" checked={r.enabled} title="Enable"
                   onChange={(e) => patch(r.id, { enabled: e.target.checked })} />
            <input style={{ ...input, flex: '0 0 74px' }} list="dg-prop-keys" placeholder="property"
                   data-rule-prop value={r.prop}
                   onKeyDown={(e) => e.stopPropagation()}
                   onChange={(e) => patch(r.id, { prop: e.target.value })} />
            <select style={{ ...input, flex: '0 0 74px' }} value={r.op} data-rule-op
                    onChange={(e) => patch(r.id, { op: e.target.value as RuleOp })}>
              {RULE_OPS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
            {!isUnary(r.op) ? (
              <input style={input} placeholder="value" value={r.value ?? ''} data-rule-value
                     onKeyDown={(e) => e.stopPropagation()}
                     onChange={(e) => patch(r.id, { value: e.target.value })} />
            ) : null}
            <button type="button" style={btn} title="Delete rule" data-rule-delete
                    onClick={() => writeRules(rules.filter((x) => x.id !== r.id), 'Delete rule')}>
              <Icon name="trash" size={11} />
            </button>
          </div>
          <div style={{ ...line, marginBottom: 0 }}>
            <span style={{ fontSize: 10.5, opacity: .6 }}>then</span>
            <label style={{ fontSize: 10.5, display: 'flex', alignItems: 'center', gap: 3 }}>
              fill <input type="color" data-rule-fill value={String(r.style?.fill ?? '#FEF3C7')}
                          onChange={(e) => patch(r.id, { style: { ...r.style, fill: e.target.value } })} />
            </label>
            <label style={{ fontSize: 10.5, display: 'flex', alignItems: 'center', gap: 3 }}>
              stroke <input type="color" data-rule-stroke value={String(r.style?.stroke ?? '#B45309')}
                            onChange={(e) => patch(r.id, { style: { ...r.style, stroke: e.target.value } })} />
            </label>
            <span style={{ fontSize: 10, opacity: .5, marginLeft: 'auto' }}>{describeRule(r).slice(0, 46)}</span>
          </div>
        </div>
      ))}
      <datalist id="dg-prop-keys">{keys.map((k) => <option key={k} value={k} />)}</datalist>
      <div style={line}>
        <button type="button" style={btn} data-testid="rule-add"
                onClick={() => writeRules([...rules, newRule(keys[0] ?? '', nextRuleId(rules))], 'Add rule')}>
          <Icon name="plus" size={11} /> rule
        </button>
        <button type="button" style={btn} data-testid="rule-apply"
                onClick={() => notify(`Conditional formatting: ${applyRulesNow()} shape(s) updated`)}>
          Apply now
        </button>
      </div>
      {!rules.length ? <p style={{ fontSize: 10.5, opacity: .6 }}>Rules restyle shapes from their data, and are lifted again when they stop matching.</p> : null}
    </div>
  );
}

// ───────────────────────────────────────────── import / export
const COLS = ['text', 'body', 'kind', 'style', 'parent', 'id'] as const;

function ImportSection(): JSX.Element {
  const doc = useEditor((s) => s.doc);
  const notify = useUI((s) => s.notify);
  const [raw, setRaw] = useState('');
  const [spec, setSpec] = useState<ImportSpec>(() => defaultSpec());
  const [auto, setAuto] = useState(true);

  const parsed = useMemo(() => {
    const text = raw.trim();
    if (!text) return null;
    if (text.startsWith('{') || text.startsWith('[')) {
      const r = recordsFromJson(text);
      return r.ok ? { header: r.header, records: r.records, error: '' } : { header: [], records: [], error: r.error };
    }
    const t = parseCsv(text);
    return { header: t.header, records: t.records, error: '' };
  }, [raw]);

  // first parse of a new payload: guess the obvious mappings
  useEffect(() => {
    if (!auto || !parsed?.header.length) return;
    const find = (...names: string[]): string | undefined =>
      parsed.header.find((h) => names.includes(h.trim().toLowerCase()));
    setSpec((s) => ({
      ...s,
      mapping: {
        text: find('text', 'name', 'label', 'title') ?? parsed.header[0],
        body: find('body', 'description', 'detail', 'note'),
        kind: find('kind', 'shape', 'type'),
        style: find('style', 'colour', 'color', 'fill'),
        parent: find('parent', 'parent_id', 'parentid', 'manager'),
        id: find('id', 'key', 'code'),
      },
      edge: { from: find('from', 'source', 'src'), to: find('to', 'target', 'dst'), label: find('label', 'edge', 'relation') },
    }));
    setAuto(false);
  }, [parsed, auto]);

  const result = useMemo(() => (parsed && !parsed.error ? buildImport(parsed.records, spec) : null), [parsed, spec]);

  const opt = (v: string | undefined, on: (s: string | undefined) => void, extra?: string): JSX.Element => (
    <select style={{ ...input, flex: '1 1 76px' }} value={v ?? ''} data-map={extra}
            onChange={(e) => on(e.target.value || undefined)}>
      <option value="">—</option>
      {(parsed?.header ?? []).map((h) => <option key={h} value={h}>{h}</option>)}
    </select>
  );

  return (
    <div data-testid="import">
      <div style={line}>
        <label style={btn}>
          Choose CSV / JSON…
          <input type="file" accept=".csv,.tsv,.json,.txt,text/csv,application/json"
                 style={{ position: 'absolute', width: 1, height: 1, opacity: 0, overflow: 'hidden' }}
                 data-testid="import-file"
                 onChange={(e) => {
                   const f = e.target.files?.[0];
                   if (!f) return;
                   void f.text().then((t) => { setRaw(t); setAuto(true); });
                 }} />
        </label>
      </div>
      <textarea
        style={{ ...input, width: '100%', minHeight: 54, fontFamily: 'ui-monospace, monospace', fontSize: 10.5 }}
        placeholder={'name,owner,cost\nGateway,Ops,1200'}
        data-testid="import-text"
        value={raw}
        onKeyDown={(e) => e.stopPropagation()}
        onChange={(e) => { setRaw(e.target.value); setAuto(true); }}
      />
      {parsed?.error ? <p style={{ fontSize: 11, color: '#B91C1C' }}>{parsed.error}</p> : null}

      {parsed && !parsed.error ? (
        <>
          <div style={{ ...line, flexWrap: 'wrap', marginTop: 5 }}>
            <select style={{ ...input, flex: '0 0 86px' }} value={spec.mode} data-testid="import-mode"
                    onChange={(e) => setSpec({ ...spec, mode: e.target.value as ImportSpec['mode'] })}>
              <option value="nodes">shapes</option>
              <option value="edges">edge list</option>
            </select>
            <select style={{ ...input, flex: '0 0 86px' }} value={spec.layout} data-testid="import-layout"
                    onChange={(e) => setSpec({ ...spec, layout: e.target.value as LayoutKind })}>
              <option value="grid">grid</option>
              <option value="tree">tree</option>
              <option value="rows">one per row</option>
            </select>
            <select style={{ ...input, flex: '1 1 90px' }} value={spec.defaultKind} data-testid="import-kind"
                    onChange={(e) => setSpec({ ...spec, defaultKind: e.target.value as ShapeKind })}>
              {Object.keys(SHAPES).map((k) => <option key={k} value={k}>{SHAPES[k as ShapeKind].label}</option>)}
            </select>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '54px 1fr 54px 1fr', gap: 3, alignItems: 'center', fontSize: 10.5 }}>
            {spec.mode === 'nodes' ? COLS.map((c) => (
              <Fragment key={c}>
                <span>{c}</span>
                {opt(spec.mapping[c], (v) => setSpec({ ...spec, mapping: { ...spec.mapping, [c]: v } }), c)}
              </Fragment>
            )) : (['from', 'to', 'label'] as const).map((c) => (
              <Fragment key={c}>
                <span>{c}</span>
                {opt(spec.edge[c], (v) => setSpec({ ...spec, edge: { ...spec.edge, [c]: v } }), c)}
              </Fragment>
            ))}
          </div>
          <div style={{ ...line, marginTop: 5 }}>
            <span style={{ fontSize: 10.5, opacity: .7 }} data-testid="import-preview">
              {result ? `${result.nodes.length} shapes · ${result.edges.length} connectors` : ''}
            </span>
            <button type="button" style={{ ...btn, marginLeft: 'auto' }} data-testid="import-insert"
                    disabled={!result?.nodes.length}
                    onClick={() => {
                      if (!result) return;
                      const ids = insertImport(result);
                      fitPageToContent();
                      notify(`Imported ${ids.nodes.length} shapes${ids.edges.length ? ` and ${ids.edges.length} connectors` : ''}`);
                    }}>
              Insert
            </button>
          </div>
          {result?.warnings.length ? (
            <ul style={{ fontSize: 10, color: '#B45309', margin: '3px 0 0 14px', padding: 0 }}>
              {result.warnings.slice(0, 4).map((w) => <li key={w}>{w}</li>)}
            </ul>
          ) : null}
          {result?.nodes.length ? (
            <p style={{ fontSize: 10, opacity: .55, marginTop: 3 }}>
              first: {result.nodes.slice(0, 3).map((n) => n.text || n.kind).join(' · ')}
            </p>
          ) : null}
        </>
      ) : null}

      <div style={{ ...line, marginTop: 6 }}>
        <button type="button" style={btn} data-testid="export-csv"
                onClick={() => {
                  download(`${(doc.title || 'diagram').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-nodes.csv`,
                    docToCsv(doc), 'text/csv;charset=utf-8');
                  notify('Exported node data as CSV');
                }}>
          Export node data (CSV)
        </button>
      </div>
    </div>
  );
}

export default function DataPanel(): JSX.Element {
  return (
    <div className="panel-scroll" data-panel="data">
      <Section title="Shape data"><Properties /></Section>
      <Section title="Table"><TableEditor /></Section>
      <Section title="Conditional formatting"><Rules /></Section>
      <Section title="Import & export"><ImportSection /></Section>
    </div>
  );
}
