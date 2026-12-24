/**
 * How each AI agent connects to Plota: one table, read by the landing page's
 * "Use Plota from your AI agent" picker (src/Dashboard.tsx), by
 * `plota mcp` / `plota skill install --mcp` (src/cli/mcp.ts) and by the
 * generated https://plota.live/llms-full.txt (src/agentDocs.ts). Change a
 * snippet here and all three follow; tests/agentDocs.test.mjs pins that.
 *
 * Pure data and string building only: the landing page bundles it.
 */

export const SITE = "https://plota.live"
export const EDITOR_URL = "https://editor.plota.live"
export const DOCS_URL = "https://docs.plota.live"
/** The hosted MCP server (streamable HTTP, bearer token). */
export const HOSTED_MCP_URL = "https://mcp.plota.live/mcp"
/** Where a token holder sees usage and rotates the token. */
export const TOKEN_PORTAL = "https://mcp.plota.live/tokens"
/** The environment variable every hosted snippet reads the token from. */
export const TOKEN_ENV = "PLOTA_TOKEN"
/** The npm package; the installed command is `plota`. */
export const CLI_PACKAGE = "@plota/cli"
export const NPX = `npx -y ${CLI_PACKAGE}`
/** Shown in a local (stdio) snippet when the server's entry file is not known. */
export const LOCAL_SERVER_PLACEHOLDER = "/path/to/mcp-diagram-server/dist/index.js"
/** The MCP server's name in every config. */
export const SERVER_NAME = "plota"
/** `plota live` gets its own entry, so adding it leaves a hosted or local server in place. */
export const LIVE_SERVER_NAME = "plota-live"
/** The `plota live` command every live snippet runs. It never carries a token: each run makes its own. */
export const LIVE_ARGS: readonly string[] = ["-y", CLI_PACKAGE, "live"]

/** Stands for the token in a snippet, and in a config the agent cannot read an environment variable into. */
export const TOKEN_PLACEHOLDER = "<your token>"

/** hosted: mcp.plota.live. local: the server on this machine. live: `plota live`, whose tools act on the diagram open in the editor. */
export type McpMode = "hosted" | "local" | "live"
export const serverName = (mode: McpMode): string => (mode === "live" ? LIVE_SERVER_NAME : SERVER_NAME)
export type SnippetLang = "bash" | "json" | "toml" | "text"

export interface Snippet {
  /** where it goes: "Terminal", a config file, or a settings screen */
  where: string
  lang: SnippetLang
  text: string
}

/** A config file `plota mcp --install` can merge the server into. */
export interface McpFile {
  /** `~/…` paths for the user-wide file, in order of preference: the first that exists is used, else the first */
  global?: string[]
  /** repository-relative paths for the per-project file, chosen the same way */
  project?: string[]
  format: "json" | "toml"
}

/** Where an agent reads Agent Skills (folders holding SKILL.md, https://agentskills.io) from. */
export interface SkillDirs {
  /** `~/…` folder for user-wide skills */
  global?: string
  /** repository-relative folder for the project's skills */
  project?: string
}

export interface AgentSetup {
  id: string
  label: string
  /** the official pages every path and field below was checked against (2026-12-14) */
  docs: string[]
  /** skill folders, when the agent reads Agent Skills */
  skills?: SkillDirs
  /** what `skill install` writes for this agent, in words (landing page and llms-full) */
  skillNote: string
  /** the config file, when the agent reads MCP servers from one */
  mcpFile?: McpFile
  /** the whole config value for a mode: an object to merge (json) or a TOML block */
  mcpConfig?: (mode: McpMode, server: string) => Record<string, unknown> | string
  /**
   * The agent sends header values as written (no variable expansion), so the
   * hosted config carries the token itself: `--install` copies it from
   * $PLOTA_TOKEN into the user-wide file only, never into a repository.
   */
  literalToken?: boolean
  /** reshape the value for what the existing file already uses (e.g. a config format version) */
  adapt?: (value: Record<string, unknown>, existing: unknown) => Record<string, unknown>
  /** the copy-paste steps for a mode */
  mcp: (mode: McpMode, server: string) => Snippet[]
  /** a caveat worth reading before setting it up */
  note?: string
}

