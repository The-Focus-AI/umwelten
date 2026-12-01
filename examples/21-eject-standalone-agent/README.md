---
title: Eject a habitat agent as a standalone repo
track: code-ship
status: proposed
tests: An agent configured in this monorepo ejects into a directory outside it that installs, typechecks and serves its A2A card and a turn on its own, with no imports back into the monorepo.
needs: [tool-calling]
run:
smoke:
---

# Eject a habitat agent as a standalone repo

Not built yet. [`PROMPT.md`](./PROMPT.md) is the prompt to build it from.

A prototype that only runs inside umwelten's workspace isn't shippable. This lab takes one declarative agent config (id, instructions, Owned and Mounted dirs, A2A bearer auth, one `ui://` tool), generates a project into a temp directory outside the repo, and checks that project stands on its own.

The checks the build should end with:

| Check | What it shows |
| --- | --- |
| `no-monorepo-paths` | No file in the ejected project refers to the monorepo (`workspace:`, `../../packages`, absolute repo paths) |
| `installs-and-typechecks` | `pnpm install` and `tsc --noEmit` succeed in the ejected directory |
| `serves-on-its-own` | Started from the ejected directory with a faux model, it answers `/health`, refuses `/a2a` without the token, and completes one A2A task with it |

## Known going in

- **The packages are private.** `@umwelten/habitat`, `@umwelten/pi` and `@umwelten/protocols` are `private: true` at 0.6.0, so an ejected project can't install them from npm. The build must pick one: pack them as tarballs into the ejected repo, bundle the agent with esbuild, or depend on the published `umwelten` package if it exports enough. Record the choice in FINDINGS.
- The ejected project must reach models through Mycel only (D-28); its `.env.example` lists `MYCEL_API_KEY`, never a vendor key.

## Split out

- **Distilling specs from the prototype session** is [Lab 24](../24-agent-distils-specs/).
- **verify-deploy as a gate** is [Lab 25](../25-verify-deploy-catches-planted-bugs/).
- The hot-reload builder UI was a workbench, not a claim; it can come back on top of these.
