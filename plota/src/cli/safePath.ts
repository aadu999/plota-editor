/**
 * Guards for files the CLI writes inside a repository it did not create.
 * A cloned repository can ship symlinks: `.claude/skills/plota/SKILL.md ->
 * ~/.bashrc` would make a plain write clobber a file outside the repository,
 * and `.mcp.json -> ~/.claude.json` would copy a private file into it.
 */
import { lstatSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { relative, resolve, sep } from 'node:path';

/**
 * Why `path` is unsafe to read or write as a file of the repository at
 * `root`, or null when it is safe: it must sit under `root`, and neither it
 * nor any folder between `root` and it may be a symlink. Missing parts are
 * fine (they will be created as real folders).
 */
export function symlinkProblem(root: string, path: string): string | null {
  const base = resolve(root);
  const rel = relative(base, resolve(path));
  if (!rel || rel.startsWith('..') || resolve(base, rel) !== resolve(path)) return `${path} is outside ${base}`;
  let cur = base;
  for (const part of rel.split(sep)) {
    cur = resolve(cur, part);
    let st;
    try { st = lstatSync(cur); } catch { return null; } // the rest does not exist yet
    if (st.isSymbolicLink()) return `${relative(base, cur)} is a symlink; Plota does not write through symlinks in a repository`;
  }
  return null;
}

/**
 * A temp folder only this user can use: `<tmp>/<name>-<uid>` when it is a
 * real folder owned by this user with no group/other access, else a fresh
 * `mkdtemp` folder. On a shared machine another user could otherwise create
 * the predictable folder first and plant files or links in it.
 */
export function privateTmpDir(name: string): string {
  const uid = process.getuid?.();
  const dir = join(tmpdir(), `${name}-${uid ?? 'u'}`);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = lstatSync(dir);
    if (st.isDirectory() && !st.isSymbolicLink() && (uid === undefined || (st.uid === uid && (st.mode & 0o077) === 0))) return dir;
  } catch { /* fall through */ }
  return mkdtempSync(join(tmpdir(), `${name}-`));
}
