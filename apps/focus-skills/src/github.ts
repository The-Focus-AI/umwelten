/**
 * GitHub OAuth App as the mcp-serve `UpstreamOAuthProvider`.
 *
 * Anyone with a GitHub account can sign in (no org check). The user id is
 * GitHub's numeric id; login and the primary verified email ride along in
 * `tokens.extra` so the usage store can record them.
 */

import type { UpstreamOAuthProvider, UpstreamTokens } from "@umwelten/protocols/mcp-serve/index.js";

export interface GitHubOAuthOptions {
  clientId: string;
  clientSecret: string;
  /** Web origin for `/login/oauth/*`. Default `https://github.com` (a fake in tests). */
  webBase?: string;
  /** REST API origin. Default `https://api.github.com`. */
  apiBase?: string;
}

/** Profile stored beside the GitHub id. */
export interface GitHubProfile {
  login: string;
  email: string | null;
}

export function githubOAuthProvider(options: GitHubOAuthOptions): UpstreamOAuthProvider {
  const web = (options.webBase ?? "https://github.com").replace(/\/$/, "");
  const api = (options.apiBase ?? "https://api.github.com").replace(/\/$/, "");
  const scopes = "user:email";

  async function token(params: Record<string, string>): Promise<{
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
  }> {
    const res = await fetch(`${web}/login/oauth/access_token`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: options.clientId, client_secret: options.clientSecret, ...params }),
    });
    const body = (await res.json()) as Record<string, unknown>;
    if (!res.ok || typeof body.access_token !== "string") {
      throw new Error(`GitHub token exchange failed: ${String(body.error_description ?? body.error ?? res.status)}`);
    }
    return body as { access_token: string };
  }

  async function get<T>(path: string, accessToken: string): Promise<T> {
    const res = await fetch(`${api}${path}`, {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${accessToken}`,
        "x-github-api-version": "2022-11-28",
        "user-agent": "umwelten-focus-skills",
      },
    });
    if (!res.ok) throw new Error(`GitHub GET ${path}: ${res.status}`);
    return (await res.json()) as T;
  }

  function toTokens(t: Awaited<ReturnType<typeof token>>, extra?: Record<string, unknown>): UpstreamTokens {
    return {
      access_token: t.access_token,
      // OAuth App tokens never expire and come without a refresh token; the
      // stored access token stands in, and `refreshToken` hands it back.
      refresh_token: t.refresh_token ?? t.access_token,
      expires_at: t.expires_in ? new Date(Date.now() + t.expires_in * 1000) : null,
      scopes: t.scope ?? scopes,
      ...(extra ? { extra } : {}),
    };
  }

  return {
    name: "github",
    scopes,
    buildAuthorizeUrl(callbackUrl, state) {
      const url = new URL(`${web}/login/oauth/authorize`);
      url.searchParams.set("client_id", options.clientId);
      url.searchParams.set("redirect_uri", callbackUrl);
      url.searchParams.set("scope", scopes);
      url.searchParams.set("state", state);
      url.searchParams.set("allow_signup", "true");
      return url.toString();
    },
    async exchangeCode(code, callbackUrl) {
      const t = await token({ code, redirect_uri: callbackUrl });
      const user = await get<{ id: number; login: string }>("/user", t.access_token);
      // `/user` often has no email; the primary verified one is in /user/emails.
      const emails = await get<Array<{ email: string; primary: boolean; verified: boolean }>>("/user/emails", t.access_token);
      const profile: GitHubProfile = {
        login: user.login,
        email: emails.find((e) => e.primary && e.verified)?.email ?? null,
      };
      return { userId: String(user.id), tokens: toTokens(t, { github: profile }) };
    },
    async refreshToken(refreshToken) {
      // An OAuth App token is its own "refresh token" (see toTokens): it is still valid.
      if (!refreshToken.startsWith("ghr_")) return { access_token: refreshToken, refresh_token: refreshToken, expires_at: null, scopes };
      return toTokens(await token({ grant_type: "refresh_token", refresh_token: refreshToken }));
    },
  };
}
