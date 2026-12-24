/**
 * Fingers on the canvas.
 *
 * Every canvas gesture is written against pointer events, so one finger
 * already selects, drags a shape and draws a connector from a port. What a
 * finger could not do was everything a mouse does with a second button, a
 * wheel or a double click: zoom, open the context menu, edit a label. This
 * fills those in, in the canvas element's *capture* phase, ahead of React's
 * delegated handlers:
 *
 *   two fingers      pinch to zoom and pan; whatever the first finger had
 *                    started is ended first, so a pinch never drags a shape
 *   long press       the context menu, for whatever is under the finger — a
 *                    synthetic `contextmenu` is dispatched on it, so the
 *                    canvas's own menu handlers decide what the menu holds
 *   double tap       a synthetic `dblclick`: edit a shape's text, add a shape
 *                    on the background — or, read-only, zoom in
 *   read-only        (presentation) one finger or the mouse pans, and nothing
 *                    reaches the editing handlers at all
 *
 * The browser's own long-press `contextmenu` and double-tap `dblclick` are
 * swallowed while a finger is in play, so each arrives exactly once.
 */
import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { Vec } from '../engine/types';
import { useEditor } from '../engine/store';
import {
  LONG_PRESS_MS, isDoubleTap, isTap, pastSlop, pinchView, type PinchStart, type Tap,
} from './touchGesture';

export interface TouchGestureOptions {
  /** end whatever gesture the canvas has in flight, without committing a click */
  abort(): void;
  /** true while the drawing is only being looked at (presentation mode) */
  readOnly(): boolean;
}

/** A native event that came from a touch within this long is the browser's echo of it. */
const ECHO_MS = 1200;

