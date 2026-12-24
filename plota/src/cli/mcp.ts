/**
 * `plota mcp` and `plota skill install --mcp`: put the Plota MCP server into
 * an agent's own config file (hosted streamable HTTP, or a local stdio
 * server), merging with what is there. The snippets themselves live in
 * src/agents/setup.ts, shared with the landing page and llms-full.txt.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { deepEqual, hasJsonComments, JsoncError, readJsonc, setJsoncPath, upsertJsoncArrayItem } from './jsonc.ts';
import { AGENT_SETUPS, HOSTED_MCP_URL, SERVER_NAME, serverName, LIVE_SERVER_NAME, TOKEN_ENV, TOKEN_PLACEHOLDER, agentSetup, type McpMode } from '../agents/setup.ts';
import type { Scope } from './skill.ts';
import { symlinkProblem } from './safePath.ts';

export type McpAction = 'wrote' | 'would write' | 'unchanged' | 'run' | 'skip';
export interface McpInstallResult { agent: string; action: McpAction; path?: string; backup?: string; detail: string; content?: string }

/** Agent ids `plota mcp --agent` accepts. */
export const MCP_AGENT_IDS = AGENT_SETUPS.map((a) => a.id);

const expandHome = (p: string, home: string): string => (p.startsWith('~/') ? join(home, p.slice(2)) : p);

