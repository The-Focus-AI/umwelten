/**
 * Unit tests for CIMD SSRF guards, redirect URI validation, and streaming size caps.
 */

import { describe, it, expect, vi } from 'vitest';
import {
  assertUsableRedirectUri,
  fetchClientIdMetadataDocument,
  isDisallowedCimdHost,
  OAuthClientValidationError,
  redirectUriIsRegistered,
  type CimdLookup,
} from './clients.js';

describe('isDisallowedCimdHost', () => {
  it('blocks IPv4-mapped IPv6 addresses in dotted and WHATWG-normalized hex forms', () => {
    expect(isDisallowedCimdHost('::ffff:127.0.0.1')).toBe(true);
    expect(isDisallowedCimdHost('::ffff:169.254.169.254')).toBe(true);
    expect(isDisallowedCimdHost(new URL('https://[::ffff:127.0.0.1]/client.json').hostname)).toBe(true);
    expect(isDisallowedCimdHost(new URL('https://[::ffff:169.254.169.254]/client.json').hostname)).toBe(true);
    expect(isDisallowedCimdHost(new URL('https://[::ffff:10.0.0.1]/client.json').hostname)).toBe(true);
    expect(isDisallowedCimdHost(new URL('https://[::ffff:192.168.1.1]/client.json').hostname)).toBe(true);
    expect(isDisallowedCimdHost('ff02::1')).toBe(true);
    expect(isDisallowedCimdHost('::ffff:8.8.8.8')).toBe(false);
    expect(isDisallowedCimdHost(new URL('https://[::ffff:8.8.8.8]/client.json').hostname)).toBe(false);
  });
});

describe('fetchClientIdMetadataDocument', () => {
  it('blocks domains that resolve to private or link-local IPs before calling fetch', async () => {
    const fetchMock = vi.fn() as unknown as typeof globalThis.fetch;
    const lookupMetadata: CimdLookup = async () => [{ address: '169.254.169.254' }];
    await expect(
      fetchClientIdMetadataDocument('https://rebind.example/client.json', fetchMock, lookupMetadata),
    ).rejects.toMatchObject({ code: 'invalid_client' });

    const lookupLoopback: CimdLookup = async () => [{ address: '::ffff:7f00:1' }];
    await expect(
      fetchClientIdMetadataDocument('https://loopback.example/client.json', fetchMock, lookupLoopback),
    ).rejects.toMatchObject({ code: 'invalid_client' });

    const lookupFail: CimdLookup = async () => {
      throw new Error('ENOTFOUND');
    };
    await expect(
      fetchClientIdMetadataDocument('https://missing.example/client.json', fetchMock, lookupFail),
    ).rejects.toMatchObject({ code: 'invalid_client' });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('aborts streaming CIMD responses exceeding 64 KB without buffering the whole stream', async () => {
    let pulls = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(32 * 1024).fill(0x61));
      },
      cancel() {
        cancelled = true;
      },
    });
    const fetchMock = vi.fn(async () => new Response(stream, { status: 200 })) as unknown as typeof globalThis.fetch;
    const lookupPublic: CimdLookup = async () => [{ address: '93.184.216.34' }];

    let caught: unknown;
    try {
      await fetchClientIdMetadataDocument('https://clients.example/big.json', fetchMock, lookupPublic);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(OAuthClientValidationError);
    expect((caught as OAuthClientValidationError).code).toBe('invalid_client');
    expect(cancelled).toBe(true);
    expect(pulls).toBeLessThanOrEqual(4);
  });
});

describe('redirect URI validation', () => {
  it('rejects dangerous URI schemes, fragments, and loopback userinfo', () => {
    for (const bad of [
      'javascript:alert(1)',
      'data:text/html,hi',
      'file:///etc/passwd',
      'vbscript:msgbox(1)',
      'blob:https://clients.example/1',
      'about:blank',
      'http://user@127.0.0.1/callback',
      'https://clients.example/cb#frag',
    ]) {
      expect(() => assertUsableRedirectUri(bad)).toThrowError(OAuthClientValidationError);
    }

    for (const good of [
      'https://clients.example/callback',
      'http://127.0.0.1/callback',
      'http://localhost:8080/callback',
      'cursor://anysphere.cursor-mcp/oauth/callback',
    ]) {
      expect(() => assertUsableRedirectUri(good)).not.toThrow();
    }
  });

  it('rejects fragments and userinfo when matching registered loopback URIs', () => {
    const registered = ['http://127.0.0.1/callback'];
    expect(redirectUriIsRegistered(registered, 'http://127.0.0.1:53682/callback')).toBe(true);
    expect(redirectUriIsRegistered(registered, 'http://127.0.0.1:53682/callback#frag')).toBe(false);
    expect(redirectUriIsRegistered(registered, 'http://evil@127.0.0.1:53682/callback')).toBe(false);
    expect(redirectUriIsRegistered(registered, 'http://user:pass@127.0.0.1:53682/callback')).toBe(false);
  });
});
