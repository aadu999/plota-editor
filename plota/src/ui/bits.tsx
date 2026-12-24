/** Dense, reusable form primitives for the panels. */
import { useEffect, useId, useRef, useState } from 'react';
import type { JSX, ReactNode } from 'react';
import { Icon } from './icons';
import type { IconName } from './icons';

export function Row({ children, wrap }: { children: ReactNode; wrap?: boolean }): JSX.Element {
  return <div className={'row' + (wrap ? ' wrap' : '')}>{children}</div>;
}

export function Field({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }): JSX.Element {
  const labelId = useId();
  return (
    <div className={'field' + (wide ? ' wide' : '')} role="group" aria-labelledby={labelId}>
      <span id={labelId} className="field-label">{label}</span>
      <span className="field-ctl">{children}</span>
    </div>
  );
}

export function Section({
  title, children, defaultOpen = true, right,
}: { title: string; children: ReactNode; defaultOpen?: boolean; right?: ReactNode }): JSX.Element {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  return (
    <section className={'sect' + (open ? '' : ' closed')}>
      <header className="sect-h">
        <button
          type="button"
          className="sect-t"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((o) => !o)}
        >
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={13} />
          <span>{title}</span>
        </button>
        {right ? <span className="sect-r">{right}</span> : null}
      </header>
      {open ? <div id={bodyId} className="sect-b">{children}</div> : null}
    </section>
  );
}

/**
 * Progressive disclosure inside a section.
 *
 * The Inspector's complaint was scan cost: 29 headings with every field of
 * every group on screen at once. The fix is not fewer controls — several were
 * *missing* — it is that each group opens with the handful used daily and
 * parks the rest behind this. Closed by default, and it states how many it is
 * hiding so nothing feels lost.
 */
export function Disclosure({
  count, children, label = 'More',
}: { count?: number; children: ReactNode; label?: string }): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <div className={'more' + (open ? ' open' : '')}>
      <button type="button" className="more-t" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={11} />
        <span>{open ? `Fewer options` : `${label}${count ? ` (${count})` : ''}`}</span>
      </button>
      {open ? <div className="more-b">{children}</div> : null}
    </div>
  );
}

export function TextInput({
  value, onCommit, placeholder, title,
}: { value: string; onCommit: (v: string) => void; placeholder?: string; title?: string }): JSX.Element {
  const [local, setLocal] = useState(value);
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setLocal(value); }, [value]);
  return (
    <input
      className="inp"
      type="text"
      value={local}
      title={title}
      placeholder={placeholder}
      onFocus={() => { focused.current = true; }}
      onChange={(e) => setLocal(e.target.value)}
      onBlur={() => { focused.current = false; if (local !== value) onCommit(local); }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') { setLocal(value); (e.target as HTMLInputElement).blur(); }
        e.stopPropagation();
      }}
    />
  );
}

export function TextArea({
  value, onCommit, placeholder, rows = 3,
}: { value: string; onCommit: (v: string) => void; placeholder?: string; rows?: number }): JSX.Element {
  const [local, setLocal] = useState(value);
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setLocal(value); }, [value]);
  return (
    <textarea
      className="inp area"
      rows={rows}
      value={local}
      placeholder={placeholder}
      onFocus={() => { focused.current = true; }}
      onChange={(e) => setLocal(e.target.value)}
      onBlur={() => { focused.current = false; if (local !== value) onCommit(local); }}
      onKeyDown={(e) => e.stopPropagation()}
    />
  );
}

/** `value === undefined` renders blank — used for mixed multi-selection values. */
export function NumInput({
  value, onCommit, min, max, step = 1, placeholder = '—', title,
}: {
  value: number | undefined;
  onCommit: (v: number) => void;
  min?: number; max?: number; step?: number; placeholder?: string; title?: string;
}): JSX.Element {
  const text = value === undefined ? '' : String(Math.round(value * 100) / 100);
  const [local, setLocal] = useState(text);
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setLocal(text); }, [text]);
  const commit = (raw: string) => {
    const n = Number(raw);
    if (raw.trim() === '' || Number.isNaN(n)) { setLocal(text); return; }
    let v = n;
    if (min !== undefined) v = Math.max(min, v);
    if (max !== undefined) v = Math.min(max, v);
    onCommit(v);
  };
  return (
    <input
      className="inp num"
      type="number"
      inputMode="decimal"
      step={step}
      min={min}
      max={max}
      title={title}
      value={local}
      placeholder={placeholder}
      onFocus={() => { focused.current = true; }}
      onChange={(e) => setLocal(e.target.value)}
      onBlur={(e) => { focused.current = false; commit(e.target.value); }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        e.stopPropagation();
      }}
    />
  );
}

