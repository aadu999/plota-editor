# 20. Repository to architecture diagrams

`plota analyze` reads a code repository and draws the architecture diagrams
the code implies. Every shape and connector cites the file and line it came
from. It runs on your machine with no network and no AI model, so the same
repository always gives the same diagrams.

```bash
npx -y @plota/cli analyze .                                   # print a summary
npx -y @plota/cli analyze . -o docs/architecture --format svg,png
npx -y @plota/cli analyze . --kinds cloud,erd --json          # for agents
```

## What it draws

| Kind | The diagram | Read from |
|---|---|---|
| `context` | A C4 context view: the runtime containers, data stores and external systems | Manifests (`package.json`, `pyproject.toml`, `go.mod`, …), Compose and Kubernetes services, client-library dependencies |
| `cloud` | AWS, Azure or GCP with real service icons and region / VPC / subnet frames, one diagram per provider | Terraform, CDK, CloudFormation / SAM, Serverless, Pulumi, Bicep and ARM |
| `docker` | Compose services, networks and volumes | `compose.yaml`, `docker-compose.yml` and their variants |
| `k8s` | Workloads, namespaces, Services and Ingresses | Kubernetes manifests |
| `ci` | Pipelines, jobs and what they deploy to | `.github/workflows/*.yml`, `.gitlab-ci.yml` |
| `erd` | The data model, up to 40 entities | SQL migrations, Prisma, TypeORM, Django, SQLAlchemy |
| `flow` | The request flow: HTTP routes grouped by resource, to the stores they touch | Route declarations in the code |
| `sequence` | The main request, step by step | The route that touches the most stores |
| `deps` | Module or package dependencies | Imports between folders and workspace packages |

`--kinds` picks some of them (`--kinds cloud,erd`); the default is all. A kind
with nothing to draw is skipped and listed as "Not drawn".

The scan respects `.gitignore`, and skips `node_modules`, build output, test
fixtures and lockfiles.

## The output folder

With `-o <dir>` it writes, for each diagram:

- `<kind>.diagram.json` — open it in the editor with **Import Diagram** and
  change anything;
- its source — `<kind>.mmd` (Mermaid) or `<kind>.plota` (the diagram
  language);
- one picture per `--format`: `svg` (the default), `png` or `html` (one
  interactive offline page).

It also writes `repo-model.json` (what it found, with the evidence) and a
`README.md` that indexes the diagrams: what each one shows, which files it was
read from, and what could not be drawn.

```text
$ plota analyze . -o docs/architecture
ok    context    My service: containers · 3 runtime container(s), 1 data store(s), 1 external system(s) · score 0.2
...
wrote 4 diagram(s), repo-model.json and README.md to docs/architecture
```

Without `-o` it prints the same summary as the README. `--json` prints the
model and, for each diagram, the one-call MCP arguments that draw it — the form
an agent wants.

## Correct it, then keep it in sync

The analysis can miss something, or infer a link that is not there (inferred
links are drawn dashed). Fix the **model**, not the picture: edit
`repo-model.json` and draw again from it.

```bash
npx -y @plota/cli analyze . --model docs/architecture/repo-model.json -o docs/architecture
```

Because the result is deterministic, a CI job can redraw the diagrams on every
pull request. If the files change, the architecture changed:

```yaml
- run: npx -y @plota/cli analyze . -o docs/architecture --format svg
- run: git diff --exit-code docs/architecture
```

## A quick draft: `plota bootstrap`

`plota bootstrap [dir] -o arch.mmd` writes just the context view as Mermaid, a
starting point to edit by hand.

## From an AI agent

- With the `plota` CLI, the agent runs `plota analyze` as above.
- On a **local** MCP server, `analyze_repository` reads a folder on your
  machine.
- On the **hosted** server, the agent reads the files itself and sends them to
  `create_repo_diagrams` (manifests, infrastructure code, schemas and CI files;
  up to 400 files and 4 MB), or sends a model. Reach it with `call_tool`.

The `plota-repo-architecture` skill ([chapter 19](19-agent-skills.md)) walks an
agent through this, including checking a few boxes and arrows against their
`file:line` before handing the diagrams over.
