# Plota

Diagrams, slide decks and data charts, for people and for AI agents. Runs in your
browser and on the command line. [plota.live](https://plota.live) ·
[Editor](https://editor.plota.live) · [Docs](https://docs.plota.live)

```bash
npx -y @plota/cli render flow.mmd -o flow.svg     # Mermaid to a laid-out diagram
npx -y @plota/cli skill install                   # teach your coding agents Plota
```

To run the editor from source (Node.js 22 or newer):

```bash
cd plota && npm ci && npm run dev                 # http://localhost:5173
```

| Folder | What it is |
|---|---|
| [`plota/`](plota/README.md) | The editor, the layout engine, the CLI and the docs |
| `skills/` | The skill the CLI installs |

## What is not here

The MCP server, its tools and the live canvas (`plota live`) are not open source.
They come with [plota.live](https://plota.live) and the published `@plota/cli`,
under their own terms. A build from this repository has everything else.

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [AGPL-3.0](LICENSE.md) ·
[Third-party parts](THIRD-PARTY.md) · [Sponsor](https://github.com/sponsors/aadu999)
