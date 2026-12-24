/**
 * Prompt → diagram, with a mode selector.
 *
 * The model, when there is one, is asked for DSL source; the reply is parsed,
 * and a reply that does not parse is retried with the diagnostics before the
 * deterministic builder takes over. With no model at all the deterministic
 * builder runs straight away and still produces a real diagram — the panel
 * says which of the two happened, every time.
 */
import { useState } from 'react';
import type { JSX } from 'react';
import { Button } from '../ui/bits';
import { useUI } from '../ui/uiState';
import { maybeChat } from '../ai/copilotStore.ts';
import { generateDiagram, MODE_SPECS } from '../ai/modes.ts';
import { DSL_MODES, MODE_LABEL } from './vocab.ts';
import type { DslMode } from './vocab.ts';
import { useDsl } from './dslStore.ts';

const EXAMPLES: Record<DslMode, string> = {
  flowchart: `1. Receive the support ticket
2. Is it a security report?
   - Yes: page the on-call engineer
   - No: triage into the backlog
3. Acknowledge to the reporter
4. Close the ticket`,
  sequence: `User submits the login form to the web app
Web app sends the credentials to the identity provider
Identity provider returns a token to the web app
Web app requests the profile from the API
API returns the profile to the web app`,
  erd: `A customer has many orders.
An order has many line items.
A line item belongs to a product.
A customer has one billing address.`,
  cloud: `Users hit the CDN
CDN -> load balancer
load balancer -> web frontend
web frontend -> api service
api service -> postgres database
api service -> redis cache
api service -> kafka topic
kafka topic -> billing worker`,
};

export default function PromptTab(): JSX.Element {
  const [mode, setMode] = useState<DslMode>('flowchart');
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ source: string; notes: string[] } | null>(null);
  const load = useDsl((s) => s.load);
  const notify = useUI((s) => s.notify);
  const chat = maybeChat();

  const run = (): void => {
    if (!prompt.trim() || busy) return;
    setBusy(true);
    void (async () => {
      try {
        const out = await generateDiagram({ prompt, mode, chat });
        load(out.dsl, `${MODE_LABEL[out.mode].toLowerCase()} from a prompt (${out.source})`, out.notes);
        setResult({ source: out.source, notes: out.notes });
        notify(`Diagram generated (${out.source === 'model' ? 'model' : 'no model — rule based'})`);
      } catch (err) {
        notify(`Generation failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <div className="dsl-body" data-testid="dsl-prompt">
      <div className="dsl-modes">
        {DSL_MODES.map((m) => (
          <button
            key={m} type="button" className={`dsl-mode${mode === m ? ' on' : ''}`}
            data-testid={`prompt-mode-${m}`} onClick={() => setMode(m)} title={MODE_SPECS[m].hint}
          >
            {MODE_LABEL[m]}
          </button>
        ))}
      </div>
      <p className="hint">{MODE_SPECS[mode].hint}</p>
      <textarea
        className="inp area" rows={9} value={prompt} placeholder={EXAMPLES[mode]}
        data-testid="prompt-input"
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') run();
        }}
      />
      <div className="row wrap">
        <Button kind="primary" onClick={run} disabled={busy || !prompt.trim()}>
          {busy ? 'Generating…' : 'Generate'}
        </Button>
        <Button onClick={() => setPrompt(EXAMPLES[mode])}>Use the example</Button>
        <span className="hint">{chat ? 'a model is connected' : 'no model — rule based'}</span>
      </div>
      {result ? (
        <div className="dsl-notes" data-testid="prompt-result">
          <p className="hint"><b>{result.source === 'model' ? 'From the model' : 'Built by rule'}</b></p>
          {result.notes.map((n, i) => <p key={i} className="hint">{n}</p>)}
        </div>
      ) : null}
    </div>
  );
}
