/**
 * Right-hand AI slide-over. Every action is optional and degrades cleanly:
 * nothing here loads a model until the user asks for one.
 */
import { useEffect, useMemo, useState } from 'react';
import type { JSX } from 'react';
import type { ID, Suggestion } from '../engine/types';
import { useEditor } from '../engine/store';
import {
  useAI, EMBED_MODELS, LLM_MODELS, hasWebGPU,
  suggestConnections, findIssues, suggestLayout,
} from '../ai';
import type { SearchHit } from '../ai';
import { Button, Empty, Progress, Section, SelectInput } from './bits';
import { Icon } from './icons';
import { useUI } from './uiState';
import { selectAndCentre } from './util';

type Severity = 'high' | 'medium' | 'low';

const severityOf = (s: Suggestion): Severity =>
  s.score >= 0.8 ? 'high' : s.score >= 0.5 ? 'medium' : 'low';

/** Issue ids look like `issue:<rule>:<id>[:<id2>]` — pull out a node to jump to. */
function targetOf(s: Suggestion, nodeIds: Set<ID>): ID | undefined {
  return s.id.split(':').slice(2).find((p) => nodeIds.has(p));
}

function SuggestionRow({ s, target }: { s: Suggestion; target?: ID }): JSX.Element {
  const dismiss = useAI((a) => a.dismiss);
  return (
    <div className={'sug sev-' + severityOf(s)}>
      <div className="sug-top">
        <span className="sug-t">{s.title}</span>
        <span className="sug-score" title="Confidence">{Math.round(s.score * 100)}</span>
      </div>
      {s.detail ? <p className="sug-d">{s.detail}</p> : null}
      <div className="sug-act">
        {target ? <Button small onClick={() => selectAndCentre(target)}>Select</Button> : null}
        <Button small kind="primary" onClick={() => { s.apply(); dismiss(s.id); }}>Apply</Button>
        <button type="button" className="mini" title="Dismiss" onClick={() => dismiss(s.id)}>
          <Icon name="close" size={11} />
        </button>
      </div>
    </div>
  );
}

function EmbedSection(): JSX.Element {
  const embed = useAI((a) => a.embed);
  const load = useAI((a) => a.loadEmbedder);
  const setModel = useAI((a) => a.setEmbedModel);
  const gpu = useMemo(() => hasWebGPU(), []);
  return (
    <Section title="Models">
      <div className="ai-status">
        <span className={'pill ' + embed.state}>{embed.state}</span>
        <span className="mono">{embed.device === 'unknown' ? 'device tbd' : embed.device}</span>
        <span className="grow" />
        <Button small onClick={() => { void load(); }} disabled={embed.state === 'loading' || embed.state === 'ready'}>
          {embed.state === 'ready' ? 'Loaded' : embed.state === 'loading' ? 'Loading…' : 'Load embeddings'}
        </Button>
      </div>
      <SelectInput
        value={embed.modelId}
        options={EMBED_MODELS.map((m) => ({ value: m.id, label: `${m.label} · ${m.sizeMB} MB` }))}
        onChange={setModel}
        title="Embedding model"
      />
      {embed.state === 'loading' ? (
        <Progress value={embed.progress} label={embed.file ? `${Math.round(embed.progress * 100)}% · ${embed.file}` : `${Math.round(embed.progress * 100)}%`} />
      ) : null}
      {embed.error ? <p className="ai-err">{embed.error}</p> : null}
      <p className="hint">
        {gpu
          ? 'WebGPU detected — models run on the GPU.'
          : 'No WebGPU in this browser: embeddings fall back to WASM (slower but fully functional).'}
      </p>
      <LLMControls />
    </Section>
  );
}

