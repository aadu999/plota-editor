#!/usr/bin/env node
/**
 * Headless Plota CLI (`plota`). `plota --help` is the reference; the exit-code
 * contract and the `critique --json` shape are documented in the README
 * ("Headless CLI") and pinned by tests/cli.test.mjs.
 *
 * Exit codes: 0 success; 1 the work failed (unreadable/unparseable input, a
 * failed write, a failed `critique` gate, any file of a batch failed); 2 usage
 * error (unknown command/flag, bad value). Failures print one line to stderr.
 */
import { CHART_PRESETS, CHART_TYPES, cleanAnimation, cleanAnnotations, chartDoc, chartFromCsv, loadCharts, looksLikeChartData, normalizeChartSpec, resolveChartType, rowsFromCsv, suggestChartType, type ChartSpec } from '../chart/index.ts';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, watch, writeFileSync } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import { createServer } from 'node:http';
import type { Server, ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '../layout/compiler/index.ts';
import { evaluateDoc } from '../layout/compiler/objective/evaluate.ts';
import { docToMermaid, mermaidToFile } from '../io/mermaid.ts';
import { docToSvg } from '../io/exportSvg.ts';
import { diagramFileToJson, docToJson, jsonToDiagramFile } from '../io/serialize.ts';
import { exportPptx } from '../present/pptx/write/index.ts';
import type { DiagramFile } from '../engine/types';
import { docToCode } from '../dsl/index.ts';
import type { InputFormat } from '../layout/compiler/index.ts';
import { installRasterFonts } from './rasterFonts.ts';
import { docFontsOf } from '../style/docFonts.ts';
import { docToHtml } from '../io/htmlViewer.ts';
import { AGENT_TARGETS, SKILL_MD, detectAgents, detectProjectAgents, installSkill } from './skill.ts';
import { COMMAND_HELP, HELP } from './help.ts';
import { MCP_AGENT_IDS, findLocalServer, installMcp, type McpInstallResult } from './mcp.ts';
import { CLI_PACKAGE, HOSTED_MCP_URL, LOCAL_SERVER_PLACEHOLDER, NPX, TOKEN_ENV, TOKEN_PORTAL, agentSetup, type McpMode } from '../agents/setup.ts';
import { encodeShareHash, MAX_SHARE_URL_LENGTH } from '../io/shareLink.ts';
import { readSpecAliases } from '../present/specAliases.ts';
import {
  DeckSpecError, buildDeck, deckToHtml, formatIssue, lintSummary, THEME_IDS,
  importPptxTemplate, readThemeFile, themeFileJson, brandSkillMarkdown, skillFolderName,
  convertPptx, deckToCompactJson, readBrand, templateOf, templateSkillFiles, templateSkillName,
  buildOnTemplate, readTemplateFile, lookFromDeck, isPresentationTemplate, templatesDir, listDirTemplates,
  saveDirTemplate, removeDirTemplate, findDirTemplate, loadDirTemplate, lookOf,
} from '../present/index.ts';
import type { DeckTheme } from '../present/index.ts';
import {
  analyzeRepo, archToMermaid, lintDoc, normalizeModel, parseKinds, renderRepoDiagram, repoDiagrams, summaryMarkdown,
} from '../repo/index.ts';
import type { RepoDiagram, RepoModel } from '../repo/index.ts';
import { scanDirectory } from '../repo/scan.ts';

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
  /** binary stdout (PNG to a pipe); written instead of `stdout` when set */
  stdoutBuffer?: Buffer;
  /** `--watch` only: stops the server and the file watcher */
  stop?: () => void;
}

export interface CliIo {
  /** progress lines (`--watch` rebuild / error notices); default: stderr */
  log?: (line: string) => void;
}

export const EXIT_OK = 0;
export const EXIT_FAIL = 1;
export const EXIT_USAGE = 2;


// ───────────────────────────────────────────────────── arguments

type FlagKind = 'string' | 'boolean' | 'optional';
const FLAGS: Record<string, { name: string; kind: FlagKind }> = {
  '-o': { name: 'output', kind: 'string' },
  '--output': { name: 'output', kind: 'string' },
  '-f': { name: 'format', kind: 'string' },
  '--format': { name: 'format', kind: 'string' },
  '-d': { name: 'direction', kind: 'string' },
  '--direction': { name: 'direction', kind: 'string' },
  '--out-dir': { name: 'out-dir', kind: 'string' },
  '--views': { name: 'views', kind: 'string' },
  '--port': { name: 'port', kind: 'string' },
  '--max-score': { name: 'max-score', kind: 'string' },
  '--fail-on': { name: 'fail-on', kind: 'string' },
  '--compact-legend': { name: 'compact-legend', kind: 'optional' },
  '--watch': { name: 'watch', kind: 'boolean' },
  '--json': { name: 'json', kind: 'boolean' },
  '--embed-fonts': { name: 'embed-fonts', kind: 'boolean' },
  '--no-watermark': { name: 'no-watermark', kind: 'boolean' },
  '-h': { name: 'help', kind: 'boolean' },
  '--help': { name: 'help', kind: 'boolean' },
  '-v': { name: 'version', kind: 'boolean' },
  '--version': { name: 'version', kind: 'boolean' },
  '--model': { name: 'model', kind: 'string' },
  '--kinds': { name: 'kinds', kind: 'string' },
  '--python': { name: 'python', kind: 'string' },
  '--precision': { name: 'precision', kind: 'string' },
  '--engine': { name: 'engine', kind: 'string' },
  '--agent': { name: 'agent', kind: 'string' },
  '--project': { name: 'project', kind: 'boolean' },
  '--theme': { name: 'theme', kind: 'string' },
  '--lint': { name: 'lint', kind: 'boolean' },
  '--out': { name: 'out', kind: 'string' },
  '--template': { name: 'template', kind: 'string' },
  '--brand': { name: 'brand', kind: 'string' },
  '--skill': { name: 'skill', kind: 'boolean' },
  '--name': { name: 'name', kind: 'string' },
  '--description': { name: 'description', kind: 'string' },
  '--tags': { name: 'tags', kind: 'string' },
  '--type': { name: 'type', kind: 'string' },
  '--title': { name: 'title', kind: 'string' },
  '--unit': { name: 'unit', kind: 'string' },
  '--palette': { name: 'palette', kind: 'string' },
  '--size': { name: 'size', kind: 'string' },
  '--stacked': { name: 'stacked', kind: 'boolean' },
  '--horizontal': { name: 'horizontal', kind: 'boolean' },
  '--percent': { name: 'percent', kind: 'boolean' },
  '--preset': { name: 'preset', kind: 'string' },
  '--target': { name: 'target', kind: 'string' },
  '--mark': { name: 'mark', kind: 'string' },
  '--highlight': { name: 'highlight', kind: 'string' },
  '--callout': { name: 'callout', kind: 'string' },
  '--animate': { name: 'animate', kind: 'string' },
  '--duration': { name: 'duration', kind: 'string' },
  '--easing': { name: 'easing', kind: 'string' },
  '--stagger': { name: 'stagger', kind: 'string' },
  '--story': { name: 'story', kind: 'string' },
  '--still': { name: 'still', kind: 'boolean' },
  '--mcp': { name: 'mcp', kind: 'boolean' },
  '--local': { name: 'local', kind: 'boolean' },
  '--server': { name: 'server', kind: 'string' },
  '--install': { name: 'install', kind: 'boolean' },
  '--dry-run': { name: 'dry-run', kind: 'boolean' },
  '--live': { name: 'live', kind: 'boolean' },
  '--dir': { name: 'dir', kind: 'string' },
  '--all-tools': { name: 'all-tools', kind: 'boolean' },
  '--open': { name: 'open', kind: 'boolean' },
};
const COMMANDS = ['render', 'import-image', 'vision', 'critique', 'views', 'bootstrap', 'analyze', 'editor', 'skill', 'mcp', 'live', 'deck', 'chart', 'template', 'help'];

class UsageError extends Error {}
class FailError extends Error {}

function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return d[a.length][b.length];
}

function closest(word: string, candidates: string[]): string | undefined {
  let best: string | undefined;
  let bestD = 3;
  for (const c of candidates) {
    const dist = editDistance(word, c);
    if (dist < bestD) { bestD = dist; best = c; }
  }
  return best;
}

type Flags = Record<string, string | boolean>;

function parseArgs(argv: string[]): { cmd: string; pos: string[]; flags: Flags } {
  const pos: string[] = [];
  const flags: Flags = {};
  const longs = Object.keys(FLAGS).filter((k) => k.startsWith('--'));
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { pos.push(...argv.slice(i + 1)); break; }
    if (a === '-' || !a.startsWith('-')) { pos.push(a); continue; }
    const eq = a.startsWith('--') ? a.indexOf('=') : -1;
    const key = eq > 0 ? a.slice(0, eq) : a;
    const spec = FLAGS[key];
    if (!spec) {
      const hint = key.startsWith('--') ? closest(key, longs) : undefined;
      throw new UsageError(`unknown option ${key}${hint ? ` (did you mean ${hint}?)` : ''}; see plota --help`);
    }
    if (spec.kind === 'boolean') {
      if (eq > 0) throw new UsageError(`option ${key} takes no value`);
      flags[spec.name] = true;
    } else if (spec.kind === 'optional') {
      flags[spec.name] = eq > 0 ? a.slice(eq + 1) : true;
    } else if (eq > 0) {
      flags[spec.name] = a.slice(eq + 1);
    } else {
      const v = argv[i + 1];
      if (v === undefined || (v.startsWith('-') && v !== '-')) throw new UsageError(`option ${key} needs a value`);
      flags[spec.name] = v;
      i++;
    }
  }
  const cmd = pos.shift() ?? '';
  return { cmd, pos, flags };
}

function str(flags: Flags, name: string): string | undefined {
  const v = flags[name];
  return typeof v === 'string' && v ? v : undefined;
}

function oneOf<T extends string>(what: string, v: string | undefined, allowed: readonly T[]): T | undefined {
  if (v === undefined) return undefined;
  const l = v.toLowerCase() as T;
  if (!allowed.includes(l)) throw new UsageError(`unknown ${what} "${v}" (expected ${allowed.join(' | ')})`);
  return l;
}

function normalizeDirection(d: string | undefined): 'TD' | 'TB' | 'BT' | 'LR' | 'RL' | undefined {
  if (!d) return undefined;
  const u = d.toUpperCase();
  if (u === 'LR' || u === 'RIGHT') return 'LR';
  if (u === 'RL' || u === 'LEFT') return 'RL';
  if (u === 'BT' || u === 'UP') return 'BT';
  if (u === 'TB') return 'TB';
  if (u === 'TD' || u === 'DOWN') return 'TD';
  throw new UsageError(`unknown direction "${d}" (expected TD | LR | RL | BT)`);
}

function number(name: string, v: string | undefined, min: number): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min) throw new UsageError(`${name} needs a number >= ${min}, got "${v}"`);
  return n;
}

// ───────────────────────────────────────────────────── inputs

const INPUT_EXTS = new Set(['.mmd', '.mermaid', '.json', '.plota', '.dsl']);