const json = (v: unknown): string => JSON.stringify(v, null, 2)
/** the stdio entry: `npx -y @plota/cli live`, or node with the local server's file */
const stdio = (mode: McpMode, server: string) =>
  mode === "live" ? { command: "npx", args: [...LIVE_ARGS] } : { command: "node", args: [server] }
/** `Bearer ${PLOTA_TOKEN}`: the form Claude Code, Gemini CLI and Copilot expand. */
const BEARER_BRACED = "Bearer ${" + TOKEN_ENV + "}"
/** `Bearer ${env:PLOTA_TOKEN}`: Cursor, Windsurf and Devin. */
const BEARER_ENV = "Bearer ${env:" + TOKEN_ENV + "}"

/** `{ mcpServers: { plota: … } }`, the shape most clients read. */
const mcpServers = (mode: McpMode, entry: Record<string, unknown>): Record<string, unknown> => ({ mcpServers: { [serverName(mode)]: entry } })

const fileSnippets = (file: McpFile, value: Record<string, unknown> | string, lang: SnippetLang): Snippet[] => [
  { where: [file.global?.[0], file.project?.[0]].filter(Boolean).join(" or "), lang, text: typeof value === "string" ? value : json(value) },
]

const skillNote = (dirs: SkillDirs): string =>
  `${dirs.global}/plota/SKILL.md (or ${dirs.project}/plota/SKILL.md with --project)`

const CLAUDE_CODE_SKILLS: SkillDirs = { global: "~/.claude/skills", project: ".claude/skills" }
const CLAUDE_CODE: AgentSetup = {
  id: "claude-code",
  label: "Claude Code",
  docs: ["https://code.claude.com/docs/en/skills", "https://code.claude.com/docs/en/mcp"],
  skills: CLAUDE_CODE_SKILLS,
  skillNote: skillNote(CLAUDE_CODE_SKILLS),
  // user scope lives in ~/.claude.json, which Claude Code rewrites while it runs: `claude mcp add --scope user` edits it, not Plota
  mcpFile: { project: [".mcp.json"], format: "json" },
  mcpConfig: (mode, server) =>
    mcpServers(mode, mode === "hosted"
      ? { type: "http", url: HOSTED_MCP_URL, headers: { Authorization: BEARER_BRACED } }
      : { type: "stdio", ...stdio(mode, server) }),
  mcp: (mode, server) => [
    {
      where: mode === "live" ? "Terminal (user-wide)" : "Terminal (user-wide; single quotes keep the variable, Claude Code expands it at connect time)",
      lang: "bash",
      text: mode === "hosted"
        ? `claude mcp add --scope user --transport http ${SERVER_NAME} ${HOSTED_MCP_URL} --header 'Authorization: ${BEARER_BRACED}'`
        : `claude mcp add --scope user ${serverName(mode)} -- ${[stdio(mode, server).command, ...stdio(mode, server).args].join(" ")}`,
    },
    { where: ".mcp.json (this repository)", lang: "json", text: json(CLAUDE_CODE.mcpConfig!(mode, server)) },
  ],
}

const CLAUDE_APP: AgentSetup = {
  id: "claude-desktop",
  label: "Claude Desktop / claude.ai",
  docs: ["https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp", "https://modelcontextprotocol.io/docs/develop/connect-local-servers"],
  skillNote: "nothing to install: the connector serves its own skills (skill:// resources) and instructions",
  mcpConfig: (mode, server) => (mode === "hosted" ? "" : mcpServers(mode, stdio(mode, server))),
  mcp: (mode, server) => mode === "hosted"
    ? [
        { where: "claude.ai or Claude Desktop: Customize → Connectors → + Add → Add custom connector → URL", lang: "text", text: HOSTED_MCP_URL },
        { where: "Sign-in method: API key → Send as: Authorization: Bearer → paste", lang: "text", text: TOKEN_PLACEHOLDER },
      ]
    : [{ where: "claude_desktop_config.json (Settings → Developer → Edit Config)", lang: "json", text: json(mcpServers(mode, stdio(mode, server))) }],
  note: `Team and Enterprise: an Owner adds it under Organization settings → Connectors, and the key is shared by every member. Without the API key option, put the token in the URL instead: ${HOSTED_MCP_URL}?token=${TOKEN_PLACEHOLDER}.`,
}

