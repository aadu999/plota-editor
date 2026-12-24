/**
 * The copilot panel: a conversational surface plus the four other AI tools
 * (outline → diagram, critique, semantic search, label rewriting).
 *
 * Every action produces a *proposal* — a list of typed operations — which is
 * previewed here and ghosted on the canvas, then applied as one undo entry.
 */
import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { useEditor } from '../engine/store';
import { Button, Empty, Section } from '../ui/bits';
import { Icon } from '../ui/icons';
import { selectAndCentre } from '../ui/util';
import { useAI } from './index';
import { useCopilot } from './copilotStore.ts';
import ModelSettings, { Capabilities, ProblemCard } from './ModelSettings.tsx';
import { useProviders, providerReady, providerSummary } from './providerStore.ts';
import { providerDef } from './providers.ts';
import type { Finding } from './critique.ts';
import { LABEL_ACTIONS, MODEL_LABEL_ACTIONS } from './labels.ts';

const SAMPLE = `1. Receive activation request
2. Validate the certificate
3. Is the certificate valid?
   - Yes: Provision credentials
   - No: Quarantine the device
4. Write to the device registry
5. Release to production`;

function ModelBanner(): JSX.Element {
  const embed = useAI((a) => a.embed);
  const llm = useAI((a) => a.llm);
  const st = useProviders();
  const p = st.settings.provider;
  // The provider list grew from 3 to 8 (Anthropic, OpenAI, Groq, Gemini). This
  // used to be a hand-rolled switch over the old three, so every hosted
  // provider showed a blank model name. `providerSummary` is the store's own
  // one-liner and already covers all eight; read the model half out of it.
  void llm;
  const modelName = providerSummary().split(' · ')[1] ?? '';
  const cls = st.state === 'ready' ? 'ready' : st.state === 'checking' ? 'loading' : st.state === 'error' ? 'error' : 'idle';
  return (
    <div className="cp-banner">
      <span className={'pill ' + (p === 'none' ? 'idle' : cls)} data-testid="provider-pill">
        {p === 'none' ? 'rules only' : `${providerDef(p).label.split(' (')[0]}${modelName ? ' · ' + modelName : ''}`}
      </span>
      {embed.state === 'ready' ? <span className="pill ready">embeddings</span> : null}
      <span className="grow" />
      {st.state === 'checking' ? <span className="hint">checking…</span> : null}
    </div>
  );
}

/** Says plainly what the copilot is running on right now. */
function Honesty(): JSX.Element {
  const st = useProviders();
  const llmReady = useAI((a) => a.llm.state === 'ready');
  const embedReady = useAI((a) => a.embed.state === 'ready');
  // Same defect as the banner: this listed only the original three providers,
  // so a connected Claude/OpenAI/Groq/Gemini key still read "No language model
  // is connected". `providerReady` knows all eight.
  const usable = providerReady() || llmReady;
  return (
    <p className="hint cp-honest" data-testid="copilot-honesty">
      {usable
        ? 'A language model is connected, so free-form instructions go to it — and every rule-based feature below still runs without it. '
        : 'No language model is connected, and most of this panel does not need one: outline → diagram, the 14-rule diagram check with one-click fixes, tidy layout, label clean-up and search all run locally by rule. Free-form instructions fall back to the rule planner. '}
      {embedReady ? 'Embeddings are warm: search and grouping use meaning.' : 'Search and grouping use word overlap until the 23 MB embedder is loaded.'}
      {st.message ? ' ' + st.message : ''}
    </p>
  );
}

/** Tokens as they arrive — a local 7B is slow enough that silence reads as broken. */
function StreamView(): JSX.Element | null {
  const streaming = useProviders((s) => s.streaming);
  const text = useProviders((s) => s.streamText);
  if (!streaming || !text) return null;
  return (
    <div className="cp-stream" data-testid="copilot-stream">
      <span className="pill loading">streaming</span>
      <pre>{text.slice(-600)}</pre>
    </div>
  );
}

/**
 * A reasoning model's chain of thought.
 *
 * This is the difference between "the app is broken" and "the model is
 * thinking". A reasoning model puts nothing at all in the answer channel for
 * the first several thousand tokens, so `StreamView` above stays empty and the
 * panel looks frozen — which is exactly how the reported bug felt. The
 * reasoning is therefore shown, but collapsed and clearly labelled as *not*
 * the answer, so it informs without competing with the plan.
 *
 * It survives after the stream ends when there was no answer, because that is
 * the case where the user most needs to see what the model was doing.
 */