export interface Option { value: string; label: string }

export function SelectInput({
  value, options, onChange, placeholder, title,
}: {
  value: string | undefined;
  options: Option[] | string[];
  onChange: (v: string) => void;
  placeholder?: string;
  title?: string;
}): JSX.Element {
  const opts: Option[] = options.map((o) => (typeof o === 'string' ? { value: o, label: o } : o));
  return (
    <select
      className="inp sel"
      title={title}
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => e.stopPropagation()}
    >
      {value === undefined ? <option value="">{placeholder ?? '—'}</option> : null}
      {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

export function ColorInput({
  value, onChange, onClear, title, fallback,
}: {
  value: string | undefined; onChange: (v: string) => void;
  onClear?: () => void; title?: string; fallback?: string;
}): JSX.Element {
  const [draft, setDraft] = useState(value ?? '');
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setDraft(value ?? ''); }, [value]);

  const shown = value ?? fallback;
  const hex = /^#[0-9a-f]{6}$/i.test(shown ?? '') ? (shown as string) : '#ffffff';

  const commitDraft = () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      if (onClear) onClear();
      else setDraft(value ?? '');
      return;
    }
    if (HEX_COLOR_RE.test(trimmed) || trimmed === 'none' || trimmed === 'transparent') {
      onChange(trimmed);
    } else {
      setDraft(value ?? '');
    }
  };

  return (
    <span className="colour" title={title}>
      <input
        className="swatch"
        type="color"
        aria-label={title ? `${title} swatch` : 'Colour swatch'}
        value={hex}
        onChange={(e) => onChange(e.target.value)}
      />
      <input
        className="inp hex"
        type="text"
        aria-label={title ? `${title} hex` : 'Hex colour'}
        value={draft}
        placeholder="theme"
        onFocus={() => { focused.current = true; }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => { focused.current = false; commitDraft(); }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') { setDraft(value ?? ''); (e.target as HTMLInputElement).blur(); }
          e.stopPropagation();
        }}
      />
      {onClear ? (
        <button type="button" className="mini" aria-label="Reset to theme" title="Reset to theme" onClick={onClear}>
          <Icon name="close" size={11} />
        </button>
      ) : null}
    </span>
  );
}

export function Toggle({
  checked, onChange, label, title,
}: { checked: boolean; onChange: (v: boolean) => void; label?: string; title?: string }): JSX.Element {
  return (
    <button
      type="button"
      className={'tgl' + (checked ? ' on' : '')}
      title={title}
      aria-pressed={checked}
      onClick={() => onChange(!checked)}
    >
      <span className="knob" />
      {label ? <span className="tgl-l">{label}</span> : null}
    </button>
  );
}

export function Check({
  checked, onChange, label,
}: { checked: boolean; onChange: (v: boolean) => void; label: string }): JSX.Element {
  return (
    <label className="chk">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

export function IconButton({
  icon, title, onClick, active, disabled, label,
}: {
  icon: IconName; title: string; onClick: () => void;
  active?: boolean; disabled?: boolean; label?: string;
}): JSX.Element {
  return (
    <button
      type="button"
      className={'ibtn' + (active ? ' active' : '') + (label ? ' has-label' : '')}
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon name={icon} />
      {label ? <span className="ibtn-l">{label}</span> : null}
    </button>
  );
}

export function Button({
  children, onClick, kind = 'ghost', disabled, title, small,
}: {
  children: ReactNode; onClick: () => void;
  kind?: 'ghost' | 'primary' | 'danger'; disabled?: boolean; title?: string; small?: boolean;
}): JSX.Element {
  return (
    <button
      type="button"
      className={`btn ${kind}${small ? ' sm' : ''}`}
      title={title}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function Progress({ value, label }: { value: number; label?: string }): JSX.Element {
  return (
    <div className="prog" title={label}>
      <div className="prog-bar" style={{ width: `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%` }} />
      {label ? <span className="prog-l">{label}</span> : null}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }): JSX.Element {
  return <p className="empty">{children}</p>;
}
