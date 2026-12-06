# `@umwelten/agent`

Host-agnostic `DurableAgent` and multi-agent `AgentHost` built on `@earendil-works/pi-durable` (`Storage` + optional `ExecutionEnv`) with:
- Owned read/write vs. Mounted read-only repository guards (`createRepoScopeExtension`)
- Durable cron schedules (`createCronScheduleExtension`)
- Post-turn `Annotation` fan-out (`createTurnFanoutExtension`)
- `ui://` MCP-UI resource publication (`createUiResourcesExtension`)
- A2A 1.0 JSON-RPC + Agent Card serving (`@leocavalcante/pi-a2a/durable`)
- Self-contained `serveAgent()` HTTP/Shell/Workspace runtime (`agent.json` manifest loader, bubblewrap sandbox, jailed `/api/workspace/*`)
- Built-in Streamable HTTP `/mcp` outbound endpoint (`createAgentMcpHandler`) exposing `ask`, domain tools (`ui://` resources), and workspace skills behind Bearer auth and `excludeTools`
- Generic interactive `/api/terminal` WebSocket server (`attachTerminalWebSocket`) with sensitive host secret sanitization
- Live `pi.live` delta observer (`observeLiveGeneration`, `hasRunningTool`) and OpenAI-compatible streaming `POST /api/v1/chat/completions` handler (`createOpenAiCompletionsHandler`) with tool-safe disconnect abort
- Dual-scope Session & Beats introspection (`createBeatLens`: whole-session `spec-distill` + per-beat evaluation) and `/api/ui-resources/*` artifact viewing & promotion
