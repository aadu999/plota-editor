/**
 * Read a repository from disk into `RepoFiles` (Node only: the CLI and the
 * MCP server over stdio). Respects `.gitignore` files (root and nested),
 * always skips dependency/build folders, and caps file size, file count and
 * total bytes so a monorepo cannot run the analysis out of memory.
 *
 * Only files an analyzer reads are loaded (source, manifests, IaC, schemas,
 * CI); everything else is counted for the language summary and left on disk.
 */
import { readdirSync, readFileSync, lstatSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { RepoFiles } from './files.ts';
import { extOf, baseOf } from './files.ts';

export interface ScanOptions {
  /** largest file read, bytes (default 512 KB) */
  maxFileBytes?: number;
  /** most files read (default 20 000) */
  maxFiles?: number;
  /** most bytes read in all (default 48 MB) */
  maxTotalBytes?: number;
}

/** Folders never worth reading, whatever .gitignore says. */
export const SKIP_DIRS = new Set([
  'node_modules', 'vendor', 'dist', 'build', 'out', 'target', 'coverage', '.git', '.hg', '.svn',
  '.next', '.nuxt', '.svelte-kit', '.turbo', '.cache', '.parcel-cache', '__pycache__', '.venv', 'venv',
  '.tox', '.mypy_cache', '.pytest_cache', '.terraform', '.serverless', 'cdk.out', '.aws-sam', 'bower_components',
  '.idea', '.vscode', '.gradle', 'Pods', 'DerivedData', '.dart_tool', 'site-packages', '.claude',
]);

/** Hidden folders that do hold something an analyzer reads. */
const KEEP_HIDDEN = new Set(['.github', '.gitlab', '.circleci', '.devcontainer']);

const READ_EXT = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'go', 'rs', 'java', 'kt', 'cs', 'rb', 'php', 'scala', 'swift',
  'json', 'yaml', 'yml', 'toml', 'tf', 'hcl', 'bicep', 'sql', 'prisma', 'xml', 'gradle', 'mod', 'cfg', 'ini', 'graphql', 'proto',
]);
const READ_NAMES = new Set(['wrangler.toml', 'vercel.json', 'netlify.toml', 'fly.toml', 'render.yaml', 'app.yaml', 'dockerfile', 'containerfile', 'makefile', 'procfile', 'gemfile', 'requirements.txt', 'pipfile', '.gitlab-ci.yml', 'readme.md', 'go.mod', 'cargo.toml', 'pom.xml']);
const SKIP_NAMES = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'poetry.lock', 'cargo.lock', 'composer.lock', 'gemfile.lock', 'go.sum', 'bun.lockb']);

interface Rule { test: (rel: string) => boolean; negate: boolean; dirOnly: boolean }

/** One step of a pattern: a character test, or a run of characters. */
type Step = { one: (c: string) => boolean } | { run: 'name' | 'any' } | { dirs: true } | { inDirs: true };

function steps(glob: string): Step[] {
  const out: Step[] = [];
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] !== '*') out.push({ run: 'name' });
      else if (glob[i + 2] === '/') { out.push({ dirs: true }, { inDirs: true }); i += 2; }
      else { out.push({ run: 'any' }); i += 1; }
    } else if (c === '?') out.push({ one: (x) => x !== '/' });
    else {
      const end = c === '[' ? glob.indexOf(']', i + 1) : -1;
      let cls: RegExp | undefined;
      if (end > 0) try { cls = new RegExp(`^${glob.slice(i, end + 1).replace(/^\[!/, '[^')}$`); } catch { /* read as plain characters */ }
      if (cls) { const re = cls; out.push({ one: (x) => re.test(x) }); i = end; } else out.push({ one: (x) => x === c });
    }
  }
  return out;
}

/**
 * Does the pattern match the path, or a folder above it? Walks every possibility
 * at once, so the cost is pattern length × path length: a regular expression
 * made from a hostile `.gitignore` (`*a*a*a…`) can take minutes on one name.
 */
function globMatch(pattern: Step[], path: string): boolean {
  const n = pattern.length;
  let at = new Uint8Array(n + 1);
  const enter = (set: Uint8Array, p: number): void => {
    if (set[p]) return;
    set[p] = 1;
    const s = pattern[p];
    if (!s) return;
    if ('run' in s) enter(set, p + 1);
    else if ('dirs' in s) { enter(set, p + 1); enter(set, p + 2); }
  };
  enter(at, 0);
  for (const c of path) {
    if (at[n] && c === '/') return true;
    const next = new Uint8Array(n + 1);
    for (let p = 0; p < n; p++) {
      if (!at[p]) continue;
      const s = pattern[p];
      if ('one' in s) { if (s.one(c)) enter(next, p + 1); }
      else if ('run' in s) { if (s.run === 'any' || c !== '/') enter(next, p); }
      else if ('inDirs' in s) { enter(next, p); if (c === '/') enter(next, p + 1); }
    }
    at = next;
  }
  return !!at[n];
}

