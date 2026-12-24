/**
 * The Mermaid reader and its layout, off the main thread. A large chart's
 * layout takes seconds; run on the page it froze the tab with nothing drawn
 * (reported: "larger diagrams pasted hang"). The reader is headless — no DOM,
 * no store — so the worker runs exactly what the page would, and posts back
 * the same document.
 */
import { mermaidToDoc, type ReadOptions } from './mermaid.ts';

self.onmessage = (event: MessageEvent<{ id: number; src: string; opts: ReadOptions }>) => {
  const { id, src, opts } = event.data;
  try {
    (self as unknown as Worker).postMessage({ id, result: mermaidToDoc(src, opts) });
  } catch {
    // the reader threw, or the document would not clone: the page runs it itself
    (self as unknown as Worker).postMessage({ id, result: null });
  }
};
