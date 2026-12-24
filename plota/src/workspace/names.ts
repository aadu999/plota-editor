/**
 * Turning a diagram title into a filename somebody can find in a file manager.
 *
 * The folder a user picks is *theirs*: they will open it in Finder or Explorer,
 * sync it, put it in git, e-mail one of the files. So a saved diagram is
 * `Plant overview.json`, not `d_8Kf2.json`. Everything here is pure — the rules
 * are the part that is easy to get subtly wrong, so they are the part that is
 * unit-tested.
 */

export const DIAGRAM_EXT = '.json';

/** Characters no mainstream filesystem will accept in a name. */
const ILLEGAL = /[<>:"/\\|?*]/g;

/** Control characters are illegal too, and are dropped rather than replaced. */
const printable = (s: string): string =>
  [...s].filter((c) => c.codePointAt(0)! >= 0x20 && c.codePointAt(0) !== 0x7f).join('');

/** Windows still refuses these, with or without an extension. */
const RESERVED = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);

export const FALLBACK_TITLE = 'Untitled diagram';
const MAX_STEM = 80;

/** The filename stem for a diagram title — no extension, safe everywhere. */
export function safeStem(title: string): string {
  let stem = printable(String(title ?? ''))
    .replace(ILLEGAL, '-')
    .replace(/\s+/g, ' ')
    .trim()
    // a leading dot hides the file on Unix and confuses the extension check
    .replace(/^\.+/, '')
    .trim();
  if (stem.length > MAX_STEM) stem = stem.slice(0, MAX_STEM).trim();
  // trailing dots and spaces are silently dropped by Windows — do it ourselves
  // so what we ask for and what appears in the folder are the same name
  stem = stem.replace(/[. ]+$/, '');
  if (!stem) return FALLBACK_TITLE;
  if (RESERVED.has(stem.toLowerCase())) return `${stem}-diagram`;
  return stem;
}

/** `"Plant overview"` → `"Plant overview.json"`. Idempotent. */
export function diagramFileName(title: string): string {
  return `${safeStem(stripExt(title))}${DIAGRAM_EXT}`;
}

/** Drop a trailing `.json`, whatever its case. */
export function stripExt(name: string): string {
  return String(name ?? '').replace(/\.json$/i, '');
}

/** The title a workspace list shows for a file on disk. */
export function titleFromFileName(name: string): string {
  return stripExt(name).trim() || FALLBACK_TITLE;
}

/** Is this an entry the workspace should list? */
export function isDiagramFileName(name: string): boolean {
  if (!name || name.startsWith('.')) return false;
  return /\.json$/i.test(name);
}

const lower = (s: string): string => s.toLowerCase();

/**
 * Titles that mean "nobody has named this yet".
 *
 * `emptyDoc`, `newDocument`, the deserialiser's fallback and the export dialog
 * all settle on `'Untitled diagram'`; `emptyDiagram` uses `'Pasted diagram'`
 * and the Mermaid reader `'Imported flowchart'` when the source named nothing.
 * None of those is a name a person chose, which is the only thing
 * `adoptDeclaredTitle` needs to know.
 */
const UNNAMED = new Set([
  FALLBACK_TITLE, 'Pasted diagram', 'Imported flowchart', 'Imported sequence',
  'Imported diagram', 'Imported Architecture Diagram', 'Pasted SVG',
].map(lower));

/** Has anyone actually named this document? */
export const isUnnamed = (title: string | undefined): boolean =>
  !title || !title.trim() || UNNAMED.has(lower(title.trim()));

/**
 * The mark that says a title arrived with a paste rather than being chosen.
 *
 * This is the whole of the difference between the two rules below. Without it
 * there is no way to tell "Untitled diagram, nobody cared" from "Parcel
 * Delivery, which I typed" from "Parcel Delivery, which the last paste
 * decided" — and the third has to behave like the first.
 */
const FROM_IMPORT = 'titleFromImport';

/**
 * Let arriving content name a sheet, unless a person named it.
 *
 * Mermaid front matter carries `title:`, the reader has always parsed it into
 * `doc.title`, and the paste path threw it away — pasting
 * `---\ntitle: User authentication flow\n---` onto a blank canvas left the page
 * called "Untitled diagram".
 *
 * The first version of this was a plain first-to-speak rule: name a sheet
 * nobody has named, and never rename. That was too strict by exactly one case,
 * which was reported straight away — "the title updates only once; if I paste
 * something else with a title it doesn't get updated". Quite right. A title a
 * *previous paste* chose is not somebody's work, it is the last import's
 * guess, and the next import's guess should replace it. A title a person typed
 * is theirs and is never overwritten.
 *
 * So: adopt when the sheet is unnamed, or when the name it carries is one this
 * function put there. `clearImportedTitle` is what makes the second half true —
 * the moment a person edits the title, the mark goes and the name is theirs.
 *
 * Returns whether it took effect, which is the part worth asserting.
 */
export function adoptDeclaredTitle(
  target: { title?: string; kicker?: string; meta?: Record<string, unknown> },
  arriving: { title?: string; kicker?: string } | undefined,
): boolean {
  const name = arriving?.title?.trim();
  if (!name || isUnnamed(name)) return false;
  const ours = target.meta?.[FROM_IMPORT] === true;
  if (!isUnnamed(target.title) && !ours) return false;
  target.title = name;
  if (!target.kicker || ours) {
    target.kicker = arriving?.kicker?.trim() || name;
  }
  target.meta = { ...(target.meta ?? {}), [FROM_IMPORT]: true };
  return true;
}

/**
 * This name is a person's now.
 *
 * Called from every path that edits the title by hand — the toolbar field, the
 * Inspector, the export dialog's document details. Forgetting one of them
 * would mean a paste silently overwriting something somebody typed, which is
 * the failure the whole rule exists to prevent, so they all go through the
 * store's `setTitle` / `setDocMeta`.
 */
export function clearImportedTitle(target: { meta?: Record<string, unknown> }): void {
  if (!target.meta || target.meta[FROM_IMPORT] === undefined) return;
  const next = { ...target.meta };
  delete next[FROM_IMPORT];
  target.meta = next;
}

/**
 * A name that is free in `existing`, comparing case-insensitively because
 * macOS and Windows do. `Plant overview.json` becomes `Plant overview 2.json`,
 * then `… 3`, and so on — the same convention every desktop file manager uses.
 *
 * Pass `allow` to keep one name usable (saving over the file you already have
 * open must not turn into `… 2.json`).
 */
export function uniqueFileName(name: string, existing: Iterable<string>, allow?: string): string {
  const taken = new Set<string>();
  for (const e of existing) taken.add(lower(e));
  if (allow) taken.delete(lower(allow));
  if (!taken.has(lower(name))) return name;

  const stem = stripExt(name);
  // "Plan 2" → base "Plan", start counting at 3
  const m = /^(.*?)[ ]([2-9]\d*)$/.exec(stem);
  const base = m ? m[1] : stem;
  let n = m ? Number(m[2]) + 1 : 2;
  for (; n < 10_000; n += 1) {
    const candidate = `${base} ${n}${DIAGRAM_EXT}`;
    if (!taken.has(lower(candidate))) return candidate;
  }
  return `${base} ${Date.now()}${DIAGRAM_EXT}`;
}
