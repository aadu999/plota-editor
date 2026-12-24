/**
 * Feature bootstrap for the diagram-as-code pane, the template gallery, the
 * mode-aware prompt generator and the code importers.
 *
 * Everything is registered through `ui/commandRegistry` (one left panel and a
 * command set) plus one body-mounted dock, so no shared chrome file has to
 * know this feature exists. Idempotent.
 */
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { useEditor } from '../engine/store';
import { useUI } from '../ui/uiState';
import { registerCommands, registerPanel } from '../ui/commandRegistry';
import CodePane from './CodePane.tsx';
import TemplatePanel from './TemplatePanel.tsx';
import { useDsl } from './dslStore.ts';
import { docToCode } from './generate.ts';
import { TEMPLATES } from './templates.ts';
import { MODE_LABEL } from './vocab.ts';

const ui = (): ReturnType<typeof useUI.getState> => useUI.getState();

let ready = false;

function addPanel(p: Parameters<typeof registerPanel>[0]): void {
  registerPanel(p);
  if (typeof setTimeout === 'function') setTimeout(() => registerPanel(p), 0);
}

function injectCss(): void {
  if (typeof document === 'undefined' || document.getElementById('dg-dsl-css')) return;
  const el = document.createElement('style');
  el.id = 'dg-dsl-css';
  el.textContent = `
:root { --dg-dsl-w: 430px; }
body.dg-dsl-open .dg-canvas { right: var(--dg-dsl-w); }
.dsl-pane{position:fixed;z-index:35;display:flex;flex-direction:column;min-width:280px;
  background:var(--c-panel,#0E1420);color:var(--c-text,#DCE6F2);
  border-left:1px solid var(--c-line,#1F2A3B);font:400 12.5px/1.45 var(--font,system-ui);
  box-shadow:-8px 0 24px rgba(0,0,0,.45);overflow:hidden}
.dsl-pane.dsl-embedded{position:static;z-index:auto;min-width:0;width:100%;height:100%;flex:1 1 auto;min-height:0;border-left:0;box-shadow:none;background:transparent}
.dsl-launch{position:fixed;z-index:34;border:1px solid var(--c-line,#1F2A3B);
  background:var(--c-panel,#0E1420);color:var(--c-accent,#5EDCF5);border-radius:7px;
  padding:5px 10px;font:600 11.5px/1 ui-monospace,SFMono-Regular,Menlo,monospace;cursor:pointer;
  box-shadow:0 4px 14px rgba(9,20,38,.16)}
.dsl-launch:hover{background:var(--c-accent-dim,rgba(94,220,245,.14))}
.dsl-grip{position:absolute;left:0;top:0;bottom:0;width:6px;cursor:col-resize;z-index:2}
.dsl-grip:hover{background:var(--c-accent-dim,rgba(94,220,245,.14))}
.dsl-head{display:flex;align-items:center;gap:8px;padding:7px 8px 6px 12px;border-bottom:1px solid var(--c-line)}
.dsl-title{font-weight:650;font-size:12.5px}
.dsl-tabs{display:flex;gap:2px;padding:4px 6px 0;border-bottom:1px solid var(--c-line);overflow-x:auto}
.dsl-tabs .tab{white-space:nowrap}
.dsl-bar{display:flex;align-items:center;gap:6px;padding:6px 8px;flex-wrap:wrap}
.dsl-bar .sel{max-width:150px}
.dsl-ed{display:flex;flex:1 1 auto;min-height:0;border-top:1px solid var(--c-line);
  font:12px/18px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.dsl-gut{flex:0 0 auto;padding:8px 6px 8px 8px;text-align:right;color:var(--c-text-mute,#8193AA);
  background:var(--c-panel-2,rgba(127,127,127,.06));overflow:hidden;user-select:none;min-width:32px}
.dsl-gl{height:18px}
.dsl-gl.err{color:var(--c-red,#EC6A6A);font-weight:700}
.dsl-gl.warn{color:var(--c-amber,#E5A33D)}
.dsl-code{position:relative;flex:1 1 auto;min-width:0}
.dsl-hl,.dsl-ta{position:absolute;inset:0;margin:0;padding:8px 10px;border:0;
  font:inherit;letter-spacing:normal;tab-size:2;white-space:pre;overflow:auto;
  word-break:normal;overflow-wrap:normal}
.dsl-hl{pointer-events:none;color:var(--c-text,#DCE6F2);z-index:0}
.dsl-ta{background:transparent;color:transparent;caret-color:var(--c-accent,#5EDCF5);
  resize:none;outline:none;z-index:1}
.dsl-ta::selection{background:rgba(94,220,245,.26)}
.dsl-line{display:block;min-height:18px}
.dsl-line-err{background:rgba(236,106,106,.16);box-shadow:inset 2px 0 0 var(--c-red,#EC6A6A)}
.dsl-line-warn{background:rgba(229,163,61,.13)}
.dsl-kw{color:var(--c-violet,#A78BFA);font-weight:650}
.dsl-key{color:var(--c-accent,#5EDCF5);font-weight:650}
.dsl-id{color:var(--c-text,#DCE6F2)}
.dsl-str{color:var(--c-green,#37C07A)}
.dsl-num{color:var(--c-amber,#E5A33D)}
.dsl-op{color:var(--c-red,#EC6A6A);font-weight:700}
.dsl-punct{color:var(--c-text-mute,#8193AA)}
.dsl-attr{color:var(--c-violet,#A78BFA)}
.dsl-val{color:var(--c-blue,#4F9BE8)}
.dsl-com{color:var(--c-text-mute,#8193AA);font-style:italic}
.dsl-bad{color:var(--c-red,#EC6A6A);text-decoration:underline wavy currentColor}
.dsl-diags{max-height:132px;overflow:auto;border-top:1px solid var(--c-line);padding:6px 8px;font-size:11px}
.dsl-diags.has-err{background:rgba(236,106,106,.08)}
.dsl-diags ul{margin:0;padding-left:16px;line-height:1.5}
.dsl-diags li.error{color:var(--c-red,#EC6A6A)}
.dsl-diags li.warning{color:var(--c-amber,#E5A33D)}
.dsl-stale{margin:0 0 4px;font-size:11px;color:var(--c-red,#EC6A6A);font-weight:600}
.dsl-origin{padding:4px 8px 6px;margin:0}
.dsl-body{flex:1 1 auto;min-height:0;overflow:auto;padding:8px;display:flex;flex-direction:column;gap:8px}
.dsl-body .area{width:100%;box-sizing:border-box}
.dsl-body .mono{font:12px/18px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.dsl-modes{display:flex;flex-wrap:wrap;gap:4px}
.dsl-mode{border:1px solid var(--c-line);background:none;border-radius:999px;padding:3px 10px;
  font:inherit;font-size:11.5px;cursor:pointer;color:inherit}
.dsl-mode.on{background:var(--c-accent-dim,rgba(94,220,245,.14));border-color:var(--c-accent-line,rgba(94,220,245,.42));
  color:var(--c-accent,#5EDCF5);font-weight:650}
.dsl-notes{border:1px solid var(--c-line-soft);border-radius:10px;padding:7px 9px;background:color-mix(in srgb,var(--c-panel-2) 55%,transparent)}
.dsl-notes p{margin:0 0 3px}
.dsl-tpl-grid{display:grid;grid-template-columns:1fr;gap:6px}
.dsl-tpl{display:flex;flex-direction:column;gap:2px;text-align:left;border:1px solid var(--c-line-soft);
  border-radius:10px;padding:8px 10px;background:color-mix(in srgb,var(--c-panel-2) 55%,transparent);color:inherit;cursor:pointer;font:inherit}
.dsl-tpl:hover{background:var(--c-panel-3,rgba(127,127,127,.16));border-color:var(--c-accent-line,rgba(94,220,245,.42))}
.dsl-tpl-mode{font-size:10px;text-transform:uppercase;letter-spacing:.04em;color:var(--c-accent,#5EDCF5);font-weight:700}
.dsl-tpl-name{font-size:12.5px;font-weight:650}
.dsl-tpl-blurb{font-size:11px;color:var(--c-text-mute,#64748b);line-height:1.4}
[data-panel="templates"] .dsl-tpl-grid{grid-template-columns:1fr}
`;
  document.head.appendChild(el);
}

