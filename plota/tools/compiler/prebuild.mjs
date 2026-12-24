// A0 PR 8.1: the review set as the import draws it *before* the composition optimizer — the
// finishing bounded exactly as when the optimizer runs (a family list is installed that proposes
// nothing, so `compositionActive()` holds and `composeDoc` returns the drawing as it came). This is
// the start state every structural move and search variant is measured from (experiment C,
// `tools/compiler/compose.mjs <out> <families>`): the shipped optimizer is the five families of
// PRs 6.3–6.7 on exactly these documents.
//
//   ROOT=$PWD node --import ./tests/resolve.mjs tools/compiler/prebuild.mjs <out> [id …]
const ROOT = process.env.ROOT ?? decodeURIComponent(new URL('../..', import.meta.url).pathname).replace(/\/$/, '');
process.env.ROOT = ROOT;
const { setComposition } = await import(ROOT + '/src/layout/compiler/moves/compose.ts');
setComposition([{ kind: 'translate', *propose() {} }]);
await import(ROOT + '/tools/review/collect.mjs');