function detectInputFormat(source: string, filePath?: string): InputFormat {
  const ext = filePath ? extname(filePath).toLowerCase() : '';
  if (ext === '.json') return 'plota-json';
  if (ext === '.plota' || ext === '.dsl') return 'dsl';
  const trimmed = source.trim();
  if (trimmed.startsWith('{')) return 'plota-json';
  // diagram code (the DSL) opens with its own header lines; Mermaid front
  // matter (`---` ... `title:` ... `---`) must stay Mermaid
  if (!trimmed.startsWith('---') && /^(layout:|mode:|title:|group\s+\w)/.test(trimmed)) return 'dsl';
  return 'mermaid';
}

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.') || name === 'node_modules') continue;
    const p = join(dir, name);
    let st; try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) walk(p, out);
    else if (INPUT_EXTS.has(extname(name).toLowerCase())) out.push(p);
  }
}

function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') { re += glob[i + 2] === '/' ? '(?:.*/)?' : '.*'; i += glob[i + 2] === '/' ? 2 : 1; } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = glob.indexOf('}', i);
      if (end < 0) re += '\\{';
      else { re += '(?:' + glob.slice(i + 1, end).split(',').map((s) => s.replace(/[.+^$()|[\]\\]/g, '\\$&')).join('|') + ')'; i = end; }
    } else re += c.replace(/[.+^$()|[\]\\}]/g, '\\$&');
  }
  return new RegExp('^' + re + '$');
}

function expandGlob(pattern: string): string[] {
  const norm = pattern.split(sep).join('/');
  const parts = norm.split('/');
  const staticParts: string[] = [];
  for (const p of parts) { if (/[*?{]/.test(p)) break; staticParts.push(p); }
  const baseDir = staticParts.join('/') || (norm.startsWith('/') ? '/' : '.');
  if (!existsSync(baseDir)) return [];
  const re = globToRegExp(norm);
  const all: string[] = [];
  const stack = [baseDir];
  while (stack.length) {
    const d = stack.pop()!;
    for (const name of readdirSync(d).sort()) {
      if (name.startsWith('.') || name === 'node_modules') continue;
      const p = d === '.' ? name : d === '/' ? '/' + name : d + '/' + name;
      let st; try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) stack.push(p);
      else if (re.test(p)) all.push(p);
    }
  }
  return all.sort();
}

interface Input { label: string; path?: string }

