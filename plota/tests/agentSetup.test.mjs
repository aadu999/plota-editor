/**
 * What `plota skill install` and `plota mcp --install` write for each agent,
 * pinned file by file. Every path and field here was checked against the
 * agent's own documentation (the URLs are in src/agents/setup.ts, `docs`);
 * change one only with a source that says so.
 *
 *   - golden files: each agent's exact paths and content, user-wide and --project;
 *   - merging into an existing config keeps other servers, comments and layout,
 *     and backs the old file up;
 *   - running twice changes nothing (no write, no backup);
 *   - a dry run writes nothing;
 *   - a token never reaches a printed line or a repository file.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import test, { after } from 'node:test';

import { AGENT_SETUPS } from '../src/agents/setup.ts';
import { readJsonc } from '../src/cli/jsonc.ts';
import { installMcp, mergeJsonConfig, mergeTomlConfig } from '../src/cli/mcp.ts';
import { AGENT_TARGETS, SKILL_MD, installSkill } from '../src/cli/skill.ts';
import { runCli } from '../src/cli/index.ts';

const tmp = mkdtempSync(join(tmpdir(), 'plota-agents-'));
after(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
/** A fresh fake home with a repository inside it. */
const sandbox = () => {
  const home = join(tmp, `h${n++}`), repo = join(home, 'repo');
  mkdirSync(repo, { recursive: true });
  return { home, repo };
};
/** Every file under dir, relative, sorted. */
const files = (dir) => {
  const out = [];
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) (e.isDirectory() ? walk(join(d, e.name)) : out.push(relative(dir, join(d, e.name)))); };
  if (existsSync(dir)) walk(dir);
  return out.sort();
};
const put = (p, text) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); };
const TOKEN = 'tok-SECRET-123';
const URL = 'https://mcp.plota.live/mcp';

// ───────────────────────────────────────── skills

const SKILL_GLOBAL = {
  'claude-code': '.claude/skills/plota/SKILL.md',
  cursor: '.cursor/skills/plota/SKILL.md',
  copilot: '.copilot/skills/plota/SKILL.md',
  codex: '.agents/skills/plota/SKILL.md',
  gemini: '.gemini/skills/plota/SKILL.md',
  antigravity: '.gemini/config/skills/plota/SKILL.md',
  opencode: '.config/opencode/skills/plota/SKILL.md',
  windsurf: '.codeium/windsurf/skills/plota/SKILL.md',
  devin: '.config/devin/skills/plota/SKILL.md',
};
const SKILL_PROJECT = {
  'claude-code': '.claude/skills/plota/SKILL.md',
  cursor: '.cursor/skills/plota/SKILL.md',
  copilot: '.github/skills/plota/SKILL.md',
  codex: '.agents/skills/plota/SKILL.md',
  gemini: '.gemini/skills/plota/SKILL.md',
  antigravity: '.agents/skills/plota/SKILL.md',
  opencode: '.opencode/skills/plota/SKILL.md',
  windsurf: '.windsurf/skills/plota/SKILL.md',
  devin: '.devin/skills/plota/SKILL.md',
};

test('skill install writes SKILL.md exactly where each agent reads Agent Skills', () => {
  assert.deepEqual(AGENT_TARGETS.map((t) => t.id).sort(), [...Object.keys(SKILL_GLOBAL), 'agents-md'].sort(), 'every target is pinned below');
  for (const [id, rel] of Object.entries(SKILL_GLOBAL)) {
    const { home, repo } = sandbox();
    const r = installSkill([id], 'global', repo, home);
    assert.deepEqual(r, [{ agent: id, path: join(home, rel) }], id);
    assert.deepEqual(files(home), [rel], `${id}: the only file written`);
    assert.equal(readFileSync(join(home, rel), 'utf8'), SKILL_MD, id);
  }
  for (const [id, rel] of Object.entries(SKILL_PROJECT)) {
    const { home, repo } = sandbox();
    installSkill([id], 'project', repo, home);
    assert.deepEqual(files(home), [join('repo', rel)], `${id} --project`);
    assert.equal(readFileSync(join(repo, rel), 'utf8'), SKILL_MD, id);
  }
  // the name is the folder name (Cursor, Copilot and the Agent Skills spec require it)
  assert.match(SKILL_MD, /^---\nname: plota\n/);
});

