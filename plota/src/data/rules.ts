/**
 * Conditional formatting: `if <property> <op> <value> then <style>`.
 *
 * Rules live on the document (`Doc.meta.formatRules`) and are evaluated on
 * demand — when the user edits shape data, edits a rule, or runs the command.
 *
 * Manual overrides are never clobbered irreversibly. Whatever a rule wrote last
 * time is recorded verbatim on the node (`meta.cfApplied`); re-applying first
 * lifts exactly those values, and only those that are still untouched. Change a
 * fill by hand afterwards and the rule leaves it alone; delete the rule and the
 * node goes back to what it was.
 */
import type { DNode, Doc, NodeStyle } from '../engine/types.ts';
import { idMinter } from '../engine/ids.ts';
import { readData, formatValue, type DataType, type DataValue } from './props.ts';

export type RuleOp =
  | 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte'
  | 'contains' | 'startsWith' | 'endsWith'
  | 'empty' | 'notEmpty' | 'isTrue' | 'isFalse'
  | 'before' | 'after';

export const RULE_OPS: Array<{ id: RuleOp; label: string; unary?: boolean; types?: DataType[] }> = [
  { id: 'eq', label: 'equals' },
  { id: 'ne', label: 'is not' },
  { id: 'gt', label: '>' , types: ['number', 'date'] },
  { id: 'gte', label: '≥', types: ['number', 'date'] },
  { id: 'lt', label: '<', types: ['number', 'date'] },
  { id: 'lte', label: '≤', types: ['number', 'date'] },
  { id: 'contains', label: 'contains', types: ['string', 'url'] },
  { id: 'startsWith', label: 'starts with', types: ['string', 'url'] },
  { id: 'endsWith', label: 'ends with', types: ['string', 'url'] },
  { id: 'before', label: 'is before', types: ['date'] },
  { id: 'after', label: 'is after', types: ['date'] },
  { id: 'isTrue', label: 'is true', unary: true, types: ['boolean'] },
  { id: 'isFalse', label: 'is false', unary: true, types: ['boolean'] },
  { id: 'empty', label: 'is empty', unary: true },
  { id: 'notEmpty', label: 'is set', unary: true },
];

export const isUnary = (op: RuleOp): boolean => !!RULE_OPS.find((o) => o.id === op)?.unary;

export interface FormatRule {
  id: string;
  name?: string;
  enabled: boolean;
  /** shape-data property the rule reads */
  prop: string;
  op: RuleOp;
  /** comparison operand, unused for unary operators */
  value?: string;
  /** style applied to matching nodes */
  style: NodeStyle;
  /** optional kind filter */
  kind?: string;
}

export const RULES_META = 'formatRules';
export const APPLIED_META = 'cfApplied';

/** A rule id unique among `existing`: `r_1`, `r_2`, … (deterministic, see `engine/ids.ts`). */
export const nextRuleId = (existing: Iterable<{ id?: string } | string> = []): string =>
  idMinter(null, [...existing].map((r) => (typeof r === 'string' ? r : r.id ?? '')))('r');

export const newRule = (prop = '', id = 'r_1'): FormatRule =>
  ({ id, enabled: true, prop, op: 'eq', value: '', style: { fill: '#FEF3C7', stroke: '#B45309' } });

/** Read (and repair) the rule list on a document. */
export function readRules(doc: Pick<Doc, 'meta'> | null | undefined): FormatRule[] {
  const raw = (doc?.meta as Record<string, unknown> | undefined)?.[RULES_META];
  if (!Array.isArray(raw)) return [];
  const kept = raw.filter((r): r is FormatRule => !!r && typeof r === 'object' && typeof (r as FormatRule).prop === 'string');
  const mint = idMinter(null, kept.map((r) => String(r.id ?? '')));
  return kept
    .map((r) => ({
      ...r,
      id: r.id != null ? String(r.id) : mint('r'),
      enabled: r.enabled !== false,
      op: (RULE_OPS.some((o) => o.id === r.op) ? r.op : 'eq') as RuleOp,
      style: (r.style && typeof r.style === 'object' ? r.style : {}) as NodeStyle,
    }));
}

const asNumber = (v: DataValue | undefined): number => {
  if (!v) return NaN;
  if (typeof v.value === 'number') return v.value;
  if (typeof v.value === 'boolean') return v.value ? 1 : 0;
  return Number(String(v.value).replace(/[, ]/g, ''));
};
const asTime = (s: unknown): number => {
  const t = new Date(String(s ?? '')).getTime();
  return Number.isNaN(t) ? NaN : t;
};

