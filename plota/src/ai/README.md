# `src/ai` — the in-browser AI layer

Everything runs client-side. There is no server, no API key and no telemetry.
Importing this folder costs nothing at boot: models are fetched only when a
loader function is called, and every failure degrades to a non-AI code path.

```ts
import { useAI, suggestConnections, findIssues, inferShape } from './ai';
```

| file | what it is |
| --- | --- |
| `embeddings.ts` | transformers.js feature-extraction pipeline, vector cache, cosine |
| `suggest.ts` | pure, non-generative intelligence over a `Doc` (connections, lint, layout, search, shape inference) |
| `providers.ts` | pure provider registry: settings, wire parsing (NDJSON/SSE), payload builders, and the connection-failure classifier with its CORS remedy text |
| `ollama.ts` | Ollama transport — `/api/tags`, `/api/version`, streaming `/api/chat` |
| `openaiCompat.ts` | any `/v1/chat/completions` server (LM Studio, llama.cpp, vLLM, LiteLLM) |
| `providerStore.ts` | which provider is selected, detection, "test connection", and the `ChatFn` the pipeline runs on |
| `ModelSettings.tsx` | provider picker, model dropdown, temperature, test button, and the actionable failure cards |
| `llm.ts` | optional WebLLM generative layer (diagram generation, relabelling, critique, `rawChat`) |
| `index.ts` | single re-export surface + the `useAI()` zustand store/hook |

### The copilot (always-on layer)

