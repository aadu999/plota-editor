/**
 * The Branding panel — set the house identity once for the whole session.
 *
 * Everything on this panel writes the session profile (`session.ts`); the
 * bootstrap in `index.ts` pushes it into the open document and into every
 * document opened afterwards. The one thing the panel deliberately cannot
 * touch is the diagram's own name — that is edited where it always was, and
 * the note at the foot of the panel says so.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { useEditor } from '../engine/store';
import { Button, Check, Empty, Field, Section, TextInput, Toggle } from '../ui/bits';
import { Icon } from '../ui/icons';
import { importBlob } from '../assets/images';
import type { BrandingProfile, LogoPlacement, OwnedField } from './model';
import { LOGO_MAX_H, LOGO_MIN_H, OWNED_FIELDS, docBrandState, resolveBranding } from './model';
import { branding, resetBranding, setBranding, subscribeBranding } from './session';
import { TitleBarFields } from './TitleBarFields';
import { applyBrandingEverywhere } from './apply-session';
import BrandKitSection from '../present/BrandKitSection';

const LOGO_ACCEPT = 'image/svg+xml,image/png';

const PLACEMENTS: { value: LogoPlacement; label: string }[] = [
  { value: 'banner', label: 'In the title bar' },
  { value: 'below-banner', label: 'Under the title bar' },
  { value: 'custom', label: 'Wherever I drag it' },
];

const FIELD_LABEL: Record<OwnedField, string> = {
  kicker: 'kicker', badge: 'badge', banner: 'title bar', logo: 'logo',
  titleBar: 'title bar colour',
};

/** Re-render whenever the session profile changes. */
function useBranding(): BrandingProfile {
  const [, bump] = useState(0);
  useEffect(() => subscribeBranding(() => bump((n) => n + 1)), []);
  return branding();
}

