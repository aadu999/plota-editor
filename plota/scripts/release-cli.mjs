/**
 * Stage the publishable `@plota/cli` npm package (command: `plota`) in
 * release/plota/ and pack it. npm refused the bare name "plota".
 *
 *   npm run release:cli            → release/plota/ + release/plota-cli-<version>.tgz
 *   (cd release/plota && npm publish)   publishes it — deliberately not done here
 *
 * The package is the headless CLI (dist-cli/plota.mjs) plus the single-file
 * offline editor (dist-single-clean/diagrammer.html → plota-editor.html), so
 * `npx -y @plota/cli render`, `npx -y @plota/cli editor` and `plota render -f html` work with
 * no network after install. Heavy native pieces stay optional: sharp (PNG),
 * onnxruntime-node + tesseract.js (import-image).
 */
import { execSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSync } from 'rolldown/experimental';

const run = (cmd) => execSync(cmd, { stdio: 'inherit' });
const app = JSON.parse(readFileSync('package.json', 'utf8'));
const version = process.env.PLOTA_VERSION || app.version;

run('node scripts/build-cli.mjs');
run('npm run build:single:clean');

// a bundler change once left a syntax error in the page: 0.6.1 shipped a blank editor
for (const [, code] of readFileSync('dist-single-clean/diagrammer.html', 'utf8').matchAll(/<script type="module"[^>]*>([\s\S]*?)<\/script>/g)) {
  const { errors } = parseSync('editor.js', code);
  if (errors.length) throw new Error(`the offline editor's script does not parse: ${errors[0].message}`);
}

const out = join('release', 'plota');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
copyFileSync('dist-cli/plota.mjs', join(out, 'plota.mjs'));
copyFileSync('dist-cli/plota-live.mjs', join(out, 'plota-live.mjs'));
copyFileSync('dist-single-clean/diagrammer.html', join(out, 'plota-editor.html'));
copyFileSync('scripts/release-cli.README.md', join(out, 'README.md'));
copyFileSync(join('..', 'LICENSE.md'), join(out, 'LICENSE.md'));

const pin = (name) => app.dependencies?.[name] ?? app.devDependencies?.[name] ?? app.optionalDependencies?.[name];
writeFileSync(join(out, 'package.json'), JSON.stringify({
  name: '@plota/cli',
  version,
  description: 'Diagrams, decks and charts as code, offline: render Mermaid to interactive HTML, SVG or PNG, audit layouts in CI, run the full Plota editor locally, and teach coding agents (Claude Code, Codex, Cursor, Copilot, Gemini CLI, Windsurf) to use Plota.',
  type: 'module',
  bin: { plota: 'plota.mjs' },
  files: ['plota.mjs', 'plota-live.mjs', 'plota-editor.html', 'README.md', 'LICENSE.md'],
  engines: { node: '>=20' },
  license: 'AGPL-3.0-only',
  publishConfig: { access: 'public' },
  homepage: 'https://plota.live',
  keywords: ['diagram', 'mermaid', 'architecture', 'svg', 'cli', 'offline', 'aws', 'flowchart', 'mcp', 'agent-skills', 'presentation', 'chart'],
  optionalDependencies: {
    sharp: pin('sharp') ?? '^0.35.6',
    'onnxruntime-node': pin('onnxruntime-node'),
    'tesseract.js': pin('tesseract.js'),
  },
}, null, 2) + '\n');

run(`npm pack --pack-destination release ./${out}`);
console.log(`staged ${out} (@plota/cli@${version}); publish with: (cd ${out} && npm publish)`);
