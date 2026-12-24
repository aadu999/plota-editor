/**
 * The copilot pipeline: plain-language instruction → structured edit plan.
 *
 *   instruction ──▶ model (JSON ops only) ──▶ schema validation ──▶ retry with
 *   the validation errors ──▶ still bad? ──▶ deterministic intent router
 *
 * The model boundary is a single injected `ChatFn`, so the whole
 * plan → validate → retry → apply pipeline is unit-testable against recorded
 * model responses, and the app can run it with no model at all: the
 * deterministic router covers outlines, connections, layout, labels, grouping,
 * shape changes and lanes on its own.
 *
 * Pure module: no store, no React, no network.
 */
import type { Doc, DNode, ID, ShapeKind } from '../engine/types';
import { centerOf } from '../engine/types.ts';
import type { Op } from './ops.ts';
import { issueLines, OPS_SCHEMA_PROMPT, validatePlan } from './ops.ts';
import { outlineOps } from './outline.ts';
import { labelOps } from './labels.ts';
import type { LabelAction } from './labels.ts';
import { critiqueDoc } from './critique.ts';
import type { Finding } from './critique.ts';
import { findByMeaning, semanticGroups, smartConnect } from './semantic.ts';
import type { VectorLookup } from './semantic.ts';
import { labelOf, shorten } from './text.ts';
import { isQuestionLike, ruleInferShape } from './shapeRules.ts';
import { SHAPES } from '../engine/shapes.ts';
import { prosePlan, salvageCandidates } from './reasoning.ts';
import { builderPlan, classifyInstruction } from './builders.ts';
import { cloudIcon } from '../assets/icons/cloudMarks.ts';
import { cloudMarkHit } from './iconSearch.ts';

// ───────────────────────────────────────────────── model boundary
/**
 * `thinking` is a reasoning model's chain of thought, kept strictly apart from
 * `text`. It is present on failures too, on purpose: a model that answered
 * *only* in its reasoning channel has still done the work, and a complete plan
 * drafted inside that reasoning is worth validating before anything is called
 * a failure.
 */
export type ChatResult =
  | { ok: true; text: string; thinking?: string; notes?: string[] }
  | { ok: false; code: string; message: string; thinking?: string; notes?: string[] };
export type ChatFn = (system: string, user: string) => Promise<ChatResult>;

export interface PlanRequest {
  doc: Doc;
  instruction: string;
  selection?: ID[];
  /** absent = no model available; the deterministic router is used alone */
  chat?: ChatFn;
  /** schema-failure retries before giving up on the model (default 1) */
  retries?: number;
  vectors?: VectorLookup;
}

export interface PlanAttempt {
  raw: string;
  errors: string[];
}

export interface PlanOutcome {
  ops: Op[];
  source: 'model' | 'deterministic' | 'none';
  /** what happened, in honest English — always shown to the user */
  notes: string[];
  attempts: PlanAttempt[];
  warnings: string[];
  error?: string;
}

// ───────────────────────────────────────────────── prompt
export const SYSTEM_PLAN = `You edit diagrams by emitting operations, never prose.
Reply with ONLY a JSON object: {"ops":[{"op":"...","args":{...}}],"note":"one short sentence"}
No markdown fences, no explanation outside the JSON.

${OPS_SCHEMA_PROMPT}

Rules:
- Use ids exactly as they appear in the document listing. Never invent an id for an existing shape.
- Prefer the smallest plan that satisfies the request. This is the user's drawing: never delete,
  rename, restyle or move a shape the request does not call for.
- "this", "these", "it" and "here" mean the shapes marked SELECTED.
- Every decision must end up with at least two labelled outgoing branches.
- Labels are 2-6 words, no trailing punctuation. Connector labels are 14 characters or fewer.
- Add only shapes the request needs, and none that could be part of one already there. Keep a diagram to about 9 shapes and 12 connectors; past that, say in the
  note that it wants an overview plus a detail diagram.
- Emphasise at most two shapes; never colour shapes just to say "important".
- Place new shapes with explicit x/y clear of existing ones when you know where they belong.
- A logo goes in "icon", never in "styleKey". "styleKey" names a theme style and has no
  service names in it. Cloud, database and tool marks are bundled and available offline:
  {"op":"add_node","args":{"id":"s3","kind":"icon","text":"S3","icon":"aws-s3","x":100,"y":240}}
  Good icon words: aws-s3, aws-lambda, aws-dynamodb, aws-api-gateway, aws-sns, aws-sqs,
  azure-functions, gcp-bigquery, postgres, redis, kubernetes, docker.
- Use kind:"icon" for a cloud or product shape and give it an "icon"; it draws an empty
  square without one.
- Cloud architecture hygiene: public/user traffic must enter via an edge WAF, CDN, load balancer, or
  API Gateway (never directly into databases, caches, or secret vaults); group services inside
  region/VPC/subnet containers; label cross-region links as replication, failover, or DNS.
- To add, update, or clear a shape's corner badge, use update_node with "badge" (string, or null to clear)
  and optional "badgeStyle" ({color?, textColor?, position?, shape?, scale?}).`;