const CURSOR_SKILLS: SkillDirs = { global: "~/.cursor/skills", project: ".cursor/skills" }
const CURSOR: AgentSetup = {
  id: "cursor",
  label: "Cursor",
  docs: ["https://docs.grok.com/build/agents-window/skills", "https://docs.grok.com/build/agents-window/mcp"],
  skills: CURSOR_SKILLS,
  skillNote: skillNote(CURSOR_SKILLS),
  mcpFile: { global: ["~/.cursor/mcp.json"], project: [".cursor/mcp.json"], format: "json" },
  mcpConfig: (mode, server) =>
    mcpServers(mode, mode === "hosted" ? { url: HOSTED_MCP_URL, headers: { Authorization: BEARER_ENV } } : { type: "stdio", ...stdio(mode, server) }),
  mcp: (mode, server) => fileSnippets(CURSOR.mcpFile!, CURSOR.mcpConfig!(mode, server), "json"),
}

const COPILOT_SKILLS: SkillDirs = { global: "~/.copilot/skills", project: ".github/skills" }
const COPILOT: AgentSetup = {
  id: "copilot",
  label: "GitHub Copilot (VS Code, CLI)",
  docs: [
    "https://code.visualstudio.com/docs/agents/reference/agent-skills-reference",
    "https://code.visualstudio.com/docs/agents/reference/mcp-configuration",
    "https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers",
  ],
  skills: COPILOT_SKILLS,
  skillNote: skillNote(COPILOT_SKILLS),
  // the portable format both VS Code's Copilot harness and Copilot CLI read; `tools` is required by Copilot CLI.
  // Per project it goes in .github/mcp.json: the root .mcp.json is shared with Claude Code, which rejects `tools: ["*"]`.
  mcpFile: { global: ["~/.copilot/mcp-config.json"], project: [".github/mcp.json"], format: "json" },
  mcpConfig: (mode, server) =>
    mcpServers(mode, mode === "hosted"
      ? { type: "http", url: HOSTED_MCP_URL, headers: { Authorization: BEARER_BRACED }, tools: ["*"] }
      : { type: "stdio", ...stdio(mode, server), tools: ["*"] }),
  mcp: (mode, server) => fileSnippets(COPILOT.mcpFile!, COPILOT.mcpConfig!(mode, server), "json"),
  note: "VS Code reads ~/.copilot/mcp-config.json (or a workspace-root .mcp.json); .github/mcp.json is read by Copilot CLI only. The old .vscode/mcp.json format is deprecated.",
}

const CODEX_SKILLS: SkillDirs = { global: "~/.agents/skills", project: ".agents/skills" }
const CODEX: AgentSetup = {
  id: "codex",
  label: "Codex CLI",
  docs: ["https://developers.openai.com/codex/skills", "https://developers.openai.com/codex/mcp", "https://developers.openai.com/codex/config-reference"],
  skills: CODEX_SKILLS,
  skillNote: skillNote(CODEX_SKILLS),
  // a project's .codex/config.toml is read only once the project is trusted
  mcpFile: { global: ["~/.codex/config.toml"], project: [".codex/config.toml"], format: "toml" },
  mcpConfig: (mode, server) => mode === "hosted"
    ? `[mcp_servers.${SERVER_NAME}]\nurl = "${HOSTED_MCP_URL}"\nbearer_token_env_var = "${TOKEN_ENV}"\n`
    // npx downloads the package on the first run, longer than Codex waits for a server by default
    : `[mcp_servers.${serverName(mode)}]\ncommand = "${stdio(mode, server).command}"\nargs = [${stdio(mode, server).args.map((a) => JSON.stringify(a)).join(", ")}]\n${mode === "live" ? "startup_timeout_sec = 90\n" : ""}`,
  mcp: (mode, server) => fileSnippets(CODEX.mcpFile!, CODEX.mcpConfig!(mode, server), "toml"),
}

