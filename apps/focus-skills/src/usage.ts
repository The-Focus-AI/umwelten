/**
 * Usage tracking for the Focus skills server: who signed in, and one row per
 * MCP request. A `SKILL.md` `resources/read` is a skill load.
 *
 * `UsageStore` sits beside the mcp-serve OAuth store. `MemoryUsageStore` is
 * for local runs and tests; `NeonUsageStore` extends mcp-serve's `NeonStore`
 * so OAuth state and usage share one Neon database.
 */

import { MemoryStore, NeonStore, type McpServeRequestEvent, type UpstreamTokens } from "@umwelten/protocols/mcp-serve/index.js";
import type { GitHubProfile } from "./github.js";

export interface UserRow {
  github_id: string;
  login: string;
  email: string | null;
  first_seen: Date;
  last_seen: Date;
}

export interface UsageRow {
  github_id: string;
  /** The OAuth client (DCR `client_id`) the bearer token was issued to. */
  oauth_client_id: string;
  client_name: string | null;
  client_version: string | null;
  method: string;
  /** Skill `SKILL.md` URI or other resource URI the request names, if any. */
  uri: string | null;
  /** True for a `resources/read` of a `SKILL.md`. */
  skill_load: boolean;
  at: Date;
}

/** What one request event becomes in the usage table. */
export function usageRow(event: McpServeRequestEvent, at = new Date()): UsageRow {
  const uri = typeof event.params?.uri === "string" ? event.params.uri : null;
  return {
    github_id: event.userId,
    oauth_client_id: event.oauthClientId,
    client_name: event.clientInfo?.name ?? null,
    client_version: event.clientInfo?.version ?? null,
    method: event.method,
    uri,
    skill_load: event.method === "resources/read" && uri !== null && /\/SKILL\.md$/.test(uri),
    at,
  };
}

function profileOf(tokens: UpstreamTokens): GitHubProfile | undefined {
  return (tokens.extra as { github?: GitHubProfile } | undefined)?.github;
}

/** The OAuth store plus the usage tables. Signing in upserts the user. */
export interface UsageStore {
  recordRequest(event: McpServeRequestEvent): Promise<void>;
  users(): Promise<UserRow[]>;
  usage(): Promise<UsageRow[]>;
}

export class MemoryUsageStore extends MemoryStore implements UsageStore {
  private readonly userRows = new Map<string, UserRow>();
  private readonly usageRows: UsageRow[] = [];
  private readonly clientInfoByOAuthClient = new Map<string, Pick<UsageRow, "client_name" | "client_version">>();

  override async upsertUpstreamTokens(userId: string, tokens: UpstreamTokens): Promise<void> {
    await super.upsertUpstreamTokens(userId, tokens);
    const profile = profileOf(tokens);
    if (!profile) return;
    const now = new Date();
    const existing = this.userRows.get(userId);
    this.userRows.set(userId, {
      github_id: userId,
      login: profile.login,
      email: profile.email,
      first_seen: existing?.first_seen ?? now,
      last_seen: now,
    });
  }

  async recordRequest(event: McpServeRequestEvent): Promise<void> {
    const row = usageRow(event);
    // 2025-era clients name themselves only in `initialize`; carry it forward per OAuth client.
    if (row.client_name) this.clientInfoByOAuthClient.set(row.oauth_client_id, { client_name: row.client_name, client_version: row.client_version });
    else Object.assign(row, this.clientInfoByOAuthClient.get(row.oauth_client_id));
    this.usageRows.push(row);
    const user = this.userRows.get(event.userId);
    if (user) user.last_seen = row.at;
  }

  async users(): Promise<UserRow[]> {
    return [...this.userRows.values()];
  }

  async usage(): Promise<UsageRow[]> {
    return [...this.usageRows];
  }
}

export class NeonUsageStore extends NeonStore implements UsageStore {
  override async setupTables(): Promise<void> {
    await super.setupTables();
    await this.sql`
      CREATE TABLE IF NOT EXISTS skill_users (
        github_id TEXT PRIMARY KEY,
        login TEXT NOT NULL,
        email TEXT,
        first_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_seen TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `;
    await this.sql`
      CREATE TABLE IF NOT EXISTS skill_usage (
        id BIGSERIAL PRIMARY KEY,
        github_id TEXT NOT NULL,
        oauth_client_id TEXT NOT NULL,
        client_name TEXT,
        client_version TEXT,
        method TEXT NOT NULL,
        uri TEXT,
        skill_load BOOLEAN NOT NULL DEFAULT false,
        at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `;
    await this.sql`CREATE INDEX IF NOT EXISTS skill_usage_client ON skill_usage (oauth_client_id, id)`;
    await this.sql`CREATE INDEX IF NOT EXISTS skill_usage_user_at ON skill_usage (github_id, at)`;
    await this.sql`CREATE INDEX IF NOT EXISTS skill_usage_loads ON skill_usage (uri, at) WHERE skill_load`;
  }

  override async upsertUpstreamTokens(userId: string, tokens: UpstreamTokens): Promise<void> {
    await super.upsertUpstreamTokens(userId, tokens);
    const profile = profileOf(tokens);
    if (!profile) return;
    await this.sql`
      INSERT INTO skill_users (github_id, login, email)
      VALUES (${userId}, ${profile.login}, ${profile.email})
      ON CONFLICT (github_id) DO UPDATE SET
        login = EXCLUDED.login, email = EXCLUDED.email, last_seen = now()
    `;
  }

  async recordRequest(event: McpServeRequestEvent): Promise<void> {
    const r = usageRow(event);
    // 2025-era clients name themselves only in `initialize`: fall back to the
    // last name this OAuth client gave.
    await this.sql`
      INSERT INTO skill_usage (github_id, oauth_client_id, client_name, client_version, method, uri, skill_load, at)
      SELECT ${r.github_id}, ${r.oauth_client_id},
        COALESCE(${r.client_name}::text, prev.client_name),
        CASE WHEN ${r.client_name}::text IS NULL THEN prev.client_version ELSE ${r.client_version}::text END,
        ${r.method}, ${r.uri}, ${r.skill_load}, ${r.at.toISOString()}
      FROM (SELECT NULL) AS one
      LEFT JOIN LATERAL (
        SELECT client_name, client_version FROM skill_usage
        WHERE oauth_client_id = ${r.oauth_client_id} AND client_name IS NOT NULL
        ORDER BY id DESC LIMIT 1
      ) prev ON true
    `;
    await this.sql`UPDATE skill_users SET last_seen = ${r.at.toISOString()} WHERE github_id = ${r.github_id}`;
  }

  async users(): Promise<UserRow[]> {
    return (await this.sql`SELECT * FROM skill_users ORDER BY first_seen`) as UserRow[];
  }

  async usage(): Promise<UsageRow[]> {
    return (await this.sql`
      SELECT github_id, oauth_client_id, client_name, client_version, method, uri, skill_load, at FROM skill_usage ORDER BY id
    `) as UsageRow[];
  }
}
