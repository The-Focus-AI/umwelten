/**
 * Well-known OAuth metadata endpoints.
 * These are service-agnostic — they describe our MCP server's OAuth capabilities.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { json } from './helpers.js';

export function handleProtectedResource(baseUrl: string, _req: IncomingMessage, res: ServerResponse): void {
  const base = baseUrl.replace(/\/$/, '');
  json(res, {
    resource: `${base}/mcp`,
    authorization_servers: [base],
    bearer_methods_supported: ['header'],
    scopes_supported: ['mcp'],
  });
}

export function handleAuthServerMetadata(baseUrl: string, _req: IncomingMessage, res: ServerResponse): void {
  const base = baseUrl.replace(/\/$/, '');
  json(res, {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['mcp'],
    client_id_metadata_document_supported: true,
  });
}
