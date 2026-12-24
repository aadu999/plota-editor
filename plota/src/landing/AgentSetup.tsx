/**
 * "Use Plota from your AI agent": a picker of agents, each with its exact
 * setup steps (src/agents/setup.ts — the same table `plota mcp` and
 * llms-full.txt are built from).
 *
 * The picker is a radio group, so it works with no script at all: arrow keys
 * move between agents, the checked radio shows its panel (the rules are
 * generated below from the agent list, so CSS never names an agent by hand).
 * The copy buttons need the clipboard, so they start hidden and
 * src/landing/landingClient.ts reveals and wires them.
 */
import { AGENT_SETUPS, HOSTED_MCP_URL, NPX, TOKEN_ENV, oneStepCommand, skillInstallCommand, type Snippet } from "../agents/setup"
import { Ico } from "./icons"
import { agentName } from "../landingContent"

const rid = (id: string) => `ag-${id}`

/** Show the checked agent's panel; mark its label; ring the label of the focused radio. */
const PICKER_CSS = AGENT_SETUPS.map(({ id }) => {
  const r = `#${rid(id)}`
  return `${r}:checked~.ag-panels #${rid(id)}-p{display:block}`
    + `${r}:checked~.ag-tabs [for=${rid(id)}]{background:var(--ink);border-color:var(--ink);color:var(--bg)}`
    + `${r}:focus-visible~.ag-tabs [for=${rid(id)}]{outline:2px solid var(--accent);outline-offset:3px}`
}).join("")

export function Snip({ s, label }: { s: Snippet; label: string }) {
  return (
    <div className="snip">
      <div className="snip-bar">
        <span className="mono">{s.where}</span>
        <button type="button" className="copy-btn" data-copy hidden aria-label={`Copy: ${label}`}>
          <Ico name="copy" /> <span data-copy-label>Copy</span>
        </button>
      </div>
      <pre tabIndex={0} aria-label={label}>
        <code>{s.text}</code>
      </pre>
    </div>
  )
}

export function AgentPicker() {
  return (
    <div className="ag-picker">
      <style dangerouslySetInnerHTML={{ __html: PICKER_CSS }} />
      {AGENT_SETUPS.map((a, i) => (
        <input key={a.id} className="ag-radio" type="radio" name="ag" id={rid(a.id)} defaultChecked={i === 0} aria-label={agentName(a.id, a.label)} />
      ))}
      <div className="ag-tabs" aria-hidden="true">
        {AGENT_SETUPS.map((a) => (
          <label key={a.id} htmlFor={rid(a.id)}>
            {agentName(a.id, a.label)}
          </label>
        ))}
      </div>
      <div className="ag-panels">
        {AGENT_SETUPS.map((a) => {
          const name = agentName(a.id, a.label)
          const skill = skillInstallCommand(a.id)
          const one = oneStepCommand(a.id)
          const hosted = a.mcp("hosted", "")
          return (
            <section className="ag-panel" id={`${rid(a.id)}-p`} key={a.id} aria-label={`Set up ${name}`}>
              <ol className="ag-steps">
                {skill && (
                  <li>
                    <h3>
                      Install the Plota skill <span className="tag mono">offline · no token</span>
                    </h3>
                    <p>
                      Teaches {name} when and how to use Plota (the MCP tools when connected, else <code>{NPX}</code>):{" "}
                      {a.skillNote}. Add <code>--dry-run</code> to see the files first.
                    </p>
                    <Snip s={{ where: "Terminal", lang: "bash", text: skill }} label={`${name}: install the skill`} />
                  </li>
                )}
                <li>
                  <h3>
                    Connect the hosted MCP server <span className="tag mono">token</span>
                  </h3>
                  <p>
                    {a.id === "claude-desktop"
                      ? "A custom connector, your token as its API key: it brings the tools, the skills and the interactive viewer."
                      : <>Every tool at <code>{HOSTED_MCP_URL}</code>; the token comes from <code>${TOKEN_ENV}</code>.</>}
                  </p>
                  {hosted.map((s, k) => (
                    <Snip s={s} key={k} label={`${name}: hosted MCP config`} />
                  ))}
                  {a.note && <p className="ag-one">{a.note}</p>}
                  {one && (
                    <p className="ag-one">
                      Or both in one step: <code>{one}</code>
                    </p>
                  )}
                </li>
              </ol>
            </section>
          )
        })}
      </div>
      <p className="sr-only" aria-live="polite" data-copy-status />
    </div>
  )
}