/** Token-cheap rendering of the document for the prompt. */
export function docDigest(doc: Doc, selection: ID[] = [], limit = 90): string {
  const nodes = Object.values(doc.nodes).slice(0, limit);
  const sel = new Set(selection);
  const lines = nodes.map((n) =>
    `${n.id} [${n.kind}] ${(n.text ?? '').replace(/\s+/g, ' ')}`
    + `${n.body ? ` — ${n.body}` : ''} @${Math.round(n.x)},${Math.round(n.y)} ${n.w}x${n.h}`
    + `${sel.has(n.id) ? '  <-- SELECTED' : ''}`);
  const edges = Object.values(doc.edges)
    .filter((e) => e.from.node && e.to.node)
    .slice(0, limit * 2)
    .map((e) => `${e.id}: ${e.from.node} -> ${e.to.node}${e.label ? ` : ${e.label}` : ''}`);
  return `Title: ${doc.title}\nCanvas: ${doc.width}x${doc.height}\nNodes:\n${lines.join('\n')}\nEdges:\n${edges.join('\n')}`;
}

/** Strip fences and isolate the outermost JSON value. Tolerates truncation. */
export function extractJson(raw: string): unknown | undefined {
  if (!raw) return undefined;
  let s = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fence = /```[a-zA-Z]*\s*([\s\S]*?)```/.exec(s);
  if (fence) s = fence[1].trim();
  s = s.replace(/^```[a-zA-Z]*\s*/, '').replace(/```$/, '').trim();

  const openObj = s.indexOf('{');
  const openArr = s.indexOf('[');
  const start = openObj === -1 ? openArr : openArr === -1 ? openObj : Math.min(openObj, openArr);
  if (start === -1) return undefined;
  const openCh = s[start];
  const closeCh = openCh === '{' ? '}' : ']';

  let depth = 0, inStr = false, esc = false, end = -1;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === openCh) depth++;
    else if (c === closeCh && --depth === 0) { end = i; break; }
  }

  let body = end === -1 ? s.slice(start) : s.slice(start, end + 1);
  if (end === -1) {
    const stack: string[] = [];
    let inStr2 = false, esc2 = false;
    for (const c of body) {
      if (inStr2) {
        if (esc2) esc2 = false;
        else if (c === '\\') esc2 = true;
        else if (c === '"') inStr2 = false;
        continue;
      }
      if (c === '"') inStr2 = true;
      else if (c === '{' || c === '[') stack.push(c === '{' ? '}' : ']');
      else if (c === '}' || c === ']') stack.pop();
    }
    if (inStr2) body += '"';
    body = body.replace(/,\s*$/, '');
    while (stack.length) body += stack.pop();
  }

  const cleaned = body.replace(/,(\s*[}\]])/g, '$1').replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
  try { return JSON.parse(cleaned) as unknown; } catch { /* fall through */ }
  try { return JSON.parse(body) as unknown; } catch { return undefined; }
}

// ───────────────────────────────────────────────── the pipeline
/**
 * Produce a validated op plan for an instruction. Never throws; a failure comes
 * back as `source: 'none'` with an honest `error`.
 */