/** `.gitignore` lines (relative to `base`) as rules on repository-relative paths. */
export function gitignoreRules(text: string, base: string): Rule[] {
  const rules: Rule[] = [];
  for (let line of text.split(/\r?\n/)) {
    line = line.replace(/\s+$/, '');
    if (!line || line.startsWith('#')) continue;
    let negate = false;
    if (line.startsWith('!')) { negate = true; line = line.slice(1); }
    const dirOnly = line.endsWith('/');
    if (dirOnly) line = line.slice(0, -1);
    const anchored = line.startsWith('/') || line.slice(0, -1).includes('/');
    line = line.replace(/^\//, '');
    if (line.length > 1000) continue;
    const prefix = base ? `${base}/` : '';
    const pattern = steps(`${anchored ? '' : '**/'}${line}`);
    rules.push({ test: (rel) => rel.startsWith(prefix) && globMatch(pattern, rel.slice(prefix.length)), negate, dirOnly });
  }
  return rules;
}

function ignored(rel: string, isDir: boolean, rules: Rule[]): boolean {
  let out = false;
  for (const r of rules) {
    // a `dir/` rule names folders; files under an ignored folder are never reached
    if (r.dirOnly && !isDir) continue;
    if (r.test(rel)) out = !r.negate;
  }
  return out;
}

export interface ScanResult extends RepoFiles {
  /** every file seen (read or not), for the language summary */
  allPaths: string[];
}

export function scanDirectory(root: string, o: ScanOptions = {}): ScanResult {
  const maxFileBytes = o.maxFileBytes ?? 512 * 1024;
  const maxFiles = o.maxFiles ?? 20000;
  const maxTotal = o.maxTotalBytes ?? 48 * 1024 * 1024;
  const content = new Map<string, string>();
  const all: string[] = [];
  let bytes = 0;
  let skipped = 0;
  let seen = 0;
  let dirs = 0;

  // Symlinks are never followed (lstat): a repository under analysis may be
  // untrusted, and a link can point outside it (its files would feed the
  // model) or loop (d/a -> .., d/b -> .. grows exponentially).
  const walk = (abs: string, rel: string, rules: Rule[], depth = 0): void => {
    if (depth > 64 || ++dirs > maxFiles * 4) { skipped++; return; }
    let local = rules;
    const gi = join(abs, '.gitignore');
    if (existsSync(gi) && lstatSync(gi).isFile()) {
      try { local = [...rules, ...gitignoreRules(readFileSync(gi, 'utf8'), rel)]; } catch { /* unreadable: ignore it */ }
    }
    let names: string[];
    try { names = readdirSync(abs).sort(); } catch { return; }
    for (const name of names) {
      if (seen > maxFiles * 5) { skipped++; continue; }
      const childRel = rel ? `${rel}/${name}` : name;
      const childAbs = join(abs, name);
      let st;
      try { st = lstatSync(childAbs); } catch { continue; }
      if (st.isSymbolicLink()) { skipped++; continue; }
      if (st.isDirectory()) {
        if (SKIP_DIRS.has(name) || (name.startsWith('.') && !KEEP_HIDDEN.has(name))) continue;
        if (ignored(childRel, true, local)) continue;
        walk(childAbs, childRel, local, depth + 1);
        continue;
      }
      if (!st.isFile()) continue;
      seen++;
      if (ignored(childRel, false, local)) { skipped++; continue; }
      all.push(childRel);
      const lower = name.toLowerCase();
      if (SKIP_NAMES.has(lower) || /\.min\.(js|css)$|\.map$|\.d\.ts$/.test(lower)) continue;
      const wanted = extOf(name) === 'service' || READ_EXT.has(extOf(name)) || READ_NAMES.has(lower) || lower.startsWith('dockerfile') || lower.endsWith('.dockerfile') || /^\.env\.(example|sample|template)$/.test(lower);
      if (!wanted) continue;
      if (st.size > maxFileBytes || content.size >= maxFiles || bytes + st.size > maxTotal) { skipped++; continue; }
      let text: string;
      try { text = readFileSync(childAbs, 'utf8'); } catch { skipped++; continue; }
      if (text.includes('\u0000')) { skipped++; continue; }
      content.set(childRel, text);
      bytes += text.length;
    }
  };
  walk(root, '', []);
  const paths = [...content.keys()].sort();
  return { paths, read: (p) => content.get(p), stats: { bytes, skipped }, allPaths: all.sort() };
}

export { baseOf };