function expandInputs(pos: string[]): { inputs: Input[]; batch: boolean } {
  const inputs: Input[] = [];
  let batch = pos.length > 1;
  for (const a of pos) {
    if (a === '-') { inputs.push({ label: '<stdin>' }); continue; }
    let st; try { st = statSync(a); } catch { st = undefined; }
    if (st?.isDirectory()) {
      batch = true;
      const found: string[] = []; walk(a, found);
      for (const f of found) inputs.push({ label: f, path: resolve(f) });
    } else if (!st && /[*?{]/.test(a)) {
      batch = true;
      const found = expandGlob(a);
      if (!found.length) throw new FailError(`no files match ${a}`);
      for (const f of found) inputs.push({ label: f, path: resolve(f) });
    } else inputs.push({ label: a, path: resolve(a) });
  }
  if (batch && !inputs.length) throw new FailError('no diagram files found in the given input');
  return { inputs, batch };
}

function readInput(inp: Input, stdinText: string | undefined): string {
  if (!inp.path) {
    if (stdinText !== undefined) return stdinText;
    if (process.stdin.isTTY) throw new UsageError('no input: give a file, or pipe the diagram on stdin with "-"');
    try { return readFileSync(0, 'utf8'); } catch (e) { throw new FailError(`cannot read stdin: ${errText(e)}`); }
  }
  if (!existsSync(inp.path)) throw new FailError(`input file not found: ${inp.label}`);
  try {
    if (statSync(inp.path).isDirectory()) throw new FailError(`${inp.label} is a directory`);
    return readFileSync(inp.path, 'utf8');
  } catch (e) {
    if (e instanceof FailError) throw e;
    throw new FailError(`cannot read ${inp.label}: ${errText(e)}`);
  }
}

function errText(e: unknown): string {
  const err = e as NodeJS.ErrnoException;
  return (err.code ? `${err.code}: ` : '') + (err.message ?? String(e)).split('\n')[0];
}

function writeOut(path: string, data: string | Buffer): void {
  try {
    mkdirSync(dirname(resolve(path)), { recursive: true });
    writeFileSync(path, data);
  } catch (e) {
    throw new FailError(`cannot write ${path}: ${errText(e)}`);
  }
}

// ───────────────────────────────────────────────────── compile

type Doc = NonNullable<ReturnType<typeof compile>['doc']>;
interface Page { id: string; name: string; kind: string; doc: Doc }
interface CompileOpts {
  direction?: ReturnType<typeof normalizeDirection>;
  compactLegend?: 'auto' | true;
  views?: 'single' | 'overview-detail' | 'auto';
}

function diagText(res: ReturnType<typeof compile>): string {
  const errs = res.diagnostics.filter((d) => d.level === 'error');
  const list = errs.length ? errs : res.diagnostics;
  return list.map((d) => (d.at ? `line ${d.at.line}: ${d.message}` : d.message)).join('; ') || 'compilation failed';
}

/** One input to its pages; throws FailError with a one-line reason. */
function compilePages(source: string, path: string | undefined, o: CompileOpts): Page[] {
  const format = detectInputFormat(source, path);
  if (o.views && o.views !== 'single' && format === 'mermaid') {
    const v = mermaidToFile(source, { views: o.views, compactLegend: o.compactLegend });
    if (!v.ok) throw new FailError(String(v.error).split('\n')[0]);
    return v.file.pages.map((p, i) => ({ id: p.id, name: p.name, kind: v.views[i]?.kind ?? 'single', doc: p.doc as Doc }));
  }
  const res = compile({ format, source, direction: o.direction, compactLegend: o.compactLegend });
  if (!res.ok || !res.doc) throw new FailError(diagText(res));
  return [{ id: res.doc.id, name: res.doc.title, kind: 'single', doc: res.doc }];
}

const safeName = (s: string): string => s.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'page';
const FMT_EXT: Record<string, string> = { svg: 'svg', png: 'png', html: 'html', json: 'json', mermaid: 'mmd' };

/** Viewer title: the page's own name when it has one, else the input file's stem. */
function titleOf(path: string | undefined, pageName: string | undefined): string | undefined {
  const stem = path ? basename(path, extname(path)).replace(/[-_]+/g, ' ') : undefined;
  return pageName && !/^(page|diagram)\s*\d*$|^imported\b/i.test(pageName) ? pageName : stem;
}

/** `#d=…` editor fragment for a doc, or undefined when it would not fit in a URL. */
async function shareHashFor(doc: Doc): Promise<string | undefined> {
  try {
    const hash = await encodeShareHash(doc);
    return hash.length < MAX_SHARE_URL_LENGTH ? hash : undefined;
  } catch {
    return undefined;
  }
}

async function svgToPngBuffer(svg: string, doc?: Doc): Promise<Buffer> {
  let sharp: any;
  installRasterFonts(docFontsOf(doc));
  try {
    sharp = createRequire(import.meta.url)('sharp');
  } catch {
    throw new FailError('PNG output needs the optional "sharp" package (npm install sharp)');
  }
  return sharp(Buffer.from(svg, 'utf8'), { density: 144, limitInputPixels: false }).flatten({ background: '#ffffff' }).png().toBuffer();
}

/** SVG → PNG through sharp, when it is installed (the PNG fallback of SVG pictures in a .pptx). */
function pptxRasterizer(): ((svg: string, w: number, h: number) => Promise<Uint8Array | undefined>) | undefined {
  let sharp: any;
  installRasterFonts();
  try { sharp = createRequire(import.meta.url)('sharp'); } catch { return undefined; }
  return async (svg, w, h) => new Uint8Array(await sharp(Buffer.from(svg, 'utf8'), { density: 144, limitInputPixels: false }).resize(Math.max(1, w), Math.max(1, h), { fit: 'fill' }).png().toBuffer());
}

/** A multi-page document as a .pptx (one slide per page) and a one-line report. */
async function pptxOf(file: DiagramFile, template?: unknown): Promise<{ bytes: Buffer; note: string }> {
  const { bytes, report } = await exportPptx(file, { rasterize: pptxRasterizer(), ...(template ? { template: template as Record<string, unknown> } : {}) });
  const n = report.native;
  const note = `pptx: ${report.slides} slide(s) · ${n.text} text boxes · ${n.shapes} shapes · ${n.charts} charts · ${n.tables} tables · ${n.pictures + n.vectors} pictures`
    + `${report.masters === 'template' ? ' · on the template\'s own masters and layouts' : ''}${report.dropped.length ? ` · ${report.dropped.length} item(s) left out` : ''}`;
  return { bytes: Buffer.from(bytes), note };
}

interface RenderOpts { fmt: string; noWatermark: boolean; embedFonts: boolean; title?: string }

async function renderDoc(doc: Doc, o: RenderOpts): Promise<string | Buffer> {
  const watermark = o.noWatermark ? false : undefined;
  if (o.fmt === 'png') return svgToPngBuffer(docToSvg(doc, { embedFonts: true, watermark }), doc);
  if (o.fmt === 'json') return JSON.stringify(doc, null, 2) + '\n';
  if (o.fmt === 'mermaid') return docToMermaid(doc) + '\n';
  if (o.fmt === 'html') return docToHtml(doc, docToSvg(doc, { embedFonts: true, watermark, animateFlow: false, animateCharts: true }), { title: o.title, shareHash: await shareHashFor(doc) });
  // a file carries the faces it draws in (`--embed-fonts` is now the default)
  return docToSvg(doc, { embedFonts: true, watermark });
}

// ───────────────────────────────────────────────────── render

async function cmdRender(pos: string[], flags: Flags, stdinText: string | undefined, io: CliIo): Promise<CliResult> {
  const outPath = str(flags, 'output');
  const outDir = str(flags, 'out-dir');
  const ext = outPath ? extname(outPath).toLowerCase().slice(1) : '';
  const fmt = oneOf('format', str(flags, 'format') ?? (ext === 'mmd' ? 'mermaid' : ext || 'svg'), ['svg', 'png', 'html', 'json', 'mermaid', 'pptx'] as const)!;
  if (fmt === 'pptx') return cmdRenderPptx(pos, flags, stdinText, outPath);
  const direction = normalizeDirection(str(flags, 'direction'));
  const views = oneOf('--views mode', str(flags, 'views'), ['single', 'overview-detail', 'auto'] as const);
  const compactLegend = flags['compact-legend'] === 'auto' ? 'auto' : flags['compact-legend'] === true ? true : undefined;
  if (flags['compact-legend'] !== undefined && compactLegend === undefined) throw new UsageError(`--compact-legend takes "auto" or no value, got "${String(flags['compact-legend'])}"`);
  const port = number('--port', str(flags, 'port'), 0);
  const ro: RenderOpts = { fmt, noWatermark: Boolean(flags['no-watermark']), embedFonts: Boolean(flags['embed-fonts']) };
  const co: CompileOpts = { direction, compactLegend, views };
  if (outPath && outDir) throw new UsageError('use either -o <file> or --out-dir <dir>, not both');

  const { inputs, batch } = expandInputs(pos.length ? pos : ['-']);

  if (flags.watch) {
    if (batch || !inputs[0].path) throw new UsageError('--watch needs exactly one input file');
    return startWatch(inputs[0].path, co, ro, outPath, port ?? 0, io);
  }

  if (batch) {
    if (!outDir) throw new UsageError('rendering several inputs needs --out-dir <dir>');
    if (inputs.some((i) => !i.path)) throw new UsageError('stdin ("-") cannot be mixed into a batch');
    const taken = new Map<string, string>();
    let out = '', err = '', failed = 0;
    for (const inp of inputs) {
      try {
        const pages = compilePages(readInput(inp, stdinText), inp.path, co);
        const stem = outputStem(inp.path!, taken, inp.label);
        const written: string[] = [];
        for (const [i, page] of pages.entries()) {
          const name = pages.length > 1 ? `${stem}-${String(i + 1).padStart(2, '0')}-${safeName(page.id)}` : stem;
          const target = join(outDir, `${name}.${FMT_EXT[fmt]}`);
          writeOut(target, await renderDoc(page.doc, { ...ro, title: titleOf(inp.path, page.name) }));
          written.push(target);
        }
        out += `ok    ${inp.label} -> ${written.join(', ')}\n`;
      } catch (e) {
        if (e instanceof UsageError) throw e;
        failed++;
        err += `FAIL  ${inp.label}: ${e instanceof FailError ? e.message : errText(e)}\n`;
      }
    }
    const summary = `${inputs.length - failed} rendered, ${failed} failed\n`;
    return { code: failed ? EXIT_FAIL : EXIT_OK, stdout: out + summary, stderr: err };
  }

  const inp = inputs[0];
  const pages = compilePages(readInput(inp, stdinText), inp.path, co);
  if (pages.length > 1) {
    const dir = outDir ?? (outPath ? dirname(outPath) : undefined);
    if (!dir) throw new UsageError(`${pages.length} pages result: give --out-dir <dir> (or -o <file>, which names the files)`);
    const base = outPath ? basename(outPath, extname(outPath)) : undefined;
    let out = '';
    for (const [i, page] of pages.entries()) {
      const n = `${String(i + 1).padStart(2, '0')}-${safeName(page.id)}`;
      const target = join(dir, `${base ? base + '-' : ''}${n}.${FMT_EXT[fmt]}`);
      writeOut(target, await renderDoc(page.doc, ro));
      out += `Wrote ${target}\n`;
    }
    return { code: EXIT_OK, stdout: out, stderr: '' };
  }
  const payload = await renderDoc(pages[0].doc, { ...ro, title: titleOf(inp.path, pages[0].name) });
  const target = outPath ?? (outDir ? join(outDir, `${outputStem(inp.path ?? 'diagram', new Map(), inp.label)}.${FMT_EXT[fmt]}`) : undefined);
  if (target) {
    writeOut(target, payload);
    return { code: EXIT_OK, stdout: `Wrote ${target}${typeof payload === 'string' ? '' : ` (${payload.byteLength} bytes)`}\n`, stderr: '' };
  }
  if (typeof payload !== 'string') {
    if (process.stdout.isTTY) throw new UsageError('refusing to write a PNG to the terminal; use -o <file> or pipe it');
    return { code: EXIT_OK, stdout: '', stderr: '', stdoutBuffer: payload };
  }
  return { code: EXIT_OK, stdout: payload, stderr: '' };
}

/** `render x.diagram.json -o x.pptx`: every page of the document (or the compiled diagram) as a slide. */
async function cmdRenderPptx(pos: string[], flags: Flags, stdinText: string | undefined, outPath: string | undefined): Promise<CliResult> {
  const { inputs, batch } = expandInputs(pos.length ? pos : ['-']);
  if (batch) throw new UsageError('a .pptx is made from one input; render the others separately');
  const inp = inputs[0];
  const source = readInput(inp, stdinText);
  let file: DiagramFile | undefined;
  if (/^\s*\{/.test(source)) {
    try {
      const raw = JSON.parse(source) as { pages?: unknown };
      if (Array.isArray(raw.pages)) { const r = jsonToDiagramFile(source); if (r.ok) file = r.file; }
    } catch { /* not a document: compiled below */ }
  }
  if (!file) {
    const pages = compilePages(source, inp.path, { direction: normalizeDirection(str(flags, 'direction')) });
    file = { id: pages[0].id, version: 2, title: pages[0].name || 'Diagram', pages: pages.map((p) => ({ id: p.id, name: p.name, doc: p.doc })) };
  }
  const { bytes, note } = await pptxOf(file);
  const target = outPath ?? (str(flags, 'out-dir') ? join(str(flags, 'out-dir')!, `${outputStem(inp.path ?? 'diagram', new Map(), inp.label)}.pptx`) : undefined);
  if (!target) {
    if (process.stdout.isTTY) throw new UsageError('refusing to write a .pptx to the terminal; use -o <file>.pptx');
    return { code: EXIT_OK, stdout: '', stderr: `${note}\n`, stdoutBuffer: bytes };
  }
  writeFileSync(target, bytes);
  return { code: EXIT_OK, stdout: `Wrote ${target} (${bytes.byteLength} bytes)\n`, stderr: `${note}\n` };
}

/** `a.mmd` -> `a`; a second `a.json` (or `x/a.mmd`) in the same batch gets a path-derived name instead of overwriting. */
function outputStem(path: string, taken: Map<string, string>, label: string): string {
  let stem = basename(path, extname(path));
  if (taken.has(stem) && taken.get(stem) !== path) stem = safeName(relative(process.cwd(), path).replace(/\.[^.]+$/, '').split(sep).join('__'));
  taken.set(stem, path);
  void label;
  return stem;
}

// ───────────────────────────────────────────────────── watch

const PREVIEW_HTML = (svg: string): string => `<!doctype html><html><head><meta charset="utf-8"><title>Plota live preview</title>
<style>body{margin:0;background:#f8fafc;font:14px system-ui,sans-serif;display:flex;flex-direction:column;align-items:center;min-height:100vh}
#err{display:none;width:100%;box-sizing:border-box;background:#fef2f2;color:#991b1b;border-bottom:1px solid #fecaca;padding:8px 16px;white-space:pre-wrap;font-family:ui-monospace,monospace}
#wrap{margin:16px;max-width:96vw;overflow:auto;background:#fff;box-shadow:0 4px 24px rgba(15,23,42,.08);border-radius:12px;padding:16px}</style></head>
<body><div id="err"></div><div id="wrap">${svg}</div><script>
const wrap = document.getElementById('wrap'), err = document.getElementById('err');
const es = new EventSource('/events');
es.onmessage = async (m) => {
  const s = JSON.parse(m.data);
  err.style.display = s.error ? 'block' : 'none';
  err.textContent = s.error ? 'Parse error (showing the last good drawing): ' + s.error : '';
  if (s.reloaded) wrap.innerHTML = await (await fetch('/diagram.svg')).text();
};
</script></body></html>`;

async function startWatch(inputPath: string, co: CompileOpts, ro: RenderOpts, outPath: string | undefined, port: number, io: CliIo): Promise<CliResult> {
  if (ro.fmt === 'png') throw new UsageError('--watch previews SVG; drop --format png (or render once without --watch)');
  if (!existsSync(inputPath)) throw new FailError(`input file not found: ${inputPath}`);
  const log = io.log ?? ((l: string) => { process.stderr.write(l + '\n'); });
  const co1: CompileOpts = { ...co, views: 'single' };
  let latestSvg = '<p style="padding:2em;font-family:sans-serif">Waiting for a valid diagram…</p>';
  let error: string | null = null;
  const clients = new Set<ServerResponse>();
  const push = (reloaded: boolean): void => {
    for (const c of clients) c.write(`data: ${JSON.stringify({ error, reloaded })}\n\n`);
  };
  const rebuild = async (initial: boolean): Promise<void> => {
    try {
      const doc = compilePages(readFileSync(inputPath, 'utf8'), inputPath, co1)[0].doc;
      latestSvg = docToSvg(doc, { embedFonts: true, watermark: ro.noWatermark ? false : undefined });
      error = null;
      if (outPath) writeOut(outPath, await renderDoc(doc, ro));
      if (!initial) log(`plota: rebuilt ${basename(inputPath)}`);
      push(true);
    } catch (e) {
      // keep serving the last good drawing; the page shows the error
      error = e instanceof Error ? e.message : String(e);
      log(`plota: ${basename(inputPath)}: ${error} (still serving the last good drawing)`);
      push(false);
    }
  };
  await rebuild(true);

  const srv: Server = createServer((req, resp) => {
    if (!localHost(req.headers.host)) { resp.writeHead(421); resp.end(); return; }
    if (req.url === '/events') {
      resp.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      resp.write(`data: ${JSON.stringify({ error, reloaded: false })}\n\n`);
      clients.add(resp);
      req.on('close', () => clients.delete(resp));
      return;
    }
    if (req.url === '/diagram.svg') { resp.writeHead(200, { 'Content-Type': 'image/svg+xml' }); resp.end(latestSvg); return; }
    resp.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    resp.end(PREVIEW_HTML(latestSvg));
  });
  await new Promise<void>((ok, bad) => {
    srv.once('error', (e) => bad(new FailError(`cannot listen on port ${port}: ${errText(e)}`)));
    srv.listen(port, '127.0.0.1', () => ok());
  });

  // watch the directory: editors that save by rename-and-replace drop a watch on the file itself
  let timer: ReturnType<typeof setTimeout> | undefined;
  const target = basename(inputPath);
  let watcher: FSWatcher | undefined;
  try {
    watcher = watch(dirname(inputPath), (_ev, name) => {
      if (name && name !== target) return;
      clearTimeout(timer);
      timer = setTimeout(() => { void rebuild(false); }, 60);
    });
    watcher.on('error', (e) => log(`plota: watcher error: ${errText(e)}`));
  } catch (e) {
    srv.close();
    throw new FailError(`cannot watch ${inputPath}: ${errText(e)}`);
  }
  const addr = srv.address();
  const p = typeof addr === 'object' && addr ? addr.port : port;
  const stop = (): void => { clearTimeout(timer); watcher?.close(); for (const c of clients) c.end(); srv.close(); srv.closeAllConnections?.(); };
  return { code: EXIT_OK, stdout: `Watching ${inputPath} at http://127.0.0.1:${p}\n`, stderr: '', stop };
}

// ───────────────────────────────────────────────────── critique

function critiqueOne(doc: Doc, dir: string | undefined) {
  const ev = evaluateDoc(doc, { dir });
  const rev = (ev.measures.review ?? {}) as Record<string, any>;
  const codes: Record<string, number> = {};
  for (const [code, list] of Object.entries((rev.defects ?? {}) as Record<string, unknown>)) {
    const n = Array.isArray(list) ? list.length : Number(list) || 0;
    if (n > 0) codes[code] = n;
  }
  return {
    title: doc.title,
    width: doc.width,
    height: doc.height,
    score: ev.penalty.score,
    bands: ev.penalty.bands,
    feasibility: ev.penalty.feasibility,
    tie: ev.penalty.tie,
    crossings: ev.measures.crossings as number,
    defectCounts: Object.fromEntries(Object.entries(rev).filter(([, v]) => typeof v === 'number' && v > 0)),
    defectCodes: codes,
    defects: rev,
  };
}

/** The gate failures of one report (empty = passes). */
function gateFailures(r: ReturnType<typeof critiqueOne>, maxScore: number | undefined, failOn: string[]): string[] {
  const out: string[] = [];
  if (maxScore !== undefined && r.score > maxScore) out.push(`score ${r.score} > max ${maxScore}`);
  for (const name of failOn) {
    const lc = name.toLowerCase();
    if (lc === 'crossings') { if (r.crossings > 0) out.push(`crossings=${r.crossings}`); continue; }
    if (lc === 'feasibility') {
      const bad = Object.entries(r.feasibility as unknown as Record<string, number>).filter(([, v]) => v > 0);
      if (bad.length) out.push(`feasibility: ${bad.map(([k, v]) => `${k}=${v}`).join(', ')}`);
      continue;
    }
    for (const [code, n] of Object.entries(r.defectCodes)) {
      if (code.toLowerCase() === lc || code.split('_')[0].toLowerCase() === lc) out.push(`${code}=${n}`);
    }
  }
  return out;
}

function cmdCritique(pos: string[], flags: Flags, stdinText: string | undefined): CliResult {
  const dirStr = str(flags, 'direction');
  const direction = normalizeDirection(dirStr);
  const compactLegend = flags['compact-legend'] === 'auto' ? 'auto' : flags['compact-legend'] ? true : undefined;
  const maxScore = number('--max-score', str(flags, 'max-score'), 0);
  const failOn = (str(flags, 'fail-on') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (flags['fail-on'] !== undefined && !failOn.length) throw new UsageError('--fail-on needs at least one defect name');
  const { inputs, batch } = expandInputs(pos.length ? pos : ['-']);
  const reports: { file: string; error?: string; report?: ReturnType<typeof critiqueOne>; failures: string[] }[] = [];
  for (const inp of inputs) {
    try {
      const page = compilePages(readInput(inp, stdinText), inp.path, { direction, compactLegend })[0];
      const report = critiqueOne(page.doc, dirStr);
      reports.push({ file: inp.label, report, failures: gateFailures(report, maxScore, failOn) });
    } catch (e) {
      if (e instanceof UsageError) throw e;
      reports.push({ file: inp.label, error: e instanceof Error ? e.message : String(e), failures: [] });
    }
  }
  const passed = reports.every((r) => !r.error && !r.failures.length);
  const code = passed ? EXIT_OK : EXIT_FAIL;
  const errLines = reports.map((r) => (r.error ? `${batch ? r.file + ': ' : ''}${r.error}` : r.failures.length ? `${batch ? r.file + ': ' : ''}gate failed: ${r.failures.join('; ')}` : '')).filter(Boolean);
  const stderr = errLines.map((l) => `plota: ${l}\n`).join('');

  if (flags.json) {
    const one = (r: (typeof reports)[number]) => (r.report ? { ...r.report, passed: !r.failures.length, failures: r.failures } : { error: r.error, passed: false, failures: [] as string[] });
    const body = batch ? { passed, files: reports.map((r) => ({ file: r.file, ...one(r) })) } : one(reports[0]);
    return { code, stdout: JSON.stringify(body, null, 2) + '\n', stderr };
  }
  const text = reports.map((r) => {
    if (!r.report) return `${batch ? r.file + ': ' : ''}ERROR ${r.error}`;
    const x = r.report;
    const lines = [
      `Title:       ${x.title} (${x.width}x${x.height})`,
      `Score:       ${x.score} (struck=${x.bands.struck}, tracing=${x.bands.tracing}, tidy=${x.bands.tidy}, page=${x.bands.page})`,
      `Geometry:    bends=${x.tie.bends}, length=${x.tie.length}, crossings=${x.crossings}`,
      `Defects:     ${Object.keys(x.defectCounts).length === 0 ? 'none' : Object.entries(x.defectCounts).map(([k, n]) => `${k}=${n}`).join(', ')}`,
      `Codes:       ${Object.keys(x.defectCodes).length === 0 ? 'none' : Object.entries(x.defectCodes).map(([k, n]) => `${k}=${n}`).join(', ')}`,
      `Gate:        ${r.failures.length ? 'FAIL ' + r.failures.join('; ') : 'pass'}`,
    ];
    return batch ? `${r.file}\n${lines.map((l) => '  ' + l).join('\n')}` : lines.join('\n');
  }).join('\n') + '\n';
  return { code, stdout: text, stderr };
}

// ───────────────────────────────────────────────────── views

async function cmdViews(pos: string[], flags: Flags, stdinText: string | undefined): Promise<CliResult> {
  const fmt = oneOf('format', str(flags, 'format') ?? 'svg', ['svg', 'png'] as const)!;
  const compactLegend = flags['compact-legend'] === 'auto' ? 'auto' : flags['compact-legend'] ? true : undefined;
  const outDir = str(flags, 'out-dir');
  if (pos.length > 1) throw new UsageError('views takes one input');
  const inp = expandInputs(pos.length ? pos : ['-']).inputs[0];
  const source = readInput(inp, stdinText);
  if (detectInputFormat(source, inp.path) !== 'mermaid') throw new FailError('views needs Mermaid flowchart source');
  const v = mermaidToFile(source, { views: 'overview-detail', compactLegend });
  if (!v.ok) throw new FailError(String(v.error).split('\n')[0]);
  const pages = v.file.pages;
  const info = pages.map((p, i) => ({ id: p.id, title: p.name, kind: v.views[i]?.kind ?? 'single' }));
  if (outDir) {
    const files: string[] = [];
    for (const [i, p] of pages.entries()) {
      const target = join(outDir, `${String(i + 1).padStart(2, '0')}-${safeName(p.id)}.${fmt}`);
      writeOut(target, await renderDoc(p.doc as Doc, { fmt, noWatermark: Boolean(flags['no-watermark']), embedFonts: Boolean(flags['embed-fonts']) }));
      files.push(target);
    }
    if (flags.json) return { code: EXIT_OK, stdout: JSON.stringify({ pages: info, files }, null, 2) + '\n', stderr: '' };
    return { code: EXIT_OK, stdout: files.map((f, i) => `Wrote ${f}  (${info[i].kind}: ${info[i].title})\n`).join(''), stderr: '' };
  }
  const summary = {
    count: pages.length,
    pages: pages.map((p, i) => ({ ...info[i], nodes: Object.keys(p.doc.nodes).length, edges: Object.keys(p.doc.edges).length })),
  };
  return { code: EXIT_OK, stdout: JSON.stringify(summary, null, 2) + '\n', stderr: '' };
}

// ───────────────────────────────────────────────────── bootstrap

function bootstrapWorkspace(dir: string): string {
  const root = resolve(dir);
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new FailError(`not a directory: ${dir}`);
  // the analyzer's container view when it finds runtime components; the folder sketch otherwise
  try {
    const scan = scanDirectory(root);
    const model = analyzeRepo(scan, { allPaths: scan.allPaths, defaultName: basename(root) });
    const ctx = repoDiagrams(model, ['context'])[0];
    if (ctx?.tool === 'create_architecture_spec') return archToMermaid(ctx.args);
  } catch { /* fall back to the folder sketch */ }
  const pkgPath = join(root, 'package.json');
  let title = basename(root) || 'Workspace';
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      if (pkg.name) title = String(pkg.name);
    } catch { /* ignore */ }
  }
  const srcDir = existsSync(join(root, 'src')) ? join(root, 'src') : root;
  const entries = readdirSync(srcDir).filter((name) => !name.startsWith('.') && name !== 'node_modules' && name !== 'dist');
  const dirs = entries.filter((name) => {
    try { return statSync(join(srcDir, name)).isDirectory(); } catch { return false; }
  }).slice(0, 8);
  const lines: string[] = ['---', `title: ${title} Architecture`, '---', 'flowchart LR'];
  if (!dirs.length) {
    lines.push('  entry([Entry]) --> core[Core Module] --> output([Output])');
    return lines.join('\n') + '\n';
  }
  lines.push(`  app([${title}])`);
  for (const d of dirs) lines.push(`  app --> ${d.replace(/\W+/g, '_')}[${d}]`);
  return lines.join('\n') + '\n';
}

// ───────────────────────────────────────────────────── analyze

const ANALYZE_FORMATS = ['svg', 'png', 'html'] as const;

/** One diagram drawn locally and written out; returns the file names (relative to the out dir). */
async function writeDiagram(d: RepoDiagram, outDir: string, formats: readonly string[], noWatermark: boolean): Promise<{ files: string[]; lint: ReturnType<typeof lintDoc>; layout: string }> {
  const r = renderRepoDiagram(d);
  const files: string[] = [];
  const put = (name: string, data: string | Buffer): void => { writeOut(join(outDir, name), data); files.push(name); };
  put(`${d.id}.diagram.json`, docToJson(r.doc));
  put(`${d.id}.${r.sourceKind === 'mermaid' ? 'mmd' : 'plota'}`, r.source);
  for (const f of formats) put(`${d.id}.${f}`, await renderDoc(r.doc as Doc, { fmt: f, noWatermark, embedFonts: true, title: d.title }));
  return { files, lint: lintDoc(r.doc), layout: r.layout };
}

async function cmdAnalyze(pos: string[], flags: Flags): Promise<CliResult> {
  if (pos.length > 1) throw new UsageError('analyze takes one directory');
  let kinds;
  try { kinds = parseKinds(str(flags, 'kinds')); } catch (e) { throw new UsageError((e as Error).message); }
  const formats = (str(flags, 'format') ?? 'svg').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  for (const f of formats) if (!(ANALYZE_FORMATS as readonly string[]).includes(f)) throw new UsageError(`analyze writes ${ANALYZE_FORMATS.join(', ')} (got "${f}"); the .diagram.json is always written`);
  const outDir = str(flags, 'output') ?? str(flags, 'out-dir');
  let model: RepoModel;
  const modelPath = str(flags, 'model');
  if (modelPath) {
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(modelPath, 'utf8')); } catch (e) { throw new FailError(`cannot read the repo model ${modelPath}: ${errText(e)}`); }
    model = normalizeModel(raw);
  } else {
    const root = resolve(pos[0] ?? '.');
    if (!existsSync(root) || !statSync(root).isDirectory()) throw new FailError(`not a directory: ${pos[0] ?? '.'}`);
    const scan = scanDirectory(root);
    model = analyzeRepo(scan, { allPaths: scan.allPaths, defaultName: basename(root) });
  }
  const diagrams = repoDiagrams(model, kinds);
  if (!outDir) {
    if (flags.json) {
      const body = { model, diagrams: diagrams.map((d) => ({ id: d.id, kind: d.kind, title: d.title, summary: d.summary, sources: d.sources, call: { tool: d.tool, args: d.args } })) };
      return { code: EXIT_OK, stdout: JSON.stringify(body, null, 2) + '\n', stderr: '' };
    }
    return { code: EXIT_OK, stdout: summaryMarkdown(model, diagrams), stderr: diagrams.length ? '' : 'plota: no diagram could be drawn from this repository\n' };
  }
  const written: Record<string, string[]> = {};
  const report: { id: string; kind: string; title: string; summary: string; files: string[]; score?: number; feasible?: boolean; layout?: string; error?: string }[] = [];
  let failed = 0;
  for (const d of diagrams) {
    try {
      const w = await writeDiagram(d, outDir, formats, Boolean(flags['no-watermark']));
      written[d.id] = w.files;
      report.push({ id: d.id, kind: d.kind, title: d.title, summary: d.summary, files: w.files.map((f) => join(outDir, f)), score: Math.round(w.lint.score * 100) / 100, feasible: w.lint.feasible, layout: w.layout });
    } catch (e) {
      failed++;
      report.push({ id: d.id, kind: d.kind, title: d.title, summary: d.summary, files: [], error: e instanceof Error ? e.message : String(e) });
    }
  }
  writeOut(join(outDir, 'repo-model.json'), JSON.stringify(model, null, 2) + '\n');
  writeOut(join(outDir, 'README.md'), summaryMarkdown(model, diagrams, written));
  const code = failed ? EXIT_FAIL : EXIT_OK;
  if (flags.json) return { code, stdout: JSON.stringify({ name: model.name, outDir, model: join(outDir, 'repo-model.json'), index: join(outDir, 'README.md'), diagrams: report }, null, 2) + '\n', stderr: '' };
  const lines = report.map((r) => (r.error ? `FAIL  ${r.id}: ${r.error}` : `ok    ${r.id.padEnd(10)} ${r.title} · ${r.summary} · score ${r.score}${r.feasible ? '' : ' (overlaps)'}`));
  return { code, stdout: `${lines.join('\n')}\nwrote ${diagrams.length - failed} diagram(s), repo-model.json and README.md to ${outDir}\n`, stderr: '' };
}

