import { execSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
// @ts-expect-error plain .mjs helper shared with the build scripts (no type declarations)
import { mcpFacts } from './scripts/mcpFacts.mjs';
// @ts-expect-error plain .mjs helper shared with the build scripts (no type declarations)
import { liveServer } from './scripts/liveServer.mjs';
import { viteSingleFile } from 'vite-plugin-singlefile';

// `npm run build`              → dist/             (normal, code-split, AI enabled)
// `npm run build:single`       → dist-single/      (one self-contained HTML, Plota edition)
// `npm run build:single:clean` → dist-single-clean/(one self-contained HTML, no bundled content)
const single = process.env.SINGLE === '1';
// The clean build is the generic diagram tool: no Plota figures, no document
// images, no sample document. Same code, one flag — never a second copy.
const clean = process.env.CLEAN === '1';

const here = fileURLToPath(new URL('.', import.meta.url));
// shown in the status bar as the build the user is running
const packageVersion = JSON.parse(readFileSync(resolvePath(here, 'package.json'), 'utf8')).version as string;
let gitSha = '';
try {
  gitSha = execSync('git rev-parse --short HEAD', { cwd: here, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
} catch {
  gitSha = '';
}
const buildVersion = gitSha ? `${packageVersion}-${gitSha}` : packageVersion;
const src = (...parts: string[]): string => resolvePath(here, 'src', ...parts);

/**
 * The landing page cites how many tools the MCP server exposes. Counting it
 * here — straight from the tool registry — means that number tracks the
 * server instead of going stale the way a hand-typed "121" once did. `null`
 * (sibling checkout missing, or the registration pattern changes) falls back
 * to the landing page's own "120+" text rather than asserting a wrong count.
 */
function mcpToolCount(): number | null {
  try {
    return mcpFacts().toolCount || null;
  } catch {
    return null;
  }
}

/** Module swaps that empty the bundled Plota content out of the clean build. */
const STRIPPED: Record<string, string> = {
  [src('product.ts')]: src('cleanBuild', 'product.ts'),
  [src('figures', 'index.ts')]: src('cleanBuild', 'figures.ts'),
  [src('docFigures', 'index.ts')]: src('cleanBuild', 'docFigures.ts'),
  [src('docFigures', 'manifest.ts')]: src('cleanBuild', 'docFiguresManifest.ts'),
};

const norm = (id: string): string => id.split('?')[0].replace(/\\/g, '/');
const stripped = new Map(Object.entries(STRIPPED).map(([k, v]) => [norm(k), v]));

/**
 * Swap the bundled-content modules for empty stand-ins, drop the `public/`
 * figure copies, and retitle the page.
 *
 * The swap is done in `resolveId` against the *resolved* path rather than with
 * a `resolve.alias` on the specifier, because those modules are imported under
 * several different specifiers (`../figures`, `./index.ts`, `./manifest.ts`)
 * and every one of them has to land on the stub.
 */
function stripBundledContent(outDir: string): Plugin {
  return {
    name: 'strip-bundled-content',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (stripped.has(norm(source))) return stripped.get(norm(source));
      const r = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!r) return null;
      return stripped.get(norm(r.id)) ?? null;
    },
    transformIndexHtml(html) {
      return html.replace(/<title>[^<]*<\/title>/, '<title>Diagrammer</title>');
    },
    closeBundle() {
      // `public/figures/*.json` is copied verbatim by Vite; the clean build
      // must not ship it either.
      rmSync(join(here, outDir, 'figures'), { recursive: true, force: true });
    },
  };
}

/** Give each single-file build an unmistakable filename. */
function nameSingleFile(outDir: string, filename: string): Plugin {
  return {
    name: 'name-single-file',
    closeBundle() {
      const from = join(here, outDir, 'index.html');
      if (!existsSync(from)) return;
      renameSync(from, join(here, outDir, filename));
      // keep index.html too, so `vite preview` and a bare directory URL work
      copyFileSync(join(here, outDir, filename), from);
    },
  };
}

const outDir = single ? (clean ? 'dist-single-clean' : 'dist-single') : 'dist';


/**
 * The single-file builds are handed around as one loose .html, so a favicon
 * referenced by path 404s the moment the file moves. Inline it as a data URI
 * for those builds only; the code-split build keeps the normal link.
 */
function inlineFavicon(): Plugin {
  return {
    name: 'inline-favicon',
    enforce: 'post',
    transformIndexHtml(html) {
      if (!single) return html;
      const svg = readFileSync(resolvePath(__dirname, 'public/favicon.svg'), 'utf8');
      const uri = `data:image/svg+xml,${encodeURIComponent(svg).replace(/'/g, '%27')}`;
      return html.replace(/href="[^"]*favicon\.svg"/, `href="${uri}"`);
    },
  };
}

/**
 * Vite 8.4 marks each dynamic import `__VITE_PRELOAD__<hash>`;
 * vite-plugin-singlefile replaces only the first part, which left
 * `void 0<hash>` in the page: a syntax error, and a blank editor. Take the
 * hash off first.
 */
function plainPreloadMarkers(): Plugin {
  return {
    name: 'plain-preload-markers',
    enforce: 'post',
    generateBundle(_o, bundle) {
      for (const c of Object.values(bundle)) if (c.type === 'chunk') c.code = c.code.replace(/__VITE_PRELOAD__[\da-f]{32}/g, '__VITE_PRELOAD__');
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [
    react(),
    // the MCP server's tools, for an agent on the open diagram (src/webmcp/liveTools.ts)
    liveServer(),
    ...(clean ? [stripBundledContent(outDir)] : []),
    ...(single ? [inlineFavicon(), plainPreloadMarkers(), viteSingleFile(), nameSingleFile(outDir, clean ? 'diagrammer.html' : 'plota-diagrammer.html')] : []),
  ],
  // `vite dev` serves the server's sources too, and nothing else outside this folder
  server: { fs: { allow: [here, resolvePath(here, '../mcp-diagram-server/src')] } },
  // the layout worker (`io/layoutWorker.ts`) shares chunks with the page
  worker: { format: 'es' },
  define: {
    __NO_AI__: single ? 'true' : 'false',
    __APP_VERSION__: JSON.stringify(buildVersion),
    __MCP_TOOL_COUNT__: JSON.stringify(mcpToolCount()),
  },
  resolve: single ? {
    alias: {
      '@huggingface/transformers': '/src/ai/stubs/transformers.ts',
      '@mlc-ai/web-llm': '/src/ai/stubs/web-llm.ts',
      '@imgly/background-removal': '/src/ai/stubs/imgly-background-removal.ts',
    },
  } : undefined,
  build: {
    outDir,
    emptyOutDir: true,
    // A document-picture pack (see src/docFigures/README.md) must stay
    // as separate on-demand assets in the normal build, and must be inlined as
    // data: URLs in the single-file build — a runtime fetch of a sibling file
    // is blocked under file://, so anything not inlined would simply be gone.
    assetsInlineLimit: single ? 12_000_000 : 4096,
    chunkSizeWarningLimit: 8000,
    rollupOptions: single
      ? { external: [] }
      : {
          output: {
            manualChunks(id: string) {
              if (!id.includes('node_modules')) return undefined;
              if (id.includes('onnxruntime-web')) return 'vendor-onnxruntime';
              if (id.includes('@huggingface/transformers')) return 'vendor-transformers';
              if (id.includes('@mlc-ai/web-llm')) return 'vendor-webllm';
              if (id.includes('@imgly/background-removal')) return 'vendor-bgremove';
              if (id.includes('tesseract.js')) return 'vendor-tesseract';
              if (id.includes('/mermaid/') || id.includes('\\mermaid\\')) return 'vendor-mermaid';
              if (id.includes('/react-dom/') || id.includes('/react/') || id.includes('/scheduler/')) {
                return 'vendor-react';
              }
              if (id.includes('/zustand/') || id.includes('/immer/')) return 'vendor-state';
              // Apache ECharts: only ever reached through chart/render.ts's dynamic import
              if (id.includes('/echarts/') || id.includes('/zrender/')) return 'vendor-echarts';
              return undefined;
            },
          },
        },
  },
});
