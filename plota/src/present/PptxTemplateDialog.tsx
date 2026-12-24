/**
 * The preview shown after a PowerPoint template is read: thumbnails of every
 * reproduced layout, colour swatches and fonts, the name, description and
 * tags it is saved under, then "Save template" (to the Presentation templates
 * library) with what to open next and an optional agent skill download. Uses
 * the app dialog's look (`.app-dialog`).
 */
import { useEffect, useState, type JSX } from 'react';
import { Button, Check } from '../ui/bits';
import { useModalBodyClass } from '../ui/modalChrome';
import { saveImportedTemplate, usePptxImport } from './pptxImport';
import { templateOf } from './pptx/template.ts';

interface Thumb { id: string; name: string; kind: string; src?: string }

const MAX_THUMBS = 48;

export default function PptxTemplateDialog(): JSX.Element | null {
  const pending = usePptxImport((s) => s.pending);
  const set = usePptxImport((s) => s.set);
  const [asTemplate, setAsTemplate] = useState(true);
  const [asSkill, setAsSkill] = useState(false);
  const [next, setNext] = useState<'deck' | 'pages' | 'none'>('deck');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState('');
  const [thumbs, setThumbs] = useState<Thumb[]>([]);
  useModalBodyClass(!!pending);

  useEffect(() => {
    setAsTemplate(true); setAsSkill(false); setNext(pending?.opened ? 'none' : 'deck');
    setName(pending?.name ?? ''); setDescription(''); setTags('');
  }, [pending]);
  useEffect(() => {
    if (!pending) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      set({ pending: null });
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [pending, set]);

  // thumbnails of the reproduced layouts (then the sample slides), drawn a few at a time
  useEffect(() => {
    setThumbs([]);
    const lt = pending?.file ? templateOf(pending.file) : undefined;
    if (!lt || !pending?.file) return;
    const kinds = new Map(lt.template.layouts.map((l) => [l.pageId, l.kind]));
    const list: Thumb[] = pending.file.pages.slice(0, MAX_THUMBS).map((p) => ({ id: p.id, name: p.name.replace(/^Layout · /, ''), kind: kinds.get(p.id) ?? 'sample' }));
    setThumbs(list);
    let cancelled = false;
    const urls: string[] = [];
    (async () => {
      const { docToSvg } = await import('../io/exportSvg');
      for (let i = 0; i < list.length && !cancelled; i++) {
        const page = pending.file!.pages.find((p) => p.id === list[i].id);
        if (!page) continue;
        try {
          const svg = docToSvg(page.doc, { embedFonts: false, watermark: false });
          const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
          urls.push(url);
          if (!cancelled) setThumbs((cur) => cur.map((t, j) => (j === i ? { ...t, src: url } : t)));
        } catch { /* a page that cannot be drawn keeps its name only */ }
        await new Promise((r) => setTimeout(r, 0));
      }
    })();
    return () => { cancelled = true; for (const u of urls) URL.revokeObjectURL(u); };
  }, [pending]);

  if (!pending) return null;
  const t = pending.theme;
  const swatches: [string, string][] = [
    ['Primary', t.primary], ['Accent', t.accents.accent], ['Ink', t.ink], ['Background', t.bg],
    ['Dark slides', t.darkBg], ['Blue', t.accents.blue], ['Green', t.accents.green], ['Amber', t.accents.amber],
  ];
  const close = (): void => set({ pending: null });
  const save = (): void => {
    const opts = { template: asTemplate, skill: asSkill, open: next === 'pages', deck: next === 'deck', name, description, tags };
    close();
    void saveImportedTemplate(pending, opts);
  };
  const layouts = pending.file ? templateOf(pending.file)?.template.layouts.length ?? 0 : pending.layouts.length;
  const pages = pending.file?.pages.length ?? 0;

  return (
    <div className="app-dialog-backdrop" role="presentation" onPointerDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <section className="app-dialog pptx-tpl" role="dialog" aria-modal="true" aria-labelledby="pptx-tpl-title" style={{ maxWidth: 920 }}>
        <h2 id="pptx-tpl-title">{pending.name}</h2>
        <p>
          PowerPoint template · {pending.slide.aspect} · {layouts} layout{layouts === 1 ? '' : 's'}
          {pages ? ` · ${pages} pages reproduced` : ' · colours and fonts only'}
        </p>
        {thumbs.length ? (
          <div className="pptx-tpl-thumbs" aria-label="Reproduced layouts" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8, maxHeight: 300, overflowY: 'auto', margin: '8px 0' }}>
            {thumbs.map((th) => (
              <figure key={th.id} style={{ margin: 0 }} title={`${th.name} (${th.kind})`}>
                <div style={{ aspectRatio: '1400 / 840', background: 'var(--panel-2, #eef0f3)', borderRadius: 4, overflow: 'hidden' }}>
                  {th.src ? <img src={th.src} alt={th.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : null}
                </div>
                <figcaption style={{ fontSize: 11, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{th.name} · {th.kind}</figcaption>
              </figure>
            ))}
          </div>
        ) : null}
        <div className="pptx-tpl-sw" aria-label="Colour palette">
          {swatches.map(([label, c]) => (
            <span key={label} className="pptx-tpl-chip" title={`${label} ${c}`}>
              <span className="pptx-tpl-dot" style={{ background: c }} aria-hidden="true" />
              <span>{label}</span>
            </span>
          ))}
        </div>
        <dl className="pptx-tpl-meta">
          <dt>Headings</dt><dd style={{ fontFamily: `"${t.fontHead}", var(--font-ui, sans-serif)`, fontWeight: 700 }}>{t.fontHead}</dd>
          <dt>Body</dt><dd style={{ fontFamily: `"${t.fontBody}", var(--font-ui, sans-serif)` }}>{t.fontBody}</dd>
          {pending.brand?.logos.colour ? <><dt>Logo</dt><dd><img src={pending.brand.logos.colour.src} alt="Template logo" className="pptx-tpl-logo" /></dd></> : null}
        </dl>
        {pending.notes.length ? <p className="pptx-tpl-notes">{pending.notes.join('\n')}</p> : null}
        <div className="pptx-tpl-form" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, margin: '10px 0 4px' }}>
          <label className="pptx-tpl-field" style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 12 }}>
            Template name
            <input className="inp" data-testid="tpl-name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && name.trim()) save(); }} />
          </label>
          <label className="pptx-tpl-field" style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 12 }}>
            Tags <span style={{ opacity: 0.7 }}>(comma separated)</span>
            <input className="inp" data-testid="tpl-tags" value={tags} placeholder="sales, board" onChange={(e) => setTags(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
          </label>
          <label className="pptx-tpl-field" style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 12, gridColumn: '1 / -1' }}>
            Description
            <input className="inp" data-testid="tpl-description" value={description} placeholder="What decks this template is for" onChange={(e) => setDescription(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
          </label>
        </div>
        <div className="pptx-tpl-opts">
          <Check checked={asTemplate} onChange={setAsTemplate} label="Save to Presentation templates (kept in this browser, in the Presentations panel)" />
          <div role="radiogroup" aria-label="Then open" style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 12, margin: '4px 0 4px 2px' }}>
            <span style={{ opacity: 0.75 }}>Then open</span>
            {([['deck', 'a deck built on it'], ...(pending.file && !pending.opened ? [['pages', 'its pages, to edit']] : []), ['none', 'nothing']] as [typeof next, string][]).map(([v, l]) => (
              <label key={v} style={{ display: 'inline-flex', gap: 5, alignItems: 'center', cursor: 'pointer' }}>
                <input type="radio" name="pptx-tpl-next" checked={next === v} onChange={() => setNext(v)} /> {l}
              </label>
            ))}
          </div>
          <Check checked={asSkill} onChange={setAsSkill} label="Also download an agent skill (SKILL.md, theme, brand kit and template, .zip)" />
        </div>
        <div className="app-dialog-actions">
          <Button small onClick={close}>Cancel</Button>
          <Button small kind="primary" disabled={(!asTemplate && !asSkill && next === 'none') || (asTemplate && !name.trim())} onClick={save}>{asTemplate ? 'Save template' : 'Continue'}</Button>
        </div>
      </section>
    </div>
  );
}
