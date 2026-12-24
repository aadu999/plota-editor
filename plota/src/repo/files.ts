/**
 * The files an analysis reads: a path list and a reader. `scanDirectory`
 * (./scan.ts, Node only) fills one from disk; `memoryFiles` from a map, so
 * the analyzer is a pure function of its input (tests, the browser, and an
 * MCP client that sends file excerpts instead of a path).
 */
export interface RepoFiles {
  /** repository-relative paths, forward slashes, sorted */
  paths: string[];
  read(path: string): string | undefined;
  /** bytes read, files left out (too large, binary, ignored) */
  stats?: { bytes: number; skipped: number };
}

export function memoryFiles(files: Record<string, string> | { path: string; content: string }[]): RepoFiles {
  const map = new Map<string, string>(Array.isArray(files) ? files.map((f) => [norm(f.path), f.content]) : Object.entries(files).map(([p, c]) => [norm(p), c]));
  let bytes = 0;
  for (const c of map.values()) bytes += c.length;
  return { paths: [...map.keys()].sort(), read: (p) => map.get(norm(p)), stats: { bytes, skipped: 0 } };
}

const norm = (p: string): string => p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');

/** 1-based line of a character offset. */
export function lineAt(text: string, index: number): number {
  let n = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

/** 1-based line of the first match of `re` (or of a literal), or undefined. */
export function lineOf(text: string, needle: RegExp | string, from = 0): number | undefined {
  if (typeof needle === 'string') {
    const i = text.indexOf(needle, from);
    return i < 0 ? undefined : lineAt(text, i);
  }
  const re = new RegExp(needle.source, needle.flags.replace('g', ''));
  const m = re.exec(text.slice(from));
  return m ? lineAt(text, from + m.index) : undefined;
}

export const dirOf = (p: string): string => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
export const baseOf = (p: string): string => p.slice(p.lastIndexOf('/') + 1);
export const extOf = (p: string): string => {
  const b = baseOf(p);
  const i = b.lastIndexOf('.');
  return i > 0 ? b.slice(i + 1).toLowerCase() : '';
};

/** Join and normalise `a/b/../c` (no leading slash). */
export function joinPath(dir: string, rel: string): string {
  const out: string[] = [];
  for (const part of `${dir}/${rel}`.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}
