/**
 * Bundle the headless CLI (`plota`) into self-contained ESM files, runnable
 * with plain `node` (no loader): dist-cli/plota.mjs, and plota-live.mjs, which
 * it loads for `plota live` only.
 *
 * The app sources use extensionless relative imports, which Node's ESM loader
 * cannot resolve; bundling erases the question (same reason as
 * mcp-diagram-server/build.mjs). rolldown ships with vite, so no new tool.
 * `sharp` (PNG) and the browser-only AI libraries stay external: sharp is
 * loaded lazily, only for PNG output.
 */
import { build } from 'rolldown';
import { chmodSync, mkdirSync } from 'node:fs';

mkdirSync('dist-cli', { recursive: true });
const stubStore = {
  name: 'stub-editor-store',
  resolveId(id) { return /engine\/store(\.ts)?$/.test(id) ? '\0editor-store' : null; },
  load(id) {
    if (id !== '\0editor-store') return null;
    return "const die = () => { throw new Error('the editor store is a browser concern and is not available in the CLI'); };\n"
      + 'export const useEditor = { getState: die, setState: die, subscribe: die };\nexport const emptyDoc = die;\nexport default useEditor;\n';
  },
};
const common = {
  platform: 'node',
  external: ['sharp', 'onnxruntime-node', 'onnxruntime-web', 'tesseract.js', '@huggingface/transformers', '@mlc-ai/web-llm', 'playwright', 'playwright-core', '@imgly/background-removal'],
  logLevel: 'warn',
};
const output = (file) => ({ file, format: 'esm', codeSplitting: false, minify: false });
/** `plota live` (the MCP SDK, ws) is its own file beside the CLI, so no other command parses it. */
const liveApart = {
  name: 'live-apart',
  resolveId(id) { return id === './live.ts' ? { id: './plota-live.mjs', external: true } : null; },
};
await build({ ...common, input: 'src/cli/index.ts', plugins: [liveApart, stubStore], output: output('dist-cli/plota.mjs') });
await build({ ...common, input: 'src/cli/live.ts', plugins: [stubStore], output: output('dist-cli/plota-live.mjs') });
chmodSync('dist-cli/plota.mjs', 0o755);
console.log('built dist-cli/plota.mjs and dist-cli/plota-live.mjs');
