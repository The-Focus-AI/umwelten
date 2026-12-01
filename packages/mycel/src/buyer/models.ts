/**
 * `GET /v1/models` — what this Exchange can serve.
 *
 * OpenAI-compatible, so an existing client can enumerate without knowing
 * anything about Offers or Suppliers. A buyer names a Model; which machine
 * serves it is Dispatch's business (ADR 0012).
 *
 * One entry per Model, not per Offer. Two Suppliers serving `gemma-4-26b` are
 * one thing a buyer can ask for, and exposing them separately would leak the
 * supply side into a surface whose whole point is to hide it.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import type { Offer, OperationName, UsageUnitName } from "../types.js";
import { OPERATION_UNITS } from "../types.js";
import type { ExchangeStore } from "../store/types.js";

export const MODELS_PATH = "/v1/models";

export interface ModelOperationPricing {
  input_unit: UsageUnitName;
  output_unit: UsageUnitName;
  /** Retail dollars per million input units. */
  input: number;
  /** Retail dollars per million output units. */
  output: number;
  /** Retail dollars per million simultaneous input units. */
  additional_input?: Partial<Record<UsageUnitName, number>>;
}

export interface ModelEntry {
  id: string;
  object: "model";
  owned_by: string;
  /** Every returned Model has at least one Offer dispatchable right now. */
  status: "available";
  /** Dollars per million tokens, at the cheapest eligible Offer. */
  pricing: { prompt: number; completion: number };
  /** Operation-specific prices, in dollars per million physical units. */
  operation_pricing: Partial<
    Record<Exclude<OperationName, "chat">, ModelOperationPricing>
  >;
  /** The union of what any Offer for this Model can do. */
  capabilities: string[];
  /** Guarantees carried by *every* Offer for this Model, so a buyer can rely on them. */
  guarantees: string[];
  context_length?: number;
  /** Most tokens one response can hold, on every Offer for this Model. */
  max_completion_tokens?: number;
}

/** Micro-dollars per million tokens → dollars per million tokens. */
function toDollarsPerMillion(microDollars: number): number {
  return microDollars / 1_000_000;
}

export function summarizeOffers(
  offers: Offer[],
  opts: { connectedSupplierIds?: Set<string> } = {},
): ModelEntry[] {
  const byModel = new Map<string, Offer[]>();
  for (const offer of offers) {
    if (!offer.enabled) continue;
    // A machine's Connection is its availability (ADR 0023). Its stored Offer
    // survives a disconnect so pricing and capabilities do not need to be
    // recreated, but it must not make an unavailable Model look live to buyers.
    if (
      offer.supplierKind === "agent" &&
      !opts.connectedSupplierIds?.has(offer.supplierId)
    )
      continue;
    byModel.set(offer.model, [...(byModel.get(offer.model) ?? []), offer]);
  }

  return [...byModel.entries()]
    .map(([model, group]): ModelEntry => {
      const cheapest = group.reduce((a, b) =>
        a.retailCompletionPerMillion <= b.retailCompletionPerMillion ? a : b,
      );

      // Capabilities are a union: a buyer asking for tool calling can be served
      // if *some* Offer has it, and Dispatch will pick that one.
      const capabilities = [
        ...new Set(group.flatMap((o) => o.capabilities)),
      ].sort();

      // Guarantees are an intersection: advertising one that only some Offers
      // carry would promise something a request might not get.
      const guarantees = group
        .map((o) => o.guarantees)
        .reduce((acc, next) => acc.filter((g) => next.includes(g)));

      const contexts = group
        .map((o) => o.contextTokens)
        .filter((c): c is number => c !== undefined);
      const outputs = group
        .map((o) => o.maxOutputTokens)
        .filter((c): c is number => c !== undefined);

      const operations = Object.keys(OPERATION_UNITS) as (keyof typeof OPERATION_UNITS)[];
      const operationPricing = Object.fromEntries(
        operations.flatMap((operation) => {
          const priced = group.filter(
            (offer) =>
              offer.capabilities.includes(operation) &&
              offer.operationPricing?.[operation],
          );
          if (!priced.length) return [];
          const selected = priced.reduce((a, b) => {
            const aPrice = a.operationPricing![operation]!;
            const bPrice = b.operationPricing![operation]!;
            return aPrice.retailInputPerMillion + aPrice.retailOutputPerMillion <=
              bPrice.retailInputPerMillion + bPrice.retailOutputPerMillion
              ? a
              : b;
          });
          const price = selected.operationPricing![operation]!;
          return [[
            operation,
            {
              input_unit: price.inputUnit,
              output_unit: price.outputUnit,
              input: toDollarsPerMillion(price.retailInputPerMillion),
              output: toDollarsPerMillion(price.retailOutputPerMillion),
              ...(price.additionalInputPricing
                ? {
                    additional_input: Object.fromEntries(
                      Object.entries(price.additionalInputPricing).map(
                        ([unit, additional]) => [
                          unit,
                          toDollarsPerMillion(additional.retailPerMillion),
                        ],
                      ),
                    ),
                  }
                : {}),
            },
          ]] as const;
        }),
      );

      return {
        id: model,
        object: "model",
        owned_by: "exchange",
        status: "available",
        pricing: {
          prompt: toDollarsPerMillion(cheapest.retailPromptPerMillion),
          completion: toDollarsPerMillion(cheapest.retailCompletionPerMillion),
        },
        operation_pricing: operationPricing,
        capabilities,
        guarantees: [...guarantees].sort(),
        // The smallest, so a buyer who fits within it fits on every Offer.
        context_length: contexts.length ? Math.min(...contexts) : undefined,
        max_completion_tokens: outputs.length ? Math.min(...outputs) : undefined,
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function createModelsHandler(opts: {
  store: ExchangeStore;
  defaultModel?: string;
  connectedSupplierIds?: () => Set<string>;
}) {
  return async function handleModels(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<boolean> {
    if ((req.url ?? "").split("?")[0] !== MODELS_PATH) return false;
    if (req.method !== "GET") {
      res.writeHead(405, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "method_not_allowed" }));
      return true;
    }

    // Deliberately unauthenticated: the catalogue is not secret, and requiring
    // a token to list models would mean a client cannot discover what it may
    // ask for before it asks. Nothing here reveals a Supplier.
    const data = summarizeOffers(await opts.store.listOffers(), {
      connectedSupplierIds: opts.connectedSupplierIds?.(),
    });
    const target = data.find((entry) => entry.id === opts.defaultModel);
    if (target?.capabilities.includes("chat")) {
      data.push({ ...target, id: "default", operation_pricing: {},
        capabilities: target.capabilities.filter((capability) =>
          !["embeddings", "transcription", "image-generation", "video-generation", "decisions"].includes(capability)),
      });
      data.sort((a, b) => a.id.localeCompare(b.id));
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ object: "list", data }));
    return true;
  };
}
