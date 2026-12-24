# AI copilot — command ids and their contracts

Everything the copilot can do is reachable through `ui/commandRegistry` with a
stable id, and every id is backed by a **pure function** that produces an op
plan. That is the seam to expose from the MCP server: the server does not need
the UI, only the pure function and the shared op vocabulary.

Nothing here was added to `mcp-diagram-server` — this file is the map for that
follow-up.

## The op vocabulary

`src/ai/ops.ts` speaks the same operations as the MCP server's `apply_batch`:

```
add_node  update_node  delete_nodes  morph_node
connect   update_edge  delete_edges
set_parent  group_nodes  align_nodes  distribute_nodes
style_nodes  style_edges  auto_layout
```

`auto_layout` runs the geometry engine in `src/layout`. Every argument is
optional and `{}` still means "tidy the whole diagram, you choose how":

```
auto_layout {algorithm?: "auto"|"layered"|"tree"|"force"|"radial"|"circular"
                        |"grid"|"orthogonal"|"swimlane"|"timeline",
             direction?: "down"|"up"|"right"|"left",
             nodeGap?, rankGap?,          // px
             preserveIntent?,             // keep the drawing's own alignment,
                                          // flow and spacing (default true)
             respectLocks?,               // never move a locked shape (true)
             containerAware?,             // pack each container, then fit it (true)
             ids?: [...]}                 // limit the run to these shapes
```

The engine reports diagram quality (crossings, bends, overlaps, alignment,
spacing consistency, container violations, aspect, compactness) before and
after, and will decline to change a diagram it cannot score higher than the one
it was given.

A plan is `{op, args}[]`. Ops may forward-declare ids (`add_node{id:"n1"}`),
which later ops in the same plan reference; `applyPlan` rewrites them to real
document ids. Three entry points:

| function | contract |
| --- | --- |
| `validatePlan(doc, unknown)` | `{ok:true, ops, warnings}` or `{ok:false, errors, warnings}`; every id, kind, style key, port and routing checked. Errors are `{path, message}` and are written to be fed straight back to a model. |
| `applyPlan(doc, ops, {newId?, layout?})` | pure — clones, applies, returns `{doc, result}` with added/removed/changed ids, the alias map and a human log. |
| `applyPlanTo(draft, ops, opts)` | the same, in place: what the app calls inside one `mutate()` so a plan is **one** undo entry. |
| `planDiff(before, after)` | added / removed / moved / relabelled nodes and edges — drives the canvas ghost preview. |
| `summarizePlan(doc, ops)` | one readable line per op for the preview list. |

## Commands

Every command below is `registerCommand`-ed at boot by `initAIFeatures()`.
"Plan" means it produces a *proposal* that the user previews and applies;
"applies" means it mutates immediately as one undo entry.

| command id | effect | pure function behind it |
| --- | --- | --- |
| `ai.copilot.show` | opens the Copilot panel | — |
| `ai.bar.open` | opens the inline command bar (⌘/Ctrl + I) | — |
| `ai.plan.apply` | applies the pending plan (one undo entry) | `applyPlanTo` |
| `ai.plan.discard` | drops the pending plan | — |
| `ai.plan.undo` | undoes the last applied plan | store `undo()` |
| `ai.critique.run` | runs the analyser and lists findings | `fullCritique(doc, {chat?, vectors?})` → `Finding[]` |
| `ai.critique.fixAll` | plan: every mechanically fixable finding | `critiqueDoc(doc).flatMap(f => f.ops)` |
| `ai.outline.fromClipboard` | plan: clipboard text → diagram | `outlineOps(text)` → `{graph, ops}` |
| `ai.icons.find` | find an icon for a phrase: bundled catalogue + Iconify | `findIcons(query)` → `IconSearchOutcome` |
| `ai.icons.findAws` | the same, seeded with an AWS service word | `findIcons('aws-lambda')` |
| `ai.connect.smart` | plan: connect the selection to its best partner | `smartConnect(doc, id, {vectors})` |
| `ai.group.related` | plan: group a semantic cluster into a container | `semanticGroups(doc, {vectors})` |
| `ai.duplicates.merge` | plan: merge the top near-duplicate pair | `duplicatePairs` + `mergeDuplicateOps` |
| `ai.labels.consistent` | plan: one case style, no trailing stops, one term per concept | `labelOps(doc, ids, 'consistent')` |
| `ai.labels.title-case` | plan: Title Case | `labelOps(…, 'title-case')` |
| `ai.labels.sentence-case` | plan: Sentence case | `labelOps(…, 'sentence-case')` |
| `ai.labels.strip-punctuation` | plan: drop trailing punctuation | `labelOps(…, 'strip-punctuation')` |
| `ai.labels.shorten` | plan: ≤5 words | `labelOps(…, 'shorten')` |
| `ai.labels.shorten-to-fit` | plan: only the labels that overflow their shape | `labelOps(…, 'shorten-to-fit')` |
| `ai.labels.terminology` | plan: unify synonyms | `labelOps(…, 'terminology')` |
| `ai.node.actions` | plan: the top contextual action for the selected node | `nodeActions(doc, id, vectors)` |
| `ai.node.applyFirst` | applies that action immediately | same |
| `ai.model.settings` | opens the panel and probes for a local model server | `useProviders.detect()` |
| `ai.model.detectOllama` | probes `localhost:11434` / `127.0.0.1:11434`, lists models | `detectOllama(urls)` |
| `ai.model.test` | round-trips a one-word prompt, reports latency | `useProviders.testConnection()` |
| `ai.sample.messy` | loads the seeded messy sample (QA aid) | `messyDoc()` |

