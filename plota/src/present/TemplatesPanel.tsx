/**
 * The Presentations panel (left rail): every presentation template in one
 * place. Your templates (imported from PowerPoint, saved from a deck,
 * duplicated from a theme) with a cover thumbnail, and the bundled themes;
 * on each, New deck, Apply to the open deck, and the rest (outline, edit,
 * rename, details, duplicate, export, restore the previous version, delete).
 * When a template is open, its brand kit, layouts and default theme are
 * edited here and saved back as a new version.
 */
import { useEffect, useMemo, useState, type JSX } from 'react';
import { createPortal } from 'react-dom';
import { Button, Empty } from '../ui/bits';
import { useEditor } from '../engine/store';
import type { DiagramFile } from '../engine/types';
import { useUI } from '../ui/uiState';
import { DECK_TEMPLATES } from './templates/index.ts';
import { THEMES, THEME_IDS } from './themes.ts';
import { brandFromTheme, patchBrand, type BrandKit, type LogoPlacement } from './brand.ts';
import { templateOf } from './pptx/template.ts';
import {
  brandOf, isDeck, isPresentationTemplate, lookOf, settingsOf, templateKind, templateName, themeOf, withBrand, withSettings,
} from './templateKit.ts';
import { TEMPLATE_LIBRARY_EVENT, listTemplates, type TemplateEntry } from './templateLibrary.ts';
import {
  applyToCurrent, deleteFlow, detailsFlow, duplicateBuiltIn, duplicateFlow, editTemplate, exportTemplate, importTemplateFile,
  kindLabel, libraryIdOf, newDeckFrom, newDeckFromOutline, renameFlow, revertFlow, saveCurrentAsTemplate,
} from './templateActions.ts';
import { usePptxImport } from './pptxImport.ts';

function useLibrary(): { list: TemplateEntry[]; loaded: boolean } {
  const [list, setList] = useState<TemplateEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let live = true;
    const load = (): void => { void listTemplates().then((l) => { if (live) { setList(l); setLoaded(true); } }, () => setLoaded(true)); };
    load();
    window.addEventListener(TEMPLATE_LIBRARY_EVENT, load);
    return () => { live = false; window.removeEventListener(TEMPLATE_LIBRARY_EVENT, load); };
  }, []);
  return { list, loaded };
}

const ago = (t: number): string => {
  const s = (Date.now() - t) / 1000;
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
};

function Swatches({ colors }: { colors: string[] }): JSX.Element {
  return (
    <span className="ptpl-sw" aria-hidden="true">
      {colors.map((c, i) => <span key={i} style={{ background: c }} />)}
    </span>
  );
}

interface MenuItem { label: string; run: () => void; danger?: boolean; hidden?: boolean }

function CardMenu({ items, label }: { items: MenuItem[]; label: string }): JSX.Element {
  // fixed to the viewport, so a card low in the panel never pushes the page into scrolling
  const [at, setAt] = useState<{ right: number; top?: number; bottom?: number; maxHeight: number } | null>(null);
  useEffect(() => {
    if (!at) return;
    const off = (e: Event): void => { if (!(e.target as HTMLElement).closest?.('.ptpl-menu-wrap')) setAt(null); };
    const esc = (e: KeyboardEvent): void => { if (e.key === 'Escape') setAt(null); };
    const close = (): void => setAt(null);
    window.addEventListener('pointerdown', off, true);
    window.addEventListener('keydown', esc);
    window.addEventListener('resize', close);
    return () => { window.removeEventListener('pointerdown', off, true); window.removeEventListener('keydown', esc); window.removeEventListener('resize', close); };
  }, [at]);
  const toggle = (el: HTMLElement): void => {
    if (at) { setAt(null); return; }
    const r = el.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 8;
    const above = r.top - 8;
    const right = Math.max(8, window.innerWidth - r.right);
    setAt(below >= 300 || below >= above
      ? { right, top: r.bottom + 4, maxHeight: below }
      : { right, bottom: window.innerHeight - r.top + 4, maxHeight: above });
  };
  return (
    <span className="ptpl-menu-wrap">
      <button type="button" className="btn ghost sm ptpl-more" aria-haspopup="menu" aria-expanded={!!at} aria-label={`More actions for ${label}`} title="More actions"
        onClick={(ev) => toggle(ev.currentTarget)}>⋯</button>
      {at ? createPortal(
        <div className="drop-menu ptpl-menu ptpl-menu-wrap" role="menu" aria-label={`${label} actions`}
          style={{ position: 'fixed', left: 'auto', right: at.right, ...(at.top !== undefined ? { top: at.top, bottom: 'auto' } : { top: 'auto', bottom: at.bottom }), maxHeight: at.maxHeight, overflowY: 'auto' }}>
          {items.filter((i) => !i.hidden).map((i) => (
            <button key={i.label} type="button" role="menuitem" className={'drop-item' + (i.danger ? ' danger' : '')} onClick={() => { setAt(null); i.run(); }}>
              <span className="drop-l">{i.label}</span>
            </button>
          ))}
        </div>, document.body,
      ) : null}
    </span>
  );
}

