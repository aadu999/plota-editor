# Landing page showcase images

`public/landing/*.webp` (except `mcp-viewer.webp`) are real outputs of the
`plota` CLI from this repository, rendered from the inputs in this folder.
No customer content: the deck and the CSVs are made-up sample data, and the
AWS diagram is `tests/fixtures/repos/tf-aws-serverless`.

From `plota/` (OUT is any scratch folder):

```bash
npm run cli -- chart scripts/landing-assets/rev.csv --type bar --preset bold --title "Q4 was the best quarter yet" --unit '$M' --highlight Q4 --mark max -o $OUT/chart/bold.svg
npm run cli -- chart scripts/landing-assets/users.csv --type line --preset editorial --title "API calls overtook mobile in May" --highlight API -o $OUT/chart/editorial.svg
npm run cli -- chart scripts/landing-assets/slope.csv --type slope --preset minimal --title "Incident hours fell in three teams" --highlight Platform,Mobile -o $OUT/chart/minimal.svg
npm run cli -- chart scripts/landing-assets/funnel.csv --type funnel --preset clean --title "Onboarding funnel" -o $OUT/chart/clean.svg
npm run cli -- analyze tests/fixtures/repos/tf-aws-serverless -o $OUT/aws --format svg
for t in midnight studio paper; do npm run cli -- deck scripts/landing-assets/deck.json --theme $t -o $OUT/deck/$t.html; done
```

Then rasterise: each chart SVG and `aws/cloud-aws.svg` with sharp at 2x
(`sharp(svg, { density: 192 })` for charts, 144 for the AWS diagram) to
`<name>.png` next to it; the slides with `node scripts/landing-assets/shot-deck.cjs $OUT/deck`
(Playwright, one PNG per slide); and finally `node scripts/landing-assets/to-webp.cjs $OUT public/landing`
(WebP q80, the sizes the page declares). Budget: each image under 90 KB, all
of them lazy-loaded.

`public/og-image.png` (1200x630) is a screenshot of a small HTML composition of
three of these images and the headline.
