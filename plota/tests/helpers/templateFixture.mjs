// A synthetic, committable PowerPoint template: a small deck written by the PPTX writer.
// The importer reads it like any .pptx (masters, layouts, sample slides).
import { buildDeck } from '../../src/present/index.ts';
import { exportPptx } from '../../src/present/pptx/write/index.ts';

export { buildDeck };

export const FIXTURE_SPEC = {
  meta: { title: 'Northwind Brand' },
  slides: [
    { layout: 'cover', title: 'Northwind Brand', subtitle: 'Template' },
    { layout: 'bullets', title: 'Agenda', points: ['One', 'Two', 'Three'] },
    { layout: 'section', number: '01', title: 'Part one' },
    { layout: 'closing', title: 'Thank you' },
  ],
};

export async function exportPptxForTest() {
  const { file } = buildDeck(FIXTURE_SPEC, { theme: 'ember' });
  const { bytes } = await exportPptx(file, { now: new Date(0) });
  return bytes;
}
