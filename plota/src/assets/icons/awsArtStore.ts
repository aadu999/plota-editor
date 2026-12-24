/**
 * Where the AWS artwork lives at runtime: some of it in the main bundle, the
 * rest one `import()` away.
 *
 * ## Why split it
 *
 * The official package bakes to 809 icons, 1.39 MB of minified SVG (477 kB
 * gzipped). The modules that resolve icon words (`dsl/`, the AI builders) are
 * on the app's startup path, so bundling all of it there would have nearly
 * doubled what a first visit downloads — for artwork almost no diagram uses.
 *
 * So `build-catalog.mjs` writes it in two parts:
 *
 *  - `awsCoreArt.ts`, imported statically: every icon `cloudMarks.ts` names
 *    by hand (the words the templates, the cloud builder and the DSL
 *    vocabulary use) plus the group icons that badge a frame. A template, a
 *    generated cloud diagram or an export never waits on a download.
 *  - `awsArt.ts`, the other ~700, fetched by `loadAwsArt()`. The app starts
 *    that on idle shortly after load (`warmAwsArt`), the icon panel on open,
 *    and `warmVendorMarks` before the copilot applies a plan, so in practice it
 *    has arrived before anyone asks for a resource icon.
 *
 * What still has to be honest is the window before it arrives: `awsArt()`
 * returns `undefined` for a lazy key until then, callers show a loading tile
 * or the catalogue stand-in (flagged as one), and `onAwsArt` tells them when
 * to redraw. In the single-file build the dynamic import is inlined, so it
 * resolves on the first microtask and still works from `file://`.
 */
import { AWS_CORE_ART } from './awsCoreArt.ts';

let lazy: Record<string, string> | null = null;
let loading: Promise<void> | null = null;
let revision = 0;
const listeners = new Set<() => void>();

/** The SVG for an AWS icon key, or undefined while its chunk is not loaded. */
export function awsArt(key: string): string | undefined {
  return AWS_CORE_ART[key] ?? lazy?.[key];
}

/** True when this key's artwork is in the main bundle. */
export const isCoreAwsArt = (key: string): boolean => key in AWS_CORE_ART;

/** True once every AWS icon's artwork is in hand. */
export const awsArtLoaded = (): boolean => lazy !== null;

/** Bumped when the lazy artwork arrives; memoised resolutions key on it. */
export const awsArtRevision = (): number => revision;

/** Fetch the rest of the AWS artwork. Idempotent; never rejects. */
export function loadAwsArt(): Promise<void> {
  if (!loading) {
    loading = import('./awsArt.ts')
      .then((m) => {
        lazy = m.AWS_ART;
        revision++;
        for (const fn of [...listeners]) {
          try { fn(); } catch { /* a listener's failure is its own */ }
        }
      })
      .catch(() => {
        // a failed chunk fetch (offline on a code-split deploy) may be retried
        loading = null;
      });
  }
  return loading;
}

/** Call `fn` once the lazy artwork has arrived. Returns an unsubscribe. */
export function onAwsArt(fn: () => void): () => void {
  if (lazy) { queueMicrotask(fn); return () => undefined; }
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/**
 * Start the download when the browser is idle, a moment after start-up, so the
 * first paint never competes with it. A no-op outside a browser.
 */
export function warmAwsArt(delayMs = 1200): void {
  if (lazy || loading || typeof window === 'undefined') return;
  const go = () => { void loadAwsArt(); };
  const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
  setTimeout(() => (w.requestIdleCallback ? w.requestIdleCallback(go, { timeout: 4000 }) : go()), delayMs);
}
