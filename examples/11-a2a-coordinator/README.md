---
title: Pi coordinates several A2A agents
track: protocols
status: learned
tests: The pi CLI discovers, authenticates to and drives two remote A2A agents through pi-a2a, each with its own bearer token, and a model running pi delegates to both.
needs: [tool-calling]
run: pnpm run demo:multi-a2a
smoke: pnpm run demo:multi-a2a
---

# Pi coordinates several A2A agents

Reproducible end-to-end test and interactive sandbox for driving **multiple remote A2A 1.0 agents** from the `pi` coding agent via [`@leocavalcante/pi-a2a`](https://github.com/leocavalcante/pi-a2a).

![Pi coordinates several A2A agents](./preview.png)

Each run boots two isolated HTTP + SQLite `DurableAgent` A2A 1.0 servers (`researcher` and `reviewer`) on separate loopback ports with per-agent bearer tokens, verifies `/.well-known/agent-card.json` discovery and fail-closed `401` auth, writes an isolated temporary `agents.json`, and drives both agents through `pi`.

## Clean-Machine Single Command

```zsh
./examples/11-a2a-coordinator/clean-machine.sh
```

Checks Node (`>= 22`) and `pnpm`, installs workspace dependencies if `node_modules` is absent, installs `@earendil-works/pi-coding-agent` globally if `pi` is missing, and runs the full automated verification with zero API keys required.

## Workspace Recipes

Run automated verification (offline `fauxProvider` agent backends):

```zsh
pnpm run demo:multi-a2a
```

Keep both A2A agents running and drop into an interactive `pi` TUI connected to both:

```zsh
pnpm run demo:multi-a2a -- --interactive
```

Run with a real model backend plus an LLM-orchestrated multi-agent Pi turn. The agents and the coordinating `pi` both use `--model` (default `mycel:deepseek/deepseek-v4.1-flash`; models go only through Mycel, D-28). For `mycel:` models the lab writes an isolated pi agent directory whose `models.json` defines the Mycel provider, so `~/.pi/agent` is never touched:

```zsh
MYCEL_URL=https://mycel.thefocus.ai pnpm run demo:multi-a2a -- --live --model mycel:deepseek/deepseek-v4.1-flash
```

## Standalone Setup (Connecting to Any Remote A2A Agents Outside This Repo)

1. Install Pi and the A2A extension:

```zsh
pnpm add -g @earendil-works/pi-coding-agent
pi install npm:@leocavalcante/pi-a2a
```

2. Configure multiple remote A2A endpoints in `~/.pi/a2a/agents.json` (each agent needs its own origin — port or host — so `/.well-known/agent-card.json` resolves distinctly):

```json
{
  "agents": {
    "researcher": {
      "url": "https://researcher.example.com",
      "bearerTokenEnv": "RESEARCHER_A2A_TOKEN"
    },
    "reviewer": {
      "url": "https://reviewer.example.com",
      "bearerTokenEnv": "REVIEWER_A2A_TOKEN"
    }
  }
}
```

3. Start `pi` and either run manual commands (`/a2a list`, `/a2a send researcher ...`, `/a2a send reviewer ...`) or ask Pi's model to delegate across them via `a2a_agents` and `a2a_send`.

## Next: a coordinator mesh (not built)

The next step puts a coordinator `DurableAgent` between pi and the peers. Open questions:

- **Coordinator vs. flat Pi delegation:** Is it cleaner when Pi talks directly to 3 leaf agents (flat `agents.json`), or when Pi delegates once to a Coordinator Agent equipped with `createA2ATools`?
- **Busy-peer behavior:** When two tasks hit the same peer conversation simultaneously, how does `UNSUPPORTED_OPERATION` (`busy: true`) behave and should the coordinator retry, fork, or spawn another peer?
- **Loop / self-delegation prevention:** Does a peer mesh prevent `coordinator -> researcher -> coordinator` infinite loops and keep credentials isolated per directional peer token?

Prompt for that step:

```text
Build a peer-to-peer A2A mesh lab under `examples/lab-07-a2a-mesh/` extending the pattern in `examples/11-a2a-coordinator/e2e.ts` so a Coordinator `DurableAgent` discovers and delegates to specialist A2A peers using `createA2ATools` from `@leocavalcante/pi-a2a/durable` (re-exported by `@umwelten/protocols`), while Pi talks to the Coordinator (or directly to peers).

Read these files first:
- `examples/11-a2a-coordinator/e2e.ts`
- `packages/protocols/src/index.ts`
- `packages/protocols/node_modules/@leocavalcante/pi-a2a/README.md` (section "Private discovery and delegation")
- `packages/protocols/node_modules/@leocavalcante/pi-a2a/src/durable-tools.ts`
- `packages/agent/src/durable/durable-agent.ts`

Requirements:
1. Create `examples/lab-07-a2a-mesh/run.ts` (plus `README.md`) supporting default offline `fauxProvider` mode, `--interactive`, and `--live --model <provider:model>`.
2. Start 3 isolated `DurableAgent` A2A 1.0 HTTP servers on separate loopback ports (`127.0.0.1:0`):
   - `researcher` & `reviewer`: specialist agents with distinct per-agent bearer tokens.
   - `coordinator`: configured with `createA2ATools({ self: "coordinator", ... })` (reading a peer `agents.json` in `tmpRoot` pointing to `researcher` and `reviewer` with `bearerTokenEnv`) so the coordinator itself can list `a2a_agents` and delegate via `a2a_send`.
3. Exercise and print a crisp timeline for all 3 edge cases in default automated mode (plus interactive Pi test if `--interactive` is passed):
   - Happy-path multi-hop delegation: `pi` CLI (using `PI_A2A_CONFIG` pointing to `coordinator`) sends one prompt -> `coordinator` invokes `a2a_send` to `researcher` and `reviewer` -> synthesizes final response back to `pi`.
   - Busy-peer rejection drill: force `reviewer` into an in-flight delayed turn, send a second peer message while busy, confirm `busy` rejection is surfaced cleanly without hanging, then retry cleanly after the first completes.
   - Loop protection check: verify self-delegation (`coordinator -> coordinator`) fails safely (`SELF_DELEGATION`).
4. Ensure all child `pi` calls are async (`spawn`, never `spawnSync`, so loopback servers never deadlock!), tear down servers/agents/`tmpRoot` cleanly in `finally`, and pass strict `tsc --noEmit`.
```
