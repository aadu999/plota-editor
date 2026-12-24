/**
 * Code → diagram.
 *
 * Paste a schema, a manifest, an API definition or a source file. The format
 * is detected (and can be overridden), the matching deterministic reader turns
 * it into DSL source, and the result lands in the code pane where it can be
 * edited like anything else. No model is involved.
 */
import { useMemo, useState } from 'react';
import type { JSX } from 'react';
import { Button } from '../ui/bits';
import { useUI } from '../ui/uiState';
import { CODE_KIND_LABEL, codeToDsl, detectCodeKind } from '../ai/codeImport.ts';
import type { CodeKind } from '../ai/codeImport.ts';
import { useDsl } from './dslStore.ts';

const KINDS: CodeKind[] = ['sql', 'prisma', 'django', 'openapi', 'compose', 'kubernetes', 'terraform', 'source'];

const SAMPLE = `CREATE TABLE customers (
  id    uuid PRIMARY KEY,
  email text NOT NULL UNIQUE
);

CREATE TABLE orders (
  id          uuid PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES customers (id),
  total_cents integer NOT NULL
);`;

export default function ImportTab(): JSX.Element {
  const [text, setText] = useState('');
  const [forced, setForced] = useState<CodeKind | 'auto'>('auto');
  const [notes, setNotes] = useState<string[]>([]);
  const load = useDsl((s) => s.load);
  const notify = useUI((s) => s.notify);

  const detected = useMemo(() => (text.trim() ? detectCodeKind(text) : null), [text]);
  const kind = forced === 'auto' ? detected : forced;

  const run = (): void => {
    if (!text.trim()) return;
    const out = codeToDsl(text, forced === 'auto' ? undefined : forced);
    load(out.dsl, `${CODE_KIND_LABEL[out.kind]}`, out.notes);
    setNotes(out.notes);
    notify(`Imported: ${CODE_KIND_LABEL[out.kind]}`);
  };

  return (
    <div className="dsl-body" data-testid="dsl-import">
      <p className="hint">
        SQL DDL, a Prisma schema, Django models, OpenAPI, docker-compose, Kubernetes manifests,
        Terraform, or any source file. All of these are read by rule — no model needed.
      </p>
      <textarea
        className="inp area mono" rows={12} value={text} placeholder={SAMPLE}
        data-testid="import-input"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') run();
        }}
      />
      <div className="row wrap">
        <select
          className="inp sel" value={forced} aria-label="Input format"
          onChange={(e) => setForced(e.target.value as CodeKind | 'auto')}
        >
          <option value="auto">Detect automatically{detected ? ` (${CODE_KIND_LABEL[detected]})` : ''}</option>
          {KINDS.map((k) => <option key={k} value={k}>{CODE_KIND_LABEL[k]}</option>)}
        </select>
        <Button kind="primary" onClick={run} disabled={!text.trim()}>Build the diagram</Button>
        <Button onClick={() => setText(SAMPLE)}>Use the sample</Button>
      </div>
      {kind ? <p className="hint" data-testid="import-kind">Reading as: {CODE_KIND_LABEL[kind]}</p> : null}
      {notes.length ? (
        <div className="dsl-notes" data-testid="import-notes">
          {notes.map((n, i) => <p key={i} className="hint">{n}</p>)}
        </div>
      ) : null}
    </div>
  );
}
