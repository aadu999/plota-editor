/**
 * Optional generative layer, powered by WebLLM (WebGPU only).
 *
 * Nothing is downloaded until `loadLLM()` is called explicitly. Without
 * WebGPU `llmStatus().available` is false and every entry point returns a
 * typed error instead of attempting a multi-gigabyte download.
 */
import type { MLCEngine } from '@mlc-ai/web-llm';
import type { DEdge, DNode, Doc, ID, ShapeKind } from '../engine/types';
import { idMinter, type IdScope } from '../engine/ids';
import { SHAPES, defaultSize } from '../engine/shapes';
import { EDGE_KEYS } from '../engine/theme';
import { inferShape } from './suggest';

// ───────────────────────────────────────────────── result type
export type AIErrorCode =
  | 'no-webgpu'
  | 'not-loaded'
  | 'load-failed'
  | 'generate-failed'
  | 'parse-failed'
  | 'empty';

export interface AIError {
  code: AIErrorCode;
  message: string;
  /** raw model output, when we have one and it failed to parse */
  raw?: string;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: AIError };

const fail = (code: AIErrorCode, message: string, raw?: string): Result<never> => ({
  ok: false,
  error: { code, message, raw },
});

// ───────────────────────────────────────────────── model registry
export interface LLMModelDef {
  /** WebLLM prebuilt model id — the only place a model name is hard-coded. */
  id: string;
  label: string;
  /** approximate download size in MB */
  sizeMB: number;
  /** approximate VRAM required in MB */
  vramMB: number;
  note?: string;
}

export const LLM_MODELS: LLMModelDef[] = [
  {
    id: 'gemma-2-2b-it-q4f16_1-MLC',
    label: 'Gemma 2 2B Instruct (default)',
    sizeMB: 1550,
    vramMB: 1900,
    note: 'Best JSON discipline of the three; needs ~2 GB of VRAM.',
  },
  {
    id: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC',
    label: 'Qwen2.5 1.5B Instruct',
    sizeMB: 1090,
    vramMB: 1630,
    note: 'Smaller and quicker to load, slightly looser structure.',
  },
  {
    id: 'Llama-3.2-1B-Instruct-q4f16_1-MLC',
    label: 'Llama 3.2 1B Instruct',
    sizeMB: 880,
    vramMB: 1130,
    note: 'Lightest option — fine for relabelling and critique.',
  },
];

export const DEFAULT_LLM_MODEL_ID = 'gemma-2-2b-it-q4f16_1-MLC';
const LS_KEY = 'plota.ai.llmModel';

export function llmModelDef(id: string): LLMModelDef {
  return LLM_MODELS.find((m) => m.id === id) ?? LLM_MODELS[0];
}

// ───────────────────────────────────────────────── status
export type LLMState = 'unavailable' | 'idle' | 'loading' | 'ready' | 'error';

export interface LLMStatus {
  /** false when there is no WebGPU — the UI should hide the generative panel */
  available: boolean;
  state: LLMState;
  modelId: string;
  progress: number;
  text?: string;
  busy: boolean;
  error?: string;
}

export type LLMProgress = (s: LLMStatus) => void;

export function webgpuAvailable(): boolean {
  try {
    return typeof navigator !== 'undefined' && 'gpu' in navigator
      && !!(navigator as unknown as { gpu?: unknown }).gpu;
  } catch {
    return false;
  }
}

/**
 * `navigator.gpu` existing is not the same as a usable GPU: VMs, remote
 * desktops and blocklisted drivers all expose the object and then hand back a
 * null adapter. Ask for one before starting a 1.5 GB download.
 */
