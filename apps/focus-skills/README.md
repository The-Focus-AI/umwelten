# Focus skills MCP server

Serves the 15 owned skills in [The-Focus-AI/standards](https://github.com/The-Focus-AI/standards) `skills/` over the MCP Skills extension (`io.modelcontextprotocol/skills`, protocol `2026-07-28` with the 2025 fallback). Users sign in with GitHub, and every request is recorded.

- **Skills:** fetched at the commit pinned in [`standards.json`](./standards.json) (a full SHA) at build time, and served with `loadSkills`. External skills in the standards repo's `skills-lock.json` are not served. To ship new skills, bump the pin and redeploy.
- **Sign-in:** `mcp-serve` OAuth 2.1 (DCR + PKCE) chained to a GitHub OAuth App. Anyone with a GitHub account can sign in. The user id is the numeric GitHub id; the login and the primary verified email (from `GET /user/emails`, scope `user:email`) are stored beside it.
- **Usage:** `skill_users` (GitHub id, login, email, first seen, last seen) and `skill_usage` (one row per JSON-RPC request: user, OAuth client, `clientInfo` name and version, method, URI, `skill_load`, time). A `resources/read` of a `SKILL.md` is a load. 2025-era clients name themselves only in `initialize`; later rows from the same OAuth client reuse that name.
- **No tools.**

## Run locally

```bash
pnpm --filter @umwelten/focus-skills fetch-skills
GITHUB_CLIENT_ID=… GITHUB_CLIENT_SECRET=… pnpm --filter @umwelten/focus-skills dev   # http://127.0.0.1:7710/mcp
pnpm run demo:focus-skills   # end to end: fake GitHub, memory store, the mcp-skills-chat agent
```

Without `DATABASE_URL` it uses the in-memory store.

## Deploy to Vercel

`pnpm --filter @umwelten/focus-skills build` writes [Build Output API v3](https://vercel.com/docs/build-output-api/v3) output to `.vercel/output`: one Node.js 22 function (`src/vercel.ts`, bundled with esbuild, the skills directory beside it) that receives every path. Deploy with `vercel deploy --prebuilt`.

`mcp-serve` runs as a plain Node `(req, res)` handler and serves MCP statelessly per request, so it fits a Vercel Node function. OAuth state must live in Neon: with the memory store each function instance has its own clients and tokens.

### Owner setup

1. **GitHub OAuth App** (Settings → Developer settings → OAuth Apps → New): Homepage `https://<host>`, callback URL **`https://<host>/oauth/upstream-callback`**. GitHub OAuth Apps allow one callback URL, so use one app per host (for example one for production and one for local `http://127.0.0.1:7710/oauth/upstream-callback`).
2. **Neon** database; copy its pooled connection string.
3. **Vercel project** with these environment variables:

| Variable | Required | Value |
| :--- | :--- | :--- |
| `GITHUB_CLIENT_ID` | yes | OAuth App client ID |
| `GITHUB_CLIENT_SECRET` | yes | OAuth App client secret |
| `DATABASE_URL` | yes in production | Neon connection string. Tables are created on first request (`CREATE TABLE IF NOT EXISTS`). |
| `BASE_URL` | recommended | Public origin, e.g. `https://skills.thefocus.ai`. Otherwise derived from `x-forwarded-*`. |
| `GITHUB_WEB_BASE`, `GITHUB_API_BASE` | no | Override GitHub origins (tests only). |

Then point MCP hosts at `https://<host>/mcp`.

## Client registration: DCR, not yet CIMD

Protocol `2026-07-28` deprecates Dynamic Client Registration in favour of Client ID Metadata Documents, but keeps it for at least 12 months, and the spec tells clients to fall back to DCR when the server does not advertise `client_id_metadata_document_supported`. Claude (web, desktop, mobile), Claude Code, ChatGPT, Codex, VS Code and Cursor all still sign in with DCR; Cursor and Gemini CLI support only DCR. This server therefore works with them as is. CIMD is worth adding later (it removes the open registration endpoint and the `oauth_clients` table growth), but it is not needed to launch.