export async function planEdit(req: PlanRequest): Promise<PlanOutcome> {
  const instruction = (req.instruction ?? '').trim();
  const selection = req.selection ?? [];
  const notes: string[] = [];
  const attempts: PlanAttempt[] = [];
  if (!instruction) {
    return { ops: [], source: 'none', notes, attempts, warnings: [], error: 'Describe the change you want first.' };
  }

  const normalizeOpIcons = (ops: Op[]): Op[] => ops.map((op) => {
    if ((op.op === 'add_node' || op.op === 'update_node') && typeof op.args.icon === 'string' && op.args.icon.trim()) {
      const rawIcon = op.args.icon.trim();
      if (!cloudIcon(rawIcon)) {
        const hit = cloudMarkHit(rawIcon);
        if (hit?.id) return { ...op, args: { ...op.args, icon: hit.id } } as Op;
      }
    }
    return op;
  });

  /** A validated plan out of whatever the model said, or undefined. */
  const accept = (parsed: unknown, how: 'answer' | 'reasoning' | 'prose'): PlanOutcome | undefined => {
    const check = validatePlan(req.doc, parsed);
    if (!check.ok) return undefined;
    const ops = normalizeOpIcons(check.ops);
    const note = typeof (parsed as { note?: unknown })?.note === 'string' ? (parsed as { note: string }).note : undefined;
    if (note) notes.push(note);
    const n = ops.length;
    notes.push(
      how === 'answer'
        ? `${n} operation${n === 1 ? '' : 's'} from the local model.`
        : how === 'reasoning'
          ? `${n} operation${n === 1 ? '' : 's'} recovered from the model's reasoning — it drafted the plan while thinking but never sent it as an answer.`
          : `${n} operation${n === 1 ? '' : 's'} read out of the model's reasoning, which described the diagram in words ` +
            `(ids, labels, positions and connections) and ran out of budget before it could write the JSON.`,
    );
    return {
      ops, source: 'model', notes, attempts,
      warnings: check.warnings.map((w) => `${w.path}: ${w.message}`),
    };
  };

  /**
   * Last-resort salvage. A reasoning model very often writes the finished JSON
   * inside its chain of thought and then runs out of budget before repeating it
   * in the answer. Every candidate is put through the real schema validator, so
   * a salvage that is not actually a valid plan is discarded rather than shown.
   */
  const salvage = (thinking?: string): PlanOutcome | undefined => {
    if (!thinking?.trim()) return undefined;
    for (const candidate of salvageCandidates(thinking, extractJson)) {
      const got = accept(candidate, 'reasoning');
      if (got) return got;
    }
    // No JSON at all is the *reported* case: the model ran out of num_predict
    // while still thinking, having already described the whole graph in prose.
    // `prosePlan` only fires on explicit id vocabulary and is validated here
    // like any other candidate, so an unrecoverable thought still falls
    // through to the honest rule-based answer.
    const fromProse = prosePlan(thinking);
    if (fromProse) {
      const got = accept(fromProse, 'prose');
      if (got) return got;
    }
    return undefined;
  };

  if (req.chat) {
    const retries = req.retries ?? 1;
    let feedback = '';
    let lastThinking = '';
    for (let attempt = 0; attempt <= retries; attempt++) {
      const user = `${docDigest(req.doc, selection)}\n\nSelected: ${selection.length ? selection.join(', ') : '(nothing)'}\n\nRequest: ${instruction}${feedback}`;
      const res = await req.chat(SYSTEM_PLAN, user);
      if (res.thinking) lastThinking = res.thinking;
      // What the transport did on the user's behalf (a retry, a parameter it
      // had to drop) is part of the honest account of where the plan came from.
      for (const n of res.notes ?? []) if (!notes.includes(n)) notes.push(n);
      if (!res.ok) {
        notes.push(res.code === 'reasoning-only'
          ? `${res.message} Looking for a plan inside the reasoning instead.`
          : `The model could not answer (${res.code}): ${res.message}`);
        const rescued = salvage(res.thinking);
        if (rescued) return rescued;
        break;
      }
      const parsed = extractJson(res.text);
      const got = accept(parsed, 'answer');
      if (got) return got;
      // A reply with no JSON in it at all and a reply whose JSON is wrong are
      // different failures and deserve different words. The old code ran both
      // through `validatePlan(doc, undefined)` and reported the same
      // "expected an array of operations" for each.
      let errors: string[];
      if (parsed === undefined) {
        errors = ['reply: no JSON was found in the answer at all'];
      } else {
        const check = validatePlan(req.doc, parsed);
        errors = check.ok ? [] : issueLines(check.errors);
      }
      attempts.push({ raw: res.text.slice(0, 800), errors });
      const rescued = salvage(res.thinking);
      if (rescued) return rescued;
      // the answer itself goes back too: a model corrects what it can see, and rewrites (worse) what it cannot
      feedback = `\n\nYour previous answer:\n${res.text.trim().slice(0, 4000)}\n\nfailed validation:\n${errors.slice(0, 8).join('\n')}\nReturn corrected JSON only.`;
    }
    if (attempts.length) {
      // The reported symptom was "the copilot always fails — The model's JSON
      // failed validation 2 time(s)". That sentence was the *entire* account
      // the user got, while `attempts` had held the exact rule that fired and
      // the reply that tripped it the whole time. Neither they nor anyone
      // debugging it could see which of fourteen rules rejected the plan, so
      // every report of this bug arrived with nothing to act on. The errors go
      // in the notes now, verbatim, with the offending JSON under them.
      notes.push(`The model's JSON failed validation ${attempts.length} time(s); falling back to the rule-based planner.`);
      notes.push(...attemptNotes(attempts));
    }
    if (lastThinking && !attempts.length) {
      notes.push('The model produced reasoning but no usable plan, and nothing valid could be recovered from it.');
    }
  } else {
    notes.push('No local model is loaded — using the rule-based planner.');
  }

  const det = deterministicPlan(req.doc, instruction, selection, req.vectors);
  if (det) {
    // Say it out loud. The reported symptom was "the copilot is breaking in
    // between": the model returned reasoning only, the plan quietly became a
    // rule-built one, and the user was shown a diagram they had no way of
    // knowing came from somewhere else. `source` alone was a pill in the
    // corner; this is a sentence, first in the list, before the build notes.
    if (req.chat) {
      notes.push(
        'Fell back to the rule-based builder — this diagram was drawn from the words in your ' +
        'prompt, not by the model. The notes below say exactly what was read out of it.',
      );
    }
    notes.push(...det.notes);
    return { ops: det.ops, source: 'deterministic', notes, attempts, warnings: [] };
  }
  return {
    ops: [], source: 'none', notes, attempts, warnings: [],
    error: noRuleMatched(instruction, !!req.chat),
  };
}

/**
 * Turn the rejected attempts into lines a user can read — and paste into a bug
 * report. One line naming the attempt and its problems, one line quoting what
 * the model actually sent. Long lists are cut rather than dropped, because a
 * plan that fails on forty ids fails for one reason and the first few show it.
 */