test('skill install: dry run writes nothing, twice changes nothing, a shared folder is written once', () => {
  const { home, repo } = sandbox();
  const ids = Object.keys(SKILL_GLOBAL);
  const dry = installSkill([...ids, 'agents-md'], 'project', repo, home, true);
  assert.deepEqual(files(home), [], 'a dry run writes nothing');
  assert.equal(dry.find((r) => r.agent === 'antigravity').sharedWith, 'codex', 'Codex and Antigravity share .agents/skills');
  installSkill([...ids, 'agents-md'], 'project', repo, home);
  const before = Object.fromEntries(files(home).map((f) => [f, readFileSync(join(home, f), 'utf8') + statSync(join(home, f)).mtimeMs]));
  const again = installSkill([...ids, 'agents-md'], 'project', repo, home);
  assert.ok(again.every((r) => r.unchanged || r.sharedWith), 'second run: nothing to write');
  const afterRun = Object.fromEntries(files(home).map((f) => [f, readFileSync(join(home, f), 'utf8') + statSync(join(home, f)).mtimeMs]));
  assert.deepEqual(afterRun, before, 'no file touched');
  installSkill(ids, 'global', repo, home);
  assert.ok(installSkill(ids, 'global', repo, home).every((r) => r.unchanged), 'user-wide too');
});

test('AGENTS.md: the block is appended once, kept in place and replaced on reinstall', () => {
  const { home, repo } = sandbox();
  put(join(repo, 'AGENTS.md'), '# Agents\n\nBe brief.\n');
  installSkill(['agents-md'], 'project', repo, home);
  const once = readFileSync(join(repo, 'AGENTS.md'), 'utf8');
  assert.ok(once.startsWith('# Agents\n\nBe brief.\n\n<!-- plota:start -->\n## Diagrams, decks and charts\n'));
  assert.ok(once.endsWith('<!-- plota:end -->\n'));
  writeFileSync(join(repo, 'AGENTS.md'), once.replace('## Diagrams', '## Old diagrams') + '\n## Mine\n');
  installSkill(['agents-md'], 'project', repo, home);
  const twice = readFileSync(join(repo, 'AGENTS.md'), 'utf8');
  assert.equal(twice, once + '\n## Mine\n', 'the block is refreshed where it was; the rest is kept');
  assert.equal(twice.split('<!-- plota:start -->').length, 2);
  assert.match(installSkill(['agents-md'], 'global', repo, home)[0].skipped, /project/);
});

// ───────────────────────────────────────── MCP: golden files

const j = (v) => JSON.stringify(v, null, 2) + '\n';
const HOSTED = {
  cursor: { global: '.cursor/mcp.json', project: '.cursor/mcp.json',
    text: j({ mcpServers: { plota: { url: URL, headers: { Authorization: 'Bearer ${env:PLOTA_TOKEN}' } } } }) },
  copilot: { global: '.copilot/mcp-config.json', project: '.github/mcp.json',
    text: j({ mcpServers: { plota: { type: 'http', url: URL, headers: { Authorization: 'Bearer ${PLOTA_TOKEN}' }, tools: ['*'] } } }) },
  codex: { global: '.codex/config.toml', project: '.codex/config.toml',
    text: `[mcp_servers.plota]\nurl = "${URL}"\nbearer_token_env_var = "PLOTA_TOKEN"\n` },
  gemini: { global: '.gemini/settings.json', project: '.gemini/settings.json',
    text: j({ mcpServers: { plota: { httpUrl: URL, headers: { Authorization: 'Bearer ${PLOTA_TOKEN}' } } } }) },
  antigravity: { global: '.gemini/config/mcp_config.json',
    text: j({ mcpServers: { plota: { serverUrl: URL, headers: { Authorization: `Bearer ${TOKEN}` } } } }) },
  opencode: { global: '.config/opencode/opencode.json', project: 'opencode.json',
    text: j({ mcp: { plota: { type: 'remote', url: URL, oauth: false, headers: { Authorization: 'Bearer {env:PLOTA_TOKEN}' } } } }) },
  windsurf: { global: '.codeium/windsurf/mcp_config.json',
    text: j({ mcpServers: { plota: { serverUrl: URL, headers: { Authorization: 'Bearer ${env:PLOTA_TOKEN}' } } } }) },
  devin: { global: '.config/devin/mcp_config.json', project: '.devin/mcp_config.json',
    text: j({ mcpServers: { plota: { url: URL, transport: 'http', headers: { Authorization: 'Bearer ${env:PLOTA_TOKEN}' } } } }) },
  'claude-code': { project: '.mcp.json',
    text: j({ mcpServers: { plota: { type: 'http', url: URL, headers: { Authorization: 'Bearer ${PLOTA_TOKEN}' } } } }) },
};

