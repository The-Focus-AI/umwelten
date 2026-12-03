# `@umwelten/agent`

Host-agnostic `DurableAgent` and multi-agent `AgentHost` built on `@earendil-works/pi-durable` (`Storage` + optional `ExecutionEnv`) with:
- Owned read/write vs. Mounted read-only repository guards (`createRepoScopeExtension`)
- Durable cron schedules (`createCronScheduleExtension`)
- Post-turn `Annotation` fan-out (`createTurnFanoutExtension`)
- `ui://` MCP-UI resource publication (`createUiResourcesExtension`)
- A2A 1.0 JSON-RPC + Agent Card serving (`@leocavalcante/pi-a2a/durable`)
- Self-contained `serveAgent()` HTTP/Shell/Workspace runtime
