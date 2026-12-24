/**
 * A shape's font with a fallback: a family the viewer doesn't have (a
 * PowerPoint template's Calibri on Linux, a theme's Segoe UI on a Mac) must
 * fall back to a font of the same kind, not to the browser's default serif.
 * A family that is already a stack is left alone. Single quotes, so the
 * result is safe inside a double-quoted SVG attribute.
 */
const SERIF = /\b(serif|times|georgia|garamond|cambria|book antiqua|palatino|baskerville|caslon|didot|bodoni)\b/i;
const MONO = /\b(mono|code|consolas|courier|menlo)\b/i;
/** metric-compatible open fonts for the usual Office families */
const ALIAS: Array<[RegExp, string]> = [[/^calibri/i, 'Carlito'], [/^cambria/i, 'Caladea'], [/^arial\b/i, 'Liberation Sans']];

/** Is the first family of a font (or stack) a monospaced face? */
export function isMonoFamily(family: string | undefined): boolean {
  const first = family?.split(',')[0]?.trim().replace(/^["']|["']$/g, '') ?? '';
  return /^(ui-)?monospace$/i.test(first) || MONO.test(first);
}

export function fontStack(family: string | undefined): string | undefined {
  if (!family) return family;
  const f = family.trim();
  if (!f || f.includes(',') || /^(serif|sans-serif|monospace|system-ui|cursive|fantasy)$/i.test(f)) return f;
  const name = f.replace(/^["']|["']$/g, '');
  const q = (n: string) => (/[^\w-]/.test(n) ? `'${n}'` : n);
  const alias = ALIAS.find(([re]) => re.test(name))?.[1];
  const tail = MONO.test(name) ? 'ui-monospace, Menlo, Consolas, monospace'
    : SERIF.test(name) && !/sans/i.test(name) ? 'Georgia, serif'
    : "'Segoe UI', Inter, system-ui, sans-serif";
  return [q(name), alias && q(alias), tail].filter(Boolean).join(', ');
}