const GEMINI_SKILLS: SkillDirs = { global: "~/.gemini/skills", project: ".gemini/skills" }
const GEMINI: AgentSetup = {
  id: "gemini",
  label: "Gemini CLI",
  docs: [
    "https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/skills.md",
    "https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md",
    "https://github.com/google-gemini/gemini-cli/blob/main/docs/reference/configuration.md",
  ],
  skills: GEMINI_SKILLS,
  skillNote: skillNote(GEMINI_SKILLS),
  mcpFile: { global: ["~/.gemini/settings.json"], project: [".gemini/settings.json"], format: "json" },
  // httpUrl is streamable HTTP in every Gemini CLI version (a bare `url` means SSE in older ones)
  mcpConfig: (mode, server) =>
    mcpServers(mode, mode === "hosted" ? { httpUrl: HOSTED_MCP_URL, headers: { Authorization: BEARER_BRACED } } : stdio(mode, server)),
  mcp: (mode, server) => fileSnippets(GEMINI.mcpFile!, GEMINI.mcpConfig!(mode, server), "json"),
}

const ANTIGRAVITY_SKILLS: SkillDirs = { global: "~/.gemini/config/skills", project: ".agents/skills" }
const ANTIGRAVITY: AgentSetup = {
  id: "antigravity",
  label: "Antigravity",
  docs: ["https://antigravity.google/docs/skills", "https://antigravity.google/docs/mcp"],
  skills: ANTIGRAVITY_SKILLS,
  skillNote: skillNote(ANTIGRAVITY_SKILLS),
  mcpFile: { global: ["~/.gemini/config/mcp_config.json"], project: [".agents/mcp_config.json"], format: "json" },
  literalToken: true,
  mcpConfig: (mode, server) =>
    mcpServers(mode, mode === "hosted" ? { serverUrl: HOSTED_MCP_URL, headers: { Authorization: `Bearer ${TOKEN_PLACEHOLDER}` } } : stdio(mode, server)),
  mcp: (mode, server) => mode === "hosted"
    ? [
        { where: "Terminal (the shell puts the token in; Antigravity stores the header as given)", lang: "bash",
          text: `agy mcp add --header "Authorization: Bearer $${TOKEN_ENV}" ${SERVER_NAME} ${HOSTED_MCP_URL}` },
        { where: "or ~/.gemini/config/mcp_config.json (user-wide only: it holds the token)", lang: "json", text: json(ANTIGRAVITY.mcpConfig!(mode, server)) },
      ]
    : fileSnippets(ANTIGRAVITY.mcpFile!, ANTIGRAVITY.mcpConfig!(mode, server), "json"),
  note: "Antigravity sends header values as written (no ${…} expansion), so the hosted config holds the token itself: --install copies it from $PLOTA_TOKEN into ~/.gemini/config/mcp_config.json only.",
}

const OPENCODE_SKILLS: SkillDirs = { global: "~/.config/opencode/skills", project: ".opencode/skills" }
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)
const OPENCODE: AgentSetup = {
  id: "opencode",
  label: "opencode",
  docs: ["https://opencode.ai/docs/skills/", "https://opencode.ai/docs/mcp-servers/", "https://opencode.ai/docs/migrate-v1/"],
  skills: OPENCODE_SKILLS,
  skillNote: skillNote(OPENCODE_SKILLS),
  mcpFile: {
    global: ["~/.config/opencode/opencode.json", "~/.config/opencode/opencode.jsonc"],
    project: ["opencode.json", "opencode.jsonc", ".opencode/opencode.json", ".opencode/opencode.jsonc"],
    format: "json",
  },
  // `mcp.<name>` is the V1 layout, which V2 still reads; a file already on V2's `mcp.servers` gets it there
  mcpConfig: (mode, server) => ({
    mcp: {
      [serverName(mode)]: mode === "hosted"
        ? { type: "remote", url: HOSTED_MCP_URL, oauth: false, headers: { Authorization: `Bearer {env:${TOKEN_ENV}}` } }
        : { type: "local", command: [stdio(mode, server).command, ...stdio(mode, server).args] },
    },
  }),
  adapt: (value, existing) =>
    isRecord(existing) && isRecord(existing.mcp) && isRecord(existing.mcp.servers) ? { mcp: { servers: value.mcp } } : value,
  mcp: (mode, server) => fileSnippets(OPENCODE.mcpFile!, OPENCODE.mcpConfig!(mode, server), "json"),
}