test('mcp --install writes each agent\'s documented file and schema (hosted)', () => {
  for (const [id, g] of Object.entries(HOSTED)) {
    for (const scope of ['global', 'project']) {
      const { home, repo } = sandbox();
      const res = installMcp([id], 'hosted', '', scope, { home, cwd: repo, token: TOKEN });
      const rel = scope === 'global' ? g.global : g.project;
      if (!rel) {
        assert.equal(res[0].action, id === 'claude-code' ? 'run' : 'skip', `${id} ${scope}`);
        assert.deepEqual(files(home), [], `${id} ${scope}: nothing written`);
        continue;
      }
      const where = scope === 'global' ? rel : join('repo', rel);
      assert.equal(res[0].action, 'wrote', `${id} ${scope}: ${res[0].detail}`);
      assert.deepEqual(files(home), [where], `${id} ${scope}: the only file`);
      assert.equal(readFileSync(join(home, where), 'utf8'), g.text, `${id} ${scope}`);
    }
  }
});

test('mcp --install: local stdio entries', () => {
  const server = '/srv/plota/dist/index.js';
  const want = {
    cursor: ['.cursor/mcp.json', { mcpServers: { plota: { type: 'stdio', command: 'node', args: [server] } } }],
    copilot: ['.copilot/mcp-config.json', { mcpServers: { plota: { type: 'stdio', command: 'node', args: [server], tools: ['*'] } } }],
    gemini: ['.gemini/settings.json', { mcpServers: { plota: { command: 'node', args: [server] } } }],
    antigravity: ['.gemini/config/mcp_config.json', { mcpServers: { plota: { command: 'node', args: [server] } } }],
    opencode: ['.config/opencode/opencode.json', { mcp: { plota: { type: 'local', command: ['node', server] } } }],
    windsurf: ['.codeium/windsurf/mcp_config.json', { mcpServers: { plota: { command: 'node', args: [server] } } }],
    devin: ['.config/devin/mcp_config.json', { mcpServers: { plota: { command: 'node', args: [server] } } }],
  };
  for (const [id, [rel, value]] of Object.entries(want)) {
    const { home, repo } = sandbox();
    installMcp([id], 'local', server, 'global', { home, cwd: repo, token: '' });
    assert.equal(readFileSync(join(home, rel), 'utf8'), j(value), id);
  }
  const { home, repo } = sandbox();
  installMcp(['codex', 'claude-code'], 'local', server, 'project', { home, cwd: repo });
  assert.equal(readFileSync(join(repo, '.codex/config.toml'), 'utf8'), `[mcp_servers.plota]\ncommand = "node"\nargs = ["${server}"]\n`);
  assert.equal(readFileSync(join(repo, '.mcp.json'), 'utf8'), j({ mcpServers: { plota: { type: 'stdio', command: 'node', args: [server] } } }));
});

test('Claude Code user-wide and Claude Desktop hosted are steps to run, not files', () => {
  const { home, repo } = sandbox();
  const res = installMcp(['claude-code', 'claude-desktop'], 'hosted', '', 'global', { home, cwd: repo });
  assert.equal(res[0].action, 'run');
  // single quotes: the variable reaches ~/.claude.json unexpanded and Claude Code expands it when it connects
  assert.equal(res[0].detail, `claude mcp add --scope user --transport http plota ${URL} --header 'Authorization: Bearer \${PLOTA_TOKEN}'`);
  assert.equal(res[1].action, 'run');
  assert.match(res[1].detail, /Add custom connector, URL https:\/\/mcp\.plota\.live\/mcp, sign-in method API key/);
  assert.deepEqual(files(home), []);
  const loc = installMcp(['claude-code'], 'local', '/srv/x.js', 'global', { home, cwd: repo });
  assert.equal(loc[0].detail, 'claude mcp add --scope user plota -- node /srv/x.js');
});