/**
 * Seconds since the current stream started, ticking once a second.
 *
 * The reported symptom was "i think it is timing out or something": from the
 * outside, a reasoning model that has produced no answer for four minutes and
 * one that has genuinely stalled look identical. A running clock next to a
 * rising word count is the difference — it says "still arriving", and it makes
 * a stall visible as a number that stops moving next to a clock that does not.
 */
function useElapsed(active: boolean): number {
  const [secs, setSecs] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    if (!active) return undefined;
    from.current = Date.now();
    setSecs(0);
    const t = setInterval(() => setSecs(Math.round((Date.now() - from.current) / 1000)), 1000);
    return () => clearInterval(t);
  }, [active]);
  return secs;
}

function ThinkingView(): JSX.Element | null {
  const streaming = useProviders((s) => s.streaming);
  const think = useProviders((s) => s.thinkText);
  const answered = useProviders((s) => s.streamText.trim().length > 0);
  const secs = useElapsed(streaming);
  if (!think.trim()) return null;
  const words = think.trim().split(/\s+/).length;
  return (
    <details className="cp-stream cp-thinking" data-testid="copilot-thinking" data-streaming={streaming ? 'yes' : 'no'}>
      <summary>
        <span className={'pill ' + (streaming ? 'loading' : 'idle')}>
          {streaming ? 'thinking…' : 'thought'}
        </span>
        {' '}
        <span className="hint">
          {streaming && !answered
            ? `the model is reasoning — ${words} words so far over ${secs}s, and nothing in the answer channel yet`
            : `${words} words of reasoning (not the answer)`}
        </span>
      </summary>
      <pre>{think.slice(-2000)}</pre>
    </details>
  );
}

function ProposalCard(): JSX.Element | null {
  const p = useCopilot((s) => s.proposal);
  const apply = useCopilot((s) => s.apply);
  const clear = useCopilot((s) => s.clear);
  if (!p) return null;
  const d = p.diff;
  return (
    <div className="cp-plan" data-testid="copilot-plan">
      <div className="cp-plan-h">
        <strong>{p.title}</strong>
        <span className="pill">{p.source}</span>
      </div>
      {p.notes.map((n, i) => <p key={i} className="sug-d">{n}</p>)}
      <ul className="cp-ops">
        {p.lines.map((l, i) => <li key={i}>{l}</li>)}
      </ul>
      <p className="hint">
        Preview: <b>+{d.added.length}</b> shapes, <b>−{d.removed.length}</b> removed,{' '}
        <b>{d.moved.length}</b> moved, <b>{d.relabelled.length}</b> relabelled,{' '}
        <b>+{d.addedEdges.length}</b> connectors. Ghosted on the canvas.
      </p>
      {p.warnings.map((w, i) => <p key={i} className="ai-err">{w}</p>)}
      <div className="sug-act">
        <Button small kind="primary" onClick={apply}>Apply as one step</Button>
        <Button small onClick={clear}>Discard</Button>
      </div>
    </div>
  );
}

function UndoBar(): JSX.Element | null {
  const last = useCopilot((s) => s.lastApplied);
  const undo = useCopilot((s) => s.undoLast);
  if (!last) return null;
  return (
    <div className="cp-undo">
      <Icon name="check" size={12} />
      <span>{last}</span>
      <span className="grow" />
      <Button small onClick={undo}>Undo</Button>
    </div>
  );
}

function FindingRow({ f }: { f: Finding }): JSX.Element {
  const applyFinding = useCopilot((s) => s.applyFinding);
  const preview = useCopilot((s) => s.previewFinding);
  return (
    <div className={'sug sev-' + f.severity} data-rule={f.rule}>
      <div className="sug-top">
        <span className="sug-t">{f.title}</span>
        <span className="sug-score" title={f.fromModel ? 'from the local model' : 'rule-based'}>{f.fromModel ? 'AI' : f.rule.split('-')[0]}</span>
      </div>
      <p className="sug-d">{f.detail}</p>
      <div className="sug-act">
        {f.nodes.length || f.edges.length
          ? <Button small onClick={() => { if (f.nodes[0]) selectAndCentre(f.nodes[0]); else useEditor.getState().select({ nodes: [], edges: f.edges }); }}>Show</Button>
          : null}
        {f.ops.length ? <Button small onClick={() => preview(f)}>Preview</Button> : null}
        {f.ops.length
          ? <Button small kind="primary" onClick={() => applyFinding(f)}>{f.fix ?? 'Apply'}</Button>
          : <span className="hint">needs a human decision</span>}
      </div>
    </div>
  );
}

