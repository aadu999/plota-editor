import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { fontStack } from '../style/fontStack';
import type { FocusEvent as RFocusEvent, JSX, KeyboardEvent as RKeyboardEvent } from 'react';
import type { DNode, NodeStyle, Viewport } from '../engine/types';
import { shapeInset } from '../engine/shapes';
import { insertLink, toggleMarkup } from '../style/richText';
import { labelGeometry } from '../style/labelGeometry';
import { EDITOR_MIN, editorBox, formatBarPlacement } from './textEditorGeometry';

interface Props {
  node: DNode;
  view: Viewport;
  style: NodeStyle;
  onCommit: (text: string, body: string) => void;
  onCancel: () => void;
}

const MARKS: { key: string; cls: string; label: string; title: string; marker?: string }[] = [
  { key: 'b', cls: 'b', label: 'B', title: 'Bold  **text**', marker: '**' },
  { key: 'i', cls: 'i', label: 'I', title: 'Italic  *text*', marker: '*' },
  { key: 'u', cls: 'u', label: 'U', title: 'Underline  _text_', marker: '_' },
  { key: 's', cls: 's', label: 'S', title: 'Strikethrough  ~~text~~', marker: '~~' },
  { key: 'c', cls: 'c', label: '</>', title: 'Code  `text`', marker: '`' },
  { key: 'a', cls: 'a', label: 'Link', title: 'Link  [text](url)' },
];

/** grow a textarea to fit its content so nothing is clipped mid-word */
function autoGrow(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.minHeight = '0px';
  el.style.minHeight = el.scrollHeight + 'px';
}

/**
 * Inline editing overlay. Positioned over the node in screen space so the
 * caret, selection and IME all behave like a normal text field.
 * Enter commits, Shift+Enter starts the body line, Tab moves to the body,
 * Escape cancels.
 *
 * Committing is driven by focus leaving the *container*, not by either
 * textarea blurring: tabbing from the title to the body, or clicking a format
 * button, must keep the editor mounted.
 *
 * The little bar floats above (or, near the top of the canvas, below) the box
 * and inserts the inline markup subset the renderer understands (`**b**`,
 * `*i*`, `_u_`, `~~s~~`, `` `code` ``, `[t](url)`) around the current selection.
 */
