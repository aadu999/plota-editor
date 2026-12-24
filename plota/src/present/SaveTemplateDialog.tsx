/**
 * "Save as presentation template": name, description, tags and a preview of
 * the cover, for an open template document, a template file being imported,
 * a library card's details, or the look of a deck (then: which layouts it
 * offers). Saving over a library template makes a new version and keeps the
 * one before it.
 */
import { useEffect, useState, type JSX } from 'react';
import { Button } from '../ui/bits';
import { useModalBodyClass } from '../ui/modalChrome';
import { commitSave, coverThumb, useSaveTemplate } from './templateActions.ts';
import { templateFacts } from './templateKit.ts';
import type { LayoutName } from './types.ts';

const field = { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 12 } as const;

export default function SaveTemplateDialog(): JSX.Element | null {
  const pending = useSaveTemplate((s) => s.pending);
  const set = useSaveTemplate((s) => s.set);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState('');
  const [layouts, setLayouts] = useState<LayoutName[]>([]);
  const [thumb, setThumb] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  useModalBodyClass(!!pending);

  useEffect(() => {
    setName(pending?.name ?? ''); setDescription(pending?.description ?? ''); setTags(pending?.tags ?? '');
    setLayouts(pending?.layouts ?? []); setThumb(undefined); setBusy(false);
    if (pending) void coverThumb(pending.file, 320).then(setThumb);
  }, [pending]);
  useEffect(() => {
    if (!pending) return;
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); set(null); } };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [pending, set]);

  if (!pending) return null;
  const facts = pending.mode === 'template' ? templateFacts(pending.file) : undefined;
  const close = (): void => set(null);
  const save = async (): Promise<void> => {
    if (!name.trim() || busy) return;
    setBusy(true);
    const p = { ...pending, name: name.trim(), description, tags, ...(pending.mode === 'deck' ? { layouts } : {}) };
    const ok = await commitSave(p);
    setBusy(false);
    if (ok) close();
  };
  const title = pending.id ? 'Save template changes' : pending.mode === 'deck' ? 'Save this deck’s look as a template' : 'Save as presentation template';
  const sub = pending.mode === 'deck'
    ? 'Its theme, brand kit (colours, fonts, logo, footer) and the slide layouts you pick become a template for new decks.'
    : facts ? `${facts.kind === 'pptx' ? 'PowerPoint template' : 'Deck look'} · ${facts.aspect} · ${facts.layouts} layout${facts.layouts === 1 ? '' : 's'} · ${facts.pages} pages${pending.id ? ' · the version it replaces is kept (Restore previous version)' : ''}` : '';

  return (
    <div className="app-dialog-backdrop" role="presentation" onPointerDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <section className="app-dialog save-tpl" role="dialog" aria-modal="true" aria-labelledby="save-tpl-title" style={{ maxWidth: 620 }}>
        <h2 id="save-tpl-title">{title}</h2>
        <p>{sub}</p>
        <div style={{ display: 'grid', gridTemplateColumns: '200px 1fr', gap: 14, alignItems: 'start', marginTop: 8 }}>
          <div style={{ aspectRatio: '16 / 9', borderRadius: 6, overflow: 'hidden', background: 'var(--c-panel-2, #eef0f3)', border: '1px solid var(--c-line-soft, #ddd)' }}>
            {thumb ? <img src={thumb} alt="Cover slide" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} /> : null}
          </div>
          <div style={{ display: 'grid', gap: 8 }}>
            <label style={field}>Name
              <input className="inp" data-testid="save-tpl-name" autoFocus value={name} onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') void save(); }} />
            </label>
            <label style={field}>Description
              <input className="inp" data-testid="save-tpl-description" value={description} placeholder="What decks this template is for"
                onChange={(e) => setDescription(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
            </label>
            <label style={field}>Tags <span style={{ opacity: 0.7 }}>(comma separated)</span>
              <input className="inp" data-testid="save-tpl-tags" value={tags} placeholder="sales, board"
                onChange={(e) => setTags(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
            </label>
          </div>
        </div>
        {pending.mode === 'deck' && pending.allLayouts ? (
          <fieldset style={{ border: 0, padding: 0, margin: '12px 0 0' }}>
            <legend style={{ fontSize: 12, marginBottom: 6 }}>Layouts the template offers <span style={{ opacity: 0.7 }}>(its sample deck shows these; agents and outlines may still use any)</span></legend>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 120, overflowY: 'auto' }}>
              {pending.allLayouts.map((l) => {
                const on = layouts.includes(l);
                return (
                  <button key={l} type="button" className={`dsl-mode${on ? ' on' : ''}`} aria-pressed={on}
                    onClick={() => setLayouts((cur) => (on ? cur.filter((x) => x !== l) : [...cur, l]))}>{l}</button>
                );
              })}
            </div>
          </fieldset>
        ) : null}
        <div className="app-dialog-actions">
          <Button small onClick={close}>Cancel</Button>
          <Button small kind="primary" disabled={!name.trim() || busy || (pending.mode === 'deck' && !layouts.length)} onClick={() => { void save(); }}>
            {busy ? 'Saving…' : pending.id ? 'Save new version' : 'Save template'}
          </Button>
        </div>
      </section>
    </div>
  );
}