function mountPane(): void {
  if (typeof document === 'undefined' || document.getElementById('dg-dsl-pane')) return;
  const host = document.createElement('div');
  host.id = 'dg-dsl-pane';
  document.body.appendChild(host);
  createRoot(host).render(createElement(CodePane, { embedded: false }));
}

const openPane = (): void => {
  useDsl.getState().setOpen(true);
};

/** Bring the code pane and the gallery up. Safe to call more than once. */
export function initDslFeatures(): void {
  if (ready) return;
  ready = true;
  injectCss();
  mountPane();

  addPanel({
    id: 'templates', title: 'Templates', side: 'left', order: 35, icon: 'copy',
    render: () => createElement(TemplatePanel),
  });
  addPanel({
    id: 'code', title: 'Code', side: 'right', order: 50, icon: 'text',
    render: () => createElement(CodePane, { embedded: true }),
  });

  registerCommands([
    {
      id: 'dsl.pane.toggle', title: 'Code panel: open in right sidebar', group: 'Code',
      icon: 'text', keywords: 'dsl code editor diagram as code source sidebar',
      run: () => { useDsl.getState().setOpen(false); ui().setRightTab('code'); },
    },
    {
      id: 'dsl.pane.fromCanvas', title: 'Diagram code: rebuild the source from the canvas', group: 'Code',
      icon: 'text', keywords: 'dsl code regenerate canvas source round trip',
      run: () => { openPane(); useDsl.getState().pullFromCanvas(); },
    },
    {
      id: 'dsl.format', title: 'Diagram code: format the source', group: 'Code', icon: 'check',
      keywords: 'dsl format tidy canonical pretty print',
      run: () => { openPane(); useDsl.getState().format(); },
    },
    {
      id: 'dsl.copy', title: 'Diagram code: copy the source', group: 'Code', icon: 'copy',
      keywords: 'dsl copy clipboard source export code',
      run: () => {
        const code = docToCode(useEditor.getState().doc);
        void navigator.clipboard?.writeText(code).then(
          () => ui().notify('Diagram source copied'),
          () => ui().notify('The clipboard is not available here'));
      },
    },
    {
      id: 'dsl.prompt', title: 'Diagram code: generate from a prompt', group: 'Code', icon: 'ai',
      keywords: 'prompt generate diagram mode flowchart sequence erd cloud diagramgpt',
      run: () => {
        openPane();
        window.dispatchEvent(new CustomEvent('plota:dsl-tab', { detail: 'prompt' }));
      },
    },
    {
      id: 'dsl.import.clipboard', title: 'Diagram code: build a diagram from code on the clipboard',
      group: 'Code', icon: 'upload',
      keywords: 'sql prisma django openapi swagger docker compose kubernetes terraform import code erd',
      run: () => {
        openPane();
        void (async () => {
          try {
            const text = await navigator.clipboard.readText();
            if (!text.trim()) { ui().notify('The clipboard has no text to read.'); return; }
            const { codeToDsl, CODE_KIND_LABEL } = await import('../ai/codeImport.ts');
            const out = codeToDsl(text);
            useDsl.getState().load(out.dsl, CODE_KIND_LABEL[out.kind], out.notes);
            ui().notify(`Imported as ${CODE_KIND_LABEL[out.kind]}`);
          } catch {
            ui().notify('The clipboard could not be read — paste into the “From code” tab instead.');
          }
        })();
      },
    },
    {
      id: 'dsl.templates.show', title: 'Templates: open the gallery', group: 'Code', icon: 'copy',
      keywords: 'template gallery starting point example diagram aws microservices erd sequence',
      run: () => {
        const u = ui();
        if (!u.leftOpen) u.toggleLeft();
        u.setLeftTab('templates' as never);
      },
    },
    ...TEMPLATES.map((t) => ({
      id: `dsl.template.${t.id}`,
      title: `Template: ${t.name} (${MODE_LABEL[t.mode].toLowerCase()})`,
      group: 'Templates',
      keywords: `template ${t.tags.join(' ')} ${t.mode}`,
      run: () => useDsl.getState().loadTemplate(t.id),
    })),
  ]);
}