export function TextEditor({ node, view, style, onCommit, onCancel }: Props) {
  const [text, setText] = useState(node.text ?? '');
  const [body, setBody] = useState(node.body ?? '');
  const rootRef = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  /** which field the caret was last in, so the toolbar knows what to format */
  const active = useRef<'text' | 'body'>('text');
  /** set by Escape / Enter so the container blur that follows is a no-op */
  const done = useRef(false);

  const format = (marker?: string) => {
    const el = (active.current === 'body' ? bodyRef.current : ref.current);
    if (!el) return;
    const src = active.current === 'body' ? body : text;
    const r = marker
      ? toggleMarkup(src, el.selectionStart, el.selectionEnd, marker)
      : insertLink(src, el.selectionStart, el.selectionEnd);
    if (active.current === 'body') setBody(r.text); else setText(r.text);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(r.start, r.end); });
  };

  useEffect(() => {
    const t = setTimeout(() => { ref.current?.focus(); ref.current?.select(); }, 10);
    return () => clearTimeout(t);
  }, []);

  /** latest draft + callback, for the unmount safety net below */
  const latest = useRef({ text, body, onCommit, was: { text: node.text ?? '', body: node.body ?? '' } });
  latest.current = { text, body, onCommit, was: latest.current.was };

  // A click on empty canvas clears `editingText`, which unmounts us *before*
  // any blur event is delivered — so the draft has to be flushed here or the
  // edit is silently lost.
  useEffect(() => {
    // StrictMode mounts, unmounts and remounts in dev; resetting here keeps the
    // throwaway cleanup from latching `done` and killing every later commit.
    done.current = false;
    return () => {
      if (done.current) return;
      done.current = true;
      const { text: t, body: bd, onCommit: fn, was } = latest.current;
      if (t.trim() !== was.text.trim() || bd.trim() !== was.body.trim()) fn(t.trim(), bd.trim());
    };
  }, []);

  useLayoutEffect(() => { autoGrow(ref.current); }, [text, view.zoom]);
  useLayoutEffect(() => { autoGrow(bodyRef.current); }, [body, view.zoom]);

  const inset = shapeInset(node.kind, { x: node.x, y: node.y, w: node.w, h: node.h });
  // Auto-fit solves the size the shape is actually DRAWN at, which is not the
  // authored `style.fontSize`. Editing has to use the drawn size or the text
  // jumps bigger the moment you double-click and snaps back on commit.
  const G = labelGeometry(node, style, {});
  const titlePx = G.titleSize * view.zoom;
  const bodyPx = G.bodySize * view.zoom;
  const box = editorBox(inset, view, EDITOR_MIN);
  const place = formatBarPlacement(box.top);

  const commit = () => { done.current = true; onCommit(text.trim(), body.trim()); };
  const cancel = () => { done.current = true; onCancel(); };

  /** commit only when focus leaves the whole editor */
  const onContainerBlur = (e: RFocusEvent<HTMLDivElement>) => {
    if (done.current) return;
    const next = e.relatedTarget as Node | null;
    if (next && rootRef.current?.contains(next)) return;
    commit();
  };

  const bar: JSX.Element = (
    <div
      className={'dg-fmt-bar dg-fmt-' + place}
      onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
      onMouseDown={(e) => e.preventDefault()}
    >
      {MARKS.map((m) => (
        <button
          key={m.key}
          type="button"
          className={m.cls}
          title={m.title}
          aria-label={m.title}
          data-fmt={m.key}
          tabIndex={-1}
          onClick={() => format(m.marker)}
        >
          {m.label}
        </button>
      ))}
    </div>
  );

  const keys = (e: RKeyboardEvent<HTMLTextAreaElement>) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); cancel(); return; }
    if (e.key === 'Enter') {
      // The body is a multi-line description — ERD attribute lists, UML class
      // members, a two-line caption. Enter has to make a line there; only the
      // single-line title treats it as "done". Ctrl/Cmd+Enter always commits.
      const multiline = active.current === 'body' && !e.ctrlKey && !e.metaKey;
      if (!multiline && !e.shiftKey) { e.preventDefault(); commit(); return; }
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      // two fields, so Tab and Shift+Tab both just swap between them
      const to = active.current === 'body' ? ref.current : bodyRef.current;
      to?.focus();
      to?.setSelectionRange(to.value.length, to.value.length);
      return;
    }
    // markup shortcuts inside the editor itself
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const k = e.key.toLowerCase();
      const m = k === 'b' ? '**' : k === 'i' ? '*' : k === 'u' ? '_' : '';
      if (m) { e.preventDefault(); format(m); }
    }
  };

  const textColor = style.color ?? '#0B1F3A';
  const isLightInk = (() => {
    const h = textColor.trim().replace(/^#/, '');
    if (!/^[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(h)) return false;
    const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    const r = parseInt(full.slice(0, 2), 16);
    const g = parseInt(full.slice(2, 4), 16);
    const b = parseInt(full.slice(4, 6), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) > 165;
  })();

  return (
    <div
      ref={rootRef}
      className="dg-text-edit"
      data-place={place}
      style={{
        left: box.left,
        top: box.top,
        width: box.width,
        minHeight: box.height,
        ...(isLightInk ? { background: 'rgba(14, 20, 32, 0.95)', borderColor: 'rgba(94, 220, 245, 0.55)' } : {}),
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onBlur={onContainerBlur}
    >
      {bar}
      <textarea
        ref={ref}
        onFocus={() => { active.current = 'text'; }}
        value={text}
        placeholder="Label"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={keys}
        style={{
          fontFamily: fontStack(style.fontFamily),
          fontSize: titlePx,
          fontWeight: style.fontWeight ?? 700,
          color: textColor,
          textAlign: (style.align ?? 'center') as 'left' | 'center' | 'right',
        }}
      />
      <textarea
        className="dg-body"
        ref={bodyRef}
        onFocus={() => { active.current = 'body'; }}
        value={body}
        placeholder="Add description…"
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={keys}
        style={{
          fontFamily: fontStack(style.fontFamily),
          fontSize: bodyPx,
          color: style.bodyColor ?? (isLightInk ? '#CBD5E1' : '#4B5C6E'),
          textAlign: (style.align ?? 'center') as 'left' | 'center' | 'right',
        }}
      />
    </div>
  );
}
