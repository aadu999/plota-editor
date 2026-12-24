/**
 * Reasoning ("thinking") models — PURE module.
 *
 * A reasoning model streams its chain of thought in a *separate* channel from
 * its answer:
 *
 *   Ollama /api/chat   {"message":{"role":"assistant","content":"","thinking":"The"}}
 *   OpenAI-compatible  {"choices":[{"delta":{"reasoning_content":"The"}}]}
 *                      {"choices":[{"delta":{"reasoning":"The"}}]}   (some servers)
 *
 * `message.content` stays `""` for the whole visible part of the stream. Code
 * that only reads `content` therefore accumulates an empty string, finds no
 * JSON in it, and reports "the model did not produce a usable plan" — which is
 * exactly the bug this module exists to make impossible.
 *
 * Three things follow from that, and all three live here so they can be tested
 * without a daemon:
 *
 *   1. detection      — is this model reasoning, before and after the fact
 *   2. budgeting      — thinking tokens are spent from the same `num_predict`
 *                       budget as the answer, so 1500 is nowhere near enough
 *   3. salvage        — reasoning models routinely draft the final JSON inside
 *                       the reasoning text; if the answer channel came back
 *                       empty, that draft is worth one honest attempt
 *
 * Nothing here performs I/O.
 */

// ───────────────────────────────────────────────── think parameter
export const THINK_LEVELS = ['low', 'medium', 'high'] as const;
export type ThinkLevel = (typeof THINK_LEVELS)[number];

/**
 * What the user asked for in Model settings.
 *
 *   auto — let the pipeline decide (off for structured JSON, on for prose)
 *   off  — always send think:false
 *   on   — always send think:true
 *   low/medium/high — the graded form, on daemons new enough to take it
 */
export type ThinkSetting = 'auto' | 'off' | 'on' | ThinkLevel;

export const THINK_SETTINGS: ThinkSetting[] = ['auto', 'off', 'on', 'low', 'medium', 'high'];

export const isThinkSetting = (v: unknown): v is ThinkSetting =>
  typeof v === 'string' && (THINK_SETTINGS as string[]).includes(v);

/** Wire value for `think`, or undefined when the parameter must be omitted. */
export type ThinkValue = boolean | ThinkLevel;

/**
 * `think` on /api/chat arrived in Ollama 0.9.0. Older daemons reject the field
 * outright ("json: unknown field \"think\""), so it must not be sent to them.
 */
export function supportsThinkParam(version: string): boolean {
  if (!version) return false;
  return cmp(version, '0.9.0') >= 0;
}

/**
 * The graded form (`"low" | "medium" | "high"`) is newer than the boolean;
 * 0.12 is the first build we are willing to assume it on. Anything older gets
 * the boolean, which every 0.9+ build understands.
 */
export function supportsThinkLevels(version: string): boolean {
  if (!version) return false;
  return cmp(version, '0.12.0') >= 0;
}