// ───────────────────────────────────────────────────── entry

async function cmdImportImage(pos: string[], flags: Flags): Promise<CliResult> {
  const imagePath = pos[0];
  if (!imagePath) throw new UsageError('plota import-image <image_file> [-o output.dsl/svg/png/json]');

  const { DEFAULT_VISION_PRECISION, VISION_PRECISIONS } = await import('../io/visionAssets.ts');
  const precision = (str(flags, 'precision') ?? DEFAULT_VISION_PRECISION) as (typeof VISION_PRECISIONS)[number];
  if (!VISION_PRECISIONS.includes(precision)) throw new UsageError(`--precision must be one of ${VISION_PRECISIONS.join(', ')}`);
  const engine = str(flags, 'engine') ?? 'js';
  if (engine !== 'js' && engine !== 'python') throw new UsageError('--engine must be js or python');
  const modelPath = str(flags, 'model');
  const pythonPath = str(flags, 'python');
  if ((modelPath || pythonPath) && engine !== 'python') throw new UsageError('--model and --python apply to --engine python only');

  const { importImageToDoc } = await import('../io/importVisionNode.ts');
  let told = false;
  let doc: Doc;
  try {
    doc = await importImageToDoc(imagePath, {
      precision,
      engine,
      modelPath,
      pythonPath,
      onProgress: (p) => {
        if (p.phase === 'download' && !told) {
          told = true;
          process.stderr.write(`plota: downloading vision models (${p.total ? `${Math.round(p.total / 1e6)} MB, ` : ''}first time only)\n`);
        }
      },
    });
  } catch (e) {
    throw new FailError(`image import failed: ${errText(e)}`);
  }

  const outArg = str(flags, 'output');
  const fmtArg = str(flags, 'format');

  let fmt = fmtArg;
  if (!fmt) {
    if (outArg && outArg !== '-') {
      const ext = extname(outArg).toLowerCase();
      if (ext === '.svg') fmt = 'svg';
      else if (ext === '.png') fmt = 'png';
      else if (ext === '.json') fmt = 'json';
      else if (ext === '.dsl') fmt = 'dsl';
      else fmt = 'dsl';
    } else {
      fmt = 'dsl';
    }
  }

  const outPath = outArg ?? `${basename(imagePath, extname(imagePath))}.${fmt === 'json' ? 'diagram.json' : fmt}`;

  if (fmt === 'dsl') {
    for (const n of Object.values(doc.nodes)) {
      if (n.text) n.text = n.text.replace(/\r?\n/g, ' ');
    }
    const dsl = `layout: tidy\n${docToCode(doc, { positions: 'never', mode: 'cloud' })}`;
    if (outArg === '-' || !outArg) {
      return { code: EXIT_OK, stdout: dsl, stderr: '' };
    }
    writeOut(outPath, dsl);
  } else if (fmt === 'svg') {
    const svg = docToSvg(doc, { embedFonts: true, watermark: false });
    if (outArg === '-') {
      return { code: EXIT_OK, stdout: svg, stderr: '' };
    }
    writeOut(outPath, svg);
  } else if (fmt === 'png') {
    const svg = docToSvg(doc, { embedFonts: true, watermark: false });
    const buf = await svgToPngBuffer(svg, doc);
    if (outArg === '-') {
      return { code: EXIT_OK, stdout: '', stdoutBuffer: buf, stderr: '' };
    }
    writeFileSync(outPath, buf);
  } else {
    const json = docToJson(doc);
    if (outArg === '-') {
      return { code: EXIT_OK, stdout: json, stderr: '' };
    }
    writeOut(outPath, json);
  }

  return { code: EXIT_OK, stdout: `Successfully imported ${imagePath} -> ${outPath}\n`, stderr: '' };
}