function OutlineBox({ id, onDone }: { id: string; onDone: () => void }): JSX.Element {
  const [text, setText] = useState('');
  return (
    <div className="ptpl-outline">
      <textarea className="inp area" rows={6} autoFocus placeholder={'Deck title\nWhy this matters now\n# Chapter one\n42% of customers renew in month one\nNext steps: decide, assign, date'}
        value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.stopPropagation()} aria-label="Outline: a title, then one point per line" />
      <p className="hint">First line: the title. Then one point per line (“# Chapter”, “&gt; quote — who”, “42% …” pick their own layouts).</p>
      <div className="row-btns">
        <Button small onClick={onDone}>Cancel</Button>
        <Button small kind="primary" disabled={text.split('\n').filter((l) => l.trim()).length < 2} onClick={() => { void newDeckFromOutline(id, text).then((ok) => { if (ok) onDone(); }); }}>Build deck</Button>
      </div>
    </div>
  );
}

function TemplateCard({ e, deckOpen }: { e: TemplateEntry; deckOpen: boolean }): JSX.Element {
  const [outline, setOutline] = useState(false);
  const f = e.facts;
  const meta = `${kindLabel(e.kind)} · ${f.layouts} layout${f.layouts === 1 ? '' : 's'} · ${f.aspect}${e.version > 1 ? ` · v${e.version}` : ''}`;
  return (
    <article className="ptpl-card" data-testid={`ptpl-${e.name}`} aria-label={e.name}>
      <button type="button" className="ptpl-thumb" title={`New deck from “${e.name}”`} onClick={() => { void newDeckFrom(e.id); }}>
        {e.thumb ? <img src={e.thumb} alt="" /> : <span className="ptpl-thumb-fill" style={{ background: `linear-gradient(135deg, ${f.colors.dark} 0 55%, ${f.colors.primary} 55% 75%, ${f.colors.accent} 75%)` }} />}
      </button>
      <div className="ptpl-body">
        <div className="ptpl-name" title={e.name}>{e.name}</div>
        <div className="ptpl-meta">{meta}<Swatches colors={[f.colors.primary, f.colors.accent, f.colors.ink, f.colors.bg]} /></div>
        {e.description ? <div className="ptpl-desc">{e.description}</div> : null}
        {e.tags.length ? <div className="ptpl-tags">{e.tags.map((t) => <span key={t}>{t}</span>)}</div> : null}
        <div className="ptpl-acts">
          <Button small kind="primary" onClick={() => { void newDeckFrom(e.id); }}>New deck</Button>
          {deckOpen ? <Button small title="Rebuild the open deck on this template" onClick={() => { void applyToCurrent(e.id); }}>Apply</Button> : null}
          <CardMenu label={e.name} items={[
            { label: 'New deck from an outline…', run: () => setOutline(true) },
            { label: 'Apply to the open deck', run: () => { void applyToCurrent(e.id); }, hidden: deckOpen },
            { label: 'Edit template (open its pages)', run: () => { void editTemplate(e.id); } },
            { label: 'Rename…', run: () => { void renameFlow(e); } },
            { label: 'Name, description and tags…', run: () => { void detailsFlow(e); } },
            { label: 'Duplicate', run: () => { void duplicateFlow(e); } },
            { label: 'Export template (.template.diagram.json)', run: () => { void exportTemplate(e.id, 'json'); } },
            { label: 'Export as agent skill (.zip)', run: () => { void exportTemplate(e.id, 'skill'); } },
            { label: f.ooxml ? 'Export as PowerPoint template (.potx)' : 'Export as .potx (sample slides)', run: () => { void exportTemplate(e.id, 'potx'); } },
            { label: 'Export as PowerPoint (.pptx)', run: () => { void exportTemplate(e.id, 'pptx'); } },
            { label: 'Restore previous version', run: () => { void revertFlow(e); }, hidden: !e.hasPrevious },
            { label: 'Delete…', run: () => { void deleteFlow(e); }, danger: true },
          ]} />
        </div>
        <div className="ptpl-when">saved {ago(e.updatedAt)}{e.size > 2e6 ? ` · ${(e.size / 1e6).toFixed(1)} MB` : ''}</div>
      </div>
      {outline ? <OutlineBox id={e.id} onDone={() => setOutline(false)} /> : null}
    </article>
  );
}