const WINDSURF_SKILLS: SkillDirs = { global: "~/.codeium/windsurf/skills", project: ".windsurf/skills" }
const WINDSURF: AgentSetup = {
  id: "windsurf",
  label: "Windsurf",
  docs: ["https://docs.devin.ai/windsurf/plugins/cascade/mcp", "https://docs.devin.ai/desktop/devin-desktop-faq"],
  skills: WINDSURF_SKILLS,
  skillNote: skillNote(WINDSURF_SKILLS),
  mcpFile: { global: ["~/.codeium/windsurf/mcp_config.json"], format: "json" },
  mcpConfig: (mode, server) =>
    mcpServers(mode, mode === "hosted" ? { serverUrl: HOSTED_MCP_URL, headers: { Authorization: BEARER_ENV } } : stdio(mode, server)),
  mcp: (mode, server) => fileSnippets(WINDSURF.mcpFile!, WINDSURF.mcpConfig!(mode, server), "json"),
  note: "Windsurf is now Devin Desktop: its Devin Local agent has its own setup (devin), and still reads these Windsurf folders.",
}

const DEVIN_SKILLS: SkillDirs = { global: "~/.config/devin/skills", project: ".devin/skills" }
const DEVIN: AgentSetup = {
  id: "devin",
  label: "Devin Desktop / Devin CLI",
  docs: ["https://docs.devin.ai/desktop/cascade/mcp", "https://docs.devin.ai/cli/extensibility/mcp/configuration"],
  skills: DEVIN_SKILLS,
  skillNote: skillNote(DEVIN_SKILLS),
  mcpFile: { global: ["~/.config/devin/mcp_config.json"], project: [".devin/mcp_config.json"], format: "json" },
  mcpConfig: (mode, server) =>
    mcpServers(mode, mode === "hosted" ? { url: HOSTED_MCP_URL, transport: "http", headers: { Authorization: BEARER_ENV } } : stdio(mode, server)),
  mcp: (mode, server) => fileSnippets(DEVIN.mcpFile!, DEVIN.mcpConfig!(mode, server), "json"),
}

const OTHER: AgentSetup = {
  id: "other",
  label: "Any other agent",
  docs: ["https://agents.md/"],
  skillNote: "a marked block in AGENTS.md (--project --agent agents-md), read by Codex, Cursor, Copilot, Windsurf, Devin, Jules, Zed, opencode and others (Gemini CLI with context.fileName, Aider with read: AGENTS.md)",
  mcpConfig: (mode, server) =>
    mcpServers(mode, mode === "hosted" ? { url: HOSTED_MCP_URL, headers: { Authorization: `Bearer ${TOKEN_PLACEHOLDER}` } } : stdio(mode, server)),
  mcp: (mode, server) => [{ where: "the client's MCP config (most read this shape; many expand an environment variable for the token)", lang: "json", text: json(OTHER.mcpConfig!(mode, server)) }],
}

/** Every agent, in the order the landing page's picker shows them. */
export const AGENT_SETUPS: readonly AgentSetup[] = [CLAUDE_CODE, CLAUDE_APP, CURSOR, COPILOT, CODEX, GEMINI, ANTIGRAVITY, OPENCODE, WINDSURF, DEVIN, OTHER]

export const agentSetup = (id: string): AgentSetup | undefined => AGENT_SETUPS.find((a) => a.id === id)

/** The skill-install command for one agent (`other`: the AGENTS.md block in the repository; null: nothing to install). */
export const skillInstallCommand = (id: string): string | null =>
  id === "claude-desktop" ? null : id === "other" ? `${NPX} skill install --project --agent agents-md` : `${NPX} skill install --agent ${id}`

/** `skill install … --mcp`: the skill and the hosted MCP config in one step, where the agent has a config file. */
export const oneStepCommand = (id: string): string | null => {
  const a = agentSetup(id)
  if (!a?.mcpFile) return null
  return `${NPX} skill install --agent ${id} --mcp${a.mcpFile.global ? "" : " --project"}`
}

/** `plota mcp … --live --install`: what the editor's "Connect local agent" shows. Null when there is no file to write. */
export const liveInstallCommand = (id: string): string | null => {
  const a = agentSetup(id)
  if (id === "claude-code") return a!.mcp("live", "")[0].text
  return a?.mcpFile ? `${NPX} mcp --agent ${id} --live --install${a.mcpFile.global ? "" : " --project"}` : null
}
