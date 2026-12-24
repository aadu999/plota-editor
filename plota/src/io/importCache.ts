/**
 * The last few imports, by everything that decides their drawing (A0 Phase 10,
 * PR 10.1; WP-13): the source text, the read options and `ALGORITHM_VERSION`.
 * Text is measured from bundled font tables (`style/interMetrics.ts`), so no
 * browser state enters the drawing and the key is complete.
 *
 * Keyed by the full text, not a hash — a collision would serve another
 * chart's drawing. Values are cloned in and out, because every caller mutates
 * the document it is given. Used only at product entry points: tools flip
 * global switches (`setDecompose`, layered strategies) between imports of the
 * same source and must not be served a drawing made under other switches.
 */
import { ALGORITHM_VERSION } from '../layout/fingerprint.ts';

const LIMIT = 8;

/** JSON with object keys sorted at every depth; `undefined` members left out, as JSON does. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

export class ImportCache<T> {
  private readonly map = new Map<string, T>();
  private readonly limit: number;
  constructor(limit = LIMIT) { this.limit = limit; }

  static key(src: string, opts: object): string {
    return `${ALGORITHM_VERSION}\u0000${stable(opts)}\u0000${src}`;
  }

  get(key: string): T | undefined {
    const hit = this.map.get(key);
    if (hit === undefined) return undefined;
    // most recently used last
    this.map.delete(key);
    this.map.set(key, hit);
    return structuredClone(hit);
  }

  set(key: string, value: T): void {
    this.map.delete(key);
    this.map.set(key, structuredClone(value));
    while (this.map.size > this.limit) this.map.delete(this.map.keys().next().value as string);
  }

  get size(): number { return this.map.size; }
  clear(): void { this.map.clear(); }
}
