/**
 * Feature bootstrap for the AI copilot.
 *
 * Everything is registered through `ui/commandRegistry` — one left panel, two
 * canvas overlays and a command set — plus a body-mounted command bar, so no
 * shared chrome file has to know these features exist. Idempotent.
 *
 * Command ids are stable and documented in `src/ai/COMMANDS.md`; they are the
 * contract the MCP server can expose to other agents.
 */
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { useEditor } from '../engine/store';
import { useUI } from '../ui/uiState';
import { registerCommands, registerOverlay, registerPanel } from '../ui/commandRegistry';
import CopilotPanel from './CopilotPanel.tsx';
import GhostPreview from './GhostPreview.tsx';
import NodeActions from './NodeActions.tsx';
import CommandBar from './CommandBar.tsx';
import { applyOpsNow, useCopilot } from './copilotStore.ts';
import { nodeActions } from './nodeActions.ts';
import { maybeVectors } from './copilotStore.ts';
import { messyDoc } from './fixtures.ts';
import { LABEL_ACTIONS } from './labels.ts';
import { useProviders } from './providerStore.ts';

/** Open the inline AI command bar (⌘I). Exported so other code can call it. */
export const openCommandBar = (): void => {
  window.dispatchEvent(new CustomEvent('plota:ai-bar', { detail: true }));
};

const ed = () => useEditor.getState();
const ui = () => useUI.getState();
const cp = () => useCopilot.getState();

let ready = false;

const showPanel = (): void => {
  // the copilot is registered on the right rail (below), not the left
  ui().setAI(true);
};

/** Panels must survive the Shell mounting after us — register twice. */
function addPanel(p: Parameters<typeof registerPanel>[0]): void {
  registerPanel(p);
  if (typeof setTimeout === 'function') setTimeout(() => registerPanel(p), 0);
}

function injectCss(): void {
  if (typeof document === 'undefined' || document.getElementById('dg-ai-css')) return;
  const el = document.createElement('style');
  el.id = 'dg-ai-css';
  el.textContent = `
[data-panel="copilot"] .cp-banner{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:6px 6px 4px}
[data-panel="copilot"] .cp-honest{margin:0 8px 6px;line-height:1.5}
[data-panel="copilot"] .cp-log{max-height:150px;overflow:auto;margin-bottom:6px}
[data-panel="copilot"] .cp-msg{margin:0 0 4px;font-size:11.5px;line-height:1.45}
[data-panel="copilot"] .cp-msg.you{color:var(--c-text-mute)}
[data-panel="copilot"] .cp-plan{margin-top:8px;border:1px solid var(--c-line);border-radius:6px;padding:8px}
[data-panel="copilot"] .cp-plan-h{display:flex;align-items:center;gap:6px;margin-bottom:4px}
[data-panel="copilot"] .cp-ops{margin:4px 0;padding-left:16px;font-size:11.5px;line-height:1.55}
[data-panel="copilot"] .cp-undo{display:flex;align-items:center;gap:6px;margin:4px 6px;padding:4px 6px;
  border:1px solid var(--c-line);border-radius:6px;font-size:11.5px}
[data-panel="copilot"] .cp-actions{display:flex;flex-wrap:wrap;gap:4px}
[data-panel="copilot"] .cp-hit{display:flex;width:100%;gap:8px;align-items:center;background:none;border:0;
  padding:3px 4px;text-align:left;color:inherit;cursor:pointer;font-size:11.5px;border-radius:4px}
[data-panel="copilot"] .cp-hit:hover{background:var(--c-hover,rgba(127,127,127,.12))}
[data-panel="copilot"] .cp-stream{margin:6px;border:1px solid var(--c-line);border-radius:6px;padding:6px}
[data-panel="copilot"] .cp-stream pre{margin:4px 0 0;white-space:pre-wrap;word-break:break-word;
  font-size:10.5px;line-height:1.4;max-height:140px;overflow:auto;opacity:.85}
[data-panel="copilot"] .cp-problem{margin:6px 0;border:1px solid var(--c-line);background:rgba(236, 106, 106, .10);
  border-radius:6px;padding:8px}
[data-panel="copilot"] .cp-problem-h{margin:0 0 6px;font-weight:650;color:var(--c-red);font-size:11.5px;line-height:1.45}
[data-panel="copilot"] .cp-help-pre{margin:0 0 6px;white-space:pre-wrap;word-break:break-word;font-size:10.5px;
  line-height:1.5;max-height:260px;overflow:auto;background:var(--c-panel-2,rgba(127,127,127,.08));
  border-radius:5px;padding:6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
[data-panel="copilot"] .cp-caps{margin:2px 0 6px;padding-left:16px;font-size:11.5px;line-height:1.55}
[data-panel="copilot"] .cp-caps.needs{opacity:.75}
[data-panel="copilot"] .pill.ready{color:var(--c-green)}
[data-panel="copilot"] .pill.error{color:var(--c-red)}
[data-panel="copilot"] .cp-hit-t{flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ai-bar-wrap{position:fixed;inset:0 0 auto;top:74px;z-index:60;display:flex;flex-direction:column;
  align-items:center;gap:6px;pointer-events:auto}
.ai-bar-wrap::before{content:"";position:fixed;inset:0;background:rgba(8,15,26,.28);z-index:-1}
.ai-bar{display:flex;align-items:center;gap:8px;width:min(680px,92vw);background:var(--c-panel,#fff);
  border:1px solid var(--c-line,var(--c-text-dim));border-radius:10px;padding:8px 12px;box-shadow:0 12px 34px rgba(9,20,38,.24)}
.ai-bar-mark{color:var(--c-accent, #2C7BE5);font-size:14px}
.ai-bar-inp{flex:1 1 auto;border:0;outline:0;background:none;font:inherit;font-size:14px;color:inherit}
.ai-bar-hint{font-size:10.5px;color:var(--c-text-mute,#64748b);white-space:nowrap}
.ai-bar-plan,.ai-bar-ex,.ai-bar-err{width:min(680px,92vw);background:var(--c-panel,#fff);
  border:1px solid var(--c-line,var(--c-text-dim));border-radius:8px;padding:8px 12px;font-size:12px;
  box-shadow:0 10px 28px rgba(9,20,38,.18);margin:0}
.ai-bar-err{color:var(--c-red)}
.ai-bar-title{margin:0 0 4px;font-weight:650}
.ai-bar-plan ul{margin:0;padding-left:16px;line-height:1.55}
.ai-bar-ex button{background:none;border:0;color:var(--c-accent, #2C7BE5);cursor:pointer;font:inherit;padding:0 6px 0 0;text-decoration:underline}
`;
  document.head.appendChild(el);
}