export default function BrandingPanel(): JSX.Element {
  const p = useBranding();
  const doc = useEditor((s) => s.doc);
  const fileRef = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const chrome = resolveBranding(doc, p);
  const overrides = docBrandState(doc).override ?? {};

  const upload = useCallback(async (files: FileList | null) => {
    const f = files?.[0];
    if (!f) return;
    setErr(null);
    if (!/^image\/(svg\+xml|png)$/i.test(f.type)) {
      setErr('Logos must be an SVG or a PNG.');
      return;
    }
    try {
      const img = await importBlob(f, f.name || 'logo');
      setBranding({ logo: { src: img.src, w: img.w, h: img.h, name: img.name, mime: img.mime },
        enabled: true });
    } catch (e) {
      setErr((e as Error).message);
    }
  }, []);

  const setOverride = (field: OwnedField, on: boolean): void => {
    useEditor.getState().mutate(on ? `Keep this diagram's ${FIELD_LABEL[field]}` : 'Follow session branding', (d) => {
      const prev = docBrandState(d);
      const override = { ...(prev.override ?? {}) };
      if (on) override[field] = true; else delete override[field];
      if (!d.meta) d.meta = {};
      d.meta.branding = { ...prev, override };
    });
  };

  return (
    <div className="palette">
      <div className="panel-scroll" data-panel="branding">
        <Section title="Session branding">
          <Field label="Apply to every diagram" wide>
            <Toggle
              checked={p.enabled}
              onChange={(v) => setBranding({ enabled: v })}
              title="When on, the kicker, badge, title bar and logo below are used by every diagram in this session"
            />
          </Field>
          <Field label="Kicker" wide>
            <TextInput
              value={p.kicker}
              placeholder="ACME GROUP — PLATFORM ENGINEERING"
              onCommit={(v) => setBranding({ kicker: v })}
            />
          </Field>
          <Field label="Badge" wide>
            <TextInput
              value={p.badge}
              placeholder="INTERNAL"
              onCommit={(v) => setBranding({ badge: v })}
            />
          </Field>
          <Field label="Show the title bar" wide>
            <Toggle checked={p.showBanner} onChange={(v) => setBranding({ showBanner: v })} />
          </Field>
        </Section>

        <Section title="Title bar colour">
          <TitleBarFields paint={p.titleBar} onChange={(v) => setBranding({ titleBar: v })} />
          <p className="hint">
            Applies to every diagram in the session while branding is on. A diagram whose
            bar you recolour in the Inspector keeps its own colour from then on.
          </p>
          <p className="hint">
            The diagram’s <strong>own name</strong> is never branded — the bar keeps showing
            “{doc.title}”. Rename it from the page tab or the Inspector as usual.
          </p>
        </Section>

        <Section title="Logo">
          <div
            className="dropzone"
            role="button"
            tabIndex={0}
            onClick={() => fileRef.current?.click()}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') fileRef.current?.click(); }}
            onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); }}
            onDrop={(e) => { e.preventDefault(); e.stopPropagation(); void upload(e.dataTransfer.files); }}
          >
            {p.logo
              ? <img src={p.logo.src} alt="Session logo" style={{ maxHeight: 54, maxWidth: '100%' }} />
              : <Icon name="upload" size={20} />}
            <strong>{p.logo ? (p.logo.name ?? 'Logo') : 'Drop a logo here'}</strong>
            <span>SVG or PNG — the aspect ratio is always kept</span>
            <input
              ref={fileRef} type="file" accept={LOGO_ACCEPT} hidden
              onChange={(e) => { void upload(e.target.files); e.target.value = ''; }}
            />
          </div>
          {err ? <p className="warn-note">{err}</p> : null}
          <Field label="Position" wide>
            <select
              className="inp sel"
              value={p.logoPlacement}
              onChange={(e) => setBranding({ logoPlacement: e.target.value as LogoPlacement })}
              onKeyDown={(e) => e.stopPropagation()}
            >
              {PLACEMENTS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </Field>
          <label className="slider-row">
            <span>Height</span>
            <input
              type="range" min={LOGO_MIN_H} max={LOGO_MAX_H} step={1} value={p.logoHeight}
              onChange={(e) => setBranding({ logoHeight: Number(e.target.value) })}
              onKeyDown={(e) => e.stopPropagation()}
            />
            <output>{p.logoHeight}px</output>
          </label>
          <div className="row-btns">
            <Button small disabled={!p.logo} onClick={() => setBranding({ logo: null })}>
              Remove logo
            </Button>
          </div>
          <p className="hint">
            The logo is placed as an ordinary image node, stored once in the document’s
            asset table — so it exports with the diagram and never stretches.
          </p>
        </Section>

        <Section title="This diagram" defaultOpen={false}>
          <p className="hint">
            Tick a field to let <em>this</em> diagram keep its own value; session branding
            leaves it alone from then on. Editing the kicker or badge by hand does the same
            thing automatically.
          </p>
          {OWNED_FIELDS.map((f) => (
            <Check
              key={f}
              checked={overrides[f] === true}
              label={`Keep this diagram’s own ${FIELD_LABEL[f]}`}
              onChange={(v) => setOverride(f, v)}
            />
          ))}
          {p.enabled ? null : <Empty>Session branding is switched off.</Empty>}
          <dl className="hint" style={{ margin: '8px 0 0' }}>
            <div>Kicker — <strong>{chrome.source.kicker}</strong>: “{chrome.kicker || '—'}”</div>
            <div>Badge — <strong>{chrome.source.badge}</strong>: “{chrome.badge || '—'}”</div>
            <div>Title — <strong>document</strong>: “{chrome.title}”</div>
          </dl>
        </Section>

        <BrandKitSection />

        <Section title="Everything open" defaultOpen={false}>
          <div className="row-btns">
            <Button small onClick={() => applyBrandingEverywhere()}>Restamp every page</Button>
            <Button small onClick={() => resetBranding()}>Reset branding</Button>
          </div>
        </Section>
      </div>
      <footer className="panel-foot">
        Branding is remembered for this browser and applies to new diagrams too.
      </footer>
    </div>
  );
}
