# 21. Let your agent draw on the open canvas

A coding agent on your computer can work on the diagram that is open in your
browser. You watch each change land, keep editing at the same time, and take any
of it back with Ctrl/Cmd+Z.

## Set it up

You need Node.js 20 or newer. Run this once, with your agent's name
(`claude-code`, `cursor`, `copilot`, `codex`, `gemini`, `antigravity`,
`opencode`, `windsurf`, `devin`, `claude-desktop`):

```bash
npx -y @plota/cli mcp --agent antigravity --live --install
```

It adds one entry, `plota-live`, to the agent's own config file and keeps a copy
of the old file. Add `--dry-run` to see the change first. In the editor, **Connect
local agent** in the canvas menu shows the same command. Restart the agent
afterwards.

## Use it

1. Ask the agent for a diagram, or for a change to the open one.
2. It answers with a link to editor.plota.live. Open it on the same computer. If
   the browser asks to let the site reach your computer, allow it: that is the
   agent's connection, and the diagram does not leave your computer through it.
3. The page asks whether that agent may edit the diagram. Press **Allow**.

The status bar then shows a badge with the agent's name. Click it to see what the
agent called, or to **Disconnect**.

- You see each change as it lands, page by page, also while the agent runs a script.
- Each new diagram goes on its own page; your pages stay. A slide deck or a
  repository's diagrams still open as a new document, and one undo brings yours back.
- Every call that edits is one undo step.
- If you edit while the agent works, your edits are kept on top of its change. A
  script you edited during may then take two undo steps instead of one.
- **Share** in the toolbar copies a link that holds the diagram, with all its pages
  when they fit. Anyone with that link can open a copy.
- Select shapes and say "these": the agent can see your selection.
- One tab is connected at a time.

## What the agent can reach

| | |
|---|---|
| The open document | It can read and change all its pages, and what you have selected |
| Files | Only in the folder the agent runs in, or the one given with `--dir`. Hidden files and links that lead out are refused, and a file Plota did not make is never replaced |
| Your browser | Not your saved AI keys, other tabs or other sites |
| The network | The connection stays on your computer. Adding a picture or template by web address fetches it |

Plota does not send the diagram to its own servers. **Your agent may send what it
reads to its AI provider**, as it does with your code.

The link holds a key that is new each time the agent starts. Do not share it. On a
computer other people log in to, do not tick "Remember API keys" in the locally
served editor.

## If something goes wrong

| You see | Do this |
|---|---|
| "No Plota tab is connected" | Open the link in the agent's reply and press Allow |
| The browser blocked the connection | In the site settings, allow local network access for editor.plota.live, or use the `127.0.0.1` link |
| Another tab is connected | Close it, or disconnect it from its badge |
| Your saved diagrams are missing | The `127.0.0.1` editor keeps its own list. Use the editor.plota.live link to reach the others |

A large automatic layout can make the page pause for a moment. Tested in Chromium
on Linux; other browsers and systems have not been tested yet.

## Browsers with WebMCP

Where the browser itself supports WebMCP, the editor offers the same tools to the
browser's own agent with nothing to install. Analysing a repository is the
exception: it needs `plota live`, because a page cannot read your disk.