| file | what it is | pure? |
| --- | --- | --- |
| `ops.ts` | the typed op vocabulary (same names as the MCP server's `apply_batch`), the schema validator, the applier and the diff | yes |
| `copilot.ts` | instruction → plan: model call, schema validation, retry-with-errors, then a deterministic intent router. The model boundary is an injected `ChatFn` | yes |
| `outline.ts` | text/outline/arrows/code → a laid-out graph → ops. Works with no model at all | yes |
| `critique.ts` | the rule-based design + layout analyser; every finding carries its own op plan | yes |
| `semantic.ts` | find-by-meaning, smart connect, duplicates, semantic grouping — takes a `vectors` lookup, falls back to lexical | yes |
| `labels.ts` | selection-scoped label rewriting (case, punctuation, length, terminology) | yes |
| `nodeActions.ts` | the 2–3 actions worth offering for one selected node | yes |
| `shapeRules.ts`, `text.ts` | the shared vocabulary rules and label/colour helpers | yes |
| `fixtures.ts` | the seeded messy sample used by the tests and by `ai.sample.messy` | yes |
| `copilotStore.ts` | the only stateful piece: holds the proposal, previews it, applies it as ONE undo entry | no (store) |
| `CopilotPanel.tsx`, `CommandBar.tsx`, `GhostPreview.tsx`, `NodeActions.tsx` | the panel, the ⌘I bar, the canvas ghost diff and the inline node chip | no (React) |
| `init.ts` | registers the panel, the two canvas overlays and every `ai.*` command | no |

Command ids, their contracts and the suggested MCP mapping are in
[`COMMANDS.md`](./COMMANDS.md). Degradation is explicit everywhere: with no
model the copilot says so and uses the rule planner; with no embeddings the
semantic features say so and use word overlap.

## npm packages

```
@huggingface/transformers   ^4.2.0    embeddings (ONNX Runtime Web: WASM + WebGPU)
@mlc-ai/web-llm             ^0.2.84   generative models (WebGPU only)
```

Both are imported **dynamically** (`await import(...)`), so Vite splits them
into separate chunks that are never requested until the user asks for AI.

## Models

### Embeddings (`embeddings.ts` → `MODELS`)

| id | dims | download | notes |
| --- | --- | --- | --- |
| `Xenova/all-MiniLM-L6-v2` **(default)** | 384 | ~23 MB (int8) | Runs fine on plain WASM; a 40-node diagram embeds in well under a second. |
| `onnx-community/embeddinggemma-300m-ONNX` | 768 | ~190 MB (q4) | Gemma embedding option. Noticeably better clustering of domain wording; WebGPU strongly recommended. Uses the model's `task:` / `title:` prefixes automatically. |
| `Xenova/bge-small-en-v1.5` | 384 | ~34 MB (int8) | Middle ground for English retrieval. |

Weights come from the Hugging Face CDN and are cached by the browser Cache API,
so the download happens once per model per browser profile. The chosen model is
persisted in `localStorage` under `plota.ai.embedModel`.

### Generation (`llm.ts` → `LLM_MODELS`)

| id | download | VRAM | notes |
| --- | --- | --- | --- |
| `gemma-2-2b-it-q4f16_1-MLC` **(default)** | ~1.5 GB | ~1.9 GB | Best JSON discipline of the three. |
| `Qwen2.5-1.5B-Instruct-q4f16_1-MLC` | ~1.1 GB | ~1.6 GB | Faster to load, slightly looser structure. |
| `Llama-3.2-1B-Instruct-q4f16_1-MLC` | ~0.9 GB | ~1.1 GB | Lightest; fine for relabelling and critique. |

Weights come from the MLC model CDN and are cached by the browser. The choice is
persisted under `plota.ai.llmModel`. **Nothing is downloaded until `loadLLM()` is
called explicitly** — there is no auto-load on first use unless the caller passes
`{ autoLoad: true }`.

## What works without WebGPU / without a network

| capability | no WebGPU (WASM) | model blocked / offline |
| --- | --- | --- |
| `inferShape`, `findIssues`, `suggestConnections`, `suggestLayout`, `semanticSearch` | full | full — they fall back to keyword rules and lexical (token + bigram Dice) similarity |
| embeddings (`embed`, semantic ranking, near-duplicate detection at cosine > 0.92) | yes, on WASM/int8 — slower but usable | off; `embedStatus().state === 'error'`, `embed()` resolves `[]`, and the lexical path takes over (duplicate threshold drops to 0.86) |
| `generateDiagram`, `rewriteLabels`, `critique` | **off** — `llmStatus().available === false`, every call returns `{ok:false, error:{code:'no-webgpu'}}` and nothing is downloaded | returns `{ok:false, error:{code:'load-failed'}}` |

Nothing in this folder throws into a React render: loaders resolve booleans or
`Result<T>` values, listeners are wrapped, and status is exposed through
`embedStatus()` / `llmStatus()` / the `useAI()` store.

If a WebGPU adapter exists but the embedding model fails to compile on it, the
loader silently retries on WASM once before reporting an error.

## Using the hook

```tsx
const { embed, llm, issues, analyse, loadEmbedder, generateInto } = useAI();

useEffect(() => { void analyse(doc, selectedNodeId); }, [doc, selectedNodeId]);

<button onClick={() => void loadEmbedder()}>
  {embed.state === 'loading' ? `Loading ${Math.round(embed.progress * 100)}%` : 'Enable smart matching'}
</button>
{llm.available && <button onClick={() => void generateInto(prompt)}>Generate</button>}
```

Every `Suggestion` carries an `apply()` that writes through the editor store as a
single undoable history entry (`suggestLayout()` moves every node in one entry).

## Adding a model

**Embedding model** — append to `MODELS` in `embeddings.ts`:

```ts
{ id: 'org/my-embedding-ONNX', label: 'My model', dims: 768, sizeMB: 120,
  cpuDtype: 'q8', gpuDtype: 'fp32', queryPrefix: '', docPrefix: '' }
```

Requirements: the repo must contain an ONNX export under `onnx/` that
transformers.js can load with `pipeline('feature-extraction', …)`, and the dtype
you name must exist in that repo (`model_quantized.onnx` for `q8`,
`model_q4.onnx` for `q4`, …). Set `queryPrefix`/`docPrefix` only if the model was
trained with instruction prefixes. Switching models clears the vector cache.

**Generative model** — append to `LLM_MODELS` in `llm.ts` using any `model_id`
from WebLLM's `prebuiltAppConfig` (`webllm.prebuiltAppConfig.model_list`). For a
model outside that list you also need to pass a custom `appConfig` to
`CreateMLCEngine` in `loadLLM()`.

Model ids appear nowhere else in the codebase — the registries above and the two
`DEFAULT_*_MODEL_ID` constants are the only references.

## Prompt contract

`generateDiagram()` asks for exactly this JSON and nothing else:

```json
{"nodes":[{"id":"n1","kind":"start","text":"Request Received","body":"optional","col":0,"row":0}],
 "edges":[{"from":"n1","to":"n2","label":"Pass","style":"pass"}]}
```

`extractJson()` strips markdown fences, isolates the outermost balanced
braces/brackets, closes truncated output, removes trailing commas and normalises
smart quotes before `JSON.parse`. Unknown `kind` values fall back to
`inferShape(text)`, unknown `style` values fall back to `default`, and edges that
reference a missing node id are dropped. `col`/`row` are laid out on a grid using
`defaultSize()` from `engine/shapes.ts`.
