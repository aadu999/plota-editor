# Document images

A picture pack that sits beside the editable figures in `src/figures/`: each
entry is a picture exactly as its source document renders it, so the original
can be placed next to its redraw.

The pack ships empty. `manifest.ts` lists the pictures (`figures: []` today) and
`index.ts` loads each one on demand from `/docfigures/<file>`; with an empty
manifest nothing is fetched and the figure browser shows no document pictures.

| file | what it is |
| --- | --- |
| `manifest.ts` | one entry per picture: caption, sizes, inline thumbnail, link to its editable twin |
| `types.ts` | the manifest's shape |
| `index.ts` | resolves the media URLs and loads pixels on demand |
| `place.ts` | places a picture on the canvas, and jumps to its editable twin |

To ship a pack, add the pictures under `public/docfigures/` and their entries to
`manifest.ts`. Only add material you are free to publish: everything listed here
is served by the public site.
