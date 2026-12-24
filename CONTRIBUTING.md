# Contributing to Plota

Thank you for helping. Small, focused pull requests are easiest to review; for
anything large, open an issue first.

## Set up

Node.js 22 or newer.

```bash
cd plota && npm ci && npm run dev                  # the editor, http://localhost:5173
```

## Before you open a pull request

```bash
cd plota && npx tsc -b && npm run lint && npm test
```

- Add a test for what you fix or add.
- Changed `plota/src/cli/skill.ts`? `skills/plota/SKILL.md` must match it.
- Never include customer files, keys or personal data.

## Licence of your contribution

Plota is under the AGPL-3.0. By contributing you confirm that you may give the
code, that it is offered under the AGPL-3.0, and that the Plota maintainer may
also offer it under other terms, such as a commercial licence. You keep your
copyright. Sign off each commit with `git commit -s` to say so.

## Security

Do not open a public issue for a security problem. See [SECURITY.md](SECURITY.md).