// ───────────────────────────────────────────────────── deck

const IMAGE_MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp' };

async function cmdDeck(pos: string[], flags: Flags, stdinText: string | undefined): Promise<CliResult> {
  if (pos.length !== 1) throw new UsageError('deck takes one spec file (or - for stdin)');
  const { inputs } = expandInputs(pos);
  const specPath = inputs[0].path;
  let text = readInput(inputs[0], stdinText);
  // "bullets" for "points", "kpis" for "items": read as meant, and said on stderr
  let read: string[] = [];
  try { const r = readSpecAliases(JSON.parse(text)); if (r.notes.length) { text = JSON.stringify(r.spec); read = r.notes; } } catch { /* not JSON: buildDeck explains */ }
  const theme = deckTheme(str(flags, 'theme'));
  const base = specPath ? dirname(resolve(specPath)) : process.cwd();
  // a slide image is a data URI, or a file next to the spec
  const loadImage = (ref: string): string | undefined => {
    const mime = IMAGE_MIME[extname(ref).toLowerCase()];
    if (!mime) return undefined;
    try { return `data:${mime};base64,${readFileSync(resolve(base, ref)).toString('base64')}`; } catch { return undefined; }
  };
  let template: unknown;
  // a saved template (by name, from the template library): either kind, built with buildOnTemplate
  let saved: DiagramFile | undefined;
  let savedBase: DiagramFile | undefined;
  const tplPath = str(flags, 'template');
  if (tplPath && !existsSync(tplPath) && !/\.json$/i.test(tplPath)) {
    const dir = templatesDir();
    try { saved = loadDirTemplate(tplPath, dir); } catch (e) { throw new FailError(`saved template "${tplPath}": ${errText(e)}`); }
    if (!saved) {
      const names = listDirTemplates(dir).map((t) => t.name);
      throw new FailError(`no template file or saved template named "${tplPath}" (${names.length ? `saved: ${names.join(', ')}` : `the library ${tilde(dir)} is empty; save one with "plota template save x.pptx --name N"`})`);
    }
    if (templateOf(saved)) template = saved;
    else {
      const base = lookOf(saved)?.baseTemplate;
      if (base) { try { savedBase = loadDirTemplate(base, dir); } catch { savedBase = undefined; } }
      if (savedBase && templateOf(savedBase)) template = savedBase;
    }
  } else if (tplPath) {
    try { template = JSON.parse(readFileSync(tplPath, 'utf8')); } catch (e) { throw new FailError(`cannot read template ${tplPath}: ${errText(e)}`); }
    if (!templateOf(template)) {
      if (isPresentationTemplate(template)) { saved = template as DiagramFile; template = undefined; }
      else throw new FailError(`${tplPath} is not a Plota slide template (make one with "plota template import x.pptx")`);
    }
  }
  let brand: ReturnType<typeof readBrand> | undefined;
  const brandPath = str(flags, 'brand');
  if (brandPath) {
    try { brand = readBrand(readFileSync(brandPath, 'utf8')); } catch (e) { throw new FailError(`${brandPath}: ${errText(e)}`); }
  }
  let res: ReturnType<typeof buildDeck>;
  try {
    res = saved
      ? buildOnTemplate(saved, text, { loadImage, ...(brand ? { brand } : {}), ...(savedBase ? { base: savedBase } : {}) })
      : buildDeck(text, { theme, loadImage, ...(template ? { template: template as Record<string, unknown> } : {}), ...(brand ? { brand } : {}) });
  } catch (e) {
    if (e instanceof DeckSpecError) throw new FailError(e.problems.length > 1 ? `invalid deck spec:\n  ${e.problems.join('\n  ')}` : e.message);
    throw e;
  }
  const sum = lintSummary(res.issues);
  const report = res.issues.map((i) => formatIssue(i) + '\n').join('')
    + (read.length ? `read as meant: ${read.join('; ')}\n` : '')
    + `deck: ${res.stats.pages} slides · theme ${res.theme} · ${sum.errors} error(s) · ${sum.warnings} warning(s)\n`;
  const code = sum.errors ? EXIT_FAIL : EXIT_OK;
  const out = str(flags, 'output');
  // --lint alone reports and writes nothing; with -o the file is written too (it used to be dropped without a word)
  if (flags.lint && !out) return { code, stdout: report, stderr: '' };
  if (out && extname(out).toLowerCase() === '.pptx') {
    const { bytes, note } = await pptxOf(res.file, template);
    writeFileSync(out, bytes);
    return { code, stdout: '', stderr: report.replace(/\n$/, ` · wrote ${out}\n`) + `${note}\n` };
  }
  const html = out ? extname(out).toLowerCase() === '.html' || extname(out).toLowerCase() === '.htm' : false;
  const body = html ? deckToHtml(res.file) : diagramFileToJson(res.file, 1);
  if (!out) return { code, stdout: body, stderr: report };
  writeOut(out, body);
  return { code, stdout: '', stderr: report.replace(/\n$/, ` · wrote ${out}\n`) };
}

// ───────────────────────────────────────────────────── chart

