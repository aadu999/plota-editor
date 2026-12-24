/**
 * The Help panel (left rail, `Help` tab).
 *
 * Pure presentation: every list it draws comes from `ui/helpFeature.ts`, and
 * the shortcut table there is generated from `ui/shortcuts.ts`. Nothing is
 * transcribed by hand, so the panel cannot drift from what the app binds.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import { Icon } from './icons';
import { Section } from './bits';
import { backdropDismiss, useModalChrome } from './modalChrome';
import { useUI } from './uiState';
import {
  FIRST_FIVE_MINUTES, HELP_TASKS, WHATS_NEW,
  filterShortcuts, filterTasks, runHelpTask, shortcutGroups, shortcutRows,
} from './helpFeature';
import type { HelpTask } from './helpFeature';

function Tasks({ query, onRun }: { query: string; onRun: (task: HelpTask) => void }): JSX.Element {
  const tasks = useMemo(() => filterTasks(query, HELP_TASKS), [query]);
  if (!tasks.length) return <p className="help-empty">No task matches “{query}”.</p>;
  return (
    <>
      {tasks.map((t: HelpTask) => (
        <button key={t.id} type="button" className="help-task" title={t.hint}
          data-help-task={t.id} onClick={() => onRun(t)}>
          <b>{t.title}</b>
          <span>{t.hint}</span>
        </button>
      ))}
    </>
  );
}

function Shortcuts({ query }: { query: string }): JSX.Element {
  const rows = useMemo(() => shortcutRows(), []);
  const groups = useMemo(() => shortcutGroups(filterShortcuts(query, rows)), [query, rows]);
  const total = filterShortcuts(query, rows).length;
  return (
    <>
      <p className="help-lede" data-help-shortcut-count={total}>
        {total} of {rows.length} shortcuts. Generated from <code>src/ui/shortcuts.ts</code>.
      </p>
      {groups.map((g) => (
        <div key={g.group}>
          <div className="help-gt">{g.group}</div>
          <table className="help-keys">
            <tbody>
              {g.rows.map((r) => (
                <tr key={r.id} data-help-shortcut={r.id}>
                  <td className="k">{r.keys}</td>
                  <td>{r.label}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {!total ? <p className="help-empty">No shortcut matches “{query}”.</p> : null}
    </>
  );
}

export default function HelpPanel(): JSX.Element {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const scroll = useRef<HTMLDivElement>(null);

  // `help.shortcuts` / `help.tasks` / `help.whatsnew` scroll their section into
  // view after opening the panel
  useEffect(() => {
    const jump = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      setOpen(id);
      setTimeout(() => {
        scroll.current?.querySelector(`[data-help-section="${id}"]`)?.scrollIntoView({ block: 'start' });
      }, 0);
    };
    window.addEventListener('plota:help-section', jump);
    return () => window.removeEventListener('plota:help-section', jump);
  }, []);

  return (
    <div className="panel-scroll" data-panel="help" ref={scroll}>
      <div className="panel-search inline">
        <Icon name="search" size={13} />
        <input
          className="inp"
          placeholder="Search shortcuts and tasks…"
          aria-label="Search help"
          data-help-search="1"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') setQuery('');
          }}
        />
      </div>

      <div data-help-section="start">
        <Section title="First five minutes" defaultOpen>
          {FIRST_FIVE_MINUTES.map((s) => (
            <p key={s.title} className="help-step"><b>{s.title}</b><span>{s.body}</span></p>
          ))}
          <p className="help-lede">
            Press Ctrl/⌘ K for the command palette — every command in the app, fuzzy-searchable.
            Right-click anything for a menu built for that target. F1 or <kbd>?</kbd> reopens this panel.
          </p>
        </Section>
      </div>

      <div data-help-section="tasks">
        <Section title="How do I…" defaultOpen>
          {/* the dialog is modal: close it first, so the panel, tool or dialog
              the task opens is what the user sees, not a backdrop over it */}
          <Tasks query={query} onRun={(task) => { useUI.getState().setHelp(false); runHelpTask(task); }} />
        </Section>
      </div>

      <div data-help-section="keys">
        <Section title="Keyboard shortcuts" defaultOpen>
          <Shortcuts query={query} />
        </Section>
      </div>

      <div data-help-section="news">
        <Section title="What’s new" defaultOpen={open === 'news'}>
          <div className="help-news">
            {WHATS_NEW.map((n) => (
              <div key={`${n.version}-${n.title}`}>
                <div className="help-gt">{n.version} · {n.title}</div>
                <ul>{n.points.map((p) => <li key={p}>{p}</li>)}</ul>
              </div>
            ))}
          </div>
        </Section>
      </div>

      <div data-help-section="more">
        <Section title="More documentation" defaultOpen={false}>
          <p className="help-lede">
            The user guide is at <a href="https://docs.plota.live" target="_blank" rel="noreferrer">docs.plota.live</a>:
            getting started, canvas and selection, shapes and stencils, connectors and Smart Route,
            text and styling, layers and pages, data, import/export, the AI copilot (including the
            Ollama setup), shortcuts and troubleshooting, Mermaid, the command line, notes and badges,
            and the AI agent chapters below.
          </p>
          <p className="help-lede">
            <b>Slide decks and charts:</b>{' '}
            <a href="https://docs.plota.live/presentations/" target="_blank" rel="noreferrer">Presentations</a> (layouts,
            themes, PowerPoint templates, presenter view, builds and Morph) and{' '}
            <a href="https://docs.plota.live/charts/" target="_blank" rel="noreferrer">Data charts</a> (CSV to bar, line,
            pie, sankey and more; editing a chart in the Inspector).
          </p>
          <p className="help-lede">
            <b>From an AI agent</b> (Claude Code, Grok Build, Copilot, Codex, Gemini CLI, Devin and more): run{' '}
            <code>npx -y @plota/cli skill install</code> to teach it Plota
            (<a href="https://docs.plota.live/agent-skills/" target="_blank" rel="noreferrer">Agent skills</a>), or
            connect the hosted MCP server
            (<a href="https://docs.plota.live/mcp/" target="_blank" rel="noreferrer">Plota in AI agents</a>).{' '}
            <a href="https://docs.plota.live/repo-architecture/" target="_blank" rel="noreferrer">Repository to
            architecture</a> covers <code>plota analyze</code>.
          </p>
          <p className="help-lede">
            If Plota saves you time, you can{' '}
            <a href="https://github.com/sponsors/aadu999" target="_blank" rel="noreferrer">sponsor it on GitHub</a>.
          </p>
        </Section>
      </div>
    </div>
  );
}

export function HelpDialog(): JSX.Element | null {
  const setHelp = useUI((s) => s.setHelp);
  const panel = useRef<HTMLDivElement>(null);
  useModalChrome(() => setHelp(false), panel);
  return (
    <div className="help-modal" role="presentation" onPointerDown={backdropDismiss(() => setHelp(false))}>
      <section className="help-dialog" ref={panel} role="dialog" aria-modal="true" aria-labelledby="help-title" tabIndex={-1}>
        <header className="help-dialog-head">
          <div>
            <h2 id="help-title">Help</h2>
            <p>Shortcuts, first steps, and answers to common tasks.</p>
          </div>
          <button type="button" className="ibtn" aria-label="Close help" title="Close help (Escape)" onClick={() => setHelp(false)}>
            <Icon name="close" size={16} />
          </button>
        </header>
        <HelpPanel />
      </section>
    </div>
  );
}
