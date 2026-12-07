/**
 * Dynamic Client Registration (DCR) endpoint.
 * MCP clients register themselves to get a client_id.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { McpServeStore } from '../types.js';
import { assertUsableRedirectUri, OAuthClientValidationError } from './clients.js';
import { json } from './helpers.js';

export async function handleRegister(store: McpServeStore, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await new Promise<string>((resolve, reject) => {
    let data = '';
    req.on('data', (chunk: Buffer) => { data += chunk; });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });

  let params: { redirect_uris?: unknown; client_name?: unknown };
  try {
    params = JSON.parse(body) as { redirect_uris?: unknown; client_name?: unknown };
  } catch {
    json(res, { error: 'invalid_client_metadata', error_description: 'Request body must be valid JSON' }, 400);
    return;
  }

  if (
    !params ||
    typeof params !== 'object' ||
    !Array.isArray(params.redirect_uris) ||
    params.redirect_uris.length === 0 ||
    !params.redirect_uris.every((u): u is string => typeof u === 'string')
  ) {
    json(res, { error: 'invalid_client_metadata', error_description: 'redirect_uris is required' }, 400);
    return;
  }

  try {
    for (const uri of params.redirect_uris) assertUsableRedirectUri(uri);
  } catch (err) {
    if (err instanceof OAuthClientValidationError) {
      json(res, { error: err.code, error_description: err.message }, err.status);
      return;
    }
    throw err;
  }

  const clientId = randomUUID();
  const clientName = typeof params.client_name === 'string' ? params.client_name : null;

  await store.createClient(clientId, clientName, params.redirect_uris);

  json(res, {
    client_id: clientId,
    client_name: clientName,
    redirect_uris: params.redirect_uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  }, 201);
}