export async function webgpuAdapter(): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!webgpuAvailable()) {
    return {
      ok: false,
      message:
        'This browser exposes no WebGPU at all, so an in-browser model cannot run. '
        + 'Chrome/Edge 113+ or Safari 18+ with a supported GPU is required (check chrome://gpu). '
        + 'Ollama needs no WebGPU and works here instead.',
    };
  }
  try {
    // Typed structurally rather than via the WebGPU lib: this module is also
    // compiled by the MCP server, whose tsconfig has no `navigator.gpu`.
    const gpu = (navigator as unknown as {
      gpu?: { requestAdapter(): Promise<unknown | null> };
    }).gpu;
    const adapter = gpu ? await gpu.requestAdapter() : null;
    if (!adapter) {
      return {
        ok: false,
        message:
          'WebGPU is present but the browser granted no GPU adapter — usual in virtual machines, remote '
          + 'desktops and on blocklisted drivers. Open chrome://gpu to see why, or use Ollama instead.',
      };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, message: `Requesting a GPU adapter failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** Turn a raw WebLLM/browser failure into something a user can act on. */
export function explainLoadFailure(raw: string): string {
  const t = raw.toLowerCase();
  if (/quota|storage|exceeded/.test(t)) {
    return `${raw}\n\nBrowser storage is full: WebLLM caches the whole model (~1.5 GB) in the Cache Storage API. Free space, or pick a smaller model.`;
  }
  if (/out of memory|oom|allocat/.test(t)) {
    return `${raw}\n\nThe GPU ran out of memory. Pick a smaller model — Llama 3.2 1B needs about 1.1 GB of VRAM.`;
  }
  if (/fetch|network|load failed|err_/.test(t)) {
    return `${raw}\n\nThe download did not complete. It resumes from cache, so pressing Load again is usually enough; a proxy that blocks huggingface.co will fail every time.`;
  }
  if (/shader|compil|device lost|adapter/.test(t)) {
    return `${raw}\n\nThe GPU could not compile the model's shaders. This is common in VMs and remote sessions — use Ollama instead.`;
  }
  return raw;
}

const STALL_MS = 150_000;
let stallTimer: ReturnType<typeof setTimeout> | null = null;
function armStallWatchdog(): void {
  if (stallTimer) clearTimeout(stallTimer);
  stallTimer = setTimeout(() => {
    if (state !== 'loading') return;
    state = 'error';
    errorMsg =
      'The download made no progress for two and a half minutes, so it has been marked as stalled — the panel is '
      + 'usable again. Press Load to resume (finished shards are cached), or use Ollama, which needs no download here.';
    emit();
  }, STALL_MS);
}
function disarmStallWatchdog(): void {
  if (stallTimer) clearTimeout(stallTimer);
  stallTimer = null;
}

function readStoredModel(): string {
  try {
    const v = globalThis.localStorage?.getItem(LS_KEY);
    if (v && LLM_MODELS.some((m) => m.id === v)) return v;
  } catch {
    /* ignore */
  }
  return DEFAULT_LLM_MODEL_ID;
}

let modelId = readStoredModel();
let state: LLMState = 'idle';
let progress = 0;
let progressText: string | undefined;
let busy = false;
let errorMsg: string | undefined;

let engine: MLCEngine | null = null;
let loading: Promise<Result<true>> | null = null;

const listeners = new Set<LLMProgress>();

export function llmStatus(): LLMStatus {
  const available = webgpuAvailable();
  return {
    available,
    state: available ? state : 'unavailable',
    modelId,
    progress,
    text: progressText,
    busy,
    error: errorMsg,
  };
}

export function isLLMReady(): boolean {
  return state === 'ready' && engine !== null;
}

export function onLLMStatus(fn: LLMProgress): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit(): void {
  const s = llmStatus();
  for (const fn of listeners) {
    try {
      fn(s);
    } catch {
      /* a bad listener must not break the engine */
    }
  }
}

export function setLLMModel(id: string): void {
  const next = llmModelDef(id).id;
  if (next === modelId) return;
  modelId = next;
  try {
    globalThis.localStorage?.setItem(LS_KEY, next);
  } catch {
    /* ignore */
  }
  void unloadLLM();
}

export function currentLLMModel(): LLMModelDef {
  return llmModelDef(modelId);
}