function mountCommandBar(): void {
  if (typeof document === 'undefined' || document.getElementById('dg-ai-bar')) return;
  const host = document.createElement('div');
  host.id = 'dg-ai-bar';
  document.body.appendChild(host);
  createRoot(host).render(createElement(CommandBar));
}

/**
 * Bring the copilot up. Safe to call more than once.
 */
export function initAIFeatures(): void {
  if (ready) return;
  ready = true;
  injectCss();
  mountCommandBar();

  addPanel({
    id: 'copilot', title: 'Copilot', side: 'right', order: 5, icon: 'ai',
    render: () => createElement(CopilotPanel),
  });

  registerOverlay({ id: 'ai-ghost-preview', layer: 'canvas', order: 80, render: () => createElement(GhostPreview) });
  registerOverlay({ id: 'ai-node-actions', layer: 'canvas', order: 90, render: () => createElement(NodeActions) });

  registerCommands([
    { id: 'ai.copilot.show', title: 'AI copilot: open the panel', group: 'AI', icon: 'ai',
      keywords: 'ai copilot assistant chat panel', run: showPanel },
    { id: 'ai.bar.open', title: 'AI command bar (⌘I)', group: 'AI', icon: 'ai',
      keywords: 'ai command bar inline prompt instruction', run: openCommandBar },
    { id: 'ai.plan.apply', title: 'AI: apply the pending plan', group: 'AI', icon: 'check',
      keywords: 'ai apply plan proposal', enabled: () => !!cp().proposal, run: () => cp().apply() },
    { id: 'ai.plan.discard', title: 'AI: discard the pending plan', group: 'AI', icon: 'close',
      keywords: 'ai discard plan proposal', enabled: () => !!cp().proposal, run: () => cp().clear() },
    { id: 'ai.plan.undo', title: 'AI: undo the last applied plan', group: 'AI', icon: 'undo',
      keywords: 'ai undo revert plan', enabled: () => !!cp().lastApplied, run: () => cp().undoLast() },

    { id: 'ai.critique.run', title: 'AI: check this diagram for problems', group: 'AI', icon: 'warn',
      keywords: 'ai critique review lint improve layout contrast alignment',
      run: () => { showPanel(); void cp().runCritique(); } },
    { id: 'ai.critique.fixAll', title: 'AI: preview every mechanical fix', group: 'AI', icon: 'check',
      keywords: 'ai fix all critique repair', run: () => { showPanel(); cp().applyAllFixes(); } },

    { id: 'ai.outline.fromClipboard', title: 'AI: build a diagram from clipboard text', group: 'AI', icon: 'upload',
      keywords: 'ai outline text notes paste generate diagram',
      run: () => {
        showPanel();
        void (async () => {
          try {
            const text = await navigator.clipboard.readText();
            if (text.trim()) cp().fromOutline(text);
            else ui().notify('The clipboard has no text to read.');
          } catch {
            ui().notify('The clipboard could not be read — paste into the Copilot panel instead.');
          }
        })();
      } },

    { id: 'ai.icons.find', title: 'AI: find an icon (bundled + Iconify)', group: 'AI', icon: 'search',
      keywords: 'ai icon search find logo aws gcp azure iconify vendor mark cloud',
      hint: 'Searches the bundled catalogue and, when online, Iconify — including the real AWS/GCP/Azure service marks.',
      run: () => { showPanel(); void cp().findIcon(); } },
    { id: 'ai.icons.findAws', title: 'AI: find AWS service icons', group: 'AI', icon: 'search',
      keywords: 'ai icon aws lambda s3 amazon logo iconify service mark',
      run: () => { showPanel(); void cp().findIcon('aws-lambda'); } },

    { id: 'ai.connect.smart', title: 'AI: connect the selection to a related shape', group: 'AI', icon: 'connect',
      keywords: 'ai smart connect related semantic edge',
      enabled: () => ed().sel.nodes.length >= 1, run: () => { showPanel(); cp().connectSelected(); } },
    { id: 'ai.group.related', title: 'AI: group semantically related shapes', group: 'AI', icon: 'shape',
      keywords: 'ai group cluster container semantic', run: () => { showPanel(); cp().groupRelated(); } },
    { id: 'ai.duplicates.merge', title: 'AI: merge duplicate shapes', group: 'AI', icon: 'copy',
      keywords: 'ai duplicate merge near identical labels', run: () => { showPanel(); cp().mergeDuplicates(); } },

    ...LABEL_ACTIONS.map((a) => ({
      id: `ai.labels.${a.id}`,
      title: `AI labels: ${a.title.toLowerCase()}`,
      group: 'AI',
      keywords: `ai label rewrite ${a.id} ${a.hint.toLowerCase()}`,
      run: () => { showPanel(); cp().runLabels(a.id); },
    })),

    { id: 'ai.node.actions', title: 'AI: actions for the selected shape', group: 'AI', icon: 'ai',
      keywords: 'ai node actions suggestions context',
      enabled: () => ed().sel.nodes.length === 1,
      run: () => {
        const id = ed().sel.nodes[0];
        const actions = nodeActions(ed().doc, id, maybeVectors());
        if (!actions.length) { ui().notify('Nothing to suggest for that shape.'); return; }
        cp().proposeOps(actions[0].title, actions[0].ops, [actions[0].hint], 'rule');
        showPanel();
      } },
    { id: 'ai.node.applyFirst', title: 'AI: apply the top suggestion for the selected shape', group: 'AI',
      keywords: 'ai node apply suggestion quick',
      enabled: () => ed().sel.nodes.length === 1,
      run: () => {
        const id = ed().sel.nodes[0];
        const [first] = nodeActions(ed().doc, id, maybeVectors());
        if (!first) { ui().notify('Nothing to suggest for that shape.'); return; }
        applyOpsNow(`AI: ${first.title}`, first.ops);
      } },

    { id: 'ai.model.settings', title: 'AI: model settings (Ollama, OpenAI-compatible, WebLLM)', group: 'AI', icon: 'ai',
      keywords: 'ai model provider ollama llm settings local server openai compatible lm studio',
      run: () => { showPanel(); void useProviders.getState().detect(); } },
    { id: 'ai.model.detectOllama', title: 'AI: detect a local Ollama daemon', group: 'AI', icon: 'ai',
      keywords: 'ai ollama detect local model daemon 11434 refresh',
      run: () => {
        showPanel();
        void (async () => {
          const st = useProviders.getState();
          await st.detect();
          const now = useProviders.getState();
          ui().notify(now.message || 'Ollama detection finished.');
        })();
      } },
    { id: 'ai.model.test', title: 'AI: test the model connection', group: 'AI', icon: 'check',
      keywords: 'ai test connection model latency ping ollama',
      run: () => {
        showPanel();
        void (async () => {
          const r = await useProviders.getState().testConnection();
          ui().notify(r.ok ? `${r.model} replied in ${r.ms} ms` : `Model test failed: ${r.error ?? 'unknown error'}`);
        })();
      } },

    { id: 'ai.sample.messy', title: 'AI: load the messy sample diagram (for testing the critique)', group: 'AI',
      keywords: 'ai sample messy demo test critique fixture',
      run: () => {
        ed().loadDoc(messyDoc());
        showPanel();
        ui().notify('Loaded the messy sample — run “Check the diagram”.');
      } },
  ]);
}
