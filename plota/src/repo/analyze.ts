/**
 * Repository → repo model. Deterministic: no network, no model, the same
 * files give the same JSON. Runtime manifests are read first (they state
 * services outright), then code (which enriches and links them), then
 * infrastructure as code, CI and the data model.
 */
import type { RepoFiles } from './files.ts';
import { emptyModel } from './model.ts';
import type { RepoModel } from './model.ts';
import { analyzeCompose, analyzeK8s } from './analyzers/runtime.ts';
import { analyzeCode } from './analyzers/code.ts';
import { analyzeIac } from './analyzers/iac.ts';
import { analyzeCi } from './analyzers/ci.ts';
import { analyzeData } from './analyzers/data.ts';

export interface AnalyzeOptions {
  /** display name; default: the root package name, else `defaultName` */
  name?: string;
  /** the name when the repository does not state one (the CLI passes the folder name) */
  defaultName?: string;
  /** every path seen, read or not, for the language summary (scanDirectory's allPaths) */
  allPaths?: string[];
  /** read test folders and fixtures too (default false: a fixture's compose file is not the system's) */
  includeTests?: boolean;
}

const TEST_DIR = /(^|\/)(tests?|__tests__|__mocks__|fixtures?|testdata|test-data|e2e|cypress|playwright)\//;


export function analyzeRepo(input: RepoFiles, o: AnalyzeOptions = {}): RepoModel {
  const files: RepoFiles = o.includeTests ? input : { ...input, paths: input.paths.filter((p) => !TEST_DIR.test(p)) };
  const allPaths = o.includeTests ? o.allPaths : o.allPaths?.filter((p) => !TEST_DIR.test(p));
  const model = emptyModel(o.name ?? rootName(files) ?? o.defaultName ?? 'Repository');
  const readme = files.paths.find((p) => /^readme\.md$/i.test(p));
  if (readme) {
    const para = (files.read(readme) ?? '').split(/\n\s*\n/).map((s) => s.trim()).find((s) => s && !/^(#|!\[|<|\[!|```|---|>)/.test(s));
    if (para) model.description = para.replace(/\s+/g, ' ').replace(/[*_`]/g, '').slice(0, 240);
  }
  const steps: [string, () => void][] = [
    ['compose', () => analyzeCompose(files, model)],
    ['kubernetes', () => analyzeK8s(files, model)],
    ['code', () => analyzeCode(files, model, allPaths ?? files.paths)],
    ['infrastructure as code', () => analyzeIac(files, model)],
    ['ci', () => analyzeCi(files, model)],
    ['data model', () => analyzeData(files, model)],
  ];
  for (const [what, run] of steps) {
    try { run(); } catch (e) { model.warnings.push(`${what}: analysis stopped early (${(e as Error).message})`);
      if (process.env.PLOTA_REPO_DEBUG) throw e; }
  }
  // relations only between components that exist, once each
  const ids = new Set(model.components.map((c) => c.id));
  const seen = new Set<string>();
  // a stated protocol (an env URL, a client library) says more than depends_on: it wins the pair
  model.relations.sort((a, b) => Number(a.kind === 'depends') - Number(b.kind === 'depends'));
  model.relations = model.relations.filter((r) => {
    const k = `${r.from}>${r.to}`;
    if (!ids.has(r.from) || !ids.has(r.to) || r.from === r.to || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  model.stats = { files: (allPaths ?? files.paths).length, bytes: files.stats?.bytes ?? 0, skipped: files.stats?.skipped ?? 0 };
  return model;
}

function rootName(files: RepoFiles): string | undefined {
  const pkg = files.read('package.json');
  if (pkg) { try { const n = JSON.parse(pkg).name; if (typeof n === 'string' && n) return n; } catch { /* fall through */ } }
  const py = files.read('pyproject.toml');
  const m = py ? /^\s*name\s*=\s*["']([^"']+)["']/m.exec(py) : null;
  if (m) return m[1];
  return undefined;
}