/** Does one rule match one node? Never throws. */
export function evalRule(rule: FormatRule, node: Pick<DNode, 'kind' | 'meta'>): boolean {
  if (!rule.enabled || !rule.prop) return false;
  if (rule.kind && node.kind !== rule.kind) return false;
  const data = readData(node);
  const v = data.props[rule.prop];
  const text = formatValue(v);
  const operand = String(rule.value ?? '');

  switch (rule.op) {
    case 'empty': return !v || text.trim() === '';
    case 'notEmpty': return !!v && text.trim() !== '';
    case 'isTrue': return !!v && (v.type === 'boolean' ? v.value === true : /^(true|yes|1)$/i.test(text));
    case 'isFalse': return !!v && (v.type === 'boolean' ? v.value === false : /^(false|no|0)$/i.test(text));
    default: break;
  }
  if (!v) return false;

  if (v.type === 'number' || (rule.op !== 'eq' && rule.op !== 'ne' && v.type !== 'date' &&
      Number.isFinite(asNumber(v)) && operand !== '' && Number.isFinite(Number(operand)))) {
    const a = asNumber(v), b = Number(operand);
    if (Number.isFinite(a) && Number.isFinite(b)) {
      switch (rule.op) {
        case 'eq': return a === b;
        case 'ne': return a !== b;
        case 'gt': return a > b;
        case 'gte': return a >= b;
        case 'lt': return a < b;
        case 'lte': return a <= b;
        default: break;
      }
    }
  }
  if (v.type === 'date' || rule.op === 'before' || rule.op === 'after') {
    const a = asTime(v.value), b = asTime(operand);
    if (Number.isFinite(a) && Number.isFinite(b)) {
      switch (rule.op) {
        case 'before': case 'lt': return a < b;
        case 'after': case 'gt': return a > b;
        case 'gte': return a >= b;
        case 'lte': return a <= b;
        case 'eq': return a === b;
        case 'ne': return a !== b;
        default: break;
      }
    }
  }
  if (v.type === 'boolean') {
    const want = /^(true|yes|1)$/i.test(operand);
    if (rule.op === 'eq') return v.value === want;
    if (rule.op === 'ne') return v.value !== want;
  }

  const a = text.toLowerCase(), b = operand.toLowerCase();
  switch (rule.op) {
    case 'eq': return a === b;
    case 'ne': return a !== b;
    case 'contains': return b !== '' && a.includes(b);
    case 'startsWith': return b !== '' && a.startsWith(b);
    case 'endsWith': return b !== '' && a.endsWith(b);
    case 'gt': return a > b;
    case 'gte': return a >= b;
    case 'lt': return a < b;
    case 'lte': return a <= b;
    default: return false;
  }
}

export interface NodePlan {
  id: string;
  /** the node's style after lifting the previous rule result and applying the new one */
  style: NodeStyle | undefined;
  /** what this pass wrote, recorded so the next pass can lift it */
  applied: Record<string, unknown> | undefined;
  matched: string[];
}

const readApplied = (n: Pick<DNode, 'meta'>): Record<string, unknown> => {
  const raw = (n.meta as Record<string, unknown> | undefined)?.[APPLIED_META];
  return raw && typeof raw === 'object' ? { ...(raw as Record<string, unknown>) } : {};
};

/**
 * Work out the new style for one node. Later matching rules win over earlier
 * ones, mirroring how the list reads top to bottom.
 */
export function planNode(node: DNode, rules: FormatRule[]): NodePlan {
  const previous = readApplied(node);
  const style: Record<string, unknown> = { ...(node.style ?? {}) };
  // lift the previous rule result, but only where the user has not since
  // changed that property by hand
  for (const [k, v] of Object.entries(previous)) {
    if (Object.prototype.hasOwnProperty.call(style, k) && style[k] === v) delete style[k];
  }
  const matched: string[] = [];
  const applied: Record<string, unknown> = {};
  for (const rule of rules) {
    if (!evalRule(rule, node)) continue;
    matched.push(rule.id);
    for (const [k, v] of Object.entries(rule.style ?? {})) {
      if (v === undefined) continue;
      style[k] = v;
      applied[k] = v;
    }
  }
  const styleOut = Object.keys(style).length ? (style as NodeStyle) : undefined;
  return {
    id: node.id,
    style: styleOut,
    applied: Object.keys(applied).length ? applied : undefined,
    matched,
  };
}

/** Plan for the whole document. Pure — nothing is mutated. */
export function planDocument(doc: Pick<Doc, 'nodes'>, rules: FormatRule[]): NodePlan[] {
  const active = rules.filter((r) => r.enabled !== false);
  return Object.values(doc.nodes ?? {}).map((n) => planNode(n, active));
}

/**
 * Apply a plan to a draft document (call inside `store.mutate`, which makes it
 * undoable). Returns how many nodes changed.
 */
export function applyPlan(draft: Pick<Doc, 'nodes'>, plans: NodePlan[]): number {
  let changed = 0;
  for (const p of plans) {
    const n = draft.nodes?.[p.id];
    if (!n) continue;
    const before = JSON.stringify([n.style ?? null, (n.meta as Record<string, unknown> | undefined)?.[APPLIED_META] ?? null]);
    if (p.style) n.style = p.style; else delete n.style;
    const meta = { ...(n.meta ?? {}) } as Record<string, unknown>;
    if (p.applied) meta[APPLIED_META] = p.applied; else delete meta[APPLIED_META];
    n.meta = Object.keys(meta).length ? meta : undefined;
    const after = JSON.stringify([n.style ?? null, (n.meta as Record<string, unknown> | undefined)?.[APPLIED_META] ?? null]);
    if (before !== after) changed++;
  }
  return changed;
}

/** Convenience: plan + apply in one step. */
export const applyRules = (draft: Doc, rules?: FormatRule[]): number =>
  applyPlan(draft, planDocument(draft, rules ?? readRules(draft)));

/** A one-line description of a rule, used in the panel and in tooltips. */
export function describeRule(rule: FormatRule): string {
  const op = RULE_OPS.find((o) => o.id === rule.op);
  const head = `${rule.prop || '(property)'} ${op?.label ?? rule.op}`;
  const tail = isUnary(rule.op) ? '' : ` “${rule.value ?? ''}”`;
  const style = [rule.style?.fill && `fill ${rule.style.fill}`, rule.style?.stroke && `stroke ${rule.style.stroke}`]
    .filter(Boolean).join(', ');
  return `${head}${tail}${style ? ` → ${style}` : ''}`;
}