function ChatSection(): JSX.Element {
  const input = useCopilot((s) => s.input);
  const setInput = useCopilot((s) => s.setInput);
  const propose = useCopilot((s) => s.propose);
  const runCritique = useCopilot((s) => s.runCritique);
  const proposal = useCopilot((s) => s.proposal);
  const busy = useCopilot((s) => s.busy);
  const error = useCopilot((s) => s.error);
  const log = useCopilot((s) => s.log);
  const sel = useEditor((s) => s.sel.nodes);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const draftRef = useRef('');
  const [historyIdx, setHistoryIdx] = useState(-1);
  const promptHistory = log.filter((m) => m.role === 'you').map((m) => m.text);
  useEffect(() => { boxRef.current?.scrollTo({ top: 1e6 }); }, [log.length]);

  return (
    <Section title="Ask the copilot">
      {log.length ? (
        <div className="cp-log" ref={boxRef}>
          {log.slice(-8).map((m, i) => (
            <p key={i} className={'cp-msg ' + m.role}><b>{m.role === 'you' ? 'You' : 'Copilot'}</b> {m.text}</p>
          ))}
        </div>
      ) : null}
      <textarea
        ref={inputRef}
        className="inp area"
        rows={3}
        data-testid="copilot-input"
        placeholder={'e.g. "add a retry loop after the ACK check", "split this into two swimlanes", "tidy the layout" — or paste a numbered outline'}
        value={input}
        onChange={(e) => { setHistoryIdx(-1); setInput(e.target.value); }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            setHistoryIdx(-1);
            void propose();
            return;
          }
          if (e.key === 'ArrowUp' && promptHistory.length > 0) {
            const ta = e.currentTarget;
            if (historyIdx !== -1 || (ta.selectionStart === 0 && ta.selectionEnd === 0)) {
              e.preventDefault();
              const nextIdx = historyIdx === -1 ? promptHistory.length - 1 : Math.max(0, historyIdx - 1);
              if (historyIdx === -1) draftRef.current = input;
              setHistoryIdx(nextIdx);
              setInput(promptHistory[nextIdx]);
            }
          } else if (e.key === 'ArrowDown' && historyIdx !== -1) {
            const ta = e.currentTarget;
            if (ta.selectionStart === ta.value.length && ta.selectionEnd === ta.value.length) {
              e.preventDefault();
              if (historyIdx < promptHistory.length - 1) {
                const nextIdx = historyIdx + 1;
                setHistoryIdx(nextIdx);
                setInput(promptHistory[nextIdx]);
              } else {
                setHistoryIdx(-1);
                setInput(draftRef.current);
              }
            }
          }
        }}
      />
      {!proposal ? (
        <div className="cp-actions" data-testid="copilot-chips">
          <Button small disabled={busy} onClick={() => { setHistoryIdx(-1); void propose('tidy layout'); }}>Tidy layout</Button>
          <Button small disabled={busy} onClick={() => { void runCritique(); }}>Check diagram</Button>
          <Button small disabled={busy} onClick={() => {
            setHistoryIdx(-1);
            if (sel.length > 0) {
              void propose('add badge NEW');
            } else {
              setInput('add badge NEW to ');
              inputRef.current?.focus();
            }
          }}>Add badge</Button>
          <Button small disabled={busy} onClick={() => { setHistoryIdx(-1); void propose('export svg'); }}>SVG export</Button>
        </div>
      ) : null}
      <div className="sug-act">
        <Button small kind="primary" disabled={busy} onClick={() => { setHistoryIdx(-1); void propose(); }}>
          {busy ? 'Thinking…' : 'Propose a plan'}
        </Button>
        <span className="hint">⌘/Ctrl+Enter · ↑/↓ history</span>
      </div>
      {error ? <p className="ai-err">{error}</p> : null}
      <ProposalCard />
    </Section>
  );
}

function OutlineSection(): JSX.Element {
  const [text, setText] = useState('');
  const fromOutline = useCopilot((s) => s.fromOutline);
  return (
    <Section title="Text or outline → diagram" defaultOpen={false}>
      <p className="hint">
        Paste a process description, meeting notes, a numbered list, arrows (<code>A -&gt; B</code>) or a code
        snippet. Parsed by rule — no model needed.
      </p>
      <textarea
        className="inp area" rows={6} data-testid="outline-input"
        placeholder={SAMPLE}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.stopPropagation()}
      />
      <div className="sug-act">
        <Button small kind="primary" onClick={() => fromOutline(text || SAMPLE)}>Build the diagram</Button>
        <Button small onClick={() => setText(SAMPLE)}>Use the sample</Button>
      </div>
    </Section>
  );
}

