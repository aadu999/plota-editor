/**
 * Is the bundled figure pack present?
 *
 * A figure pack — document pictures, their manifest entries, and editable
 * vector rebuilds in `src/figures/*.json` — is not part of this repository;
 * see src/docFigures/README.md.
 *
 * Six tests assert properties of that pack: it never opts into auto-page, it
 * carries no border markup, its connectors are node-bound rather than free
 * points, clearing the paint restores it byte for byte. Those are real guards
 * and worth keeping — but with no pack on disk they were failing for the one
 * reason that says nothing about the code, and a suite with six permanent
 * failures is a suite people stop reading.
 *
 * So they skip when the pack is absent and run in full when it is there. The
 * skip names the command that would produce it, so the reason is never a
 * mystery.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The editable vector figures, keyed by slug — empty when never generated. */
export const VECTOR_INDEX = (() => {
  const p = path.join(ROOT, 'src/figures/_index.json');
  if (!existsSync(p)) return [];
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
})();

/** Vector figure JSONs actually sitting in src/figures. */
export const VECTOR_FILES = (() => {
  const dir = path.join(ROOT, 'src/figures');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.json') && f !== '_index.json');
})();

/**
 * The document pack is the `figNN-*` set. Other bundled figures (e.g. the
 * `order-fraud-mesh` showcase starter) can live beside it in `src/figures`
 * without implying the customer-document pack was generated, so presence is
 * keyed on the pack's own naming rather than on "any figure at all".
 */
const DOC_PACK_SLUG = /^fig\d+-/;

/** Only the document pack's own index entries (showcase figures excluded). */
export const DOC_VECTOR_INDEX = VECTOR_INDEX.filter((e) => DOC_PACK_SLUG.test(String(e?.slug ?? '')));

export const FIGURE_PACK_PRESENT =
  DOC_VECTOR_INDEX.length > 0 &&
  VECTOR_FILES.some((f) => DOC_PACK_SLUG.test(f));

/** Pass as the second argument to `test()`; falsy when the pack is there. */
export const SKIP_WITHOUT_PACK = FIGURE_PACK_PRESENT
  ? false
  : 'the bundled figure pack is not in this repository — see src/docFigures/README.md';

/** Read one vector figure by slug. Only call this when the pack is present. */
export const readFigure = (slug) =>
  JSON.parse(readFileSync(path.join(ROOT, 'src/figures', `${slug}.json`), 'utf8'));