function BuiltInCard({ id, deckOpen }: { id: string; deckOpen: boolean }): JSX.Element {
  const t = THEMES[id];
  const title = DECK_TEMPLATES.find((x) => x.id === id)?.title.split('—').pop()?.trim() ?? t.label;
  const [outline, setOutline] = useState(false);
  return (
    <article className="ptpl-card builtin" data-testid={`ptpl-builtin-${id}`} aria-label={`${title} theme`}>
      <button type="button" className="ptpl-thumb" title={`New deck in ${title}`} onClick={() => { void newDeckFrom(`builtin:${id}`); }}>
        <span className="ptpl-thumb-fill" style={{ background: t.darkBg }}>
          <span className="ptpl-mini" style={{ background: t.bg, borderColor: t.primary }}>
            <span style={{ background: t.primary }} /><span style={{ background: t.accents.accent }} /><span style={{ background: t.line }} />
          </span>
        </span>
      </button>
      <div className="ptpl-body">
        <div className="ptpl-name">{title}</div>
        <div className="ptpl-meta">Built-in theme · {t.fontHead}<Swatches colors={[t.primary, t.accents.accent, t.ink, t.bg]} /></div>
        <div className="ptpl-acts">
          <Button small kind="primary" onClick={() => { void newDeckFrom(`builtin:${id}`); }}>New deck</Button>
          {deckOpen ? <Button small onClick={() => { void applyToCurrent(`builtin:${id}`); }}>Apply</Button> : null}
          <CardMenu label={title} items={[
            { label: 'New deck from an outline…', run: () => setOutline(true) },
            { label: 'Duplicate to my templates (to customise)', run: () => { void duplicateBuiltIn(id); } },
            { label: 'Export as agent skill (.zip)', run: () => { void exportTemplate(`builtin:${id}`, 'skill'); } },
            { label: 'Export as .potx (sample slides)', run: () => { void exportTemplate(`builtin:${id}`, 'potx'); } },
          ]} />
        </div>
      </div>
      {outline ? <OutlineBox id={`builtin:${id}`} onDone={() => setOutline(false)} /> : null}
    </article>
  );
}

const PLACES: LogoPlacement[] = ['footer-right', 'footer-left', 'top-right', 'top-left', 'none'];

function Colour({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }): JSX.Element {
  return (
    <label className="ptpl-colour" title={`${label} ${value}`}>
      <input type="color" value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#000000'} onChange={(e) => onChange(e.target.value.toUpperCase())} aria-label={label} />
      <span>{label}</span>
    </label>
  );
}