async function cmdChart(pos: string[], flags: Flags, stdinText: string | undefined): Promise<CliResult> {
  if (pos.length !== 1) throw new UsageError('chart takes one data file: CSV, TSV or a JSON chart spec (or - for stdin)');
  const { inputs } = expandInputs(pos);
  const text = readInput(inputs[0], stdinText);
  const rawType = str(flags, 'type');
  const type = rawType ? resolveChartType(rawType) : undefined;
  if (rawType && !type) throw new UsageError(`unknown chart type "${rawType}" (expected ${CHART_TYPES.join(' | ')})`);
  let spec: ChartSpec | undefined;
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let raw: unknown;
    try { raw = JSON.parse(trimmed); } catch (e) { throw new FailError(`not valid JSON: ${errText(e)}`); }
    // a spec {type?, data, ...}, bare data {categories, series}, or rows [[...]]
    const obj = raw as Record<string, unknown>;
    spec = normalizeChartSpec(Array.isArray(raw) ? { data: { rows: raw } } : obj && 'data' in obj ? obj : { data: obj });
  } else {
    if (!looksLikeChartData(text) && rowsFromCsv(text).length < 2) throw new FailError('no table found: expected a header row and at least one row of numbers');
    spec = chartFromCsv(text);
  }
  if (!spec) throw new FailError('not a chart spec');
  if (type) spec.type = type;
  else spec.type ??= suggestChartType(spec.data);
  const title = str(flags, 'title');
  if (title) spec.title = title;
  const unit = str(flags, 'unit');
  if (unit) spec.unit = unit;
  const palette = str(flags, 'palette');
  if (palette) spec.palette = palette.includes(',') ? palette.split(',').map((s) => s.trim()) : palette as ChartSpec['palette'];
  if (flags.stacked) spec.stacked = true;
  if (flags.percent) spec.stacked = 'percent';
  if (flags.horizontal) spec.horizontal = true;
  applyChartFlags(spec, flags);
  const size = str(flags, 'size');
  let w: number | undefined;
  let h: number | undefined;
  if (size) {
    const m = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(size);
    if (!m) throw new UsageError('--size takes WIDTHxHEIGHT, e.g. 640x400');
    [w, h] = [Math.max(120, +m[1]), Math.max(90, +m[2])];
  }
  const doc = chartDoc(spec, { w, h });
  const out = str(flags, 'output');
  const ext = out ? extname(out).toLowerCase() : '';
  const fmt = str(flags, 'format') ?? (ext === '.png' ? 'png' : ext === '.html' || ext === '.htm' ? 'html' : ext === '.json' ? 'json' : 'svg');
  const body = await renderDoc(doc, { fmt, noWatermark: true, embedFonts: true, title: spec.title });
  const note = `chart: ${spec.type}${spec.title ? ` · ${spec.title}` : ''}`;
  if (!out) {
    if (Buffer.isBuffer(body)) return { code: EXIT_OK, stdout: '', stdoutBuffer: body, stderr: `${note}\n` };
    return { code: EXIT_OK, stdout: body, stderr: `${note}\n` };
  }
  writeOut(out, body);
  return { code: EXIT_OK, stdout: '', stderr: `${note} · wrote ${out}\n` };
}

/** --preset, the annotation flags and the motion flags, validated like the JSON spec. */
function applyChartFlags(spec: ChartSpec, flags: Flags): void {
  const preset = str(flags, 'preset');
  if (preset) spec.preset = oneOf('preset', preset, [...CHART_PRESETS]) as ChartSpec['preset'];
  const ann: Record<string, unknown>[] = [];
  const target = str(flags, 'target');
  if (target) {
    const [v, ...label] = target.split(':');
    if (!Number.isFinite(Number(v))) throw new UsageError('--target takes a number, optionally with a label: 90 or 90:Plan');
    ann.push({ kind: 'target', value: Number(v), ...(label.length ? { label: label.join(':') } : {}) });
  }
  for (const k of (str(flags, 'mark') ?? '').split(',').map((x) => x.trim()).filter(Boolean)) ann.push({ kind: oneOf('mark', k, ['max', 'min', 'average']) });
  const callout = str(flags, 'callout');
  if (callout) {
    const i = callout.indexOf('=');
    ann.push(i > 0 ? { kind: 'callout', at: callout.slice(0, i).trim(), label: callout.slice(i + 1).trim() } : { kind: 'callout', label: callout });
  }
  if (ann.length) spec.annotations = [...(spec.annotations ?? []), ...(cleanAnnotations(ann) ?? [])];
  const hl = str(flags, 'highlight');
  if (hl) spec.data = { ...spec.data, highlight: hl.split(',').map((x) => x.trim()).filter(Boolean) };
  if (flags.still) { spec.animation = false; return; }
  const raw: Record<string, unknown> = spec.animation ? { ...spec.animation } : {};
  const entry = str(flags, 'animate');
  if (entry) {
    if (entry === 'none') { spec.animation = false; return; }
    raw.entry = oneOf('animate', entry, ['auto', 'grow', 'draw', 'sweep', 'fade', 'rise']);
  }
  const duration = str(flags, 'duration');
  if (duration) raw.duration = /^\d+$/.test(duration) ? Number(duration) : oneOf('duration', duration, ['fast', 'normal', 'slow']);
  const easing = str(flags, 'easing');
  if (easing) raw.easing = oneOf('easing', easing, ['smooth', 'snappy', 'gentle', 'spring', 'linear']);
  const stagger = str(flags, 'stagger');
  if (stagger) raw.stagger = oneOf('stagger', stagger, ['none', 'points', 'series']);
  const story = str(flags, 'story');
  if (story) raw.story = oneOf('story', story, ['series', 'points']);
  if (Object.keys(raw).length) {
    const a = cleanAnimation(raw);
    if (a !== undefined) spec.animation = a;
  }
}

/** `--theme`: a bundled theme id, or a theme.json file (a path, or anything ending in .json). */
function deckTheme(v: string | undefined): string | DeckTheme | undefined {
  if (v === undefined) return undefined;
  if (THEME_IDS.includes(v.toLowerCase())) return v.toLowerCase();
  if (!/\.json$/i.test(v) && !existsSync(v)) return oneOf('theme', v, THEME_IDS);
  let text: string;
  try { text = readFileSync(v, 'utf8'); } catch (e) { throw new FailError(`cannot read theme ${v}: ${errText(e)}`); }
  try { return readThemeFile(text); } catch (e) { throw new FailError(`${v}: ${(e as Error).message}`); }
}

// ───────────────────────────────────────────────────── template

async function cmdTemplate(pos: string[], flags: Flags): Promise<CliResult> {
  const sub = pos[0];
  if (sub === 'save') return cmdTemplateSave(pos, flags);
  if (sub === 'list' || sub === 'ls') return cmdTemplateList(pos, flags);
  if (sub === 'rm' || sub === 'remove' || sub === 'delete') return cmdTemplateRm(pos);
  if (sub !== 'import') throw new UsageError(`unknown template action "${sub ?? ''}" (expected import | save | list | rm)`);
  if (pos.length !== 2) throw new UsageError('template import takes one .pptx or .potx file');
  const file = pos[1];
  let bytes: Buffer;
  try { bytes = readFileSync(file); } catch (e) { throw new FailError(`cannot read ${file}: ${errText(e)}`); }
  let user: Awaited<ReturnType<typeof importPptxTemplate>>;
  try {
    user = await importPptxTemplate(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), basename(file));
  } catch (e) {
    throw new FailError(`${file}: ${(e as Error).message}`);
  }
  let conv: Awaited<ReturnType<typeof convertPptx>> | undefined;
  try {
    conv = await convertPptx(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), { fileName: basename(file) });
  } catch (e) {
    user.notes.push(`the layouts could not be reproduced: ${(e as Error).message}`);
  }
  if (conv?.template.brand) user.brand = conv.template.brand;
  // the reproduction's theme (it reads the slides' own colours when the masters are blank)
  if (conv) user.theme = conv.template.theme;
  const dir = str(flags, 'out') ?? (conv ? templateSkillName(conv.template) : skillFolderName(user));
  const wrote: string[] = [];
  let tplFile: string | undefined;
  if (conv) {
    tplFile = join(dir, 'template.diagram.json');
    writeOut(tplFile, deckToCompactJson(conv.file));
    wrote.push(tplFile);
    for (const n of conv.notes) if (!user.notes.includes(n)) user.notes.push(n);
  }
  const themePath = join(dir, 'theme.json');
  writeOut(themePath, themeFileJson(user));
  wrote.push(themePath);
  if (user.brand) {
    const bp = join(dir, 'brand.json');
    writeOut(bp, JSON.stringify(user.brand, null, 2) + '\n');
    wrote.push(bp);
  }
  if (flags.skill) {
    if (conv) {
      // a Claude Code skill folder: SKILL.md (front matter), references/, the worked example
      for (const [rel, body] of Object.entries(templateSkillFiles(conv.template))) {
        const fp = join(dir, rel);
        writeOut(fp, body);
        wrote.push(fp);
      }
    } else {
      const skillPath = join(dir, 'SKILL.md');
      writeOut(skillPath, brandSkillMarkdown(user, { template: false }));
      wrote.push(skillPath);
    }
  }
  const t = user.theme;
  const report = [
    `template: ${user.name} · ${user.slide.aspect} · ${user.layouts.length} layout(s) · fonts ${t.fontHead} / ${t.fontBody}`,
    ...(conv ? [`reproduced: ${conv.template.layouts.length} layout page(s) (${conv.template.layouts.map((l) => `${l.name}=${l.kind}`).slice(0, 12).join(', ')}${conv.template.layouts.length > 12 ? ', …' : ''}) and ${conv.template.samples.length} sample slide(s)`] : []),
    `palette: primary ${t.primary} · accent ${t.accents.accent} · ink ${t.ink} · bg ${t.bg} · dark ${t.darkBg}${t.logo ? ' · logo' : ''}`,
    ...(conv?.template.fidelity ? [`fidelity: ${conv.template.fidelity.exactPages}/${conv.template.fidelity.pages} pages exact · ${Object.entries(conv.template.fidelity.counts).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(' · ') || 'nothing approximated'}${conv.template.fidelity.slideLayouts ? ` · ${conv.template.fidelity.slideLayouts} designed slides used as layouts` : ''}`] : []),
    ...user.notes.map((n) => `note: ${n}`),
    ...wrote.map((w) => `wrote ${w}`),
    tplFile ? `build a deck on its layouts: plota deck talk.json --template ${tplFile}${flags.skill ? ` (read ${join(dir, 'SKILL.md')} first; ${join(dir, 'example.deck.json')} builds clean)` : ''}` : `build a deck: plota deck talk.json --theme ${themePath}`,
  ];
  return { code: EXIT_OK, stdout: report.join('\n') + '\n', stderr: '' };
}

