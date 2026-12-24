/**
 * What language models actually emit when asked to edit a diagram.
 *
 * Twenty-two replies, each a whole model turn as it arrives at
 * `extractJson` — fences, preamble, trailing commas and all. They are the
 * measuring stick for `validatePlan`: the acceptance rate over this corpus is
 * the number the copilot's "it always fails" report is about.
 *
 * Every entry says which document it was answering against and whether the
 * plan *ought* to be accepted. `expect:'reject'` entries are the ones where
 * refusing is the right answer (a hallucinated id, a self-loop, a delete of
 * something the model never named) — they exist so a "fix" that accepts
 * everything scores badly rather than perfectly.
 */
import { extractJson } from '../src/ai/copilot.ts';
import { validatePlan } from '../src/ai/ops.ts';
import { messyDoc, tidyDoc } from '../src/ai/fixtures.ts';
import { codeToDoc } from '../src/dsl/index.ts';

export const blankDoc = () => codeToDoc('title: Blank\nmode: flowchart\n').doc;

const DOCS = { blank: blankDoc, tidy: tidyDoc, messy: messyDoc };
export const docFor = (name) => DOCS[name]();

/** @type {{id:string,model:string,doc:'blank'|'tidy'|'messy',expect:'accept'|'reject',why:string,raw:string}[]} */
export const CORPUS = [
  // ── 1. the happy path: textbook JSON object, adds before connects
  {
    id: 'gpt-clean-serverless',
    model: 'gpt-4o', doc: 'blank', expect: 'accept',
    why: 'textbook reply: {ops:[…]}, snake_case names, ids declared before use',
    raw: `{"note":"AWS serverless web app.","ops":[
      {"op":"add_node","args":{"id":"cf","kind":"process","text":"CloudFront","x":80,"y":80}},
      {"op":"add_node","args":{"id":"apigw","kind":"process","text":"API Gateway","x":80,"y":220}},
      {"op":"add_node","args":{"id":"fn","kind":"process","text":"Lambda","x":80,"y":360}},
      {"op":"add_node","args":{"id":"ddb","kind":"store","text":"DynamoDB","x":80,"y":500}},
      {"op":"connect","args":{"from":"cf","to":"apigw"}},
      {"op":"connect","args":{"from":"apigw","to":"fn"}},
      {"op":"connect","args":{"from":"fn","to":"ddb"}}]}`,
  },
  // ── 2. a bare array, no wrapper object
  {
    id: 'claude-bare-array',
    model: 'claude-3.5-sonnet', doc: 'blank', expect: 'accept',
    why: 'the whole reply is the ops array with no {"ops":…} wrapper',
    raw: `[{"op":"add_node","args":{"id":"a","kind":"start","text":"Order placed"}},
      {"op":"add_node","args":{"id":"b","kind":"process","text":"Reserve stock"}},
      {"op":"connect","args":{"from":"a","to":"b"}}]`,
  },
  // ── 3. camelCase op names
  {
    id: 'llama-camelcase-ops',
    model: 'llama-3.1-70b', doc: 'blank', expect: 'accept',
    why: 'addNode / connectNodes — the same ops in the casing the model prefers',
    raw: `{"ops":[
      {"op":"addNode","args":{"id":"n1","kind":"start","text":"Received"}},
      {"op":"addNode","args":{"id":"n2","kind":"process","text":"Validate"}},
      {"op":"connectNodes","args":{"from":"n1","to":"n2"}}]}`,
  },
  // ── 4. add_edge / create_node: the names every model reaches for
  {
    id: 'gemini-add-edge',
    model: 'gemini-1.5-pro', doc: 'blank', expect: 'accept',
    why: 'create_node + add_edge — graph vocabulary, not this schema\'s vocabulary',
    raw: `{"ops":[
      {"op":"create_node","args":{"id":"svc","kind":"process","text":"Order Service"}},
      {"op":"create_node","args":{"id":"db","kind":"database","text":"Orders DB"}},
      {"op":"add_edge","args":{"from":"svc","to":"db","label":"writes"}}]}`,
  },
  // ── 5. "arguments" rather than "args" (tool-calling habit)
  {
    id: 'openai-arguments-key',
    model: 'gpt-4-turbo', doc: 'tidy', expect: 'accept',
    why: 'function-calling muscle memory: the payload key is "arguments"',
    raw: `{"ops":[{"op":"update_node","arguments":{"id":"b","text":"Do the thing well"}}]}`,
  },
  // ── 6. connects before adds — a batch, written edges-first
  {
    id: 'deepseek-connects-first',
    model: 'deepseek-v3', doc: 'blank', expect: 'accept',
    why: 'every connect precedes the add_node that declares its endpoints',
    raw: `{"ops":[
      {"op":"connect","args":{"from":"start","to":"pick"}},
      {"op":"connect","args":{"from":"pick","to":"pay"}},
      {"op":"connect","args":{"from":"pay","to":"ship"}},
      {"op":"add_node","args":{"id":"start","kind":"start","text":"Cart"}},
      {"op":"add_node","args":{"id":"pick","kind":"process","text":"Pick items"}},
      {"op":"add_node","args":{"id":"pay","kind":"process","text":"Pay"}},
      {"op":"add_node","args":{"id":"ship","kind":"process","text":"Ship"}}]}`,
  },
  // ── 7. ids with spaces and capitals
  {
    id: 'claude-ids-with-spaces',
    model: 'claude-3-opus', doc: 'blank', expect: 'accept',
    why: 'ids are human labels: "Order Service", "Payment API"',
    raw: `{"ops":[
      {"op":"add_node","args":{"id":"Order Service","kind":"process","text":"Order Service"}},
      {"op":"add_node","args":{"id":"Payment API","kind":"process","text":"Payment API"}},
      {"op":"connect","args":{"from":"Order Service","to":"Payment API","label":"charge"}},
      {"op":"group_nodes","args":{"ids":["Order Service","Payment API"],"text":"Backend"}}]}`,
  },
  // ── 8. numbers as strings
  {
    id: 'mistral-numeric-strings',
    model: 'mistral-large', doc: 'blank', expect: 'accept',
    why: 'coordinates quoted as strings',
    raw: `{"ops":[{"op":"add_node","args":{"id":"q","kind":"queue","text":"Jobs","x":"120","y":"240","w":"200","h":"64"}}]}`,
  },
  // ── 9. unknown extra keys
  {
    id: 'gpt-extra-keys',
    model: 'gpt-4o-mini', doc: 'blank', expect: 'accept',
    why: 'colour/description/shadow keys this schema has never heard of',
    raw: `{"version":1,"reasoning":"a small pipeline","ops":[
      {"op":"add_node","args":{"id":"i","kind":"process","text":"Ingest","color":"#8ab","description":"kinesis","shadow":true}},
      {"op":"add_node","args":{"id":"t","kind":"process","text":"Transform","color":"#8ab"}},
      {"op":"connect","args":{"from":"i","to":"t","arrowhead":"triangle"}}]}`,
  },
  // ── 10. markdown fence + preamble + trailing comma
  {
    id: 'llama-fenced-trailing-comma',
    model: 'llama-3.3-70b', doc: 'tidy', expect: 'accept',
    why: 'prose before the fence, a trailing comma inside it',
    raw: `Sure — here is the plan:

\`\`\`json
{
  "ops": [
    {"op":"add_node","args":{"id":"log","kind":"store","text":"Audit log"}},
    {"op":"connect","args":{"from":"c","to":"log"}},
  ]
}
\`\`\`
Let me know if you'd like it laid out differently.`,
  },
  // ── 11. everyday shape words instead of schema kinds
  {
    id: 'gemini-shape-synonyms',
    model: 'gemini-2.0-flash', doc: 'blank', expect: 'accept',
    why: 'rectangle / diamond / cylinder / oval — flowchart English, not schema English',
    raw: `{"ops":[
      {"op":"add_node","args":{"id":"s","kind":"oval","text":"Start"}},
      {"op":"add_node","args":{"id":"p","kind":"rectangle","text":"Check stock"}},
      {"op":"add_node","args":{"id":"d","kind":"diamond","text":"In stock?"}},
      {"op":"add_node","args":{"id":"db","kind":"cylinder","text":"Inventory"}},
      {"op":"connect","args":{"from":"s","to":"p"}},
      {"op":"connect","args":{"from":"p","to":"d"}},
      {"op":"connect","args":{"from":"d","to":"db","label":"Yes"}}]}`,
  },
  // ── 12. "type" instead of "op", "label" instead of "text"
  {
    id: 'qwen-type-and-label',
    model: 'qwen2.5-72b', doc: 'blank', expect: 'accept',
    why: 'op under "type", node caption under "label", flat args (no "args" at all)',
    raw: `{"ops":[
      {"type":"add_node","id":"a","kind":"process","label":"Fetch telemetry"},
      {"type":"add_node","id":"b","kind":"process","label":"Score model"},
      {"type":"connect","from":"a","to":"b","label":"features"}]}`,
  },
  // ── 13. source/target instead of from/to
  {
    id: 'deepseek-source-target',
    model: 'deepseek-r1:8b', doc: 'tidy', expect: 'accept',
    why: 'edge endpoints named source/target',
    raw: `{"ops":[{"op":"connect","args":{"source":"a","target":"c","label":"skip"}}]}`,
  },
  // ── 14. a plan wrapped one level deeper
  {
    id: 'gpt-nested-plan',
    model: 'gpt-4o', doc: 'blank', expect: 'accept',
    why: 'the ops array is under "plan", the way a schema-ish model nests things',
    raw: `{"plan":{"ops":[
      {"op":"add_node","args":{"id":"x","kind":"process","text":"Retry"}},
      {"op":"auto_layout","args":{}}]}}`,
  },
  // ── 15. singular op names
  {
    id: 'mixtral-singular-names',
    model: 'mixtral-8x22b', doc: 'messy', expect: 'accept',
    why: 'delete_node / style_node written singular',
    raw: `{"ops":[
      {"op":"delete_node","args":{"ids":["n_orphan"]}},
      {"op":"style_node","args":{"ids":["n_start"],"styleKey":"start"}}]}`,
  },
  // ── 16. truncated mid-object (the budget case)
  {
    id: 'r1-truncated-midway',
    model: 'deepseek-r1:8b', doc: 'blank', expect: 'accept',
    why: 'the budget ran out mid-op; four complete ops precede the cut',
    raw: `{"ops":[
      {"op":"add_node","args":{"id":"a","kind":"start","text":"Device publishes"}},
      {"op":"add_node","args":{"id":"b","kind":"process","text":"IoT Core"}},
      {"op":"add_node","args":{"id":"c","kind":"process","text":"Kinesis Firehose"}},
      {"op":"connect","args":{"from":"a","to":"b"}},
      {"op":"add_node","args":{"id":"d","kind":"proces`,
  },
  // ── 17. auto_layout with an algorithm name we do not have
  {
    id: 'gpt-layout-hierarchical',
    model: 'gpt-4o', doc: 'messy', expect: 'accept',
    why: 'algorithm "hierarchical" and direction "TB" — graphviz words',
    raw: `{"ops":[{"op":"auto_layout","args":{"algorithm":"hierarchical","direction":"TB","nodeGap":40}}]}`,
  },
  // ── 18. one unusable op inside a plan that is otherwise fine
  {
    id: 'claude-unknown-stylekey',
    model: 'claude-3.5-haiku', doc: 'messy', expect: 'accept',
    why: 'styleKey "danger" is in no theme — it must not take the rename down with it',
    raw: `{"note":"Highlight the orphan and rename it.","ops":[
      {"op":"style_nodes","args":{"ids":["n_orphan"],"styleKey":"danger"}},
      {"op":"update_node","args":{"id":"n_orphan","text":"Legacy retry path (unused)"}}]}`,
  },
  // ── 19. an op list wrapped in "actions", each with a "name"
  {
    id: 'gemini-actions-name',
    model: 'gemini-1.5-flash', doc: 'blank', expect: 'accept',
    why: 'the array key is "actions" and the op key is "name"',
    raw: `{"actions":[
      {"name":"add_node","args":{"id":"r","kind":"process","text":"Rate limiter"}},
      {"name":"add_node","args":{"id":"u","kind":"process","text":"Upstream"}},
      {"name":"link","args":{"from":"r","to":"u"}}]}`,
  },
  // ── 20. set_parent / group vocabulary drift
  {
    id: 'llama-container-drift',
    model: 'llama-3.1-8b', doc: 'blank', expect: 'accept',
    why: 'group / add_group and a container kind "container"',
    raw: `{"ops":[
      {"op":"add_node","args":{"id":"w1","kind":"process","text":"Worker 1"}},
      {"op":"add_node","args":{"id":"w2","kind":"process","text":"Worker 2"}},
      {"op":"group","args":{"ids":["w1","w2"],"kind":"container","text":"Worker pool"}}]}`,
  },

  // ── the ones that must keep failing ───────────────────────────
  {
    id: 'reject-hallucinated-target',
    model: 'gpt-4o', doc: 'tidy', expect: 'reject',
    why: 'connects to "n_payments", which is in neither the document nor the plan',
    raw: `{"ops":[{"op":"connect","args":{"from":"a","to":"n_payments"}}]}`,
  },
  {
    id: 'reject-unnamed-delete',
    model: 'llama-3.1-70b', doc: 'tidy', expect: 'reject',
    why: 'deletes ids that do not exist — a delete must name real shapes',
    raw: `{"ops":[{"op":"delete_nodes","args":{"ids":["zzz","qqq"]}}]}`,
  },
  {
    id: 'reject-self-loop',
    model: 'mistral-large', doc: 'tidy', expect: 'reject',
    why: 'an edge from a node to itself is not a connection anyone asked for',
    raw: `{"ops":[{"op":"connect","args":{"from":"b","to":"b","label":"loop"}}]}`,
  },
];