/** The open template's brand kit, layouts and default theme, edited in place (saved with Save template). */
function TemplateEditor(): JSX.Element | null {
  const fileMeta = useEditor((s) => s.fileMeta);
  const fileId = useEditor((s) => s.fileId);
  const title = useEditor((s) => s.pages[0]?.doc.title);
  const notify = useUI((s) => s.notify);
  const file = useMemo((): DiagramFile => ({ id: fileId, version: 2, title: title ?? '', pages: useEditor.getState().pages, activePageId: '', ...(fileMeta ? { meta: fileMeta } : {}) }), [fileMeta, fileId, title]);
  if (!isPresentationTemplate(file)) return null;
  const kind = templateKind(file)!;
  const theme = themeOf(file)!;
  const brand: BrandKit = brandOf(file) ?? brandFromTheme(theme, templateName(file));
  const settings = settingsOf(file);
  const lt = templateOf(file);
  const commit = (next: DiagramFile): void => useEditor.setState({ fileMeta: next.meta, dirty: true });
  const edit = (patch: unknown): void => {
    try { commit(withBrand(file, patchBrand(brand, patch))); } catch (e) { notify((e as Error).message); }
  };
  const setSettings = (s: Parameters<typeof withSettings>[1]): void => commit(withSettings(file, s));
  const enabled = settings.enabledLayouts;
  const toggleLayout = (pageId: string): void => {
    const all = lt!.template.layouts.map((l) => l.pageId);
    const cur = enabled?.length ? enabled : all;
    const next = cur.includes(pageId) ? cur.filter((x) => x !== pageId) : [...cur, pageId];
    if (!next.length) { notify('A template keeps at least one layout'); return; }
    setSettings({ enabledLayouts: next.length === all.length ? undefined : next });
  };
  const onLogo = async (files: FileList | null): Promise<void> => {
    const f = files?.[0];
    if (!f) return;
    if (f.size > 400_000) { notify('Use a logo under 400 KB (an SVG or a small PNG)'); return; }
    const src = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(f); });
    edit({ logos: { colour: { src }, placement: brand.logos.placement === 'none' ? 'footer-right' : brand.logos.placement } });
  };
  const libId = libraryIdOf(file);
  return (
    <section className="ptpl-editor" aria-label="Template being edited">
      <div className="ptpl-editor-h">
        <div>
          <div className="ptpl-kicker">Editing {kind === 'pptx' ? 'PowerPoint template' : 'deck look'}</div>
          <div className="ptpl-name">{templateName(file)}</div>
        </div>
        <Button small kind="primary" onClick={() => { void saveCurrentAsTemplate(); }}>{libId ? 'Save template' : 'Save as template'}</Button>
      </div>
      <p className="hint">The brand kit, layouts and default theme apply to every deck built on this template{kind === 'look' ? ' (its sample slides are redrawn when you save)' : ''}.</p>
      <div className="ptpl-colours">
        <Colour label="Primary" value={brand.colors.primary} onChange={(v) => edit({ colors: { primary: v } })} />
        <Colour label="Secondary" value={brand.colors.secondary} onChange={(v) => edit({ colors: { secondary: v } })} />
        <Colour label="Headings" value={brand.colors.heading} onChange={(v) => edit({ colors: { heading: v } })} />
        <Colour label="Text" value={brand.colors.text} onChange={(v) => edit({ colors: { text: v } })} />
        <Colour label="Background" value={brand.colors.bg} onChange={(v) => edit({ colors: { bg: v } })} />
        <Colour label="Dark slides" value={brand.colors.dark.bg} onChange={(v) => edit({ colors: { dark: { bg: v } } })} />
      </div>
      <div className="ptpl-grid2">
        <label>Heading font<input className="inp" defaultValue={brand.fonts.heading} key={`h${brand.fonts.heading}`} onBlur={(e) => { if (e.target.value.trim() && e.target.value !== brand.fonts.heading) edit({ fonts: { heading: e.target.value.trim() } }); }} onKeyDown={(e) => e.stopPropagation()} /></label>
        <label>Body font<input className="inp" defaultValue={brand.fonts.body} key={`b${brand.fonts.body}`} onBlur={(e) => { if (e.target.value.trim() && e.target.value !== brand.fonts.body) edit({ fonts: { body: e.target.value.trim() } }); }} onKeyDown={(e) => e.stopPropagation()} /></label>
        <label className="wide">Footer text<input className="inp" data-testid="ptpl-footer" defaultValue={brand.chrome.footer.text ?? ''} key={`f${brand.chrome.footer.text ?? ''}`} placeholder="e.g. Company · Confidential" onBlur={(e) => { if (e.target.value !== (brand.chrome.footer.text ?? '')) edit({ chrome: { footer: { text: e.target.value || null } } }); }} onKeyDown={(e) => e.stopPropagation()} /></label>
        <label>Logo
          <span className="ptpl-logo">
            {brand.logos.colour ? <img src={brand.logos.colour.src} alt="Logo" /> : <span className="hint">none</span>}
            <input type="file" accept="image/png,image/svg+xml,image/jpeg,image/webp" aria-label="Upload a logo" onChange={(e) => { void onLogo(e.target.files); e.target.value = ''; }} />
          </span>
        </label>
        <label>Logo place
          <select className="inp sel" value={brand.logos.placement} onChange={(e) => edit({ logos: { placement: e.target.value } })} onKeyDown={(e) => e.stopPropagation()}>
            {PLACES.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </label>
        <label className="wide">Theme for slides the template has no layout for
          <select className="inp sel" value={settings.engineTheme ?? ''} onChange={(e) => setSettings({ engineTheme: e.target.value || undefined })} onKeyDown={(e) => e.stopPropagation()}>
            <option value="">The template’s own ({theme.label.split('—').pop()?.trim() || theme.id})</option>
            {THEME_IDS.map((id) => <option key={id} value={id}>{THEMES[id].label.split('—').pop()?.trim() || id}</option>)}
          </select>
        </label>
      </div>
      {lt ? (
        <fieldset className="ptpl-layouts">
          <legend>Layouts decks may use ({(enabled?.length ? enabled.length : lt.template.layouts.length)}/{lt.template.layouts.length})</legend>
          {lt.template.layouts.map((l) => (
            <label key={l.pageId} className="chk">
              <input type="checkbox" checked={!enabled?.length || enabled.includes(l.pageId)} onChange={() => toggleLayout(l.pageId)} />
              <span>{l.name} <em>{l.kind}</em></span>
            </label>
          ))}
        </fieldset>
      ) : lookOf(file)?.layouts?.length ? <p className="hint">Sample layouts: {lookOf(file)!.layouts!.join(', ')}</p> : null}
    </section>
  );
}