export function attemptNotes(attempts: PlanAttempt[], maxIssues = 6, excerpt = 220): string[] {
  const out: string[] = [];
  attempts.forEach((a, i) => {
    const label = attempts.length > 1 ? `Attempt ${i + 1}` : 'The model\'s reply';
    const shown = a.errors.slice(0, maxIssues);
    const more = a.errors.length - shown.length;
    out.push(a.errors.length
      ? `${label} was rejected — ${a.errors.length} problem${a.errors.length === 1 ? '' : 's'}: `
        + shown.join('; ') + (more > 0 ? `; …and ${more} more` : '')
      : `${label} was rejected, but no specific problem was recorded.`);
    const raw = a.raw.replace(/\s+/g, ' ').trim();
    if (raw) out.push(`It sent: ${raw.length > excerpt ? `${raw.slice(0, excerpt)}…` : raw}`);
  });
  return out;
}

/**
 * The message the user gets when genuinely nothing matched. It should be rare
 * now that a described diagram routes into the deterministic builders, so when
 * it does appear it has to be worth reading: say what was understood, and name
 * things that will work.
 */
export function noRuleMatched(instruction: string, hadModel: boolean): string {
  const head = hadModel
    ? 'The model did not produce a usable plan, and this instruction does not match a built-in rule either.'
    : 'No language model is connected, and this instruction does not match a built-in rule.';
  const short = instruction.trim().split(/\s+/).length < 3;
  const why = short
    ? ' It is also very short — a few more words give both the model and the rules something to work with.'
    : '';
  return (
    `${head}${why}\n` +
    'Things that always work, with or without a model:\n' +
    '  • describe a diagram — "AWS serverless web site with user login", "a data model for orders and customers", "the login sequence between the app, the API and the identity provider"\n' +
    '  • paste a numbered outline, a bulleted list, or "A -> B -> C"\n' +
    '  • edit verbs — "tidy the layout", "connect A to B", "add a retry loop after the ACK check", "split this into two swimlanes", "make the labels consistent"'
  );
}

// ───────────────────────────────────────────────── deterministic router
export interface DeterministicPlan { ops: Op[]; notes: string[]; intent: string }

const KIND_WORDS: [RegExp, ShapeKind][] = [
  [/\bdecisions?\b|\bdiamonds?\b/i, 'decision'],
  [/\bprocess(es)?\b|\bsteps?\b|\bboxe?s?\b|\brectangles?\b/i, 'process'],
  [/\bstarts?\b|\bterminators?\b/i, 'start'],
  [/\bends?\b/i, 'end'],
  [/\bstops?\b|\bhalts?\b/i, 'stop'],
  [/\bnotes?\b/i, 'note'],
  [/\bstores?\b|\bdatabases?\b/i, 'store'],
  [/\bdocuments?\b/i, 'document'],
  [/\bgates?\b/i, 'gate'],
  [/\bdata\b/i, 'data'],
];

const quoted = (s: string): string[] =>
  [...s.matchAll(/["“']([^"”']{2,60})["”']/g)].map((m) => m[1].trim());

/** Best node for a phrase: exact label, then substring, then meaning. */
function resolveNode(doc: Doc, phrase: string, vectors?: VectorLookup): DNode | undefined {
  const p = phrase.trim().toLowerCase();
  if (!p) return undefined;
  if (doc.nodes[phrase]) return doc.nodes[phrase];
  const all = Object.values(doc.nodes);
  const exact = all.find((n) => (n.text ?? '').trim().toLowerCase() === p);
  if (exact) return exact;
  const sub = all.find((n) => (n.text ?? '').toLowerCase().includes(p));
  if (sub) return sub;
  const [hit] = findByMeaning(doc, phrase, { vectors, limit: 1, min: 0.34 });
  return hit?.node;
}

/**
 * Rule-based instruction → ops. This is what makes the copilot useful with no
 * model downloaded. Returns null when nothing matches.
 */