// ───────────────────────────────────────────────── load / unload
/** Explicit, user-initiated download + init. Never throws. */
export function loadLLM(onProgress?: LLMProgress): Promise<Result<true>> {
  if (!webgpuAvailable()) {
    return Promise.resolve(
      fail(
        'no-webgpu',
        'WebGPU is not available in this browser, so no in-browser model can run. Use Ollama (Model settings → '
        + 'Provider → Ollama) — it runs outside the browser and needs no WebGPU.',
      ),
    );
  }
  if (isLLMReady()) return Promise.resolve({ ok: true, value: true });
  if (loading) {
    if (onProgress) {
      const off = onLLMStatus((s) => {
        onProgress(s);
        if (s.state !== 'loading') off();
      });
    }
    return loading;
  }

  const off = onProgress ? onLLMStatus(onProgress) : null;
  loading = (async (): Promise<Result<true>> => {
    state = 'loading';
    progress = 0;
    errorMsg = undefined;
    emit();
    try {
      const adapter = await webgpuAdapter();
      if (!adapter.ok) {
        state = 'error';
        errorMsg = adapter.message;
        emit();
        return fail('no-webgpu', adapter.message);
      }
      progressText = 'Contacting the model CDN…';
      emit();
      armStallWatchdog();
      const webllm = await import('@mlc-ai/web-llm');
      engine = await webllm.CreateMLCEngine(modelId, {
        initProgressCallback: (r) => {
          progress = Math.max(0, Math.min(1, r.progress));
          progressText = r.text;
          armStallWatchdog();
          emit();
        },
      });
      disarmStallWatchdog();
      state = 'ready';
      progress = 1;
      progressText = undefined;
      errorMsg = undefined;
      emit();
      return { ok: true, value: true };
    } catch (err) {
      disarmStallWatchdog();
      engine = null;
      state = 'error';
      errorMsg = explainLoadFailure(err instanceof Error ? err.message : String(err));
      progressText = undefined;
      emit();
      return fail('load-failed', errorMsg);
    } finally {
      loading = null;
      off?.();
    }
  })();

  return loading;
}

export async function unloadLLM(): Promise<void> {
  disarmStallWatchdog();
  const e = engine;
  engine = null;
  state = 'idle';
  progress = 0;
  progressText = undefined;
  errorMsg = undefined;
  try {
    await e?.unload();
  } catch {
    /* ignore */
  }
  emit();
}

// ───────────────────────────────────────────────── chat plumbing
export interface ChatOpts {
  temperature?: number;
  maxTokens?: number;
  /** load the model if it is not resident yet (default: false) */
  autoLoad?: boolean;
}

async function chat(system: string, user: string, opts: ChatOpts = {}): Promise<Result<string>> {
  if (!webgpuAvailable()) return fail('no-webgpu', 'WebGPU is not available; generative features are off.');
  if (!isLLMReady()) {
    if (!opts.autoLoad) {
      return fail(
        'not-loaded',
        state === 'error'
          ? `The in-browser model failed to load: ${errorMsg ?? 'unknown error'}`
          : 'No in-browser model is loaded. Load it under Model settings, or switch the provider to Ollama.',
      );
    }
    const r = await loadLLM();
    if (!r.ok) return r;
  }
  const eng = engine;
  if (!eng) return fail('not-loaded', 'The local model is not loaded.');

  busy = true;
  emit();
  try {
    const res = await eng.chat.completions.create({
      stream: false,
      temperature: opts.temperature ?? 0.3,
      max_tokens: opts.maxTokens ?? 1400,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    });
    const text = res.choices[0]?.message?.content ?? '';
    if (!text.trim()) return fail('empty', 'The model returned nothing.');
    return { ok: true, value: text };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    errorMsg = msg;
    return fail('generate-failed', msg);
  } finally {
    busy = false;
    emit();
  }
}

/**
 * The raw chat entry point, exported for the copilot's `ChatFn` adapter.
 * Returns a typed error rather than throwing when no model is resident.
 */
export { chat as rawChat };

