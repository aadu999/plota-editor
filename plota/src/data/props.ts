/**
 * Shape data — arbitrary typed key/value properties on a node.
 *
 * Stored under `DNode.meta.data`:
 *   { props: { Owner: { type:'string', value:'Ops' } }, badge: 'Owner' }
 *
 * Everything here is pure; the panel and the commands apply the returned
 * objects inside `store.mutate`, so every edit is undoable.
 */
import type { DNode } from '../engine/types.ts';

export type DataType = 'string' | 'number' | 'boolean' | 'date' | 'url';
export const DATA_TYPES: DataType[] = ['string', 'number', 'boolean', 'date', 'url'];

export interface DataValue { type: DataType; value: string | number | boolean }
export interface ShapeData {
  props: Record<string, DataValue>;
  /** the one property drawn as a badge on the shape */
  badge?: string;
}

export const DATA_META = 'data';

const isType = (t: unknown): t is DataType => DATA_TYPES.includes(t as DataType);

/** Read (and repair) the shape data on a node. Never throws. */
export function readData(node: Pick<DNode, 'meta'> | null | undefined): ShapeData {
  const raw = (node?.meta as Record<string, unknown> | undefined)?.[DATA_META] as Partial<ShapeData> | undefined;
  const props: Record<string, DataValue> = {};
  const src = (raw && typeof raw === 'object' ? raw.props : undefined) ?? {};
  for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
    if (!k) continue;
    if (v && typeof v === 'object' && 'value' in (v as object)) {
      const dv = v as DataValue;
      props[k] = { type: isType(dv.type) ? dv.type : 'string', value: dv.value as DataValue['value'] };
    } else {
      // tolerate a plain scalar (what a CSV import or a hand-written file gives)
      props[k] = coerce(typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : 'string', v);
    }
  }
  const badge = typeof raw?.badge === 'string' && props[raw.badge] ? raw.badge : undefined;
  return { props, badge };
}

export const hasData = (n: Pick<DNode, 'meta'> | null | undefined): boolean =>
  Object.keys(readData(n).props).length > 0;

/** Coerce a raw input into a typed value. Invalid input degrades, never throws. */
export function coerce(type: DataType, raw: unknown): DataValue {
  switch (type) {
    case 'number': {
      const n = typeof raw === 'number' ? raw : Number(String(raw ?? '').replace(/[, ]/g, ''));
      return { type, value: Number.isFinite(n) ? n : 0 };
    }
    case 'boolean': {
      if (typeof raw === 'boolean') return { type, value: raw };
      const s = String(raw ?? '').trim().toLowerCase();
      return { type, value: s === 'true' || s === 'yes' || s === '1' || s === 'y' };
    }
    case 'date': {
      const s = String(raw ?? '').trim();
      const d = s ? new Date(s) : new Date(NaN);
      return { type, value: Number.isNaN(d.getTime()) ? s : d.toISOString().slice(0, 10) };
    }
    case 'url':
    case 'string':
    default:
      return { type, value: raw === undefined || raw === null ? '' : String(raw) };
  }
}

/** Guess the type of a raw string, used by the CSV importer. */
export function guessType(raw: string): DataType {
  const s = String(raw ?? '').trim();
  if (!s) return 'string';
  if (/^(true|false|yes|no)$/i.test(s)) return 'boolean';
  if (/^[-+]?\d{1,3}(,\d{3})*(\.\d+)?$/.test(s) || /^[-+]?\d*\.?\d+([eE][-+]?\d+)?$/.test(s)) return 'number';
  if (/^\d{4}-\d{2}-\d{2}([T ].*)?$/.test(s)) return 'date';
  if (/^https?:\/\/\S+$/i.test(s)) return 'url';
  return 'string';
}

/** Human-readable rendering of a value (badges, panels, CSV). */
export function formatValue(v: DataValue | undefined): string {
  if (!v) return '';
  if (v.type === 'boolean') return v.value ? 'true' : 'false';
  if (v.type === 'number') return String(v.value);
  return String(v.value ?? '');
}

// ───────────────────────────────────────────── pure edits
const clone = (d: ShapeData): ShapeData => ({ props: { ...d.props }, badge: d.badge });

export function setProp(data: ShapeData, key: string, type: DataType, raw: unknown): ShapeData {
  const k = key.trim();
  if (!k) return data;
  const next = clone(data);
  next.props[k] = coerce(type, raw);
  return next;
}

export function renameProp(data: ShapeData, from: string, to: string): ShapeData {
  const k = to.trim();
  if (!k || !data.props[from] || from === k) return data;
  const next: ShapeData = { props: {}, badge: data.badge === from ? k : data.badge };
  for (const [key, v] of Object.entries(data.props)) next.props[key === from ? k : key] = v;
  return next;
}

export function deleteProp(data: ShapeData, key: string): ShapeData {
  if (!data.props[key]) return data;
  const next = clone(data);
  delete next.props[key];
  if (next.badge === key) next.badge = undefined;
  return next;
}

export function setBadge(data: ShapeData, key: string | undefined): ShapeData {
  const next = clone(data);
  next.badge = key && data.props[key] ? key : undefined;
  return next;
}

/** The text that should sit in `DNode.badge`, or '' when the badge is off. */
export function badgeText(data: ShapeData): string {
  if (!data.badge) return '';
  const raw = formatValue(data.props[data.badge]);
  return raw.length > 6 ? raw.slice(0, 6) : raw;
}

/**
 * A detailed note on a shape: the full text lives in shape data under `Note`, and the badge chip
 * (`DNode.badge`, at most a few characters) only numbers it — the `Note #` property is the badge. The
 * renderers put the note on the chip as its hover text (`<title>`); the data panel shows it whole.
 */
export const NOTE_PROP = 'Note';
export const NOTE_NUM_PROP = 'Note #';

/** The node's note text, or undefined. */
export function noteOf(node: Pick<DNode, 'meta'> | null | undefined): string | undefined {
  const raw = (node?.meta as Record<string, unknown> | undefined)?.[DATA_META] as { props?: Record<string, unknown> } | undefined;
  if (!raw || typeof raw !== 'object' || !raw.props || !(NOTE_PROP in raw.props)) return undefined;
  const text = formatValue(readData(node).props[NOTE_PROP]).trim();
  return text || undefined;
}

/** Serialise back into `meta.data`; returns undefined when there is nothing. */
export function toMeta(data: ShapeData): ShapeData | undefined {
  const keys = Object.keys(data.props);
  if (!keys.length) return undefined;
  return { props: data.props, badge: data.badge };
}

/** Every property key used anywhere in a set of nodes, sorted. */
export function allPropKeys(nodes: Array<Pick<DNode, 'meta'>>): string[] {
  const set = new Set<string>();
  nodes.forEach((n) => Object.keys(readData(n).props).forEach((k) => set.add(k)));
  return [...set].sort((a, b) => a.localeCompare(b));
}