// ───────────────────────────────────────── MCP: safety

test('Antigravity: the token is copied in only user-wide, owner-only, and never printed', async () => {
  const { home, repo } = sandbox();
  const none = installMcp(['antigravity'], 'hosted', '', 'global', { home, cwd: repo, token: '' });
  assert.equal(none[0].action, 'skip');
  assert.match(none[0].detail, /export PLOTA_TOKEN=<your token>/);
  const proj = installMcp(['antigravity'], 'hosted', '', 'project', { home, cwd: repo, token: TOKEN });
  assert.equal(proj[0].action, 'skip', 'a repository file never holds the token');
  assert.deepEqual(files(home), []);
  const dry = installMcp(['antigravity'], 'hosted', '', 'global', { home, cwd: repo, token: TOKEN, dryRun: true });
  assert.ok(!JSON.stringify(dry).includes(TOKEN), 'a dry run shows the placeholder');
  const res = installMcp(['antigravity'], 'hosted', '', 'global', { home, cwd: repo, token: TOKEN });
  assert.ok(!JSON.stringify(res).includes(TOKEN), 'the report never carries the token');
  const p = join(home, '.gemini/config/mcp_config.json');
  if (process.platform !== 'win32') assert.equal(statSync(p).mode & 0o777, 0o600);
  assert.equal(installMcp(['antigravity'], 'hosted', '', 'global', { home, cwd: repo, token: TOKEN })[0].action, 'unchanged');
  const rotated = installMcp(['antigravity'], 'hosted', '', 'global', { home, cwd: repo, token: 'tok-NEW' });
  assert.equal(rotated[0].action, 'wrote', 'a new token replaces the old one');
  assert.match(readFileSync(p, 'utf8'), /Bearer tok-NEW/);
  // the CLI's printed output: a placeholder, never the value
  const old = process.env.PLOTA_TOKEN;
  process.env.PLOTA_TOKEN = TOKEN;
  try {
    for (const args of [['mcp', '--agent', 'antigravity'], ['mcp', '--agent', 'all'], ['mcp', '--agent', 'antigravity', '--dry-run']]) {
      const r = await runCli(args);
      assert.ok(!r.stdout.includes(TOKEN) && !r.stderr.includes(TOKEN), args.join(' '));
    }
  } finally {
    if (old === undefined) delete process.env.PLOTA_TOKEN; else process.env.PLOTA_TOKEN = old;
  }
});

test('merging keeps other servers, comments and layout; backs up; twice changes nothing', () => {
  const now = new Date(2026, 11, 14, 9, 30, 5);
  const { home, repo } = sandbox();
  const cursor = join(home, '.cursor/mcp.json');
  const original = '{\n  // my servers\n  "mcpServers": {\n    "keep": { "command": "k", "env": { "KEY": "other-secret" } }, // do not touch\n  },\n  "x": [1, 2,],\n}\n';
  put(cursor, original);
  const res = installMcp(['cursor'], 'hosted', '', 'global', { home, cwd: repo, now });
  assert.equal(res[0].action, 'wrote');
  assert.equal(res[0].backup, `${cursor}.plota-backup-20261214-093005`);
  assert.equal(readFileSync(res[0].backup, 'utf8'), original, 'the backup is the old file');
  assert.equal(readFileSync(cursor, 'utf8'),
    '{\n  // my servers\n  "mcpServers": {\n    "keep": { "command": "k", "env": { "KEY": "other-secret" } }, // do not touch\n'
    + '    "plota": {\n      "url": "https://mcp.plota.live/mcp",\n      "headers": {\n        "Authorization": "Bearer ${env:PLOTA_TOKEN}"\n      }\n    },\n'
    + '  },\n  "x": [1, 2,],\n}\n');
  assert.ok(!JSON.stringify(res).includes('other-secret'), 'other servers\' values are never echoed');
  const again = installMcp(['cursor'], 'hosted', '', 'global', { home, cwd: repo, now: new Date(2026, 11, 14, 10) });
  assert.equal(again[0].action, 'unchanged');
  assert.equal(files(join(home, '.cursor')).length, 2, 'no second backup');
  // an existing plota entry is replaced in place, the neighbours stay
  installMcp(['cursor'], 'local', '/s.js', 'global', { home, cwd: repo, now });
  const doc = readJsonc(readFileSync(cursor, 'utf8'));
  assert.deepEqual(Object.keys(doc.mcpServers), ['keep', 'plota']);
  assert.deepEqual(doc.mcpServers.plota, { type: 'stdio', command: 'node', args: ['/s.js'] });
  assert.equal(files(join(home, '.cursor')).length, 3, 'each change gets its own backup');
});