// ───────────────────────────────────────────────── defensive JSON
/** Strip markdown fences, isolate the outermost balanced braces, drop trailing commas. */
export function extractJson(raw: string): unknown | undefined {
  if (!raw) return undefined;
  let s = raw.trim();

  // ```json … ``` (or any fenced block)
  const fence = /```[a-zA-Z]*\s*([\s\S]*?)```/.exec(s);
  if (fence) s = fence[1].trim();
  s = s.replace(/^```[a-zA-Z]*\s*/, '').replace(/```$/, '').trim();

  const open = s.indexOf('{');
  const openArr = s.indexOf('[');
  const start = open === -1 ? openArr : openArr === -1 ? open : Math.min(open, openArr);
  if (start === -1) return undefined;
  const openCh = s[start];
  const closeCh = openCh === '{' ? '}' : ']';

  let depth = 0;
  let inStr = false;
  let esc = false;
  let end = -1;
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
    else if (c === closeCh) {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  let body = end === -1 ? s.slice(start) : s.slice(start, end + 1);
  if (end === -1) {
    // truncated output — close what is still open
    let inStr2 = false;
    let esc2 = false;
    const stack: string[] = [];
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

  const cleaned = body
    .replace(/,(\s*[}\]])/g, '$1')       // trailing commas
    .replace(/[“”]/g, '"')     // smart quotes
    .replace(/[‘’]/g, "'");

  try {
    return JSON.parse(cleaned) as unknown;
  } catch {
    try {
      return JSON.parse(body) as unknown;
    } catch {
      return undefined;
    }
  }
}

// ───────────────────────────────────────────────── compact diagram spec
export interface CompactNode {
  id: string;
  kind?: string;
  text?: string;
  body?: string;
  col?: number;
  row?: number;
}
export interface CompactEdge {
  from: string;
  to: string;
  label?: string;
  style?: string;
}
export interface CompactDiagram {
  title?: string;
  nodes: CompactNode[];
  edges: CompactEdge[];
}

/** A ready-to-insert slice of a document. */
export interface DocFragment {
  title?: string;
  nodes: DNode[];
  edges: DEdge[];
  /** bounding box of the produced nodes */
  bounds: { x: number; y: number; w: number; h: number };
}

export interface GenerateOptions extends ChatOpts {
  /** top-left corner for the produced grid */
  origin?: { x: number; y: number };
  colGap?: number;
  rowGap?: number;
  /** hint the model about the diagram style */
  style?: string;
  /** the document the fragment is for: new ids are minted unique in it (default: numbered from n_1) */
  scope?: IdScope;
}

const SYSTEM_DIAGRAM = `You convert a description of a process into a diagram.
Reply with ONLY a single JSON object. No prose, no markdown fences, no comments.

Schema:
{"nodes":[{"id":"n1","kind":"start|process|decision|gate|data|store|document|note|end|stop","text":"short label","body":"optional one-line detail","col":0,"row":0}],
 "edges":[{"from":"n1","to":"n2","label":"optional condition","style":"default|pass|fail|retry|async"}]}

Rules:
- ids are short and unique; every edge endpoint must be an existing node id.
- "row" increases down the flow, "col" places parallel branches side by side; both are small integers starting at 0.
- exactly one "start"; end the flow with "end" (success) or "stop" (terminal failure).
- every "decision" has at least two outgoing edges, each with a label, using style "pass" and "fail".
- labels are 2-6 words, Title case, no trailing punctuation; edge labels are 14 characters or fewer.
- 5 to 9 nodes unless the user asks for more; past 9, draw the main path and leave the detail for a second diagram.
- every node and edge must carry information: if a node can be removed or merged with its neighbour, do it.`;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const num = (v: unknown): number | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return undefined;
};

/** Validate loosely-typed JSON into a `CompactDiagram`. Returns undefined if hopeless. */
export function toCompactDiagram(parsed: unknown): CompactDiagram | undefined {
  if (!isRecord(parsed)) return undefined;
  const rawNodes = Array.isArray(parsed.nodes) ? parsed.nodes : [];
  const rawEdges = Array.isArray(parsed.edges) ? parsed.edges : [];
  const nodes: CompactNode[] = [];
  const seen = new Set<string>();
  rawNodes.forEach((n, i) => {
    if (!isRecord(n)) return;
    const id = str(n.id) ?? `n${i + 1}`;
    if (seen.has(id)) return;
    seen.add(id);
    nodes.push({
      id,
      kind: str(n.kind),
      text: str(n.text) ?? str(n.label) ?? id,
      body: str(n.body) ?? str(n.detail),
      col: num(n.col) ?? num(n.column),
      row: num(n.row),
    });
  });
  if (!nodes.length) return undefined;

  const edges: CompactEdge[] = [];
  for (const e of rawEdges) {
    if (!isRecord(e)) continue;
    const from = str(e.from) ?? str(e.source);
    const to = str(e.to) ?? str(e.target);
    if (!from || !to || !seen.has(from) || !seen.has(to) || from === to) continue;
    edges.push({ from, to, label: str(e.label), style: str(e.style) });
  }
  return { title: str(parsed.title), nodes, edges };
}