/**
 * The captured Ollama reply behind the icon report — qwen2.5-coder, 926
 * tokens, complete and well-formed JSON, reconstructed verbatim from the
 * user's stream.
 *
 * It is kept *out* of `CORPUS` on purpose: `CORPUS` scores acceptance, and
 * this plan was always accepted. What it measures is different and is the
 * whole of the report — nine `kind:"icon"` nodes that each named their AWS
 * service in `styleKey`, and got **0 icons** for it. See
 * tests/aiIconRouting.test.mjs.
 */
export const OLLAMA_ICON_PLAN = `{"ops":[
 {"op":"add_node","args":{"id":"n_ai39xk5g","kind":"icon","text":"S3","body":"","x":100,"y":240,"w":92,"h":92,"styleKey":"aws-s3","badge":"Ingestion"}},
 {"op":"add_node","args":{"id":"n_ai40yj6h","kind":"icon","text":"Lambda","body":"","x":260,"y":240,"w":92,"h":92,"styleKey":"aws-lambda","badge":"Process"}},
 {"op":"add_node","args":{"id":"n_ai41zk7i","kind":"icon","text":"DynamoDB","body":"","x":420,"y":240,"w":92,"h":92,"styleKey":"aws-dynamodb","badge":"Store Data"}},
 {"op":"add_node","args":{"id":"n_ai42al8j","kind":"icon","text":"API Gateway","body":"","x":100,"y":400,"w":92,"h":92,"styleKey":"aws-api-gateway","badge":"Expose"}},
 {"op":"add_node","args":{"id":"n_ai43bm9k","kind":"icon","text":"SNS","body":"","x":260,"y":400,"w":92,"h":92,"styleKey":"aws-sns","badge":"Notify"}},
 {"op":"add_node","args":{"id":"n_ai44cn0l","kind":"icon","text":"SQS","body":"","x":420,"y":400,"w":92,"h":92,"styleKey":"aws-sqs","badge":"Queue"}},
 {"op":"add_node","args":{"id":"n_ai45do1m","kind":"icon","text":"Kinesis","body":"","x":100,"y":560,"w":92,"h":92,"styleKey":"aws-kinesis","badge":"Stream"}},
 {"op":"add_node","args":{"id":"n_ai46ep2n","kind":"icon","text":"EKS","body":"","x":260,"y":560,"w":92,"h":92,"styleKey":"aws-eks","badge":"Containers"}},
 {"op":"add_node","args":{"id":"n_ai47fq3o","kind":"icon","text":"RDS","body":"","x":420,"y":560,"w":92,"h":92,"styleKey":"aws-rds","badge":"Relational"}},
 {"op":"connect","args":{"from":"n_ai39xk5g","to":"n_ai40yj6h","label":"Ingest","styleKey":"aws-flow-arrow"}},
 {"op":"connect","args":{"from":"n_ai40yj6h","to":"n_ai41zk7i","label":"Write","styleKey":"aws-flow-arrow"}},
 {"op":"connect","args":{"from":"n_ai42al8j","to":"n_ai40yj6h","label":"Invoke","styleKey":"aws-flow-arrow"}},
 {"op":"connect","args":{"from":"n_ai40yj6h","to":"n_ai43bm9k","label":"Publish","styleKey":"aws-flow-arrow"}},
 {"op":"connect","args":{"from":"n_ai43bm9k","to":"n_ai44cn0l","label":"Fan out","styleKey":"aws-flow-arrow"}},
 {"op":"connect","args":{"from":"n_ai45do1m","to":"n_ai40yj6h","label":"Stream","styleKey":"aws-flow-arrow"}},
 {"op":"connect","args":{"from":"n_ai44cn0l","to":"n_ai46ep2n","label":"Consume","styleKey":"aws-flow-arrow"}},
 {"op":"connect","args":{"from":"n_ai46ep2n","to":"n_ai47fq3o","label":"Persist","styleKey":"aws-flow-arrow"}}
], "note":"Diagram showing a detailed AWS Serverless architecture from ingestion to output."}`;

/** Run the corpus through extract → validate. Returns per-case outcomes. */
export function measure(corpus = CORPUS) {
  return corpus.map((c) => {
    const doc = docFor(c.doc);
    const parsed = extractJson(c.raw);
    const check = parsed === undefined
      ? { ok: false, errors: [{ path: 'json', message: 'no JSON in the reply' }], warnings: [] }
      : validatePlan(doc, parsed);
    const accepted = check.ok === true;
    return {
      ...c, accepted, correct: accepted === (c.expect === 'accept'),
      ops: check.ok ? check.ops : [],
      errors: check.ok ? [] : check.errors.map((e) => `${e.path}: ${e.message}`),
      warnings: check.warnings.map((w) => `${w.path}: ${w.message}`),
    };
  });
}

export const rate = (rows) => rows.filter((r) => r.correct).length / rows.length;