/** `plota template save <file> --name N`: a .pptx/.potx, a template file, or a deck's look into the library. */
async function cmdTemplateSave(pos: string[], flags: Flags): Promise<CliResult> {
  if (pos.length !== 2) throw new UsageError('template save takes one file: a .pptx/.potx, a template.diagram.json or a deck .diagram.json');
  const file = pos[1];
  let bytes: Buffer;
  try { bytes = readFileSync(file); } catch (e) { throw new FailError(`cannot read ${file}: ${errText(e)}`); }
  const name = str(flags, 'name');
  let tpl: DiagramFile;
  let how: string;
  if (/\.(pptx|potx)$/i.test(file) || (bytes[0] === 0x50 && bytes[1] === 0x4b)) {
    try {
      const conv = await convertPptx(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), { fileName: basename(file) });
      tpl = conv.file;
    } catch (e) { throw new FailError(`${file}: ${(e as Error).message}`); }
    how = 'PowerPoint template';
  } else {
    const text = bytes.toString('utf8');
    let raw: unknown;
    try { raw = JSON.parse(text); } catch (e) { throw new FailError(`${file}: not valid JSON: ${errText(e)}`); }
    if (isPresentationTemplate(raw)) {
      tpl = readTemplateFile(text);
      how = templateOf(tpl) ? 'PowerPoint template' : 'deck look';
    } else {
      const parsed = jsonToDiagramFile(text);
      if (!parsed.ok || !(parsed.file.meta as { presentation?: unknown } | undefined)?.presentation) {
        throw new FailError(`${file} is neither a presentation template nor a deck (save a .pptx/.potx, a template.diagram.json from "plota template import", or a deck from "plota deck -o x.diagram.json")`);
      }
      const deck = parsed.file;
      const baseName = (deck.meta as { presentation?: { template?: string } }).presentation?.template;
      let base: DiagramFile | undefined;
      if (baseName) { try { base = loadDirTemplate(baseName); } catch { base = undefined; } }
      tpl = lookFromDeck(deck, { name: name ?? deck.title ?? basename(file).replace(/\.diagram\.json$|\.json$/i, ''), ...(base ? { base } : {}) });
      how = 'deck look';
    }
  }
  const tags = str(flags, 'tags');
  const description = str(flags, 'description');
  let saved;
  try {
    saved = saveDirTemplate(tpl, { ...(name ? { name } : {}), ...(description !== undefined ? { description } : {}), ...(tags !== undefined ? { tags: tags.split(',') } : {}) });
  } catch (e) { throw new FailError(`could not save the template: ${errText(e)}`); }
  const lines = [
    `saved: ${saved.name} · ${how} · ${saved.facts.layouts} layout(s) · ${saved.facts.aspect} · version ${saved.version}${saved.tags.length ? ` · tags ${saved.tags.join(', ')}` : ''}`,
    `wrote ${tilde(saved.path)}`,
    `build a deck on it: plota deck talk.json --template ${JSON.stringify(saved.name)} -o talk.pptx`,
  ];
  return { code: EXIT_OK, stdout: lines.join('\n') + '\n', stderr: '' };
}

function cmdTemplateList(pos: string[], flags: Flags): CliResult {
  if (pos.length !== 1) throw new UsageError('template list takes no file');
  const dir = templatesDir();
  const list = listDirTemplates(dir);
  if (flags.json) {
    return { code: EXIT_OK, stdout: JSON.stringify({ dir, templates: list.map(({ path, ...t }) => ({ ...t, path })) }, null, 2) + '\n', stderr: '' };
  }
  if (!list.length) return { code: EXIT_OK, stdout: `no saved templates in ${tilde(dir)} (plota template save x.pptx --name N)\n`, stderr: '' };
  const rows = list.map((t) => `${t.name}  ·  ${t.kind === 'pptx' ? 'PowerPoint' : 'deck look'} · ${t.facts.layouts} layout(s) · ${t.facts.aspect} · v${t.version} · ${new Date(t.updatedAt).toISOString().slice(0, 10)}${t.tags.length ? ` · ${t.tags.join(', ')}` : ''}${t.description ? `\n    ${t.description}` : ''}`);
  return { code: EXIT_OK, stdout: `${list.length} template(s) in ${tilde(dir)}\n${rows.join('\n')}\n`, stderr: '' };
}

function cmdTemplateRm(pos: string[]): CliResult {
  if (pos.length !== 2) throw new UsageError('template rm takes one template name');
  const dir = templatesDir();
  if (!findDirTemplate(pos[1], dir)) {
    const names = listDirTemplates(dir).map((t) => t.name);
    throw new FailError(`no saved template named "${pos[1]}"${names.length ? ` (saved: ${names.join(', ')})` : ''}`);
  }
  const t = removeDirTemplate(pos[1], dir)!;
  return { code: EXIT_OK, stdout: `removed ${t.name}\n`, stderr: '' };
}

// ───────────────────────────────────────────────────── skill

const tilde = (p: string): string => {
  const home = homedir();
  return p.startsWith(home + sep) ? `~${p.slice(home.length)}` : p;
};

/** Names people type for an agent. */
const AGENT_ALIASES: Record<string, string> = {
  claude: 'claude-code', vscode: 'copilot', 'vs-code': 'copilot', 'github-copilot': 'copilot', 'copilot-cli': 'copilot', 'gemini-cli': 'gemini',
  'codex-cli': 'codex', agents: 'agents-md', agy: 'antigravity', 'devin-desktop': 'devin', 'devin-cli': 'devin', 'grok-build': 'cursor', 'claude-ai': 'claude-desktop',
};

/** Agent ids from --agent: a list, `all`, or `auto` (detected). */
function pickAgents(raw: string, ids: string[], auto: () => string[], all: () => string[], what: string): string[] {
  const agents = raw === 'all' ? all() : raw === 'auto' ? auto() : raw.split(',').map((a) => a.trim().toLowerCase()).filter(Boolean).map((a) => AGENT_ALIASES[a] ?? a);
  const bad = agents.filter((a) => !ids.includes(a));
  if (bad.length) {
    const hint = closest(bad[0], ids);
    throw new UsageError(`unknown agent ${bad.map((b) => `"${b}"`).join(', ')}${hint ? ` (did you mean ${hint}?)` : ''}; ${what} takes ${ids.join(', ')}, all or auto`);
  }
  return agents;
}

/** The local server for --local: found, or a FailError that says how to point at it. */
function localServer(flags: Flags, required: boolean): string {
  const found = findLocalServer(str(flags, 'server'), dirname(fileURLToPath(import.meta.url)));
  if (found && !existsSync(found)) throw new FailError(`no MCP server at ${found}: build it first (cd mcp-diagram-server && npm run build), or fix --server`);
  if (found) return found;
  if (required) {
    throw new FailError('--local needs the MCP server\'s entry file, and none was found: it is not bundled with '
      + `${CLI_PACKAGE}. Pass --server /path/to/mcp-diagram-server/dist/index.js (or set PLOTA_MCP_SERVER), or drop --local to use the hosted server`);
  }
  return LOCAL_SERVER_PLACEHOLDER;
}

function mcpReport(res: McpInstallResult[], mode: McpMode, dryRun: boolean): string {
  const lines = res.map((r) => {
    const body = r.path ? `${tilde(r.path)}  ${r.detail}` : r.detail;
    return `  ${r.action.padEnd(11)} ${r.agent.padEnd(14)} ${body}`;
  });
  if (dryRun) for (const r of res) if (r.content && r.path) lines.push('', `  ${tilde(r.path)} gets:`, ...r.content.trimEnd().split('\n').map((l) => `    ${l}`));
  for (const r of res) {
    const note = agentSetup(r.agent)?.note;
    if (note && mode !== 'live' && r.action !== 'unchanged') lines.push('', `  ${agentSetup(r.agent)!.label}: ${note}`);
  }
  if (mode === 'hosted' && res.some((r) => r.action !== 'skip')) {
    lines.push('', `  The hosted server needs a token in $${TOKEN_ENV}: export ${TOKEN_ENV}=<your token>`,
      `  (ask the Plota team for one; usage and rotation at ${TOKEN_PORTAL}). Restart the agent afterwards.`);
  }
  if (mode === 'live' && res.some((r) => r.action !== 'skip')) {
    lines.push('', '  Restart the agent, then ask it for a diagram: it answers with a link that opens the', '  editor. Press Allow there and it draws on your canvas. No token is stored.');
  }
  return lines.join('\n') + '\n';
}

function cmdSkill(pos: string[], flags: Flags): CliResult {
  const sub = pos[0] ?? 'install';
  if (sub === 'print') return { code: EXIT_OK, stdout: SKILL_MD, stderr: '' };
  if (sub !== 'install') throw new UsageError(`unknown skill action "${sub}" (expected install or print)`);
  const project = Boolean(flags.project);
  const scope = project ? 'project' : 'global';
  const dryRun = Boolean(flags['dry-run']);
  const ids = AGENT_TARGETS.map((t) => t.id);
  const agents = pickAgents(str(flags, 'agent') ?? 'auto', ids,
    () => (project ? [...new Set([...detectProjectAgents(), ...detectAgents()]), 'agents-md'] : detectAgents()),
    () => AGENT_TARGETS.filter((t) => t.path(scope, '.', '~')).map((t) => t.id), 'skill install --agent');
  if (!agents.length) {
    throw new FailError('no coding agent found: none of ~/.claude, ~/.codex, ~/.agents, ~/.gemini, ~/.cursor, ~/.copilot, ~/.vscode, '
      + `~/.codeium/windsurf, ~/.config/devin or ~/.config/opencode exists. Name one with --agent (${ids.join(', ')}), or install into this repository with --project`);
  }
  const res = installSkill(agents, scope, process.cwd(), homedir(), dryRun);
  const verb = dryRun ? 'would write' : 'wrote';
  const lines = [`Plota skill${dryRun ? ' (dry run: nothing written)' : ''}, ${scope === 'global' ? 'user-wide' : 'this repository'}:`,
    ...res.map((r) => (r.skipped ? `  ${'skip'.padEnd(11)} ${r.agent.padEnd(14)} ${r.skipped}`
      : `  ${(r.unchanged ? 'unchanged' : r.sharedWith ? 'shared' : verb).padEnd(11)} ${r.agent.padEnd(14)} ${tilde(r.path!)}${r.sharedWith ? ` (same file as ${r.sharedWith})` : ''}`))];
  let mcpOut = '';
  if (flags.mcp) {
    const mode: McpMode = flags.local ? 'local' : 'hosted';
    const server = mode === 'local' ? localServer(flags, true) : '';
    const mcpAgents = agents.filter((a) => MCP_AGENT_IDS.includes(a));
    mcpOut = `\nPlota MCP server (${mode === 'hosted' ? HOSTED_MCP_URL : `local: node ${tilde(server)}`}):\n`
      + (mcpAgents.length ? mcpReport(installMcp(mcpAgents, mode, server, scope, { dryRun }), mode, dryRun) : '  none of these agents has an MCP config Plota can write\n');
  }
  const next = dryRun ? '\nRun again without --dry-run to write these files.\n'
    : `\nAsk your agent for a diagram, a deck or a chart: it now knows Plota (${NPX} --help lists every command).\n`;
  return { code: res.some((r) => r.path) ? EXIT_OK : EXIT_FAIL, stdout: lines.join('\n') + '\n' + mcpOut + next, stderr: '' };
}

// ───────────────────────────────────────────────────── mcp

