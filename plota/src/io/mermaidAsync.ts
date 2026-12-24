/**
 * `mermaidToDoc` without blocking the page: in a module worker when one can be
 * started (`layoutWorker.ts`), on the page otherwise (the single-file build,
 * tests, a browser without module workers) after yielding once so a progress
 * overlay can paint first. Same reader, same result either way.
 */
import { mermaidToDoc, type ParseResult, type ReadOptions } from './mermaid.ts';
import { ImportCache } from './importCache.ts';

/** Pasting or re-importing the same chart returns its drawing at once (PHM: 11.5 s → 1.5 ms). */
export const importCache = new ImportCache<ParseResult>();
/** Imports under way, so the same chart pasted twice at once is laid out once. */
const inFlight = new Map<string, Promise<ParseResult>>();

let worker: Worker | null | undefined;
let next = 0;
const waiting = new Map<number, (r: ParseResult | null) => void>();

function layoutWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    if (typeof Worker === 'undefined' || typeof window === 'undefined' || location.protocol === 'file:') throw new Error('no worker');
    worker = new Worker(new URL('./layoutWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<{ id: number; result: ParseResult | null }>) => {
      waiting.get(event.data.id)?.(event.data.result);
      waiting.delete(event.data.id);
    };
    worker.onerror = () => {
      // a worker that cannot run (blocked, failed to load): finish what waits on the page
      worker = null;
    };
  } catch {
    worker = null;
  }
  return worker;
}

const yieldOnce = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

export async function mermaidToDocAsync(src: string, opts: ReadOptions = {}): Promise<ParseResult> {
  const key = ImportCache.key(src, opts);
  const hit = importCache.get(key);
  if (hit) return hit;
  let run = inFlight.get(key);
  if (!run) {
    run = layoutOnce(src, opts).then((r) => { if (r.ok) importCache.set(key, r); return r; });
    inFlight.set(key, run);
    void run.finally(() => inFlight.delete(key)).catch(() => undefined);
  }
  // every waiter gets its own copy: callers mutate the document they are given
  return structuredClone(await run);
}

async function layoutOnce(src: string, opts: ReadOptions): Promise<ParseResult> {
  const w = layoutWorker();
  if (w) {
    const id = ++next;
    const viaWorker = new Promise<ParseResult | null>((resolve) => {
      waiting.set(id, resolve);
      w.addEventListener('error', () => resolve(null), { once: true });
    });
    w.postMessage({ id, src, opts });
    const r = await viaWorker;
    if (r) return r;
    waiting.delete(id);
  }
  await yieldOnce();
  return mermaidToDoc(src, opts);
}
