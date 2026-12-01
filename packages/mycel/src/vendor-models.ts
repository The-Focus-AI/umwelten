/**
 * A vendor's own `/models` catalogue, and the token limits it publishes.
 *
 * These are the vendor's figures, not commitments an operator makes, so an
 * adapted Offer may carry them even though it cannot claim `--context`
 * (ADR 0016). Both the admin catalogue's Check and `offers sync` read them.
 */

import type { PublishedOffer, Supplier } from "./types.js";

export type VendorModelEntry = Record<string, unknown> | null | undefined;
export type VendorLimits = Pick<PublishedOffer, "contextTokens" | "maxOutputTokens">;

export interface VendorFetchOptions {
  fetch?: typeof fetch;
  readCredential?: (name: string) => string | undefined;
}

/** The vendor's `/models` entries, unvalidated. Throws when unreachable. */
export async function fetchVendorModels(
  supplier: Pick<Supplier, "baseUrl" | "upstreamCredentialEnv">,
  options: VendorFetchOptions = {},
): Promise<VendorModelEntry[]> {
  const readCredential = options.readCredential ?? ((name: string) => process.env[name]);
  const credential = supplier.upstreamCredentialEnv
    ? readCredential(supplier.upstreamCredentialEnv)
    : undefined;
  const response = await (options.fetch ?? fetch)(
    `${supplier.baseUrl.replace(/\/$/, "")}/models`,
    {
      headers: credential ? { authorization: `Bearer ${credential}` } : {},
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!response.ok || !response.body) throw new Error();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 10_000_000) throw new Error();
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const payload = JSON.parse(Buffer.concat(chunks).toString());
  if (!Array.isArray(payload?.data)) throw new Error();
  return payload.data;
}

/**
 * A model's token limits as its vendor publishes them: OpenRouter's
 * `context_length` and `top_provider.max_completion_tokens`, Groq's
 * `context_window` and `max_completion_tokens`. Empty when it lists neither.
 */
export function vendorLimits(entries: VendorModelEntry[], model: string): VendorLimits {
  const entry = entries.find((item) => item?.id === model);
  const tokens = (...values: unknown[]) =>
    values.find((v): v is number => Number.isInteger(v) && (v as number) > 0);
  const top = (entry?.top_provider ?? {}) as Record<string, unknown>;
  const contextTokens = tokens(entry?.context_length, entry?.context_window, top.context_length);
  const maxOutputTokens = tokens(top.max_completion_tokens, entry?.max_completion_tokens);
  return {
    ...(contextTokens ? { contextTokens } : {}),
    ...(maxOutputTokens ? { maxOutputTokens } : {}),
  };
}