function ReviewSection(): JSX.Element {
  const review = useCopilot((s) => s.review);
  const run = useCopilot((s) => s.runReview);
  const act = useCopilot((s) => s.reviewAct);
  return (
    <Section title="Explain this layout">
      <div className="sug-act">
        <Button small kind="primary" onClick={() => { run(); }}>Explain this layout</Button>
      </div>
      {review ? (
        <div data-testid="review-summary">
          {review.words.map((w, i) => <p key={i} className="hint">{w}</p>)}
          <div className="sug-act">
            {review.next.map((n) => (
              <Button key={n.action} small title={n.why} onClick={() => act(n.action)}>
                {n.action === 'tidy' ? 'Tidy' : n.action === 'critique_fixes' ? 'Apply critique fixes' : 'Split into overview + details'}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
    </Section>
  );
}

function CritiqueSection(): JSX.Element {
  const findings = useCopilot((s) => s.findings);
  const note = useCopilot((s) => s.critiqueNote);
  const run = useCopilot((s) => s.runCritique);
  const applyAll = useCopilot((s) => s.applyAllFixes);
  const busy = useCopilot((s) => s.busy);
  return (
    <Section title="Improve this diagram">
      <div className="sug-act">
        <Button small kind="primary" disabled={busy} onClick={() => { void run(); }}>
          {busy ? 'Checking…' : 'Check the diagram'}
        </Button>
        {findings.some((f) => f.ops.length) ? <Button small onClick={applyAll}>Preview every fix</Button> : null}
      </div>
      {note ? <p className="hint" data-testid="critique-note">{note}</p> : null}
      <div data-testid="critique-list">
        {findings.map((f) => <FindingRow key={f.id} f={f} />)}
      </div>
      {!findings.length && note ? <Empty>Nothing to fix.</Empty> : null}
    </Section>
  );
}

function SearchSection(): JSX.Element {
  const search = useCopilot((s) => s.search);
  const hits = useCopilot((s) => s.hits);
  const run = useCopilot((s) => s.runSearch);
  const connect = useCopilot((s) => s.connectSelected);
  const group = useCopilot((s) => s.groupRelated);
  const merge = useCopilot((s) => s.mergeDuplicates);
  return (
    <Section title="Find by meaning" defaultOpen={false}>
      <input
        className="inp" type="search" value={search} placeholder="what does this diagram say about…"
        data-testid="semantic-search"
        onChange={(e) => run(e.target.value)}
        onKeyDown={(e) => e.stopPropagation()}
      />
      {hits.map((h) => (
        <button key={h.node.id} type="button" className="cp-hit" onClick={() => selectAndCentre(h.node.id)}>
          <span className="cp-hit-t">{h.node.text || h.node.kind}</span>
          <span className="mono">{h.score.toFixed(2)} {h.via === 'embedding' ? '≈' : 'lex'}</span>
        </button>
      ))}
      <div className="sug-act">
        <Button small onClick={connect}>Smart connect</Button>
        <Button small onClick={group}>Group related</Button>
        <Button small onClick={merge}>Merge duplicates</Button>
      </div>
    </Section>
  );
}

function LabelSection(): JSX.Element {
  const runLabels = useCopilot((s) => s.runLabels);
  const sel = useEditor((s) => s.sel.nodes);
  const llmReady = useAI((a) => a.llm.state === 'ready');
  return (
    <Section title="Labels" defaultOpen={false}>
      <p className="hint">{sel.length ? `${sel.length} shape(s) selected.` : 'Nothing selected — these apply to every shape.'}</p>
      <div className="cp-actions">
        {LABEL_ACTIONS.map((a) => (
          <Button key={a.id} small title={a.hint} onClick={() => runLabels(a.id)}>{a.title}</Button>
        ))}
      </div>
      <p className="hint">
        {llmReady
          ? 'Model-backed: '
          : 'These need the local language model, which is not loaded: '}
        {MODEL_LABEL_ACTIONS.map((a) => a.title).join(' · ')}
      </p>
    </Section>
  );
}

export default function CopilotPanel(): JSX.Element {
  const autoDetect = useProviders((s) => s.autoDetect);
  const probed = useProviders((s) => s.probed);
  const provider = useProviders((s) => s.settings.provider);
  // auto-detect a local Ollama the first time the panel is opened
  useEffect(() => { void autoDetect(); }, [autoDetect]);
  const settingsOpen = probed && provider === 'none';
  return (
    <div className="panel-scroll" data-panel="copilot">
      <div className="sect" style={{ padding: '8px 10px' }}>
        <ModelBanner />
        <Honesty />
      </div>
      <ProblemCard codes={['cors', 'mixed-content', 'reasoning-only']} />
      <UndoBar />
      <ChatSection />
      <StreamView />
      <ThinkingView />
      <ReviewSection />
      <CritiqueSection />
      <OutlineSection />
      <SearchSection />
      <LabelSection />
      <Capabilities />
      <ModelSettings key={settingsOpen ? 'open' : 'shut'} defaultOpen={settingsOpen} />
    </div>
  );
}