function LLMControls(): JSX.Element {
  const llm = useAI((a) => a.llm);
  const load = useAI((a) => a.loadLLM);
  const unload = useAI((a) => a.unloadLLM);
  const setModel = useAI((a) => a.setLLMModel);

  if (!llm.available) {
    return (
      <div className="ai-note warn">
        <Icon name="warn" size={14} />
        <span>
          Text generation needs WebGPU, which this browser does not expose. Search, suggestions,
          diagram checks and tidy layout all still work.
        </span>
      </div>
    );
  }

  return (
    <>
      <div className="ai-status">
        <span className={'pill ' + llm.state}>{llm.state}</span>
        <span className="grow" />
        {llm.state === 'ready' ? (
          <Button small onClick={() => { void unload(); }}>Unload</Button>
        ) : (
          <Button small onClick={() => { void load(); }} disabled={llm.state === 'loading'}>
            {llm.state === 'loading' ? 'Loading…' : 'Load LLM'}
          </Button>
        )}
      </div>
      <SelectInput
        value={llm.modelId}
        options={LLM_MODELS.map((m) => ({ value: m.id, label: `${m.label} · ${(m.sizeMB / 1024).toFixed(1)} GB` }))}
        onChange={setModel}
        title="Local LLM"
      />
      {llm.state === 'loading' ? (
        <Progress value={llm.progress} label={llm.text ?? `${Math.round(llm.progress * 100)}%`} />
      ) : null}
      {llm.error ? <p className="ai-err">{llm.error}</p> : null}
    </>
  );
}