export function deterministicPlan(doc: Doc, instruction: string, selection: ID[] = [], vectors?: VectorLookup): DeterministicPlan | null {
  const raw = instruction.trim();
  const s = raw.toLowerCase();
  const sel = selection.filter((id) => doc.nodes[id]);

  // ── multi-line input is an outline, not a command
  if (/\n/.test(raw.trim()) && raw.trim().split('\n').filter((l) => l.trim()).length >= 2) {
    const { graph, ops } = outlineOps(raw, { offsetX: 0, offsetY: 0 });
    if (ops.length) {
      return {
        ops, intent: 'outline',
        notes: [`Built ${graph.nodes.length} shapes and ${graph.edges.length} connectors from the text.`, ...graph.notes],
      };
    }
  }

  // ── layout
  const layoutDir =
    /\b(horizontal|left[- ]?to[- ]?right|ltr)\b/.test(s) ? 'right' as const
      : /\b(vertical|top[- ]?to[- ]?bottom|ttb)\b/.test(s) ? 'down' as const
        : undefined;
  if (
    /\b(tidy|clean\s*up|auto[- ]?layout|re-?layout|arrange|straighten|organi[sz]e)\b/.test(s)
    || (/\blayout\b/.test(s) && layoutDir !== undefined)
  ) {
    return {
      ops: [{ op: 'auto_layout', args: layoutDir ? { direction: layoutDir } : {} }],
      intent: 'layout',
      notes: [
        layoutDir === 'right'
          ? 'Tidied layout horizontally (left to right).'
          : layoutDir === 'down'
            ? 'Tidied layout vertically (top to bottom).'
            : 'Tidied into layers with the layered layout planner.',
      ],
    };
  }
  if (/\balign\b/.test(s)) {
    const ids = sel.length >= 2 ? sel : [];
    if (!ids.length) return { ops: [], intent: 'align', notes: ['Select at least two shapes to align.'] };
    const mode = /\bleft\b/.test(s) ? 'left' : /\bright\b/.test(s) ? 'right'
      : /\btop\b/.test(s) ? 'top' : /\bbottom\b/.test(s) ? 'bottom'
        : /\bcolumn|vertical/.test(s) ? 'centerH' : 'centerV';
    return { ops: [{ op: 'align_nodes', args: { ids, mode } }], intent: 'align', notes: [`Aligned ${ids.length} shapes (${mode}).`] };
  }
  if (/\b(distribute|space (them )?evenly|even (out )?the gaps)\b/.test(s) && sel.length >= 3) {
    const axis = /\bvertical|column|down\b/.test(s) ? 'y' : 'x';
    return { ops: [{ op: 'distribute_nodes', args: { ids: sel, axis } }], intent: 'distribute', notes: [`Evened the gaps along ${axis}.`] };
  }

  // ── labels
  const labelAction: LabelAction | null =
    /\bconsistent\b/.test(s) ? 'consistent'
      : /\btitle case\b/.test(s) ? 'title-case'
        : /\bsentence case\b/.test(s) ? 'sentence-case'
          : /\b(shorten|trim).*(fit)\b|\bfit the (shape|box)\b/.test(s) ? 'shorten-to-fit'
            : /\b(shorten|shorter|trim)\b/.test(s) ? 'shorten'
              : /\bterminolog|same word|one word\b/.test(s) ? 'terminology'
                : /\bpunctuation|full stops?\b/.test(s) ? 'strip-punctuation'
                  : null;
  if (labelAction && /\blabels?\b|\btext\b|\bwording\b|\bcase\b|\bpunctuation\b/.test(s)) {
    const ops = labelOps(doc, sel, labelAction);
    return {
      ops, intent: `labels:${labelAction}`,
      notes: ops.length
        ? [`Rewrote ${ops.length} label${ops.length === 1 ? '' : 's'} (${labelAction}).`]
        : ['Every label already follows that rule.'],
    };
  }

  // ── standalone badges (must run before generic add/delete handlers)
  if (/\b(clear|remove|delete)\s+all\s+badges\b/i.test(raw)) {
    const badged = Object.values(doc.nodes).filter((n) => typeof n.badge === 'string' && n.badge.length > 0);
    if (!badged.length) {
      return { ops: [], intent: 'badge-clear-all', notes: ['No shapes currently have a badge.'] };
    }
    return {
      ops: badged.map((n) => ({ op: 'update_node' as const, args: { id: n.id, badge: null } })),
      intent: 'badge-clear-all',
      notes: [`Cleared badges from ${badged.length} shape${badged.length === 1 ? '' : 's'}.`],
    };
  }

  const removeBadgeMatch = /\b(?:remove|clear|delete)\s+(?:the\s+)?badge(?:\s+(?:from|on|of)\s+(?:the\s+)?(.+))?$/i.exec(raw);
  if (removeBadgeMatch) {
    const phrase = removeBadgeMatch[1]?.trim();
    if (phrase) {
      const target = resolveNode(doc, phrase, vectors);
      if (!target) {
        return { ops: [], intent: 'badge-remove', notes: [`Could not find a shape matching “${phrase}”.`] };
      }
      return {
        ops: [{ op: 'update_node', args: { id: target.id, badge: null } }],
        intent: 'badge-remove',
        notes: [`Removed badge from “${shorten(labelOf(target))}”.`],
      };
    }
    if (sel.length) {
      return {
        ops: sel.map((id) => ({ op: 'update_node' as const, args: { id, badge: null } })),
        intent: 'badge-remove',
        notes: [`Removed badge from ${sel.length} selected shape${sel.length === 1 ? '' : 's'}.`],
      };
    }
  }

  const setBadgeToNode = /\b(?:add|set|put|update)\s+(?:a\s+|the\s+)?badge\s+["“']?([^"”']+?)["”']?\s+(?:to|on|for)\s+(?:the\s+)?(.+)$/i.exec(raw);
  const setBadgeOfNode = !setBadgeToNode
    ? /\b(?:add|set|put|update)\s+(?:a\s+|the\s+)?badge\s+(?:of|on|for)\s+(?:the\s+)?(.+?)\s+(?:to|as)\s+["“']?([^"”']+?)["”']?$/i.exec(raw)
    : null;
  const setBadgeSel = !setBadgeToNode && !setBadgeOfNode
    ? /\b(?:add|set|put|update)\s+(?:a\s+|the\s+)?badge\s+["“']?([^"”']+?)["”']?$/i.exec(raw)
    : null;
  if (setBadgeToNode || setBadgeOfNode || (setBadgeSel && sel.length)) {
    const badgeText = (setBadgeToNode?.[1] ?? setBadgeOfNode?.[2] ?? setBadgeSel?.[1] ?? '').trim();
    const targetPhrase = (setBadgeToNode?.[2] ?? setBadgeOfNode?.[1])?.trim();
    if (badgeText) {
      if (targetPhrase) {
        const target = resolveNode(doc, targetPhrase, vectors);
        if (!target) {
          return { ops: [], intent: 'badge-set', notes: [`Could not find a shape matching “${targetPhrase}”.`] };
        }
        return {
          ops: [{ op: 'update_node', args: { id: target.id, badge: badgeText } }],
          intent: 'badge-set',
          notes: [`Set badge “${badgeText}” on “${shorten(labelOf(target))}”.`],
        };
      }
      if (sel.length) {
        return {
          ops: sel.map((id) => ({ op: 'update_node' as const, args: { id, badge: badgeText } })),
          intent: 'badge-set',
          notes: [`Set badge “${badgeText}” on ${sel.length} selected shape${sel.length === 1 ? '' : 's'}.`],
        };
      }
    }
  }

  // ── connect
  const connectMatch = /\bconnect\b\s+(.+?)\s+(?:to|and|with|→|->)\s+(.+)$/i.exec(raw);
  if (connectMatch) {
    const a = resolveNode(doc, connectMatch[1], vectors);
    const b = resolveNode(doc, connectMatch[2], vectors);
    if (a && b && a.id !== b.id) {
      const lab = /\blabelled?\s+["“']?([\w ]{1,24})/i.exec(raw)?.[1];
      return {
        ops: [{ op: 'connect', args: { from: a.id, to: b.id, ...(lab ? { label: lab.trim() } : {}) } }],
        intent: 'connect',
        notes: [`Connected “${shorten(labelOf(a))}” to “${shorten(labelOf(b))}”.`],
      };
    }
  }
  if (/\b(connect|link)\b.*\b(related|similar|these)\b/.test(s) && sel.length === 1) {
    const cands = smartConnect(doc, sel[0], { vectors, limit: 1 });
    if (cands.length) {
      return { ops: cands[0].ops, intent: 'smart-connect', notes: [`Suggested connection: ${cands[0].reasons.join(', ') || 'nearest related shape'}.`] };
    }
  }

  // ── missing branch on a decision
  if (/\b(missing|other|second)\s+branch\b|\badd the (no|yes) (branch|path)\b/.test(s)) {
    const target = sel.map((id) => doc.nodes[id]).find((n) => n.kind === 'decision')
      ?? Object.values(doc.nodes).find((n) => n.kind === 'decision'
        && Object.values(doc.edges).filter((e) => e.from.node === n.id).length < 2);
    if (target) {
      const outs = Object.values(doc.edges).filter((e) => e.from.node === target.id);
      const missing = outs.some((e) => /^n/i.test(e.label ?? '')) ? 'Yes' : 'No';
      return {
        ops: [
          { op: 'add_node', args: { id: 'branch', kind: missing === 'No' ? 'stop' : 'process', text: missing === 'No' ? 'Stop' : 'Continue', x: Math.round(target.x + target.w + 100), y: target.y } },
          { op: 'connect', args: { from: target.id, to: 'branch', label: missing, styleKey: missing === 'No' ? 'fail' : 'pass' } },
        ],
        intent: 'missing-branch',
        notes: [`Added the “${missing}” branch to “${shorten(labelOf(target))}”.`],
      };
    }
  }

  // ── retry loop
  const retry = /\b(add|insert)\b.*\bretry\b/.test(s);
  if (retry) {
    const afterPhrase = /\bafter\s+(?:the\s+)?["“']?([\w ./-]{2,40})/i.exec(raw)?.[1];
    const anchor = (afterPhrase && resolveNode(doc, afterPhrase, vectors)) ?? (sel.length ? doc.nodes[sel[0]] : undefined);
    if (anchor) {
      const back = Object.values(doc.edges).find((e) => e.to.node === anchor.id)?.from.node;
      const ops: Op[] = [
        { op: 'add_node', args: { id: 'retry', kind: 'process', text: 'Retry', x: Math.round(anchor.x + anchor.w + 110), y: Math.round(anchor.y) } },
        { op: 'connect', args: { from: anchor.id, to: 'retry', label: 'No', styleKey: 'fail' } },
      ];
      if (back) ops.push({ op: 'connect', args: { from: 'retry', to: back, label: 'Retry', styleKey: 'retry' } });
      return {
        ops, intent: 'retry-loop',
        notes: [`Added a retry step after “${shorten(labelOf(anchor))}”${back ? ' looping back to the previous step' : ''}.`],
      };
    }
  }

  // ── add a shape
  const addMatch = /\b(add|insert|create)\b\s+(?:an?\s+)?(.*)$/i.exec(raw);
  if (addMatch && !retry) {
    const rest = addMatch[2];
    const kind = KIND_WORDS.find(([re]) => re.test(rest))?.[1]
      ?? (isQuestionLike(rest) ? 'decision' : ruleInferShape(rest));
    const text = quoted(raw)[0]
      ?? rest.replace(/\b(process|decision|step|node|shape|box|rectangle|diamond|start|end|stop|note|store|document|gate)\b/gi, '')
        .replace(/\b(called|named|labelled|labeled|after|before|to the diagram)\b.*$/i, '')
        .trim();
    const label = text || 'New step';
    const afterPhrase = /\bafter\s+(?:the\s+)?["“']?([\w ./-]{2,40})/i.exec(raw)?.[1];
    const anchor = (afterPhrase && resolveNode(doc, afterPhrase, vectors)) ?? (sel.length === 1 ? doc.nodes[sel[0]] : undefined);
    const ops: Op[] = [{
      op: 'add_node',
      args: {
        id: 'added', kind, text: label,
        ...(anchor ? { x: Math.round(anchor.x), y: Math.round(anchor.y + anchor.h + 90) } : {}),
      },
    }];
    if (anchor) ops.push({ op: 'connect', args: { from: anchor.id, to: 'added' } });
    return {
      ops, intent: 'add-node',
      notes: [`Added a ${kind} “${label}”${anchor ? ` after “${shorten(labelOf(anchor))}”` : ''}.`],
    };
  }

  // ── morph
  const morphMatch = /\b(make|turn|change|convert)\b.*\b(into|to|a)\b\s+(?:an?\s+)?([a-z ]+)$/i.exec(raw);
  if (morphMatch && sel.length) {
    const kind = KIND_WORDS.find(([re]) => re.test(morphMatch[3]))?.[1]
      ?? (Object.prototype.hasOwnProperty.call(SHAPES, morphMatch[3].trim()) ? morphMatch[3].trim() as ShapeKind : undefined);
    if (kind) {
      return {
        ops: sel.map((id) => ({ op: 'morph_node' as const, args: { id, kind } })),
        intent: 'morph',
        notes: [`Changed ${sel.length} shape${sel.length === 1 ? '' : 's'} into ${kind}.`],
      };
    }
  }

  // ── delete
  if (/^\s*(delete|remove)\b/.test(s) && sel.length) {
    return { ops: [{ op: 'delete_nodes', args: { ids: sel } }], intent: 'delete', notes: [`Deleted ${sel.length} shape(s).`] };
  }

  // ── grouping / swimlanes
  const laneMatch = /\bsplit\b.*\binto\s+(two|three|2|3|\d+)?\s*(swim ?lanes?|lanes?|columns?)\b/i.exec(raw)
    ?? /\b(swim ?lanes?)\b/i.exec(raw);
  if (laneMatch) {
    const wordCount: Record<string, number> = { two: 2, three: 3, four: 4 };
    const nRaw = /\b(two|three|four|\d+)\b/i.exec(raw)?.[1]?.toLowerCase();
    const lanes = Math.max(2, Math.min(4, nRaw ? (wordCount[nRaw] ?? (Number(nRaw) || 2)) : 2));
    const ops = laneOps(doc, sel, lanes);
    if (ops.length) return { ops, intent: 'lanes', notes: [`Split ${sel.length || Object.keys(doc.nodes).length} shapes into ${lanes} lanes by position.`] };
  }
  if (/\bgroup\b/.test(s)) {
    if (sel.length >= 2) {
      const title = quoted(raw)[0];
      return {
        ops: [{ op: 'group_nodes', args: { ids: sel, kind: 'group', ...(title ? { text: title } : {}) } }],
        intent: 'group', notes: [`Grouped ${sel.length} shapes.`],
      };
    }
    const groups = semanticGroups(doc, { vectors });
    if (groups.length) {
      return { ops: groups[0].ops, intent: 'semantic-group', notes: [`Grouped ${groups[0].ids.length} related shapes as “${groups[0].title}”.`] };
    }
  }

  // ── critique shortcuts
  if (/\b(improve|fix|critique|review|clean)\b/.test(s)) {
    const findings = critiqueDoc(doc).filter((f) => f.ops.length);
    if (findings.length) {
      return {
        ops: findings.flatMap((f) => f.ops),
        intent: 'critique-fix',
        notes: [`Applied ${findings.length} rule-based fix${findings.length === 1 ? '' : 'es'}: ${findings.slice(0, 4).map((f) => f.rule).join(', ')}${findings.length > 4 ? '…' : ''}.`],
      };
    }
    return { ops: [], intent: 'critique-fix', notes: ['Nothing mechanical to fix — the rule-based checks are all clean.'] };
  }

  /*
   * ── last resort: a single line of prose is a one-step outline
   *
   * Measured failure, from the report: *"a machine learning pipeline on aws
   * which ingest data from aircraft devices and then creates prediction of
   * models and displays the dashboard"* contains the word "then", so this
   * branch claimed it, and the sentence reader — which splits on "then" and
   * found nothing to split — produced Start → [the whole 130-character prompt
   * in one box] → Stop. Three shapes, all of them useless, while the cloud
   * builder two lines below reads five named services out of the same words.
   *
   * The guard is a family check: when the sentence is claimed by a *different*
   * family with real confidence (this prompt: cloud, score 30, from "aws"),
   * the builder for that family wins. Measured, it is the only guard worth
   * having — for a sentence that really is a flow ("receive order then check
   * stock…") the flowchart builder compiles the very same one-box outline, so
   * refusing this branch on shape alone would change the note and nothing else.
   */
  if (!/\n/.test(raw) && raw.split(/\s+/).length >= 3 && /\b(then|->|→|if )\b/i.test(raw)) {
    const { graph, ops } = outlineOps(raw);
    const content = graph.nodes.filter((n) => n.kind !== 'start' && n.kind !== 'end' && n.kind !== 'stop');
    const cls = classifyInstruction(raw);
    const otherFamily = !!cls && cls.mode !== 'flowchart' && cls.score >= 24 && content.length <= 1;
    if (ops.length && !otherFamily) {
      return { ops, intent: 'outline', notes: [`Built ${graph.nodes.length} shapes from the sentence.`] };
    }
  }

  /*
   * Nothing above matched — but every branch above is an *edit* verb, and an
   * instruction like "AWS serverless web site with user login" is not an edit,
   * it is a description of a diagram that does not exist yet. Classify it and
   * hand it to the deterministic builder for that family (`builders.ts`), so a
   * described diagram always produces a real one, with no model at all.
   */
  const built = builderPlan(doc, raw);
  if (built) {
    return {
      ops: built.ops,
      intent: `build:${built.mode}`,
      notes: built.notes,
    };
  }

  return null;
}

/** Split nodes into N `lane` containers by x position. */
export function laneOps(doc: Doc, selection: ID[], lanes: number): Op[] {
  const ids = (selection.length ? selection : Object.keys(doc.nodes)).filter((id) => {
    const n = doc.nodes[id];
    return n && !n.parent && n.kind !== 'lane' && n.kind !== 'group';
  });
  if (ids.length < lanes) return [];
  const sorted = [...ids].sort((a, b) => centerOf(doc.nodes[a]).x - centerOf(doc.nodes[b]).x);
  const per = Math.ceil(sorted.length / lanes);
  const ops: Op[] = [];
  for (let i = 0; i < lanes; i++) {
    const slice = sorted.slice(i * per, (i + 1) * per);
    if (!slice.length) continue;
    ops.push({ op: 'group_nodes', args: { id: `lane${i}`, ids: slice, kind: 'lane', text: `Lane ${i + 1}`, padding: 30 } });
  }
  return ops;
}

// ───────────────────────────────────────────────── model-assisted critique
const SYSTEM_CRITIQUE = `You review process diagrams for wording problems only.
Reply with ONLY JSON: {"findings":[{"node":"<id>","issue":"short problem","suggest":"better label"}]}
At most 6 findings. Judge clarity, vagueness, inconsistent terminology and
labels that do not say what the step actually does. Ignore geometry — someone
else checks layout. "suggest" must be a 2-6 word replacement label.`;

/**
 * The linguistic half of the critique. Requires a model; without one the
 * caller shows the rule-based findings alone and says so.
 */
export async function modelCritique(doc: Doc, chat: ChatFn): Promise<{ findings: Finding[]; error?: string }> {
  const res = await chat(SYSTEM_CRITIQUE, docDigest(doc));
  if (!res.ok) return { findings: [], error: `${res.code}: ${res.message}` };
  const parsed = extractJson(res.text);
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { findings?: unknown }).findings)
      ? (parsed as { findings: unknown[] }).findings
      : null;
  if (!list) return { findings: [], error: 'The model did not return a JSON findings array.' };

  const findings: Finding[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.node === 'string' ? rec.node : undefined;
    const issue = typeof rec.issue === 'string' ? rec.issue.trim() : '';
    const suggest = typeof rec.suggest === 'string' ? rec.suggest.trim() : '';
    if (!id || !doc.nodes[id] || !issue) continue;
    const ops = suggest && suggest !== doc.nodes[id].text
      ? validatePlan(doc, [{ op: 'update_node', args: { id, text: suggest } }])
      : null;
    findings.push({
      id: `model:${id}`,
      rule: 'model-wording',
      severity: 'low',
      title: `“${shorten(labelOf(doc.nodes[id]))}” — ${issue}`,
      detail: suggest ? `The model suggests “${suggest}”.` : issue,
      nodes: [id], edges: [],
      ops: ops && ops.ok ? ops.ops : [],
      fix: suggest ? `Relabel to “${suggest}”` : undefined,
      fromModel: true,
    });
  }
  return { findings };
}

/** Rule-based findings, plus the model's if a chat function is supplied. */
export async function fullCritique(doc: Doc, opts: { chat?: ChatFn; vectors?: VectorLookup } = {}): Promise<{ findings: Finding[]; notes: string[] }> {
  const notes: string[] = [];
  const findings = critiqueDoc(doc, {
    similarity: opts.vectors
      ? (a, b) => {
          const va = opts.vectors!(a);
          const vb = opts.vectors!(b);
          if (!va || !vb) return 0;
          let dot = 0, na = 0, nb = 0;
          for (let i = 0; i < va.length; i++) { dot += va[i] * vb[i]; na += va[i] * va[i]; nb += vb[i] * vb[i]; }
          return na && nb ? dot / Math.sqrt(na * nb) : 0;
        }
      : undefined,
  });
  if (!opts.chat) {
    notes.push('Rule-based checks only — load the local model for wording judgements too.');
    return { findings, notes };
  }
  const model = await modelCritique(doc, opts.chat);
  if (model.error) notes.push(`The model add-on failed: ${model.error}`);
  return { findings: [...findings, ...model.findings], notes };
}