test('a file Plota cannot edit safely is left alone, with a message that holds no secret', () => {
  const { home, repo } = sandbox();
  const p = join(home, '.gemini/settings.json');
  const broken = '{ "mcpServers": { "a": { "headers": { "Authorization": "Bearer sk-live-XYZ" } } ';
  put(p, broken);
  const res = installMcp(['gemini'], 'hosted', '', 'global', { home, cwd: repo });
  assert.equal(res[0].action, 'skip');
  assert.match(res[0].detail, /line 1, column \d+/);
  assert.ok(!res[0].detail.includes('sk-live'), res[0].detail);
  assert.equal(readFileSync(p, 'utf8'), broken);
  assert.deepEqual(files(join(home, '.gemini')), ['settings.json'], 'no backup, no write');
  put(p, '["not", "an object"]');
  assert.equal(installMcp(['gemini'], 'hosted', '', 'global', { home, cwd: repo })[0].action, 'skip');
});

test('opencode: V2 files get mcp.servers, jsonc is preferred when it is the file there', () => {
  const { home, repo } = sandbox();
  put(join(repo, 'opencode.jsonc'), '{\n  // v2\n  "$schema": "https://opencode.ai/config.json",\n  "mcp": { "servers": { "other": { "type": "local", "command": ["x"] } } }\n}\n');
  const r = installMcp(['opencode'], 'hosted', '', 'project', { home, cwd: repo });
  assert.equal(r[0].path, join(repo, 'opencode.jsonc'));
  const text = readFileSync(join(repo, 'opencode.jsonc'), 'utf8');
  assert.match(text, /^\{\n {2}\/\/ v2\n/);
  const doc = readJsonc(text);
  assert.deepEqual(Object.keys(doc.mcp), ['servers']);
  assert.deepEqual(Object.keys(doc.mcp.servers), ['other', 'plota']);
  assert.equal(doc.mcp.servers.plota.headers.Authorization, 'Bearer {env:PLOTA_TOKEN}');
  assert.equal(installMcp(['opencode'], 'hosted', '', 'project', { home, cwd: repo })[0].action, 'unchanged');
});

test('Codex TOML: the table is replaced in place, comments and other tables kept', () => {
  const block = `[mcp_servers.plota]\nurl = "${URL}"\nbearer_token_env_var = "PLOTA_TOKEN"\n`;
  const prev = '# my codex\nmodel = "x" # inline\n\n[mcp_servers.plota]\nurl = "old"\n\n[mcp_servers.plota.env]\nA = "1"\n\n# next one\n[mcp_servers.other]\ncommand = "y"\n';
  const out = mergeTomlConfig(prev, block);
  assert.equal(out, `# my codex\nmodel = "x" # inline\n\n${block}\n# next one\n[mcp_servers.other]\ncommand = "y"\n`);
  assert.equal(mergeTomlConfig(out, block), out, 'idempotent');
  assert.equal(mergeTomlConfig('', block), block);
  assert.equal(mergeTomlConfig('model = "x"', block), `model = "x"\n\n${block}`);
  assert.throws(() => mergeTomlConfig('[mcp_servers]\nplota = { url = "u" }\n', block), /inline table or dotted keys/);
  assert.throws(() => mergeTomlConfig('mcp_servers.plota.url = "u"\n', block), /inline table or dotted keys/);
  // the result parses as TOML (Python's tomllib, when there is a Python 3.11+)
  const py = spawnSync('python3', ['-c', 'import sys,tomllib,json;print(json.dumps(tomllib.loads(sys.stdin.read())))'], { input: out, encoding: 'utf8' });
  if (py.status === 0) {
    const parsed = JSON.parse(py.stdout);
    assert.deepEqual(parsed.mcp_servers.plota, { url: URL, bearer_token_env_var: 'PLOTA_TOKEN' });
    assert.deepEqual(parsed.mcp_servers.other, { command: 'y' });
  }
});

test('mergeJsonConfig: JSONC edits, arrays by id, minified files rewritten readable', () => {
  assert.equal(mergeJsonConfig('', { mcpServers: { plota: { url: 'u' } } }), j({ mcpServers: { plota: { url: 'u' } } }));
  assert.equal(mergeJsonConfig('{"theme":"dark","mcpServers":{"a":{}}}', { mcpServers: { plota: { url: 'u' } } }),
    j({ theme: 'dark', mcpServers: { a: {}, plota: { url: 'u' } } }));
  const tabs = '{\n\t"servers": {\n\t\t"a": 1\n\t}\n}\n';
  assert.equal(mergeJsonConfig(tabs, { servers: { plota: { x: 1 } } }), '{\n\t"servers": {\n\t\t"a": 1,\n\t\t"plota": {\n\t\t\t"x": 1\n\t\t}\n\t}\n}\n');
  const withInputs = mergeJsonConfig('{\n  "inputs": [\n    { "id": "other" },\n    { "id": "t", "old": true }\n  ]\n}\n', { inputs: [{ id: 't', type: 'promptString' }] });
  assert.deepEqual(readJsonc(withInputs).inputs, [{ id: 'other' }, { id: 't', type: 'promptString' }]);
  const same = '{ /* keep */ "mcpServers": { "plota": { "url": "u" } } }';
  assert.equal(mergeJsonConfig(same, { mcpServers: { plota: { url: 'u' } } }), same, 'an entry already there: byte for byte the same');
});

test('every agent the CLI offers has its documentation sources listed', () => {
  for (const a of AGENT_SETUPS) {
    assert.ok(a.docs.length && a.docs.every((u) => u.startsWith('https://')), a.id);
  }
});

test('the README table lists every agent\'s folders and config files as setup.ts has them', () => {
  const readme = readFileSync(join(import.meta.dirname, '..', 'scripts', 'release-cli.README.md'), 'utf8');
  for (const a of AGENT_SETUPS) {
    const want = [
      a.skills?.global && `${a.skills.global}/plota/`, a.skills?.project && `${a.skills.project}/plota/`,
      a.mcpFile?.global?.[0], a.mcpFile?.project?.[0],
    ].filter(Boolean).map((p) => p.replace(/\.(json)$/, a.id === 'opencode' ? '.json(c)' : '.json'));
    for (const w of want) assert.ok(readme.includes(`\`${w}\``), `${a.id}: ${w} in scripts/release-cli.README.md`);
  }
});

// ───────────────────────────────────────── plota live

test('--live adds a plota-live entry beside the hosted one, for every agent, with no token anywhere', () => {
  for (const a of AGENT_SETUPS.filter((x) => x.mcpFile)) {
    const { home, repo } = sandbox();
    const scope = a.mcpFile.global ? 'global' : 'project';
    const run = (mode) => installMcp([a.id], mode, '', scope, { cwd: repo, home, token: TOKEN })[0];
    if (a.id === 'claude-code') { assert.equal(installMcp([a.id], 'live', '', 'global', { cwd: repo, home }).at(0).detail, 'claude mcp add --scope user plota-live -- npx -y @plota/cli live'); }
    if (!a.literalToken) run('hosted'); // Antigravity's hosted entry holds the token by design
    const r = run('live');
    assert.equal(r.action, 'wrote', a.id);
    const text = readFileSync(r.path, 'utf8');
    assert.match(text, /plota-live/, a.id);
    assert.match(text.replace(/\s+/g, ' '), /"npx".*"-y", "@plota\/cli", "live"/, a.id);
    assert.ok(!text.includes(TOKEN) && !text.includes('#live='), a.id);
    if (!a.literalToken) assert.ok(text.includes(URL), `${a.id}: the hosted entry stays`);
    assert.equal(run('live').action, 'unchanged', a.id);
  }
});

test('plota mcp --agent antigravity --live prints the config; --live with --local is refused', async () => {
  const r = await runCli(['mcp', '--agent', 'antigravity', '--live']);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /"plota-live": \{\s+"command": "npx",\s+"args": \[\s+"-y",\s+"@plota\/cli",\s+"live"/);
  assert.ok(!/PLOTA_TOKEN|Bearer/.test(r.stdout));
  assert.equal((await runCli(['mcp', '--agent', 'cursor', '--live', '--local'])).code, 2);
});
