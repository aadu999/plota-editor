/**
 * "Presentation brand" in the Branding panel: view, edit, save, load
 * (import a brand.json) and export the brand kits decks are built with.
 * Kits imported with a PowerPoint template are listed here too; the deck
 * builder (`buildDeck(spec, { brand })`, MCP `set_brand`) reads the same JSON.
 */
import { useCallback, useEffect, useRef, useState, type JSX } from 'react';
import { Button, Field, Section, TextInput, Toggle } from '../ui/bits';
import { useUI } from '../ui/uiState';
import { type BrandKit, type LogoPlacement, brandFromTheme, patchBrand, readBrand } from './brand.ts';
import { USER_THEMES_EVENT, deleteBrandKit, listBrandKits, saveBrandKit } from './userThemes.ts';

const PLACES: LogoPlacement[] = ['footer-right', 'footer-left', 'top-right', 'top-left', 'none'];

function Colour({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }): JSX.Element {
  return (
    <Field label={label} wide>
      <input type="color" className="inp" value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#000000'} onChange={(e) => onChange(e.target.value.toUpperCase())} aria-label={label} />
      <code style={{ marginLeft: 6 }}>{value}</code>
    </Field>
  );
}

export default function BrandKitSection(): JSX.Element {
  const [kits, setKits] = useState<BrandKit[]>([]);
  const [cur, setCur] = useState<BrandKit | null>(null);
  const [dirty, setDirty] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const notify = useUI((s) => s.notify);

  const reload = useCallback(async () => {
    const list = await listBrandKits();
    setKits(list);
    setCur((c) => (c && !dirty ? list.find((k) => k.id === c.id) ?? c : c ?? list[0] ?? null));
  }, [dirty]);
  useEffect(() => {
    void reload();
    const on = (): void => { void reload(); };
    globalThis.addEventListener?.(USER_THEMES_EVENT, on);
    return () => globalThis.removeEventListener?.(USER_THEMES_EVENT, on);
  }, [reload]);

  const edit = (patch: unknown): void => {
    if (!cur) return;
    try { setCur(patchBrand(cur, patch)); setDirty(true); } catch (e) { notify((e as Error).message); }
  };
  const save = async (): Promise<void> => {
    if (!cur) return;
    try { await saveBrandKit(cur); setDirty(false); notify(`Brand kit “${cur.name}” saved`); } catch (e) { notify((e as Error).message); }
  };
  const load = async (files: FileList | null): Promise<void> => {
    const f = files?.[0];
    if (!f) return;
    try {
      const kit = readBrand(await f.text());
      setCur(kit); setDirty(true);
    } catch (e) { notify(`Could not read the brand kit: ${(e as Error).message}`); }
  };
  const exportKit = async (): Promise<void> => {
    if (!cur) return;
    const { download } = await import('../io/serialize.ts');
    download(`${cur.id}.brand.json`, new Blob([JSON.stringify(cur, null, 2)], { type: 'application/json' }));
  };

  return (
    <Section title="Presentation brand" defaultOpen={false}>
      <p className="hint">The brand kit decks are built with: colours, chart palette, fonts, logo, footer and disclaimer. Agents read and write the same kit.</p>
      <Field label="Kit" wide>
        <select
          className="inp sel" value={cur?.id ?? ''} onKeyDown={(e) => e.stopPropagation()}
          onChange={(e) => { setCur(kits.find((k) => k.id === e.target.value) ?? null); setDirty(false); }}
        >
          {cur && !kits.some((k) => k.id === cur.id) ? <option value={cur.id}>{cur.name} (unsaved)</option> : null}
          {kits.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
          {!cur && !kits.length ? <option value="">No brand kit yet</option> : null}
        </select>
      </Field>
      <div className="row-btns">
        <Button small onClick={() => { const k = brandFromTheme(); k.id = `brand-${Date.now().toString(36)}`; k.name = 'New brand'; setCur(k); setDirty(true); }}>New</Button>
        <Button small onClick={() => fileRef.current?.click()}>Load…</Button>
        <Button small disabled={!cur} onClick={() => { void exportKit(); }}>Export</Button>
        <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={(e) => { void load(e.target.files); e.target.value = ''; }} />
      </div>
      {cur ? (
        <>
          <Field label="Name" wide><TextInput value={cur.name} onCommit={(v) => edit({ name: v })} /></Field>
          <Colour label="Primary" value={cur.colors.primary} onChange={(v) => edit({ colors: { primary: v } })} />
          <Colour label="Secondary" value={cur.colors.secondary} onChange={(v) => edit({ colors: { secondary: v } })} />
          <Colour label="Headings" value={cur.colors.heading} onChange={(v) => edit({ colors: { heading: v } })} />
          <Colour label="Text" value={cur.colors.text} onChange={(v) => edit({ colors: { text: v } })} />
          <Colour label="Background" value={cur.colors.bg} onChange={(v) => edit({ colors: { bg: v } })} />
          <Colour label="Dark slides" value={cur.colors.dark.bg} onChange={(v) => edit({ colors: { dark: { bg: v } } })} />
          <Field label="Chart palette" wide>
            <TextInput value={cur.colors.chart.join(', ')} onCommit={(v) => edit({ colors: { chart: v.split(/[\s,]+/).filter(Boolean) } })} />
          </Field>
          <Field label="Heading font" wide><TextInput value={cur.fonts.heading} onCommit={(v) => edit({ fonts: { heading: v } })} /></Field>
          <Field label="Body font" wide><TextInput value={cur.fonts.body} onCommit={(v) => edit({ fonts: { body: v } })} /></Field>
          <Field label="Footer text" wide><TextInput value={cur.chrome.footer.text ?? ''} onCommit={(v) => edit({ chrome: { footer: { text: v || null } } })} /></Field>
          <Field label="Disclaimer" wide><TextInput value={cur.chrome.disclaimer ?? ''} onCommit={(v) => edit({ chrome: { disclaimer: v || null } })} /></Field>
          <Field label="Slide numbers" wide><Toggle checked={cur.chrome.slideNumbers} onChange={(v) => edit({ chrome: { slideNumbers: v } })} /></Field>
          <Field label="Logo" wide>
            <select className="inp sel" value={cur.logos.placement} onKeyDown={(e) => e.stopPropagation()} onChange={(e) => edit({ logos: { placement: e.target.value } })}>
              {PLACES.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </Field>
          {cur.logos.colour ? <img src={cur.logos.colour.src} alt="Brand logo" style={{ maxHeight: 32, maxWidth: '100%' }} /> : null}
          <div className="row-btns">
            <Button small kind="primary" disabled={!dirty} onClick={() => { void save(); }}>Save kit</Button>
            <Button small kind="danger" disabled={!kits.some((k) => k.id === cur.id)} onClick={() => { void deleteBrandKit(cur.id).then(() => { setCur(null); setDirty(false); }); }}>Delete</Button>
          </div>
        </>
      ) : null}
    </Section>
  );
}