function cmp(a: string, z: string): number {
  const parts = (v: string): number[] =>
    v.split(/[.+-]/).slice(0, 3).map((p) => {
      const n = parseInt(p, 10);
      return Number.isFinite(n) ? n : 0;
    });
  const pa = parts(a);
  const pz = parts(z);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pz[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * Resolve the wire value for one request.
 *
 * `wantJson` is the important input: when the pipeline only needs a structured
 * op-plan back, thinking is spent budget with no upside, so "auto" means OFF.
 * A user who explicitly picks on/low/medium/high always gets what they picked.
 */
export function resolveThink(opts: {
  setting: ThinkSetting;
  wantJson: boolean;
  version?: string;
  /** true once this model has been observed emitting a thinking channel */
  knownReasoning?: boolean;
}): ThinkValue | undefined {
  const version = opts.version ?? '';
  // An unknown or pre-0.9 daemon must not see the field at all.
  if (version && !supportsThinkParam(version)) return undefined;
  const level = (l: ThinkLevel): ThinkValue => (supportsThinkLevels(version) ? l : true);
  switch (opts.setting) {
    case 'off': return false;
    case 'on': return true;
    case 'low': case 'medium': case 'high': return level(opts.setting);
    default:
      // auto
      if (opts.wantJson) return false;
      return opts.knownReasoning ? true : undefined;
  }
}

// ───────────────────────────────────────────────── model detection
/**
 * A *prior*, not a verdict. Model names are free text, so this catches the
 * families that are known to reason and nothing else — the user's own
 * `gemma4-q6:latest` matches none of these, which is precisely why the real
 * detection is behavioural (`sawThinking` below) rather than name-based.
 */
const REASONING_NAMES =
  /(^|[\W_])(deepseek-?r1|r1|qwq|qwen3|gpt-?oss|magistral|marco-?o1|skywork-?o1|smallthinker|exaone-?deep|cogito|phi-?4-?reasoning|granite3\.?\d*-?dense-?thinking|o1|o3|o4-mini)([\W_]|$)|think|reason/i;

export const looksLikeReasoningModel = (name: string): boolean =>
  !!name && REASONING_NAMES.test(name);

/** True when a completed stream produced reasoning but no answer. */
export const reasonedButSilent = (text: string, thinking: string): boolean =>
  !text.trim() && !!thinking.trim();

// ───────────────────────────────────────────────── token budget
export interface BudgetInput {
  /** the user instruction / prompt */
  instruction?: string;
  /** the rendered document digest that goes with it */
  context?: string;
  /** the model name, for the reasoning prior */
  model?: string;
  /** true when the request will carry think:true (or the model already reasons) */
  thinking?: boolean;
  /** an explicit user override; 0/undefined means "size it for me" */
  override?: number;
}

export const MIN_PREDICT = 1024;
export const MAX_PREDICT = 16384;

/**
 * The floor for a model that thinks, measured off the reported trace.
 *
 * `deepseek-r1:8b` was sent num_predict 3246 (that is `budgetFor` for the
 * reported prompt: 31 instruction words, an empty document). It spent the lot
 * on its chain of thought — the captured reasoning is 2353 words / ~3240
 * tokens — and the generation stopped mid-word, on "Labels are 2", *before*
 * it had emitted a single character of JSON. The plan was fully worked out in
 * prose by then; only the budget ran out.
 *
 * 8192 is 2.5× that observed (and unfinished) chain of thought plus room for
 * the ~600-token plan it was about to write. It is not a guess at a good
 * number, it is the measured one with headroom; the retry doubles it again.
 */
export const REASONING_MIN_PREDICT = 8192;

/**
 * How many tokens to allow the model.
 *
 * The old fixed 1500 is the second half of the reported bug: a reasoning model
 * spends that entire budget enumerating components and never reaches the
 * answer. The budget therefore scales with how much we asked for, how much
 * document we sent, and whether the reply will contain a chain of thought —
 * for which several times the answer's worth of room is allowed, because that
 * is the order of magnitude these models actually use.
 */
export function budgetFor(input: BudgetInput = {}): number {
  const explicit = input.override ?? 0;
  if (explicit > 0) return Math.round(Math.max(256, Math.min(MAX_PREDICT * 4, explicit)));

  const instrWords = (input.instruction ?? '').trim().split(/\s+/).filter(Boolean).length;
  const ctxLines = (input.context ?? '').split('\n').length;

  // A plan is roughly 40 tokens per operation, and how many operations we need
  // tracks both the size of the request and the size of the document it edits.
  // Capped, because past a few thousand tokens the limit is the model's
  // patience rather than ours.
  let answer = 700 + instrWords * 12 + ctxLines * 10;
  answer = Math.min(answer, 4000);

  // A chain of thought is spent from the same budget as the answer and is
  // routinely several times longer than it, so leave real room — but leave the
  // automatic retry somewhere to go as well, rather than starting at the cap.
  // A chain of thought is spent from the same budget as the answer. Scaling
  // the answer by three was not enough for the reported case (3246 tokens, all
  // of it thinking), so a reasoning reply also gets a measured floor.
  const reasons = input.thinking || looksLikeReasoningModel(input.model ?? '');
  const total = reasons ? Math.max(answer * 3, REASONING_MIN_PREDICT) : answer;
  return Math.round(Math.max(MIN_PREDICT, Math.min(MAX_PREDICT, total)));
}

/**
 * The retry budget after a thinking-only reply.
 *
 * The retry exists because the first reply was cut off, so it has to be
 * *decisively* bigger, not incrementally: doubling 3246 to 6492 would have
 * bought 3200 tokens against a chain of thought that had already used 3240 and
 * was not finished. The floor is therefore the reasoning floor doubled, capped
 * at what Ollama will sensibly stream.
 */
export const retryBudget = (previous: number): number =>
  Math.round(Math.max(
    MIN_PREDICT * 2,
    Math.min(MAX_PREDICT, Math.max(Math.max(previous, MIN_PREDICT) * 2, REASONING_MIN_PREDICT * 2)),
  ));

// ───────────────────────────────────────────────── old-build errors
/**
 * An Ollama build older than 0.9 rejects the whole request when it sees an
 * unknown field, and a model without a thinking mode is rejected by name. Both
 * must degrade into "send it again without the parameter", never into a failed
 * request the user has to understand.
 */
export function isUnknownParamError(text: string, param = 'think'): boolean {
  if (!text) return false;
  const t = text.toLowerCase();
  const p = param.toLowerCase();
  if (!t.includes(p)) return false;
  return (
    /unknown field/.test(t) ||
    /unknown (parameter|option|argument)/.test(t) ||
    /unsupported|unrecognized|unrecognised/.test(t) ||
    /does not support thinking/.test(t) ||
    /invalid (field|parameter|option)/.test(t) ||
    /json: cannot unmarshal/.test(t)
  );
}

// ───────────────────────────────────────────────── salvage
/**
 * Every JSON value drafted inside a blob of text, best candidate first.
 *
 * Reasoning text is prose with JSON scattered through it, usually more than
 * once, and the *last* draft is the one the model settled on — an earlier one
 * is the version it talked itself out of. Returning ranked candidates (rather
 * than one "best" guess) lets the caller validate each against the real schema
 * and take the first that actually passes; a salvage that cannot be validated
 * is never used.
 *
 * Three shapes are enumerated, because a reasoning model produces all three:
 *
 *  1. balanced `{…}` — the plan object, `{"ops":[…]}`;
 *  2. balanced `[…]` — a bare op array, which `validatePlan` also accepts and
 *     which the old brace-only scan could not see at all;
 *  3. the **unterminated tail** — from the last unclosed `{` or `[` to the end
 *     of the buffer. This is the case that matters most in practice: a model
 *     that runs out of `num_predict` mid-plan leaves nothing balanced behind,
 *     so a scan that requires balance recovers nothing from the one reply
 *     where the whole plan was actually written. The caller's `parse` (the
 *     copilot's `extractJson`) already repairs a truncated value by closing
 *     the open brackets, so the fragment is worth handing it.
 *
 * Ranking: plan-shaped (`"ops":`) first, then latest first, then longest.
 */
export function jsonObjectsIn(text: string, limit = 12): string[] {
  const found: { body: string; at: number }[] = [];
  if (!text) return [];

  for (let i = 0; i < text.length && found.length < limit * 4; i++) {
    const open = text[i];
    if (open !== '{' && open !== '[') continue;
    const close = open === '{' ? '}' : ']';
    let depth = 0;
    let inStr = false;
    let esc = false;
    let closed = false;
    for (let j = i; j < text.length; j++) {
      const ch = text[j];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === open) depth++;
      else if (ch === close) {
        depth--;
        if (depth === 0) {
          const body = text.slice(i, j + 1);
          if (body.length > 8) found.push({ body, at: i });
          i = j; // do not rescan the inside of a value we already captured
          closed = true;
          break;
        }
      }
    }
    // Unbalanced from here to the end: the truncated tail. Only the *first*
    // such opener is worth keeping — every later one is nested inside it.
    if (!closed) {
      const tail = text.slice(i);
      if (tail.length > 8) found.push({ body: tail, at: i });
      break;
    }
  }

  return found
    .sort((a, z) => {
      const pa = /"ops"\s*:/.test(a.body) ? 1 : 0;
      const pz = /"ops"\s*:/.test(z.body) ? 1 : 0;
      if (pa !== pz) return pz - pa;
      if (a.at !== z.at) return z.at - a.at;
      return z.body.length - a.body.length;
    })
    .map((f) => f.body)
    .slice(0, limit);
}

/**
 * Candidate parsed values hiding in a chain of thought, best first.
 * `parse` is injected so the caller can reuse its own tolerant reader.
 */
export function salvageCandidates(thinking: string, parse: (s: string) => unknown | undefined): unknown[] {
  const out: unknown[] = [];
  for (const raw of jsonObjectsIn(thinking)) {
    const v = parse(raw);
    if (v !== undefined && v !== null) out.push(v);
  }
  return out;
}

// ───────────────────────────────────────────────── salvage from prose
/**
 * The second half of salvage: a plan the model described in WORDS.
 *
 * ## The measured case
 *
 * In the reported trace the model never wrote any JSON at all — it ran out of
 * `num_predict` while still thinking. But the thinking contains a finished
 * graph, spelled out:
 *
 *     id1: Aircraft Data Source, at (100, 100)
 *     id2: Data Quality Check, below id1, at (100, 260)
 *     …
 *     From id1 to id2. From id2 to id3 with the label "Valid".
 *
 * `jsonObjectsIn` recovers nothing from that (there is nothing to recover),
 * and the user got Start → [the whole prompt in one box] → Stop instead of the
 * six-node pipeline the model had already designed.
 *
 * ## Why it is safe
 *
 * The risk of reading prose is inventing a diagram out of ordinary sentences,
 * which would be worse than the honest fallback. So this only ever fires on an
 * *explicit id vocabulary* — `id3`, `n2`, `node4`, `step1` — which a model uses
 * precisely because it is drafting a plan against our schema, and never in
 * ordinary reasoning. On top of that it requires:
 *
 *   • at least 3 declared nodes and 2 connections, all endpoints declared;
 *   • every label 1-6 words (the schema's own rule) and all labels distinct;
 *   • nothing returned unless the caller's `validatePlan` also accepts it.
 *
 * Anything less and it returns undefined, and the honest rule-based fallback
 * runs — which is the correct outcome, not a failure.
 */
export interface ProseNode { id: string; label: string; x?: number; y?: number }
export interface ProseEdge { from: string; to: string; label?: string }
export interface ProseGraph { nodes: ProseNode[]; edges: ProseEdge[] }

/** The id vocabulary a model uses when it is drafting against our schema. */
const ID_RE = '(?:id|n|node|step|s)\\d{1,2}';
const idTok = new RegExp(`^${ID_RE}$`, 'i');

const MIN_PROSE_NODES = 3;
const MIN_PROSE_EDGES = 2;

/** A label is only accepted on the schema's own terms: 1-6 words, real words. */
function cleanLabel(raw: string): string | undefined {
  let t = (raw ?? '')
    .replace(/^["“'`]+|["”'`]+$/g, '')
    .split(/[,.;:(\n]/)[0]
    .replace(/\s+/g, ' ')
    .trim();
  // trailing prose the capture may have swallowed ("Train ML Model which then…")
  t = t.replace(/\s+(?:which|that|because|so|below|above|next to|under|at|then|and)\b.*$/i, '').trim();
  if (!t) return undefined;
  const words = t.split(' ');
  if (words.length < 1 || words.length > 6) return undefined;
  if (words.some((w) => idTok.test(w))) return undefined;
  if (!/[A-Za-z]{2}/.test(t)) return undefined;
  if (t.length > 48) return undefined;
  // A shape label never opens like a sentence. This is what stops a clause the
  // capture happened to swallow ("this is a very long sentence …") from being
  // promoted to a node label.
  if (/^(this|that|these|those|it|we|i|you|they|there|here|so|because|when|if|but|and|or|the|a|an)\b/i.test(t)) return undefined;
  return t;
}

const norm = (id: string): string => id.toLowerCase();

/** Every node and connection the text declares with an explicit id. */
export function proseGraphIn(text: string): ProseGraph {
  const nodes = new Map<string, ProseNode>();
  const edges: ProseEdge[] = [];
  if (!text) return { nodes: [], edges: [] };

  // ── declarations, one line at a time: "id1: Label, at (100, 100)"
  // Ranked, because the forms are not equally trustworthy. "id1: Label" is a
  // declaration; "…so id4 to id1 is right" also matches the `is` form, and in
  // the reported trace it really did overwrite id1's label with "right". A
  // weaker form therefore never replaces a stronger or earlier one.
  const declare: [RegExp, number][] = [
    [new RegExp(`(?:^|[-*•\\s])(${ID_RE})\\s*[:=]\\s*([^\\n]{2,60})`, 'i'), 3],
    [new RegExp(`(?:^|[-*•\\s])(${ID_RE})\\s*\\(\\s*([^)\\n]{2,60})\\)`, 'i'), 3],
    [new RegExp(`(?:^|[-*•\\s])(${ID_RE})\\s+(?:called|named|labell?ed)\\s+([^\\n]{2,60})`, 'i'), 2],
    [new RegExp(`(?:^|[-*•\\s])(${ID_RE})\\s+(?:is|as)\\s+([^\\n]{2,60})`, 'i'), 1],
  ];
  const rank = new Map<string, number>();
  for (const line of text.split('\n')) {
    for (const [re, weight] of declare) {
      const m = re.exec(line);
      if (!m) continue;
      const label = cleanLabel(m[2]);
      if (!label) continue;
      const id = norm(m[1]);
      if (weight <= (rank.get(id) ?? 0)) break;
      const at = /\bat\s*\(?\s*(-?\d{1,5})\s*,\s*(-?\d{1,5})/i.exec(line)
        ?? /\bx\s*[:=]\s*(-?\d{1,5})\s*,?\s*y\s*[:=]\s*(-?\d{1,5})/i.exec(line);
      rank.set(id, weight);
      nodes.set(id, {
        id, label,
        ...(at ? { x: Number(at[1]), y: Number(at[2]) } : {}),
      });
      break;
    }
  }

  // ── connections
  const connect = [
    new RegExp(`\\bfrom\\s+(${ID_RE})\\s+(?:back\\s+)?to\\s+(${ID_RE})`, 'gi'),
    new RegExp(`\\b(?:connects?|connected|links?|linked|joins?)\\s+(${ID_RE})\\s+(?:back\\s+)?to\\s+(${ID_RE})`, 'gi'),
    new RegExp(`(${ID_RE})\\s*(?:->|-->|→|=>)\\s*(${ID_RE})`, 'g'),
    new RegExp(`\\b(${ID_RE})\\s+(?:back\\s+)?to\\s+(${ID_RE})\\b`, 'gi'),
  ];
  const seen = new Set<string>();
  for (const re of connect) {
    for (const m of text.matchAll(re)) {
      const from = norm(m[1]);
      const to = norm(m[2]);
      if (from === to) continue;
      const key = `${from}>${to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const after = text.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 70);
      const lab = /\blabell?ed?\s*(?:with\s*)?["“']?([A-Za-z][\w /&-]{0,26})/i.exec(after)
        ?? /\blabel\s*[:"“']\s*([A-Za-z][\w /&-]{0,26})/i.exec(after);
      const label = lab ? cleanLabel(lab[1]) : undefined;
      edges.push({ from, to, ...(label && label.split(' ').length <= 4 ? { label } : {}) });
    }
  }

  return { nodes: [...nodes.values()], edges };
}

/** Labels that read like a branch point get a decision, as the schema expects. */
const DECIDES = /\b(check|valid|invalid|decision|decide|approve|approved|review|gate|verify|is\b|\?|success|failure|pass|fail)/i;

/**
 * A prose-described graph → a plan object the caller can put through its own
 * `validatePlan`, or undefined when the text does not clear the bar.
 */
export function prosePlan(text: string): Record<string, unknown> | undefined {
  const { nodes, edges } = proseGraphIn(text);
  const known = new Map(nodes.map((n) => [n.id, n]));
  const wired = edges.filter((e) => known.has(e.from) && known.has(e.to));
  if (wired.length < MIN_PROSE_EDGES) return undefined;

  // Only keep nodes the graph actually connects: a stray id mentioned once is
  // not a shape anybody asked for.
  const touched = new Set(wired.flatMap((e) => [e.from, e.to]));
  const kept = nodes.filter((n) => touched.has(n.id));
  if (kept.length < MIN_PROSE_NODES) return undefined;

  // Two shapes with the same words means the parse went wrong somewhere;
  // an honest fallback beats a diagram with duplicate boxes in it.
  const labels = new Set(kept.map((n) => n.label.toLowerCase()));
  if (labels.size !== kept.length) return undefined;

  const haveXy = kept.filter((n) => typeof n.x === 'number').length;
  const ops: Record<string, unknown>[] = kept.map((n, i) => ({
    op: 'add_node',
    args: {
      id: n.id,
      kind: DECIDES.test(n.label) ? 'decision' : 'process',
      text: n.label,
      // Trust the model's coordinates only when it gave them for everything;
      // a half-placed graph is tidier laid out in one column.
      ...(haveXy === kept.length ? { x: n.x, y: n.y } : { x: 120, y: 100 + i * 160 }),
    },
  }));
  for (const e of wired) {
    ops.push({ op: 'connect', args: { from: e.from, to: e.to, ...(e.label ? { label: e.label } : {}) } });
  }
  return { ops };
}

// ───────────────────────────────────────────────── user-facing copy
/**
 * The message for "your model reasoned at me and never answered". Written in
 * the same register as the CORS card: name the exact mechanism, say why it
 * looks like a different problem than it is, and give the concrete fix.
 */
export function reasoningOnlyHelp(model: string, opts: { retried?: boolean; budget?: number } = {}): string {
  const m = model || 'that model';
  const head =
    `${m} is a reasoning model: it streamed its chain of thought in "message.thinking" and left "message.content" empty, ` +
    `so there was no answer to parse.\n` +
    `That is why the panel looked frozen — the model was working the whole time, just not in the channel the plan is read from.`;
  const did = opts.retried
    ? `\nWe already retried once with think:false and ${opts.budget ?? 'a larger'} num_predict, and it still answered only in the thinking channel.`
    : '';
  const fix =
    `\n\nWhat to try, in order:\n` +
    `  1. Model settings → Thinking → "off". We send think:false, which makes the model answer directly.\n` +
    `     Ollama 0.9+ is needed for that parameter; on an older build run "ollama --version" and upgrade.\n` +
    `  2. Raise "Reply budget" (num_predict). Thinking tokens are spent from the same budget as the answer,\n` +
    `     so a reasoning model needs several thousand where an instruct model needs a few hundred.\n` +
    `  3. Use an instruct model for diagram edits — e.g. "ollama pull qwen2.5:7b-instruct" or "llama3.2".\n` +
    `     Structured JSON is a job instruct models do better and about ten times faster.\n\n` +
    `The reasoning itself is not thrown away: if a complete op-plan appears inside it, it is validated and used, ` +
    `and every rule-based feature in this panel keeps working with no model at all.`;
  return head + did + fix;
}