function cmdMcp(pos: string[], flags: Flags): CliResult {
  if (pos.length && pos[0] !== 'config') throw new UsageError(`unknown mcp action "${pos[0]}"; use plota mcp --agent <id> [--install]`);
  if (flags.live && flags.local) throw new UsageError('--live and --local are different servers: pick one');
  const mode: McpMode = flags.live ? 'live' : flags.local ? 'local' : 'hosted';
  const raw = str(flags, 'agent');
  if (!raw) {
    const list = MCP_AGENT_IDS.map((id) => `  ${id.padEnd(15)} ${agentSetup(id)!.label}`).join('\n');
    return { code: EXIT_OK, stderr: '', stdout: `Plota MCP server: ${HOSTED_MCP_URL} (streamable HTTP, Authorization: Bearer $${TOKEN_ENV}),\n`
      + `a local stdio server with --local, or, with --live, tools on the diagram open in your editor.\n\nPick an agent with --agent:\n${list}\n\nExamples:\n  plota mcp --agent cursor\n  plota mcp --agent cursor --install\n  plota mcp --agent antigravity --live --install\n  plota mcp --agent claude-code --local --server /path/to/mcp-diagram-server/dist/index.js\n` };
  }
  const agents = pickAgents(raw, MCP_AGENT_IDS, () => detectAgents().filter((a) => MCP_AGENT_IDS.includes(a)),
    () => MCP_AGENT_IDS.filter((a) => a !== 'other'), 'mcp --agent');
  const dryRun = Boolean(flags['dry-run']);
  const install = Boolean(flags.install) || dryRun;
  const server = mode === 'local' ? localServer(flags, install) : '';
  if (install) {
    const res = installMcp(agents, mode, server, flags.project ? 'project' : 'global', { dryRun });
    const ok = res.some((r) => r.action !== 'skip');
    return { code: ok ? EXIT_OK : EXIT_FAIL, stdout: `Plota MCP server${dryRun ? ' (dry run: nothing written)' : ''}:\n` + mcpReport(res, mode, dryRun), stderr: '' };
  }
  const out: string[] = [];
  for (const id of agents) {
    const a = agentSetup(id)!;
    out.push(`# ${a.label}${mode === 'local' ? ' (local stdio)' : mode === 'live' ? ' (live canvas)' : ''}`);
    for (const s of a.mcp(mode, server)) out.push(`# ${s.where}`, s.text.trimEnd(), '');
    if (a.note && mode !== 'live') out.push(`# Note: ${a.note}`, '');
  }
  if (mode === 'hosted') out.push(`# Token: export ${TOKEN_ENV}=<your token> (ask the Plota team; manage it at ${TOKEN_PORTAL})`);
  if (server === LOCAL_SERVER_PLACEHOLDER) out.push(`# Replace ${LOCAL_SERVER_PLACEHOLDER} with your copy of the server (or pass --server).`);
  if (agents.some((id) => agentSetup(id)!.mcpFile)) out.push(`# Write it for you: plota mcp --agent ${raw}${mode === 'hosted' ? '' : ` --${mode}`} --install`);
  return { code: EXIT_OK, stdout: out.join('\n') + '\n', stderr: '' };
}

// ───────────────────────────────────────────────────── live

/** Runs until the agent that started it goes away; loaded on demand, so no other command pays for it. */
async function cmdLive(pos: string[], flags: Flags): Promise<CliResult> {
  if (pos.length) throw new UsageError('live takes no input: it is an MCP server for an agent to start');
  const port = number('--port', str(flags, 'port'), 1);
  if (port !== undefined && (port > 65535 || !Number.isInteger(port))) throw new UsageError('--port must be 1 to 65535');
  const { runLive, LiveError } = await import('./live.ts');
  try {
    await runLive({ port, dir: str(flags, 'dir'), allTools: Boolean(flags['all-tools']), open: Boolean(flags.open), version: cliVersion(), here: dirname(fileURLToPath(import.meta.url)) });
  } catch (e) {
    if (e instanceof LiveError) throw new FailError(e.message);
    throw e;
  }
  return { code: EXIT_OK, stdout: '', stderr: '' };
}

// ───────────────────────────────────────────────────── editor

/**
 * The single-file editor (`npm run build:single:clean`). Published packages
 * carry it beside the bundle as plota-editor.html; a checkout finds the build.
 */
function editorHtmlPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, 'plota-editor.html'),
    join(here, '..', 'dist-single-clean', 'diagrammer.html'),
    join(here, '..', '..', 'dist-single-clean', 'diagrammer.html'),
  ];
  const hit = candidates.find((p) => existsSync(p));
  if (!hit) throw new FailError('the offline editor is not built: run `npm run build:single:clean` (published packages ship it)');
  return hit;
}

/** Point the page at `hash` before the app boots, unless the URL already carries one. */
function preloadHash(html: string, hash: string): string {
  const boot = `<script>if(!location.hash)history.replaceState(null,'',location.pathname+location.search+${JSON.stringify(hash)});</script>`;
  return html.replace(/<head>/i, `<head>${boot}`);
}

async function cmdEditor(pos: string[], flags: Flags, stdinText: string | undefined): Promise<CliResult> {
  const outPath = str(flags, 'output');
  const port = number('--port', str(flags, 'port'), 0) ?? 0;
  let html = readFileSync(editorHtmlPath(), 'utf8');
  let hash = '';
  if (pos.length) {
    const { inputs, batch } = expandInputs(pos);
    if (batch) throw new UsageError('editor opens one diagram at a time');
    const doc = compilePages(readInput(inputs[0], stdinText), inputs[0].path, {})[0].doc;
    hash = (await shareHashFor(doc)) ?? '';
    if (!hash) throw new FailError('that diagram is too large to preload; open the editor and import the file instead');
    html = preloadHash(html, hash);
  }
  if (outPath) {
    writeOut(outPath, html);
    return { code: EXIT_OK, stdout: `Wrote ${outPath} — open it in any browser; it works offline\n`, stderr: '' };
  }
  const srv: Server = createServer((req, resp) => {
    if (!localHost(req.headers.host)) { resp.writeHead(421); resp.end(); return; }
    if (req.url === '/favicon.ico') { resp.writeHead(204); resp.end(); return; }
    resp.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    resp.end(html);
  });
  await new Promise<void>((ok, bad) => {
    srv.once('error', (e) => bad(new FailError(`cannot listen on port ${port}: ${errText(e)}`)));
    srv.listen(port, '127.0.0.1', () => ok());
  });
  const addr = srv.address();
  const p = typeof addr === 'object' && addr ? addr.port : port;
  const stop = (): void => { srv.close(); srv.closeAllConnections?.(); };
  return { code: EXIT_OK, stdout: `Plota editor (offline) at http://127.0.0.1:${p}/${hash}\nCtrl+C to stop\n`, stderr: '', stop };
}

/**
 * The local preview/editor servers answer only to a loopback Host header: a web
 * page that rebinds its own name to 127.0.0.1 (DNS rebinding) is refused.
 */
export function localHost(host: string | undefined): boolean {
  return !!host && /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host);
}

export function cliVersion(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i++, dir = dirname(dir)) {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      if (pkg.version) return String(pkg.version);
    } catch { /* keep climbing */ }
  }
  return 'unknown';
}

export async function runCli(argv: string[], stdinText?: string, io: CliIo = {}): Promise<CliResult> {
  try {
    const { cmd, pos, flags } = parseArgs(argv);
    if (flags.version) return { code: EXIT_OK, stdout: `plota ${cliVersion()}\n`, stderr: '' };
    if (cmd === 'help' && pos[0] && COMMAND_HELP[pos[0]]) return { code: EXIT_OK, stdout: COMMAND_HELP[pos[0]], stderr: '' };
    if (flags.help && COMMAND_HELP[cmd]) return { code: EXIT_OK, stdout: COMMAND_HELP[cmd], stderr: '' };
    if (flags.help || cmd === 'help') return { code: EXIT_OK, stdout: HELP, stderr: '' };
    if (!cmd) return { code: EXIT_USAGE, stdout: '', stderr: HELP };
    if (cmd === 'analyze' || (cmd === 'bootstrap' && (str(flags, 'out-dir') || str(flags, 'kinds') || flags.json))) {
      await loadCharts();
      const { loadAwsArt } = await import('../assets/icons/awsArtStore.ts');
      await loadAwsArt();
      return await cmdAnalyze(pos, cmd === 'bootstrap' ? { ...flags, output: str(flags, 'out-dir') ?? '' } : flags);
    }
    if (cmd === 'bootstrap') {
      const mmd = bootstrapWorkspace(pos[0] ?? '.');
      const out = str(flags, 'output');
      if (out) { writeOut(out, mmd); return { code: EXIT_OK, stdout: `Wrote ${out}\n`, stderr: '' }; }
      return { code: EXIT_OK, stdout: mmd, stderr: '' };
    }
    // charts draw synchronously once ECharts is in (`chart/render.ts`)
    if (cmd === 'render' || cmd === 'deck' || cmd === 'chart') await loadCharts();
    if (cmd === 'chart') return await cmdChart(pos, flags, stdinText);
    if (cmd === 'render') return await cmdRender(pos, flags, stdinText, io);
    if (cmd === 'editor') return await cmdEditor(pos, flags, stdinText);
    if (cmd === 'skill') return cmdSkill(pos, flags);
    if (cmd === 'mcp') return cmdMcp(pos, flags);
    if (cmd === 'live') return await cmdLive(pos, flags);
    if (cmd === 'import-image' || cmd === 'vision') return await cmdImportImage(pos, flags);
    if (cmd === 'critique') return cmdCritique(pos, flags, stdinText);
    if (cmd === 'views') return await cmdViews(pos, flags, stdinText);
    if (cmd === 'deck') return await cmdDeck(pos, flags, stdinText);
    if (cmd === 'template') return await cmdTemplate(pos, flags);
    const hint = closest(cmd, COMMANDS);
    throw new UsageError(`unknown command "${cmd}"${hint ? ` (did you mean ${hint}?)` : ''}; see plota --help`);
  } catch (e) {
    if (e instanceof UsageError) {
      const cmd = argv.find((a) => !a.startsWith('-'));
      const more = cmd && COMMAND_HELP[cmd] ? `plota ${cmd} --help` : 'plota --help';
      return { code: EXIT_USAGE, stdout: '', stderr: `plota: ${e.message}${e.message.includes('--help') ? '' : `; see ${more}`}\n` };
    }
    if (e instanceof FailError) return { code: EXIT_FAIL, stdout: '', stderr: `plota: ${e.message}\n` };
    return { code: EXIT_FAIL, stdout: '', stderr: `plota: internal error: ${errText(e)}\n` };
  }
}

/** True when this module is the process entry — also through the symlink npm puts in node_modules/.bin. */
function isEntry(): boolean {
  const arg = process.argv[1];
  if (!arg) return false;
  try { return realpathSync(arg) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (isEntry()) {
  // a closed pipe (`plota render x | head`) is not an error worth a stack trace
  process.stdout.on('error', (e: NodeJS.ErrnoException) => { if (e.code === 'EPIPE') process.exit(0); throw e; });
  const argv = process.argv.slice(2);
  const needsStdin = !process.stdin.isTTY
    && argv.some((a, i) => a === '-' && argv[i - 1] !== '-o' && argv[i - 1] !== '--output');
  (async () => {
    let stdinText: string | undefined;
    if (needsStdin) {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of process.stdin) {
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
        }
        stdinText = Buffer.concat(chunks).toString('utf8');
      } catch {
        /* let runCli report read error */
      }
    }
    const res = await runCli(argv, stdinText);
    if (res.stderr) process.stderr.write(res.stderr);
    if (res.stdoutBuffer) process.stdout.write(res.stdoutBuffer);
    else if (res.stdout) process.stdout.write(res.stdout);
    process.exitCode = res.code;
    if (res.stop) {
      const quit = (): void => { res.stop!(); process.exit(0); };
      process.on('SIGINT', quit);
      process.on('SIGTERM', quit);
    }
  })();
}