export default function TemplatesPanel(): JSX.Element {
  const { list, loaded } = useLibrary();
  const [q, setQ] = useState('');
  const fileMeta = useEditor((s) => s.fileMeta);
  const busy = usePptxImport((s) => s.busy);
  const deckOpen = isDeck({ meta: fileMeta });
  const tplOpen = isPresentationTemplate({ meta: fileMeta, pages: [] });
  const needle = q.trim().toLowerCase();
  const mine = list.filter((e) => !needle || `${e.name} ${e.description ?? ''} ${e.tags.join(' ')} ${kindLabel(e.kind)}`.toLowerCase().includes(needle));
  const builtins = THEME_IDS.filter((id) => !needle || `${id} ${THEMES[id].label} built-in theme`.toLowerCase().includes(needle));
  return (
    <div className="panel-body ptpl" data-panel="decks">
      <h2 className="ptpl-title">Presentation templates</h2>
      <div className="ptpl-top">
        <Button small kind="primary" onClick={() => { void importTemplateFile(); }}>{busy ? 'Reading…' : 'Import template…'}</Button>
        <Button small title="Save the open template, or the look of the open deck, to your templates" onClick={() => { void saveCurrentAsTemplate(); }}>{deckOpen ? 'Save deck as template…' : tplOpen ? 'Save template…' : 'Save as template…'}</Button>
      </div>
      <p className="hint">PowerPoint (.pptx, .potx) or a Plota template file. Templates are kept in this browser; export one to share it or hand it to an agent.</p>
      {tplOpen ? <TemplateEditor /> : null}
      <input className="inp" type="search" placeholder="Search templates…" aria-label="Search presentation templates" value={q}
        onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
      <h3 className="ptpl-h">Your templates {list.length ? <span>{list.length}</span> : null}</h3>
      {mine.length ? (
        <div className="ptpl-list">{mine.map((e) => <TemplateCard key={e.id} e={e} deckOpen={deckOpen} />)}</div>
      ) : loaded ? (
        <Empty>{list.length ? 'No template matches that search.' : 'No saved templates yet. Import your company’s PowerPoint template, or build a deck and save its look as a template.'}</Empty>
      ) : null}
      <h3 className="ptpl-h">Built-in themes</h3>
      <div className="ptpl-list">{builtins.map((id) => <BuiltInCard key={id} id={id} deckOpen={deckOpen} />)}</div>
    </div>
  );
}