const asKind = (k: string | undefined, text: string): ShapeKind => {
  if (k && Object.prototype.hasOwnProperty.call(SHAPES, k)) return k as ShapeKind;
  return inferShape(text);
};

/** Turn the compact spec into real nodes/edges laid out on a column/row grid. */
export function fragmentFromCompact(spec: CompactDiagram, opts: GenerateOptions = {}): DocFragment {
  const originX = opts.origin?.x ?? 80;
  const originY = opts.origin?.y ?? 120;
  const colGap = opts.colGap ?? 70;
  const rowGap = opts.rowGap ?? 90;

  // resolve grid slots — fall back to a single column in declaration order
  const placed = spec.nodes.map((n, i) => ({
    src: n,
    col: Math.max(0, Math.round(n.col ?? 0)),
    row: Math.max(0, Math.round(n.row ?? i)),
    kind: asKind(n.kind, [n.text, n.body].filter(Boolean).join(' ')),
  }));

  // de-duplicate identical (col,row) slots by pushing later ones right
  const used = new Set<string>();
  for (const p of placed) {
    while (used.has(`${p.col},${p.row}`)) p.col += 1;
    used.add(`${p.col},${p.row}`);
  }

  const sized = placed.map((p) => {
    const [w, h] = defaultSize(p.kind);
    return { ...p, w, h };
  });

  const colW = new Map<number, number>();
  const rowH = new Map<number, number>();
  for (const s of sized) {
    colW.set(s.col, Math.max(colW.get(s.col) ?? 0, s.w));
    rowH.set(s.row, Math.max(rowH.get(s.row) ?? 0, s.h));
  }
  const cols = [...colW.keys()].sort((a, b) => a - b);
  const rows = [...rowH.keys()].sort((a, b) => a - b);
  const colX = new Map<number, number>();
  const rowY = new Map<number, number>();
  let x = originX;
  for (const c of cols) {
    colX.set(c, x);
    x += (colW.get(c) ?? 0) + colGap;
  }
  let y = originY;
  for (const r of rows) {
    rowY.set(r, y);
    y += (rowH.get(r) ?? 0) + rowGap;
  }

  const idMap = new Map<string, ID>();
  const mint = idMinter(opts.scope);
  const nodes: DNode[] = sized.map((s) => {
    const id = mint('n');
    idMap.set(s.src.id, id);
    const cx = (colX.get(s.col) ?? originX) + ((colW.get(s.col) ?? s.w) - s.w) / 2;
    const cy = (rowY.get(s.row) ?? originY) + ((rowH.get(s.row) ?? s.h) - s.h) / 2;
    return {
      id,
      kind: s.kind,
      x: Math.round(cx),
      y: Math.round(cy),
      w: s.w,
      h: s.h,
      text: s.src.text ?? '',
      body: s.src.body,
      styleKey: s.kind,
      layer: 'base',
      meta: { source: 'ai', model: modelId },
    };
  });

  const edges: DEdge[] = [];
  for (const e of spec.edges) {
    const from = idMap.get(e.from);
    const to = idMap.get(e.to);
    if (!from || !to) continue;
    const styleKey = e.style && EDGE_KEYS.includes(e.style) ? e.style : 'default';
    edges.push({
      id: mint('e'),
      from: { node: from },
      to: { node: to },
      routing: 'orthogonal',
      label: e.label,
      styleKey,
      layer: 'base',
      meta: { source: 'ai' },
    });
  }

  const xs = nodes.map((n) => n.x);
  const ys = nodes.map((n) => n.y);
  const bounds = nodes.length
    ? {
        x: Math.min(...xs),
        y: Math.min(...ys),
        w: Math.max(...nodes.map((n) => n.x + n.w)) - Math.min(...xs),
        h: Math.max(...nodes.map((n) => n.y + n.h)) - Math.min(...ys),
      }
    : { x: originX, y: originY, w: 0, h: 0 };

  return { title: spec.title, nodes, edges, bounds };
}

