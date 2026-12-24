/**
 * The inline AI command bar — ⌘/Ctrl + I anywhere in the app.
 *
 * One line: describe the change, press Enter, read the plan, press Enter again
 * to apply (or Esc to discard). It is mounted on `document.body` from
 * `init.ts`, so it needs no change to the shell and never fights the existing
 * command palette (⌘K).
 */
import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { useEditor } from '../engine/store';
import { useCopilot } from './copilotStore.ts';
import { isLLMReady } from './llm';

const EXAMPLES = [
  'tidy the layout',
  'make labels consistent',
  'add the missing branch',
  'split this into two swimlanes',
  'group related shapes',
];

export default function CommandBar(): JSX.Element | null {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const propose = useCopilot((s) => s.propose);
  const apply = useCopilot((s) => s.apply);
  const clear = useCopilot((s) => s.clear);
  const proposal = useCopilot((s) => s.proposal);
  const busy = useCopilot((s) => s.busy);
  const error = useCopilot((s) => s.error);
  const sel = useEditor((s) => s.sel.nodes.length);

  useEffect(() => {
    const onOpen = (): void => { setOpen(true); setTimeout(() => inputRef.current?.focus(), 0); };
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        e.stopPropagation();
        onOpen();
      }
    };
    window.addEventListener('plota:ai-bar', onOpen as EventListener);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('plota:ai-bar', onOpen as EventListener);
      window.removeEventListener('keydown', onKey, true);
    };
  }, []);

  if (!open) return null;

  const close = (): void => { setOpen(false); clear(); };

  return (
    <div className="ai-bar-wrap" data-testid="ai-command-bar" onPointerDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="ai-bar">
        <span className="ai-bar-mark">✦</span>
        <input
          ref={inputRef}
          className="ai-bar-inp"
          placeholder={`Describe the change${sel ? ` to the ${sel} selected shape${sel === 1 ? '' : 's'}` : ''}…`}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') { close(); return; }
            if (e.key !== 'Enter') return;
            e.preventDefault();
            if (proposal) { apply(); setOpen(false); setText(''); }
            else void propose(text);
          }}
        />
        <span className="ai-bar-hint">
          {busy ? 'thinking…' : proposal ? 'Enter to apply · Esc to discard' : isLLMReady() ? 'local model' : 'rule planner'}
        </span>
      </div>
      {error ? <p className="ai-bar-err">{error}</p> : null}
      {proposal ? (
        <div className="ai-bar-plan">
          <p className="ai-bar-title">{proposal.notes[0] ?? proposal.title}</p>
          <ul>{proposal.lines.slice(0, 8).map((l, i) => <li key={i}>{l}</li>)}</ul>
        </div>
      ) : (
        <p className="ai-bar-ex">Try: {EXAMPLES.map((x) => (
          <button key={x} type="button" onClick={() => { setText(x); void propose(x); }}>{x}</button>
        ))}</p>
      )}
    </div>
  );
}
