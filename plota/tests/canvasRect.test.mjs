/**
 * `cachedClientRect` (decision 7, second half): the canvas's on-screen box is
 * cached so the wheel handler never forces a layout mid-zoom, but a side panel
 * opening or closing can slide the canvas without the canvas element's own
 * `ResizeObserver` ever firing — nothing calls that a resize. Left stale, the
 * wheel handler kept zooming about a pointer position offset by exactly the
 * panel's width after it had already folded.
 *
 * A minimal `window`/`document`/`ResizeObserver` stand-in, in the style of
 * `tests/themeMode.test.mjs`'s `applyThemeMode` case: just enough for the
 * module to run its real logic, nothing a real browser would also provide.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

test('cachedClientRect caches, and the panel-toggle subscription (and the manual escape hatch) both drop it', async () => {
  const listeners = {};
  globalThis.window = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    removeEventListener: () => {},
  };
  class FakeResizeObserver {
    observe() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = FakeResizeObserver;

  try {
    const { useUI } = await import('../src/ui/uiState.ts');
    // a fresh module instance: its module-level panel subscription must be
    // wired up while the `window`/`ResizeObserver` stand-ins above are live
    const { cachedClientRect, invalidateCanvasRect } =
      await import('../src/view/useCanvasRect.ts?canvasRectTest');

    let calls = 0;
    const el = { getBoundingClientRect: () => { calls += 1; return { width: 100, height: 50, top: 10, left: 20 }; } };

    const r1 = cachedClientRect(el);
    const r2 = cachedClientRect(el);
    assert.equal(calls, 1, 'a second read within the same layout must not re-measure');
    assert.equal(r1, r2, 'the very same object, so a caller comparing by reference sees no change');

    const wasLeftOpen = useUI.getState().leftOpen;
    try {
      // opening or closing a side panel can move the canvas without resizing
      // it — the subscription this module sets up must still drop the cache
      useUI.getState().toggleLeft();
      cachedClientRect(el);
      assert.equal(calls, 2, 'the left panel toggling invalidates the cached rect');

      // a change nothing here cares about must not pay for a re-measure
      useUI.getState().notify('unrelated');
      cachedClientRect(el);
      assert.equal(calls, 2, 'an unrelated UI change leaves the cache alone');
    } finally {
      if (useUI.getState().leftOpen !== wasLeftOpen) useUI.getState().toggleLeft();
    }

    // the manual escape hatch other layout-affecting panels (the DSL code
    // pane, which moves the canvas via a body class rather than `useUI`) use
    cachedClientRect(el);
    invalidateCanvasRect();
    cachedClientRect(el);
    assert.equal(calls, 4);
  } finally {
    delete globalThis.window;
    delete globalThis.ResizeObserver;
  }
});