/** Prompt → diagram fragment. Fails soft with a typed error. */
export async function generateDiagram(prompt: string, opts: GenerateOptions = {}): Promise<Result<DocFragment>> {
  const p = prompt.trim();
  if (!p) return fail('empty', 'Describe the process you want first.');
  const user = opts.style ? `${p}\n\nStyle hint: ${opts.style}` : p;
  const res = await chat(SYSTEM_DIAGRAM, user, { temperature: 0.25, maxTokens: 1600, ...opts });
  if (!res.ok) return res;

  const spec = toCompactDiagram(extractJson(res.value));
  if (!spec) return fail('parse-failed', 'The model did not return usable JSON.', res.value);
  return { ok: true, value: fragmentFromCompact(spec, opts) };
}

// ───────────────────────────────────────────────── doc → prompt text
function docDigest(doc: Doc, limit = 80): string {
  const nodes = Object.values(doc.nodes).slice(0, limit);
  const lines = nodes.map(
    (n) => `${n.id} [${n.kind}] ${n.text ?? ''}${n.body ? ' — ' + n.body : ''}`.trim(),
  );
  const edges = Object.values(doc.edges)
    .slice(0, limit * 2)
    .filter((e) => e.from.node && e.to.node)
    .map((e) => `${e.from.node} -> ${e.to.node}${e.label ? ` : ${e.label}` : ''}`);
  return `Title: ${doc.title}\nNodes:\n${lines.join('\n')}\nEdges:\n${edges.join('\n')}`;
}

const SYSTEM_RELABEL = `You rewrite diagram node labels.
Reply with ONLY a JSON object mapping node id to its new label:
{"n_abc":"New Label","n_def":"Another Label"}
Include only the nodes that should change. Labels are 2-6 words, Title case,
no trailing punctuation, consistent terminology across the diagram.`;

/** Returns nodeId → new text for the nodes that should change. */
export async function rewriteLabels(
  doc: Doc,
  instruction: string,
  opts: ChatOpts = {},
): Promise<Result<Record<ID, string>>> {
  const res = await chat(
    SYSTEM_RELABEL,
    `${docDigest(doc)}\n\nInstruction: ${instruction.trim() || 'Make the labels consistent and concise.'}`,
    { temperature: 0.2, maxTokens: 900, ...opts },
  );
  if (!res.ok) return res;

  const parsed = extractJson(res.value);
  if (!isRecord(parsed)) return fail('parse-failed', 'The model did not return a JSON object.', res.value);

  const map: Record<ID, string> = {};
  for (const [id, v] of Object.entries(parsed)) {
    const text = str(v);
    if (!text) continue;
    if (!doc.nodes[id]) continue;
    if (text === doc.nodes[id].text) continue;
    map[id] = text;
  }
  if (!Object.keys(map).length) return fail('empty', 'No label changes were proposed.', res.value);
  return { ok: true, value: map };
}

const SYSTEM_CRITIQUE = `You review process diagrams.
Reply with ONLY a JSON array of short strings, at most 8, each one finding:
["Decision \\"X\\" has no failure branch", "..."]
Focus on missing branches, unclear or ambiguous labels, inconsistent
terminology, missing terminators, and steps that appear to be duplicated.`;

/** Prose findings about the diagram. */
export async function critique(doc: Doc, opts: ChatOpts = {}): Promise<Result<string[]>> {
  if (!Object.keys(doc.nodes).length) return fail('empty', 'The diagram is empty.');
  const res = await chat(SYSTEM_CRITIQUE, docDigest(doc), { temperature: 0.3, maxTokens: 800, ...opts });
  if (!res.ok) return res;

  const parsed = extractJson(res.value);
  const arr = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.findings)
      ? parsed.findings
      : undefined;
  if (!arr) return fail('parse-failed', 'The model did not return a JSON array.', res.value);

  const findings = arr.map(str).filter((s): s is string => !!s).slice(0, 8);
  if (!findings.length) return fail('empty', 'No findings were returned.', res.value);
  return { ok: true, value: findings };
}
