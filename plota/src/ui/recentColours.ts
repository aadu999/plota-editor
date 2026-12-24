/**
 * Recently-used colours.
 *
 * A tiny most-recently-used list kept in `localStorage` so the third row of
 * the paint strip survives a reload — the colours a person actually reaches
 * for are usually *their* colours, not the theme's.
 *
 * The reducer (`pushRecent`) is pure and exported on its own so the ordering
 * and de-duplication rules can be tested without a browser; the storage
 * wrapper around it tolerates a missing or hostile `localStorage` (private
 * windows, quota errors) by degrading to an in-memory list.
 */
import { normaliseHex } from './palette.ts';

export const RECENT_KEY = 'plota.colour.recent';
export const RECENT_MAX = 10;

/** Pure MRU insert: newest first, case-insensitive, capped. */
export function pushRecent(list: string[], value: string, max = RECENT_MAX): string[] {
  const v = normaliseHex(value);
  if (!v || v === 'none') return list.slice(0, max);
  const rest = list.filter((c) => normaliseHex(c).toUpperCase() !== v.toUpperCase());
  return [v, ...rest].slice(0, max);
}

let memory: string[] = [];
const listeners = new Set<() => void>();

const store = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch { return null; }
};

export function recentColours(): string[] {
  const s = store();
  if (!s) return memory;
  try {
    const raw = s.getItem(RECENT_KEY);
    if (!raw) return memory;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return memory;
    memory = parsed.filter((c): c is string => typeof c === 'string').slice(0, RECENT_MAX);
    return memory;
  } catch { return memory; }
}

export function rememberColour(value: string): void {
  memory = pushRecent(recentColours(), value);
  const s = store();
  try { s?.setItem(RECENT_KEY, JSON.stringify(memory)); } catch { /* quota / private mode */ }
  listeners.forEach((l) => l());
}

export function clearRecentColours(): void {
  memory = [];
  try { store()?.removeItem(RECENT_KEY); } catch { /* ignore */ }
  listeners.forEach((l) => l());
}

export function subscribeRecentColours(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
