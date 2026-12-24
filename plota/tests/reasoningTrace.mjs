/**
 * The user's own trace, reconstructed as a fixture.
 *
 * Reported: `deepseek-r1:8b`, prompt
 *   "a machine learning pipeline on aws which ingest data from aircraft
 *    devices and then creates prediction of models and displays the dashboard"
 *
 * The panel showed "thought 2364 words of reasoning (not the answer)" and the
 * captured reasoning ended mid-sentence on `"Labels are 2"` — the model was
 * reciting the system prompt's own rule ("Labels are 2-6 words") when the
 * generation stopped, i.e. it hit `num_predict`, not a stop token.
 *
 * The two properties that matter, and which this fixture reproduces exactly:
 *
 *   1. the reasoning contains a COMPLETE plan, in prose — six ids with labels,
 *      coordinates and connections — and no JSON anywhere;
 *   2. it is TRUNCATED: it ends mid-word, with nothing in `message.content`.
 *
 * The filler is deliberately the sort of circular re-checking these models
 * actually emit, padded to the reported word count so the token budget the
 * transport sends is measured against a realistic length rather than a guess.
 */

const PLAN_PROSE = `
Okay, let me work out what shapes this needs. The user wants a machine learning
pipeline on AWS. Data is ingested from aircraft devices, models make
predictions, and a dashboard displays the result.

So the nodes are:
id1: Aircraft Data Source, at (100, 100)
id2: Data Quality Check, below id1, at (100, 260)
id3: Train ML Model, at (100, 420)
id4: Reprocess Data, at (360, 260)
id5: ML Prediction, at (100, 580)
id6: Dashboard Display, at (100, 740)

Now the connections. From id1 to id2, because the raw telemetry has to be
checked before anything else. From id2 to id3 with the label "Valid". From id2
to id4 with the label "Invalid". From id4 back to id1, so bad batches are
re-ingested. From id3 to id5. From id5 to id6.
`;

const FILLER_PARAGRAPHS = [
  `Wait. Should the data quality check be a decision shape? It has two outgoing
   branches, one for valid records and one for invalid ones, so yes, id2 has to
   be a decision and both of its branches need labels.`,
  `Let me reconsider the ingest side. Aircraft devices publish telemetry, so
   there could be an IoT gateway in front of the source, but the user did not
   name one explicitly and I should prefer the smallest plan that satisfies the
   request, so I will leave id1 as the single source of data.`,
  `Positions: id1 at the top, id2 under it, then id3, id5 and id6 down the same
   column at a hundred and sixty pixel pitch, with id4 off to the right of id2
   so the reprocess branch does not cross the main spine of the diagram.`,
  `Do I need a start terminator? The request describes a pipeline, not a
   procedure with a beginning and an end, so a terminator would be noise. The
   aircraft data source is already the beginning.`,
  `What about the dashboard? Displays the dashboard, the user said. That is one
   node, id6, fed from the prediction step. I could also feed it from the
   training step for model metrics, but that is an assumption and I should not
   invent an edge the request does not ask for.`,
  `Checking the ids again: id1 source, id2 quality check, id3 train, id4
   reprocess, id5 predict, id6 dashboard. Six nodes. Six connections. That
   matches the description and nothing is orphaned.`,
  `The rules say to place new shapes with explicit x and y clear of existing
   ones. The document listing is empty, so every coordinate is free and the
   column layout above is safe.`,
  `Should the reprocess step loop back to id1 or to id2? Back to id1 means the
   data is ingested again from the source, which is what reprocessing means
   here, so id4 to id1 is right.`,
  `Let me double-check the labels. Aircraft Data Source is four words. Data
   Quality Check is three. Train ML Model is three. Reprocess Data is two. ML
   Prediction is two. Dashboard Display is two. All within range.`,
  `Each outgoing edge from id2 should have a label.`,
];

/** Pad with realistic re-checking until the trace is about `words` long. */
function build(words = 2364) {
  const parts = [PLAN_PROSE.trim()];
  const count = (s) => s.trim().split(/\s+/).filter(Boolean).length;
  let total = count(parts[0]);
  let i = 0;
  while (total < words - 40) {
    const p = FILLER_PARAGRAPHS[i % FILLER_PARAGRAPHS.length].replace(/\s+/g, ' ').trim();
    parts.push(p);
    total += count(p);
    i++;
  }
  // The tail the user pasted, cut off exactly where the daemon stopped.
  parts.push('Each outgoing edge from id2 should have a label.\n\nLabels are 2');
  return parts.join('\n\n');
}

/** ~2364 words of chain of thought, ending mid-sentence on "Labels are 2". */
export const TRUNCATED_REASONING = build();

export const USER_PROMPT =
  'a machine learning pipeline on aws which ingest data from aircraft devices ' +
  'and then creates prediction of models and displays the dashboard';

export const wordCount = (s) => s.trim().split(/\s+/).filter(Boolean).length;
