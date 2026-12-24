/**
 * The behaviour every overlay in this app has to get right, in one place.
 *
 * `AppDialog` (the confirm/prompt modal) had all three of these wrong at once;
 * the Export and Import dialogs had two of them. Rather than fix the same
 * three things three times, they share this hook:
 *
 * - **Escape closes this overlay and only this overlay.** The listener runs in
 *   the capture phase and stops propagation, so the app's global Escape
 *   handler does not also close the AI panel or the command palette sitting
 *   behind the dialog.
 * - **Focus goes back where it came from — later.** Restoring focus inside the
 *   dispatch of the key that closed the overlay lets the browser's default
 *   action land on the freshly focused button, which re-opens the very dialog
 *   that just closed. The hand-back is deferred to a macrotask and skipped
 *   when something else has already claimed focus.
 * - **A backdrop click only counts on the backdrop.** `onBackdropPointerDown`
 *   ignores events that bubbled up out of the panel.
 * - **A modal is modal.** `.shell` is `position: fixed`, which makes it a
 *   stacking context, so *nothing* inside it — not the export dialog at
 *   z-index 320 — can out-rank a panel mounted straight onto `document.body`.
 *   The DSL code launcher (z 34) and the AI bar (z 60) are two such panels,
 *   and both floated on top of the open Export dialog: a "</> Code" chip
 *   sitting inside the export surface. Marking the body for the lifetime of an
 *   overlay is the one fix that does not require moving those panels into the
 *   shell.
 */
import { useEffect, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

/** Set while any modal overlay is mounted; see `.dg-modal-open` in styles.css. */
export const MODAL_BODY_CLASS = 'dg-modal-open';

/** Overlays nest (a confirm raised from the import dialog), so count them. */
let openOverlays = 0;

/**
 * Mark `document.body` for as long as this overlay is mounted, so the
 * body-level floating panels can be told to stand down.
 */
export function useModalBodyClass(active = true): void {
  useEffect(() => {
    if (!active) return;
    openOverlays += 1;
    document.body.classList.add(MODAL_BODY_CLASS);
    return () => {
      openOverlays = Math.max(0, openOverlays - 1);
      if (!openOverlays) document.body.classList.remove(MODAL_BODY_CLASS);
    };
  }, [active]);
}

/** Set while a toolbar dropdown is open; see `.dg-menu-open` in styles.css. */
export const MENU_BODY_CLASS = 'dg-menu-open';

let openMenus = 0;

/**
 * The same stacking problem as a modal, one notch lighter.
 *
 * A toolbar dropdown lives inside `.shell`, which is `position: fixed` and so a
 * stacking context — it cannot out-rank the `</> Code` launcher or the AI bar,
 * which are mounted straight onto `<body>`. A chip sitting on top of an open
 * Appearance or Export menu is the result. Unlike a modal this only stands the
 * small floating *affordances* down; the code pane itself stays put, because a
 * menu is a moment and hiding what somebody is reading would be worse.
 */
export function useMenuBodyClass(open: boolean): void {
  useEffect(() => {
    if (!open) return;
    openMenus += 1;
    document.body.classList.add(MENU_BODY_CLASS);
    return () => {
      openMenus = Math.max(0, openMenus - 1);
      if (!openMenus) document.body.classList.remove(MENU_BODY_CLASS);
    };
  }, [open]);
}

/** Hand focus back to `el` on the next macrotask, if nothing else took it. */
export function restoreFocusLater(el: HTMLElement | null): void {
  if (!el) return;
  setTimeout(() => {
    const active = document.activeElement;
    if (active && active !== document.body) return;
    if (el.isConnected) el.focus();
  }, 0);
}

/**
 * Escape-to-close plus focus restoration for a mounted overlay.
 *
 * Call it from the panel component, which is mounted only while the overlay is
 * open — the opener is whatever had focus at mount, and gets it back at
 * unmount.
 */
export function useModalChrome(
  onClose: () => void,
  panel?: RefObject<HTMLElement | null>,
): void {
  useModalBodyClass();
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    // Focus has to enter the overlay, or the first Tab walks the page behind
    // it. `panel` is focused rather than its first control so a screen reader
    // reads the dialog's label before its buttons.
    const frame = requestAnimationFrame(() => {
      const el = panel?.current;
      if (el && !el.contains(document.activeElement)) el.focus();
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'Tab' && panel?.current) {
        const root = panel.current;
        const focusable = Array.from(
          root.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => el.offsetParent !== null);
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (active === first || !root.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKey, true);
      restoreFocusLater(opener);
    };
  }, [onClose, panel]);
}

/** `onPointerDown` for a backdrop: dismiss only when the backdrop itself was hit. */
export const backdropDismiss = (onClose: () => void) =>
  (e: ReactPointerEvent<HTMLElement>): void => { if (e.target === e.currentTarget) onClose(); };