The copilot's free-form entry point is not a command (it takes an argument):

```ts
planEdit({ doc, instruction, selection?, chat?, vectors?, retries? })
  → { ops, source: 'model' | 'deterministic' | 'none', notes, attempts, warnings, error? }
```

`chat` is the only model boundary:
`(system, user) => Promise<{ok:true,text} | {ok:false,code,message}>`.
Omit it and the deterministic router runs alone.

## Providers behind that boundary

`providerChat()` (`src/ai/providerStore.ts`) builds the `ChatFn` for whichever
provider is selected; the pipeline above never learns which one it got.

| provider | transport | endpoints |
| --- | --- | --- |
| `ollama` | `src/ai/ollama.ts` | `GET /api/tags`, `GET /api/version`, `POST /api/chat` (`stream:true`, NDJSON) |
| `openai-compatible` | `src/ai/openaiCompat.ts` | `GET {base}/models`, `POST {base}/chat/completions` (SSE) |
| `webllm` | `src/ai/llm.ts` | in-browser, WebGPU, via the `WebllmBridge` registered by `copilotStore.ts` |
| `none` | — | no chat function at all; the deterministic router runs alone |

Settings live in `localStorage` under `plota.ai.provider` and are swappable at
runtime — the next request uses the new provider, with no reload.

JSON discipline: `format: 'json'` is sent to every Ollama build; daemons at
0.5.0+ (`GET /api/version`) get `format: <OPS_JSON_SCHEMA>` instead, so the op
plan is schema-enforced server-side. The validate → retry-with-errors →
rule-fallback chain is unchanged and still the safety net.

Failures are classified by `classifyConnection()` in `src/ai/providers.ts` into
`cors | offline | mixed-content | timeout | not-found | unauthorized | http`,
each with copy-pasteable remediation. The CORS case matters most: Ollama only
sends `Access-Control-Allow-Origin` for origins listed in `OLLAMA_ORIGINS`, so
a browser page fails while `curl` succeeds. A `mode:'no-cors'` re-probe tells
"daemon is down" apart from "daemon is up and refused the origin".

## Critique rule ids

`critiqueDoc(doc, opts)` returns `Finding[]`:
`{id, rule, severity, title, detail, nodes, edges, ops, fix?, fromModel?}`.
`ops` is empty exactly when a human has to decide.

| rule | needs a model? | fix |
| --- | --- | --- |
| `dangling-edge` | no | delete the connector |
| `overlap` | no | move the covering shape clear |
| `frame-covers-non-member` | no | move the shape out of the frame it is drawn under |
| `inconsistent-size` | no | resize to the modal size for that kind |
| `near-miss-alignment` | no | align the near-row/column centres |
| `crossing-connectors` | no | `auto_layout` |
| `missing-branch` | no | add the missing labelled branch |
| `unlabelled-branch` | no | label it Yes/No |
| `shape-contradicts-text` | no | morph to the kind the wording implies |
| `label-punctuation` | no | strip trailing stops |
| `inconsistent-case` | no | convert the minority to the majority style |
| `inconsistent-terminology` | no | use the majority term everywhere |
| `duplicate-label` | no | advisory; `mergeDuplicateOps(doc, keep, drop)` on request |
| `low-contrast` | no | set a readable label colour (WCAG ≥ 4.5:1) |
| `orphan` | no | advisory |
| `model-wording` | **yes** | relabel to the model's suggestion (validated first) |

## Suggested MCP tools (not implemented here)

| tool | maps to |
| --- | --- |
| `ai_plan_edit` | `planEdit` — return the ops without applying, so the agent can inspect them |
| `ai_outline_to_ops` | `outlineOps(text)` |
| `ai_critique` | `critiqueDoc` / `fullCritique`, findings with their op plans |
| `ai_apply_finding` | `applyPlanTo(doc, finding.ops)` inside the server's own history entry |
| `ai_smart_connect` | `smartConnect` |
| `ai_semantic_groups` | `semanticGroups` |
| `ai_duplicates` | `duplicatePairs` + `mergeDuplicateOps` |
| `ai_labels` | `labelOps(doc, ids, action)` |
| `ai_node_actions` | `nodeActions(doc, id)` |

All of them are ordinary imports from `../plota/src/ai/…`,
and every one of those modules is store-free, React-free and DOM-free — the
only two that are not (`copilotStore.ts`, the `.tsx` files) are UI.
Embeddings are optional everywhere: pass `vectors` or don't.