/** Claude Desktop's config file on this platform (it has no Linux build). */
function claudeDesktopConfig(home: string): string | null {
  if (process.platform === 'darwin') return join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  if (process.platform === 'win32') return join(process.env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json');
  return null;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The edits a config value stands for: objects are walked down to the server's
 * own entry (`{mcp: {servers: {plota: …}}}` sets mcp.servers.plota and leaves
 * the other servers), and each `{key: [{id}]}` item is upserted by id.
 */
function jsonEdits(value: Record<string, unknown>, path: string[] = []): { path: string[]; value: unknown; byId?: boolean }[] {
  const out: { path: string[]; value: unknown; byId?: boolean }[] = [];
  for (const [k, v] of Object.entries(value)) {
    if (Array.isArray(v)) for (const item of v) out.push({ path: [...path, k], value: item, byId: true });
    else if (isObj(v) && k !== SERVER_NAME && k !== LIVE_SERVER_NAME) out.push(...jsonEdits(v, [...path, k]));
    else out.push({ path: [...path, k], value: v });
  }
  return out;
}

/** `value` with the parts `jsonEdits` sets taken out, to check nothing else moved. */
function withoutEdits(doc: unknown, edits: ReturnType<typeof jsonEdits>): unknown {
  const copy = JSON.parse(JSON.stringify(doc ?? {})) as Record<string, unknown>;
  for (const e of edits) {
    const parent = e.path.slice(0, -1).reduce<unknown>((o, k) => (isObj(o) ? o[k] : undefined), copy);
    const last = e.path[e.path.length - 1];
    if (e.byId) {
      const arr = isObj(parent) ? parent[last] : copy[last];
      if (Array.isArray(arr)) {
        const kept = arr.filter((x) => !(isObj(x) && isObj(e.value) && x.id === e.value.id));
        if (isObj(parent)) parent[last] = kept; else copy[last] = kept;
      }
    } else if (isObj(parent)) delete parent[last];
    else if (e.path.length === 1) delete copy[last];
  }
  // an object or list the edits created and then emptied counts as absent
  const prune = (o: Record<string, unknown>): void => {
    for (const k of Object.keys(o)) {
      if (isObj(o[k])) prune(o[k] as Record<string, unknown>);
      if ((isObj(o[k]) && !Object.keys(o[k] as object).length) || (Array.isArray(o[k]) && !(o[k] as unknown[]).length)) delete o[k];
    }
  };
  prune(copy);
  return copy;
}

/**
 * Merge `value` into a JSON or JSONC config, editing the text in place:
 * `{key: {name: entry}}` sets key.name (other entries stay, in order),
 * `{key: [{id, …}]}` replaces the item with that id or appends it. Comments,
 * formatting and every other server are kept; the result is re-read and
 * checked to differ from the original only where Plota's entry goes. An
 * unchanged value leaves the text byte for byte as it was.
 */
export function mergeJsonConfig(prevText: string, value: Record<string, unknown>): string {
  const prev = readJsonc(prevText);
  if (!isObj(prev)) throw new JsoncError('the file is not a JSON object');
  const edits = jsonEdits(value);
  const at = (doc: unknown, path: string[]): unknown => path.reduce<unknown>((o, k) => (isObj(o) ? o[k] : undefined), doc);
  const done = (doc: unknown): boolean => edits.every((e) => {
    const cur = at(doc, e.path);
    return e.byId ? Array.isArray(cur) && cur.some((x) => deepEqual(x, e.value)) : deepEqual(cur, e.value);
  });
  if (done(prev)) return prevText;
  let next: string;
  if (!prevText.trim() || (!hasJsonComments(prevText) && !prevText.trim().includes('\n'))) {
    // empty or minified: write it out readable
    const doc = JSON.parse(JSON.stringify(prev)) as Record<string, unknown>;
    for (const e of edits) {
      const parent = e.path.slice(0, -1).reduce<Record<string, unknown>>((o, k) => (isObj(o[k]) ? o[k] : (o[k] = {})) as Record<string, unknown>, doc);
      const last = e.path[e.path.length - 1];
      if (e.byId) {
        const arr = Array.isArray(parent[last]) ? parent[last] as unknown[] : [];
        const k = arr.findIndex((x) => isObj(x) && isObj(e.value) && x.id === e.value.id);
        if (k >= 0) arr[k] = e.value; else arr.push(e.value);
        parent[last] = arr;
      } else parent[last] = e.value;
    }
    next = JSON.stringify(doc, null, 2) + '\n';
  } else {
    next = prevText;
    for (const e of edits) next = e.byId ? upsertJsoncArrayItem(next, e.path, e.value as Record<string, unknown>) : setJsoncPath(next, e.path, e.value);
  }
  const after = readJsonc(next);
  if (!done(after) || !deepEqual(withoutEdits(prev, edits), withoutEdits(after, edits))) {
    throw new JsoncError('could not place the entry without changing anything else');
  }
  return next;
}

export class TomlMergeError extends Error {}

/**
 * Replace the `[mcp_servers.<server>]` table (and its sub-tables) in a TOML file,
 * or append it. Everything else, comments included, is kept as written.
 * Refuses, rather than guess, when the server is defined some other way
 * (an inline table or dotted keys).
 */
export function mergeTomlConfig(prevText: string, block: string, server = SERVER_NAME): string {
  const name = `(?:${server}|"${server}"|'${server}')`;
  const own = new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*${name}\\s*\\](\\s*#.*)?$`);
  const sub = new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*${name}\\s*\\.`);
  const nl = prevText.includes('\r\n') ? '\r\n' : '\n';
  const lines = prevText.split(/\r?\n/);
  // `[mcp_servers] plota = {…}`, `mcp_servers.plota.url = …` or `[[mcp_servers…`: not ours to rewrite
  let table = '';
  for (const l of lines) {
    const h = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?/.exec(l);
    if (h) { table = h[1].replace(/[\s"']/g, ''); continue; }
    const key = /^\s*([A-Za-z0-9_."' -]+?)\s*=/.exec(l)?.[1]?.replace(/[\s"']/g, '');
    if (!key) continue;
    const mine = `mcp_servers.${server}`;
    if (table === mine || table.startsWith(`${mine}.`)) continue;
    const full = table ? `${table}.${key}` : key;
    if (full === mine || full.startsWith(`${mine}.`)) throw new TomlMergeError(`${mine} is set with an inline table or dotted keys`);
  }
  const start = lines.findIndex((l) => own.test(l));
  const blockLines = block.trimEnd().split('\n');
  if (start < 0) {
    const body = prevText.replace(/\s+$/, '');
    return (body ? body + nl + nl : '') + blockLines.join(nl) + nl;
  }
  if (lines.findIndex((l, k) => k > start && own.test(l)) >= 0) throw new TomlMergeError(`[mcp_servers.${server}] appears twice`);
  let end = start + 1;
  while (end < lines.length && !(/^\s*\[/.test(lines[end]) && !sub.test(lines[end]))) end++;
  // keep blank lines and comments that lead into the next table with that table
  while (end > start + 1 && /^\s*(#.*)?$/.test(lines[end - 1]) && end < lines.length) end--;
  if (lines.slice(start, end).join('\n') === blockLines.join('\n')) return prevText;
  const tail = lines.slice(end);
  const out = [...lines.slice(0, start), ...blockLines, ...(tail.length && tail[0].trim() !== '' ? [''] : []), ...tail];
  return out.join(nl).replace(/(\r?\n)*$/, '') + nl;
}

/** The first of `candidates` that exists, else the first (`~/` paths under home, others under cwd). */
function pickFile(candidates: string[], cwd: string, home: string): string {
  const full = candidates.map((c) => (c.startsWith('~/') ? expandHome(c, home) : join(cwd, c)));
  return full.find((p) => existsSync(p)) ?? full[0];
}

/**
 * The file an agent reads MCP servers from, for a scope; null with the reason
 * when there is none (`run`: the reason is a step to take, not a refusal).
 */
export function mcpConfigPath(id: string, scope: Scope, mode: McpMode, cwd: string, home: string, server = ''): { path: string | null; why?: string; run?: boolean } {
  const a = agentSetup(id);
  if (!a || !a.mcpConfig) return { path: null, why: 'no MCP config for this agent' };
  if (id === 'claude-desktop') {
    if (mode === 'hosted') {
      return { path: null, run: true, why: `add it in Claude: Customize → Connectors → + Add → Add custom connector, URL ${HOSTED_MCP_URL}, sign-in method API key, sent as Authorization: Bearer` };
    }
    const p = claudeDesktopConfig(home);
    return p ? { path: p } : { path: null, why: 'Claude Desktop has no Linux build; use Claude Code or the connector on claude.ai' };
  }
  if (id === 'claude-code' && scope === 'global') {
    // ~/.claude.json is Claude Code's own state file, rewritten while it runs: its CLI edits it
    return { path: null, run: true, why: a.mcp(mode, server)[0].text };
  }
  const f = a.mcpFile;
  if (!f) return { path: null, why: 'no config file to write: paste the block from `plota mcp --agent other` into its MCP settings' };
  const list = scope === 'global' ? f.global : f.project;
  if (list) return { path: pickFile(list, cwd, home) };
  return { path: null, why: scope === 'global' ? `${a.label} reads MCP servers per project: add --project (writes ${f.project![0]})` : `${a.label} reads MCP servers from ${f.global![0]}: drop --project` };
}

const PLACEHOLDER_BEARER = `Bearer ${TOKEN_PLACEHOLDER}`;
/** `value` with the token placeholder replaced (for agents that do not expand variables). */
const withToken = (value: unknown, token: string): unknown =>
  JSON.parse(JSON.stringify(value), (_k, v: unknown) => (v === PLACEHOLDER_BEARER ? `Bearer ${token}` : v));

/** `name.plota-backup-YYYYMMDD-HHMMSS` next to the file (a number added if that exists). */
function backupPath(path: string, now: Date): string {
  const p2 = (n: number): string => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${p2(now.getMonth() + 1)}${p2(now.getDate())}-${p2(now.getHours())}${p2(now.getMinutes())}${p2(now.getSeconds())}`;
  let out = `${path}.plota-backup-${stamp}`;
  for (let k = 2; existsSync(out); k++) out = `${path}.plota-backup-${stamp}-${k}`;
  return out;
}

/** Write through a temporary file and a rename, keeping the file's permissions. */
export function writeFileSafely(path: string, text: string, secret = false): void {
  mkdirSync(dirname(path), { recursive: true });
  const kept = existsSync(path) ? statSync(path).mode & 0o777 : undefined;
  // a file holding a token is readable by its owner only
  const mode = secret ? (kept ?? 0o600) & 0o600 : kept;
  const tmp = join(dirname(path), `.${basename(path)}.plota-${process.pid}.tmp`);
  writeFileSync(tmp, text, mode === undefined ? undefined : { mode });
  renameSync(tmp, path);
}

/**
 * Add the Plota server to each agent's MCP config. Nothing is written with
 * `dryRun`; every result says what was (or would be) written where. An
 * existing file is copied to a `.plota-backup-…` file before it changes, and
 * is left untouched (byte for byte) when Plota's entry is already there.
 */
export function installMcp(agents: string[], mode: McpMode, server: string, scope: Scope,
  { cwd = process.cwd(), home = homedir(), dryRun = false, now = new Date(), token = process.env[TOKEN_ENV] } = {}): McpInstallResult[] {
  const out: McpInstallResult[] = [];
  for (const id of agents) {
    const a = agentSetup(id);
    if (!a) { out.push({ agent: id, action: 'skip', detail: 'unknown agent' }); continue; }
    const { path, why, run } = mcpConfigPath(id, scope, mode, resolve(cwd), home, server);
    if (!path) { out.push({ agent: id, action: run ? 'run' : 'skip', detail: why ?? '' }); continue; }
    const unsafe = scope === 'project' ? symlinkProblem(resolve(cwd), path) : null;
    if (unsafe) { out.push({ agent: id, action: 'skip', path, detail: `left unchanged: ${unsafe}` }); continue; }
    let value = a.mcpConfig!(mode, server);
    const secret = Boolean(a.literalToken && mode === 'hosted');
    if (secret) {
      if (scope === 'project') {
        out.push({ agent: id, action: 'skip', path, detail: `${a.label} cannot read the token from $${TOKEN_ENV}, and a repository file must not hold it: drop --project to write ${a.mcpFile!.global![0]}` });
        continue;
      }
      if (!token) {
        out.push({ agent: id, action: 'skip', path, detail: `${a.label} cannot read $${TOKEN_ENV} itself, so the token goes into the file: export ${TOKEN_ENV}=<your token> and run again` });
        continue;
      }
    }
    const prev = existsSync(path) ? readFileSync(path, 'utf8') : '';
    let next: string;
    try {
      if (typeof value !== 'string' && a.adapt) value = a.adapt(value, readJsonc(prev));
      const written = secret && typeof value !== 'string' ? withToken(value, token!) as Record<string, unknown> : value;
      next = typeof written === 'string' ? mergeTomlConfig(prev, written, serverName(mode)) : mergeJsonConfig(prev, written);
    } catch (e) {
      // the message names a line and column only: these files hold other servers' keys
      out.push({ agent: id, action: 'skip', path,
        detail: `left unchanged: ${(e as Error).message.split('\n')[0]}. Add the entry by hand (plota mcp --agent ${id}${mode === 'hosted' ? '' : ` --${mode}`} prints it)` });
      continue;
    }
    const where = typeof value === 'string' ? `[mcp_servers.${serverName(mode)}]` : `${Object.keys(value)[0]}.${serverName(mode)}`;
    if (next === prev) { out.push({ agent: id, action: 'unchanged', path, detail: `${where} already set` }); continue; }
    let backup: string | undefined;
    if (prev) backup = backupPath(path, now);
    if (!dryRun) {
      if (backup) copyFileSync(path, backup);
      writeFileSafely(path, next, secret);
    }
    out.push({ agent: id, action: dryRun ? 'would write' : 'wrote', path, backup,
      detail: `${where} (${mode === 'hosted' ? 'hosted' : mode === 'live' ? 'live canvas' : 'local stdio'}${secret ? `, token copied from $${TOKEN_ENV}` : ''})${backup ? `; ${dryRun ? 'would back up' : 'backup'} ${basename(backup)}` : ''}`,
      content: typeof value === 'string' ? value : JSON.stringify(value, null, 2) });
  }
  return out;
}

/**
 * The local server's entry file: `--server`, then $PLOTA_MCP_SERVER, then a
 * Plota checkout next to this CLI. Null when none is found.
 */
export function findLocalServer(explicit: string | undefined, from: string): string | null {
  if (explicit) return resolve(explicit);
  if (process.env.PLOTA_MCP_SERVER) return resolve(process.env.PLOTA_MCP_SERVER);
  // only from a Plota source checkout: an installed CLI (under node_modules)
  // must not pick up a server file that the surrounding repository ships
  if (from.split(/[\\/]/).includes('node_modules')) return null;
  let dir = from;
  for (let i = 0; i < 5; i++, dir = dirname(dir)) {
    const p = join(dir, 'mcp-diagram-server', 'dist', 'index.js');
    if (existsSync(p)) return p;
  }
  return null;
}