function SearchSection(): JSX.Element {
  const doc = useEditor((s) => s.doc);
  const search = useAI((a) => a.search);
  const hits = useAI((a) => a.hits);
  const busy = useAI((a) => a.busy);
  const [q, setQ] = useState('');

  const run = () => { if (q.trim()) void search(doc, q); };

  return (
    <Section title="Semantic search">
      <div className="panel-search inline">
        <Icon name="search" size={13} />
        <input
          className="inp"
          placeholder="Find nodes by meaning"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') run(); }}
        />
        <Button small onClick={run} disabled={busy || !q.trim()}>Search</Button>
      </div>
      {hits.length ? (
        <ul className="hits">
          {hits.slice(0, 12).map((h: SearchHit) => (
            <li key={h.node.id}>
              <button type="button" className="hit" onClick={() => selectAndCentre(h.node.id)}>
                <span className="hit-t">{h.node.text || h.node.id}</span>
                <span className="hit-m">{Math.round(h.score * 100)} · {h.via}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : <Empty>Results appear here. Lexical matching is used until the embedding model is loaded.</Empty>}
    </Section>
  );
}

function SuggestSection(): JSX.Element {
  const doc = useEditor((s) => s.doc);
  const sel = useEditor((s) => s.sel);
  const [items, setItems] = useState<Suggestion[]>([]);
  const focus = sel.nodes.length === 1 ? sel.nodes[0] : undefined;

  useEffect(() => { setItems([]); }, [focus]);

  return (
    <Section title="Suggestions">
      <div className="ai-status">
        <span className="hint grow">
          {focus ? `For “${doc.nodes[focus]?.text || focus}”` : 'Select exactly one node to get connection ideas.'}
        </span>
        <Button small disabled={!focus} onClick={() => setItems(focus ? suggestConnections(doc, focus) : [])}>
          Suggest
        </Button>
      </div>
      {items.map((s) => <SuggestionRow key={s.id} s={s} />)}
      {focus && !items.length ? <Empty>No suggestions yet — press Suggest.</Empty> : null}
    </Section>
  );
}

function CheckSection(): JSX.Element {
  const doc = useEditor((s) => s.doc);
  const [items, setItems] = useState<Suggestion[] | null>(null);
  const nodeIds = useMemo(() => new Set(Object.keys(doc.nodes)), [doc.nodes]);

  const grouped = useMemo(() => {
    const g: Record<Severity, Suggestion[]> = { high: [], medium: [], low: [] };
    (items ?? []).forEach((s) => g[severityOf(s)].push(s));
    return g;
  }, [items]);

  return (
    <Section title="Diagram check">
      <div className="ai-status">
        <span className="hint grow">
          {items === null ? 'Structural lint: dangling edges, orphans, unlabelled branches, overlaps.'
            : items.length ? `${items.length} issue${items.length === 1 ? '' : 's'} found.`
            : 'No issues found.'}
        </span>
        <Button small onClick={() => setItems(findIssues(doc))}>Run check</Button>
      </div>
      {(['high', 'medium', 'low'] as Severity[]).map((sev) =>
        grouped[sev].length ? (
          <div key={sev} className="sev-group">
            <h4 className={'sev-h ' + sev}>{sev === 'high' ? 'Blocking' : sev === 'medium' ? 'Should fix' : 'Cosmetic'}</h4>
            {grouped[sev].map((s) => <SuggestionRow key={s.id} s={s} target={targetOf(s, nodeIds)} />)}
          </div>
        ) : null,
      )}
    </Section>
  );
}

function LayoutSection(): JSX.Element {
  const doc = useEditor((s) => s.doc);
  const [plan, setPlan] = useState<Suggestion | null>(null);
  const [checked, setChecked] = useState(false);

  return (
    <Section title="Tidy layout">
      <div className="ai-status">
        <span className="hint grow">Layered top-down clean-up of the whole diagram.</span>
        <Button small onClick={() => { setPlan(suggestLayout(doc)); setChecked(true); }}>Preview</Button>
      </div>
      {plan ? (
        <div className="sug sev-medium">
          <div className="sug-top"><span className="sug-t">{plan.title}</span></div>
          {plan.detail ? <p className="sug-d">{plan.detail}</p> : null}
          <div className="sug-act">
            <Button small kind="primary" onClick={() => { plan.apply(); setPlan(null); setChecked(false); }}>Apply</Button>
            <Button small onClick={() => setPlan(null)}>Discard</Button>
          </div>
        </div>
      ) : checked ? <Empty>The layout is already tidy — nothing worth moving.</Empty> : null}
    </Section>
  );
}

function GenerateSection(): JSX.Element {
  const llm = useAI((a) => a.llm);
  const busy = useAI((a) => a.busy);
  const generateInto = useAI((a) => a.generateInto);
  const notify = useUI((s) => s.notify);
  const [prompt, setPrompt] = useState('');
  const ready = llm.state === 'ready';

  return (
    <Section title="Generate">
      <textarea
        className="inp area"
        rows={4}
        value={prompt}
        placeholder="Describe a process — e.g. “Device returns from field, is quarantined, wiped, re-provisioned or scrapped.”"
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => e.stopPropagation()}
      />
      <div className="ai-status">
        <span className="hint grow">
          {!llm.available ? 'Unavailable: no WebGPU in this browser.'
            : ready ? 'Nodes are inserted into the current document and selected.'
            : 'Load the LLM above before generating.'}
        </span>
        <Button
          small
          kind="primary"
          disabled={!ready || busy || !prompt.trim()}
          onClick={async () => {
            const ids = await generateInto(prompt.trim());
            notify(ids.length ? `Inserted ${ids.length} nodes` : 'The model returned nothing usable');
          }}
        >
          {busy ? 'Working…' : 'Generate'}
        </Button>
      </div>
    </Section>
  );
}

function CritiqueSection(): JSX.Element {
  const doc = useEditor((s) => s.doc);
  const llm = useAI((a) => a.llm);
  const busy = useAI((a) => a.busy);
  const findings = useAI((a) => a.findings);
  const critique = useAI((a) => a.critique);
  const ready = llm.state === 'ready';

  return (
    <Section title="Critique" defaultOpen={false}>
      <div className="ai-status">
        <span className="hint grow">
          {ready ? 'A short prose review of clarity, gaps and naming.' : 'Needs the LLM loaded.'}
        </span>
        <Button small disabled={!ready || busy} onClick={() => { void critique(doc); }}>Review</Button>
      </div>
      {findings.length ? (
        <ul className="findings">
          {findings.map((f, i) => <li key={i}>{f}</li>)}
        </ul>
      ) : null}
    </Section>
  );
}

/**
 * The assistant's sections, as a tab in the left library rail beside Assets
 * (`aiFeature.ts`). The slide-over this used to be was never mounted after
 * the UI adoption, so none of it was reachable.
 */
export function AIPanelBody(): JSX.Element {
  const error = useAI((a) => a.error);
  return (
    <div className="ai-tab">
      <header className="panel-h">
        <span className="panel-t"><Icon name="ai" size={14} /> AI assistant</span>
      </header>
      {error ? <p className="ai-err top">{error}</p> : null}
      <div className="panel-scroll">
        <EmbedSection />
        <SearchSection />
        <SuggestSection />
        <CheckSection />
        <LayoutSection />
        <GenerateSection />
        <CritiqueSection />
      </div>
      <footer className="panel-foot">Everything runs locally in this browser. Nothing is uploaded.</footer>
    </div>
  );
}

export default AIPanelBody;