export function useTouchGestures(el: RefObject<HTMLElement | null>, opts: TouchGestureOptions): void {
  const live = useRef(opts);
  live.current = opts;

  useEffect(() => {
    const host = el.current;
    if (!host) return;
    const touches = new Map<number, Vec>();
    const suppressed = new Set<number>();
    let pinch: { ids: [number, number]; start: PinchStart } | null = null;
    let press: { id: number; down: Tap; timer: number } | null = null;
    let pan: { id: number; sx: number; sy: number; vx: number; vy: number } | null = null;
    let lastTap: Tap | null = null;
    let lastTouchAt = -Infinity;
    let synthetic = false;

    const now = (): number => performance.now();
    const client = (e: PointerEvent): Vec => ({ x: e.clientX, y: e.clientY });
    const local = (p: Vec): Vec => {
      const r = host.getBoundingClientRect();
      return { x: p.x - r.left, y: p.y - r.top };
    };
    const stop = (e: Event): void => { e.stopPropagation(); };
    const capture = (e: PointerEvent): void => {
      try { host.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
    };
    const cancelPress = (): void => {
      if (press) window.clearTimeout(press.timer);
      press = null;
    };
    const dispatchAt = (type: 'contextmenu' | 'dblclick', at: Vec): void => {
      const target = document.elementFromPoint(at.x, at.y) ?? host;
      if (!host.contains(target)) return;
      synthetic = true;
      try {
        target.dispatchEvent(new MouseEvent(type, {
          bubbles: true, cancelable: true, composed: true, view: window,
          clientX: at.x, clientY: at.y, button: type === 'contextmenu' ? 2 : 0,
          buttons: type === 'contextmenu' ? 2 : 0, detail: type === 'dblclick' ? 2 : 1,
        }));
      } finally {
        synthetic = false;
      }
    };

    const fireLongPress = (): void => {
      if (!press || touches.size !== 1 || live.current.readOnly()) return;
      const { id, down } = press;
      press = null;
      suppressed.add(id);
      live.current.abort();
      dispatchAt('contextmenu', down.at);
      try { navigator.vibrate?.(8); } catch { /* not offered */ }
    };

    const onDown = (e: PointerEvent): void => {
      const readOnly = live.current.readOnly();
      if (e.pointerType !== 'touch') {
        if (readOnly && e.button === 0) {
          const v = useEditor.getState().view;
          pan = { id: e.pointerId, sx: e.clientX, sy: e.clientY, vx: v.x, vy: v.y };
          capture(e);
          stop(e);
        } else if (readOnly) stop(e);
        return;
      }
      lastTouchAt = now();
      touches.set(e.pointerId, client(e));
      if (pinch || touches.size > 2) { suppressed.add(e.pointerId); stop(e); return; }
      if (touches.size === 2) {
        cancelPress();
        pan = null;
        live.current.abort();
        const ids = [...touches.keys()] as [number, number];
        // the first finger may already be gone from the canvas's own gesture
        for (const id of ids) suppressed.delete(id);
        pinch = {
          ids,
          start: {
            view: { ...useEditor.getState().view },
            a: local(touches.get(ids[0])!),
            b: local(touches.get(ids[1])!),
          },
        };
        capture(e);
        stop(e);
        e.preventDefault();
        return;
      }
      press = { id: e.pointerId, down: { at: client(e), t: now() }, timer: window.setTimeout(fireLongPress, LONG_PRESS_MS) };
      if (readOnly) {
        const v = useEditor.getState().view;
        pan = { id: e.pointerId, sx: e.clientX, sy: e.clientY, vx: v.x, vy: v.y };
        capture(e);
        stop(e);
      }
    };

    const onMove = (e: PointerEvent): void => {
      if (pan && pan.id === e.pointerId) {
        if (press && press.id === e.pointerId && pastSlop(press.down.at, client(e))) cancelPress();
        if (e.pointerType === 'touch') touches.set(e.pointerId, client(e));
        useEditor.getState().setView({ x: pan.vx + (e.clientX - pan.sx), y: pan.vy + (e.clientY - pan.sy) });
        stop(e);
        return;
      }
      if (e.pointerType !== 'touch' || !touches.has(e.pointerId)) return;
      touches.set(e.pointerId, client(e));
      if (pinch && pinch.ids.includes(e.pointerId)) {
        const a = touches.get(pinch.ids[0]), b = touches.get(pinch.ids[1]);
        if (a && b) useEditor.getState().setView(pinchView(pinch.start, local(a), local(b)));
        stop(e);
        e.preventDefault();
        return;
      }
      if (suppressed.has(e.pointerId)) { stop(e); return; }
      if (press && press.id === e.pointerId && pastSlop(press.down.at, client(e))) cancelPress();
    };

    const onUp = (e: PointerEvent): void => {
      const readOnly = live.current.readOnly();
      if (e.pointerType !== 'touch') {
        if (pan && pan.id === e.pointerId) { pan = null; stop(e); }
        return;
      }
      lastTouchAt = now();
      touches.delete(e.pointerId);
      if (pinch && pinch.ids.includes(e.pointerId)) {
        // the finger still down is spent: it must not turn into a drag now
        for (const id of pinch.ids) if (id !== e.pointerId && touches.has(id)) suppressed.add(id);
        pinch = null;
        lastTap = null;
        stop(e);
        return;
      }
      if (suppressed.has(e.pointerId)) {
        suppressed.delete(e.pointerId);
        if (press?.id === e.pointerId) cancelPress();
        stop(e);
        return;
      }
      const wasPan = pan && pan.id === e.pointerId;
      if (wasPan) { pan = null; stop(e); }
      if (!press || press.id !== e.pointerId) return;
      const down = press.down;
      cancelPress();
      if (e.type !== 'pointerup') return;
      const up: Tap = { at: client(e), t: now() };
      if (!isTap(down, up)) { lastTap = null; return; }
      if (isDoubleTap(lastTap, up)) {
        lastTap = null;
        if (readOnly) {
          const ed = useEditor.getState();
          ed.zoomTo(ed.view.zoom * 2, local(up.at));
        } else {
          // after the canvas has finished with this pointerup
          const at = up.at;
          window.setTimeout(() => dispatchAt('dblclick', at), 0);
        }
      } else lastTap = up;
    };

    /** the browser's own long-press menu and double-tap: ours replace them */
    const onNativeEcho = (e: Event): void => {
      if (synthetic) return;
      if (live.current.readOnly() || now() - lastTouchAt < ECHO_MS) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    host.addEventListener('pointerdown', onDown, true);
    host.addEventListener('pointermove', onMove, true);
    host.addEventListener('pointerup', onUp, true);
    host.addEventListener('pointercancel', onUp, true);
    host.addEventListener('contextmenu', onNativeEcho, true);
    host.addEventListener('dblclick', onNativeEcho, true);
    return () => {
      cancelPress();
      host.removeEventListener('pointerdown', onDown, true);
      host.removeEventListener('pointermove', onMove, true);
      host.removeEventListener('pointerup', onUp, true);
      host.removeEventListener('pointercancel', onUp, true);
      host.removeEventListener('contextmenu', onNativeEcho, true);
      host.removeEventListener('dblclick', onNativeEcho, true);
    };
  }, [el]);
}