export const PANEL_CSS = `
.ptpl{display:flex;flex-direction:column;gap:8px;padding:10px 10px 16px;box-sizing:border-box;flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain}
.ptpl > *{flex-shrink:0}
.ptpl-title{font-size:14px;font-weight:700;margin:0}
.ptpl-top{display:flex;gap:6px;flex-wrap:wrap}
.ptpl .hint{margin:0}
.ptpl-h{font-size:11px;text-transform:uppercase;letter-spacing:.06em;margin:8px 0 0;color:var(--c-text-mute,#8193AA);font-weight:700;display:flex;gap:6px;align-items:center}
.ptpl-h span{font-weight:600;background:var(--c-panel-2,rgba(127,127,127,.15));border-radius:999px;padding:0 6px}
.ptpl-list{display:flex;flex-direction:column;gap:8px}
.ptpl-card{border:1px solid var(--c-line-soft,rgba(127,127,127,.25));border-radius:10px;overflow:visible;background:color-mix(in srgb,var(--c-panel-2) 55%,transparent);position:relative}
.ptpl-card:hover{border-color:var(--c-accent-line,rgba(94,220,245,.42))}
.ptpl-thumb{display:block;width:100%;aspect-ratio:16/9;padding:0;border:0;border-radius:10px 10px 0 0;overflow:hidden;cursor:pointer;background:var(--c-panel-3,#1b2433)}
.ptpl-thumb img{width:100%;height:100%;object-fit:cover;display:block}
.ptpl-thumb-fill{display:flex;width:100%;height:100%;align-items:center;justify-content:center}
.ptpl-mini{width:62%;height:62%;border-radius:4px;border-left:4px solid;display:flex;flex-direction:column;gap:6px;padding:10% 8%;box-sizing:border-box}
.ptpl-mini span{display:block;height:8%;border-radius:2px}
.ptpl-mini span:nth-child(1){width:70%;height:12%}.ptpl-mini span:nth-child(2){width:40%}.ptpl-mini span:nth-child(3){width:85%}
.ptpl-body{padding:7px 9px 8px;display:flex;flex-direction:column;gap:3px}
.ptpl-name{font-size:13px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ptpl-meta{font-size:11px;color:var(--c-text-mute,#8193AA);display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.ptpl-sw{display:inline-flex;gap:2px}.ptpl-sw span{width:10px;height:10px;border-radius:3px;border:1px solid rgba(127,127,127,.35)}
.ptpl-desc{font-size:11.5px;line-height:1.35}
.ptpl-tags{display:flex;gap:4px;flex-wrap:wrap}.ptpl-tags span{font-size:10.5px;border:1px solid var(--c-line);border-radius:999px;padding:0 7px}
.ptpl-acts{display:flex;gap:6px;align-items:center;margin-top:4px}
.ptpl-when{font-size:10.5px;color:var(--c-text-mute,#8193AA)}
.ptpl-menu-wrap{position:relative;margin-left:auto}
.ptpl-more{min-width:30px;font-size:15px;line-height:1}
.ptpl-menu{z-index:300;min-width:250px;display:flex;flex-direction:column}
.ptpl-menu .drop-item.danger .drop-l{color:var(--c-red,#EC6A6A)}
.ptpl-outline{padding:0 9px 9px;display:flex;flex-direction:column;gap:6px}
.ptpl-outline textarea{width:100%;box-sizing:border-box;font-size:12px}
.ptpl-editor{border:1px solid var(--c-accent-line,rgba(94,220,245,.42));border-radius:10px;padding:9px;display:flex;flex-direction:column;gap:8px;background:var(--c-accent-dim,rgba(94,220,245,.07))}
.ptpl-editor-h{display:flex;justify-content:space-between;align-items:flex-start;gap:8px}
.ptpl-kicker{font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:var(--c-accent,#5EDCF5);font-weight:700}
.ptpl-colours{display:grid;grid-template-columns:1fr 1fr;gap:4px 8px}
.ptpl-colour{display:flex;align-items:center;gap:6px;font-size:11.5px;cursor:pointer}
.ptpl-colour input{width:26px;height:22px;padding:0;border:1px solid var(--c-line);border-radius:5px;background:none}
.ptpl-grid2{display:grid;grid-template-columns:1fr 1fr;gap:6px 8px}
.ptpl-grid2 label{display:flex;flex-direction:column;gap:3px;font-size:11.5px;min-width:0}
.ptpl-grid2 label.wide{grid-column:1/-1}
.ptpl-logo{display:flex;align-items:center;gap:6px;min-width:0}.ptpl-logo img{max-height:22px;max-width:70px}
.ptpl-logo input{font-size:10px;min-width:0;width:100%}
.ptpl-layouts{border:0;padding:0;margin:0;display:flex;flex-direction:column;gap:2px;max-height:180px;overflow:auto}
.ptpl-layouts legend{font-size:11.5px;margin-bottom:4px}
.ptpl-layouts em{opacity:.6;font-style:normal;font-size:10.5px}
`;
