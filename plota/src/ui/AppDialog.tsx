/**
 * The one modal the app uses for `ui.confirm()` and `ui.prompt()`.
 *
 * Two rules keep it honest, and both were bugs:
 *
 * 1. **A dialog closes exactly once, on the event that dismissed it.** Every
 *    exit funnels through `finish`, which resolves the pending promise and
 *    clears the store entry. `settled` guards against a second exit racing the
 *    re-render (pointerdown on the backdrop plus the Escape that follows it,
 *    say) resolving the same promise twice.
 * 2. **Restoring focus must never re-fire the key that closed the dialog.**
 *    Confirming a prompt with Enter used to hand focus straight back to the
 *    button that opened the dialog, *inside the dispatch of that very keydown*
 *    — so the browser's default action for Enter then activated that button and
 *    the dialog immediately reopened. It looked exactly like "Continue does not
 *    close". The confirming keystroke is now consumed (`preventDefault`), and
 *    the focus hand-back is deferred out of the dispatch and only happens when
 *    nothing else has claimed focus in the meantime.
 */
import { useCallback, useEffect, useRef, useState, type JSX } from 'react';
import { useUI } from './uiState';
import { useModalBodyClass } from './modalChrome';
import { Button } from './bits';

const FOCUSABLE = 'button, input, select, textarea, [tabindex]:not([tabindex="-1"])';

export default function AppDialog(): JSX.Element | null {
  const dialog = useUI((s) => s.dialog);
  const close = useUI((s) => s.closeDialog);
  const [value, setValue] = useState('');
  const panelRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  /** the dialog object this component has already resolved */
  const settled = useRef<object | null>(null);
  // body-level floating panels (the DSL code chip, the AI bar) stand down
  // while this is up. This component is mounted for the life of the app and
  // renders nothing until a dialog is raised, so the flag has to follow
  // `dialog`, not the mount.
  useModalBodyClass(!!dialog);

  useEffect(() => { setValue(dialog?.value ?? ''); }, [dialog]);

  const finish = useCallback((result: boolean | string | null) => {
    const current = useUI.getState().dialog;
    if (!current || settled.current === current) return;
    settled.current = current;
    current.resolve(result);
    close();
  }, [close]);

  useEffect(() => {
    if (!dialog) return;
    const opener = document.activeElement as HTMLElement | null;
    const frame = requestAnimationFrame(() => {
      const focusable = panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
      (inputRef.current ?? focusable?.[focusable.length - 1])?.focus();
    });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // consume it: the app's global Escape handler must not also close the
        // AI panel or the command palette sitting behind this dialog
        event.preventDefault();
        event.stopPropagation();
        finish(null);
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = [...(panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKey, true);
      // Deferred, and only if nothing else took focus: doing this synchronously
      // put the opener back under the cursor of the keystroke that was still
      // being dispatched, which re-activated it.
      setTimeout(() => {
        const active = document.activeElement;
        if (active && active !== document.body) return;
        if (opener?.isConnected) opener.focus();
      }, 0);
    };
  }, [dialog, finish]);

  if (!dialog) return null;
  const confirmLabel = dialog.kind === 'prompt' ? 'Continue' : (dialog.confirmLabel ?? 'Confirm');
  return (
    <div
      className="app-dialog-backdrop"
      role="presentation"
      onPointerDown={(e) => { if (e.target === e.currentTarget) finish(null); }}
    >
      <section
        ref={panelRef}
        className="app-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="app-dialog-title"
        aria-describedby="app-dialog-message"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <h2 id="app-dialog-title">{dialog.title}</h2>
        <p id="app-dialog-message">{dialog.message}</p>
        {dialog.kind === 'prompt' ? (
          <input
            ref={inputRef}
            className="inp"
            value={value}
            placeholder={dialog.placeholder}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              // stop the browser turning this Enter into a click on whatever
              // gets focus back when the dialog unmounts
              e.preventDefault();
              e.stopPropagation();
              finish(value);
            }}
          />
        ) : null}
        <div className="app-dialog-actions">
          <Button small onClick={() => finish(null)}>Cancel</Button>
          <Button small kind="primary" onClick={() => finish(dialog.kind === 'prompt' ? value : true)}>
            {confirmLabel}
          </Button>
        </div>
      </section>
    </div>
  );
}
