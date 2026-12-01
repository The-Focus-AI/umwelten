import { describe, it, expect } from "vitest";
import { summarizeOffers } from "./models.js";
import type { Offer } from "../types.js";

function offer(overrides: Partial<Offer> = {}): Offer {
  return {
    supplierId: "a",
    supplierKind: "vendor",
    model: "gemma-4-26b",
    capabilities: ["chat"],
    guarantees: [],
    servingMode: "managed",
    headroom: [],
    wholesalePromptPerMillion: 0,
    wholesaleCompletionPerMillion: 0,
    retailPromptPerMillion: 100_000,
    retailCompletionPerMillion: 400_000,
    enabled: true,
    publishedAt: new Date(),
    ...overrides,
  };
}

describe("summarizeOffers", () => {
  it("returns one entry per Model, not per Offer", () => {
    // Two Suppliers serving the same Model is one thing a buyer can ask for.
    // Exposing them separately leaks the supply side into a surface whose
    // whole point is to hide it.
    const entries = summarizeOffers([
      offer({ supplierId: "a" }),
      offer({ supplierId: "b" }),
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0].id).toBe("gemma-4-26b");
    expect(entries[0].status).toBe("available");
  });

  it("quotes the cheapest Offer's retail price, in dollars per million", () => {
    const entries = summarizeOffers([
      offer({ supplierId: "dear", retailCompletionPerMillion: 900_000 }),
      offer({
        supplierId: "cheap",
        retailPromptPerMillion: 50_000,
        retailCompletionPerMillion: 150_000,
      }),
    ]);
    expect(entries[0].pricing.completion).toBe(0.15);
    expect(entries[0].pricing.prompt).toBe(0.05);
  });

  it("unions capabilities across Offers", () => {
    // A buyer asking for tool calling can be served if *some* Offer has it,
    // and Dispatch picks that one.
    const entries = summarizeOffers([
      offer({ supplierId: "a", capabilities: ["chat"] }),
      offer({ supplierId: "b", capabilities: ["chat", "tool-calling"] }),
    ]);
    expect(entries[0].capabilities).toEqual(["chat", "tool-calling"]);
  });

  it("quotes each operation from its cheapest capable priced Offer without exposing wholesale prices", () => {
    const operationPrice = (retailInputPerMillion: number) => ({
      inputUnit: "token" as const,
      outputUnit: "token" as const,
      wholesaleInputPerMillion: 900_000,
      wholesaleOutputPerMillion: 800_000,
      retailInputPerMillion,
      retailOutputPerMillion: 200_000,
      additionalInputPricing: {
        byte: { wholesalePerMillion: 700_000, retailPerMillion: 300_000 },
      },
    });
    const entries = summarizeOffers([
      offer({ supplierId: "cheap-chat", retailCompletionPerMillion: 1 }),
      offer({
        supplierId: "dear-embedding",
        capabilities: ["chat", "embeddings"],
        operationPricing: { embeddings: operationPrice(600_000) },
      }),
      offer({
        supplierId: "cheap-embedding",
        capabilities: ["chat", "embeddings"],
        operationPricing: { embeddings: operationPrice(100_000) },
      }),
    ]);

    expect(entries[0].operation_pricing.embeddings).toEqual({
      input_unit: "token",
      output_unit: "token",
      input: 0.1,
      output: 0.2,
      additional_input: { byte: 0.3 },
    });
    expect(JSON.stringify(entries[0])).not.toContain("wholesale");
  });

  it("quotes the Decisions retail tariff even when legacy chat prices are zero", () => {
    const [entry] = summarizeOffers([
      offer({
        model: "typesafe/jev-1.13",
        capabilities: ["decisions"],
        retailPromptPerMillion: 0,
        retailCompletionPerMillion: 0,
        operationPricing: {
          decisions: {
            inputUnit: "token",
            outputUnit: "token",
            wholesaleInputPerMillion: 42_000,
            wholesaleOutputPerMillion: 0,
            retailInputPerMillion: 44_100,
            retailOutputPerMillion: 0,
          },
        },
      }),
    ]);
    expect(entry.capabilities).toEqual(["decisions"]);
    expect(entry.operation_pricing).toEqual({
      decisions: { input_unit: "token", output_unit: "token", input: 0.0441, output: 0 },
    });
    expect(JSON.stringify(entry)).not.toContain("wholesale");
  });

  it("intersects guarantees across Offers", () => {
    // Advertising one that only some Offers carry would promise something a
    // request might not get.
    const entries = summarizeOffers([
      offer({ supplierId: "a", guarantees: ["on-premise", "no-training"] }),
      offer({ supplierId: "b", guarantees: ["no-training"] }),
    ]);
    expect(entries[0].guarantees).toEqual(["no-training"]);
  });

  it("reports the smallest context and output limit, so a buyer who fits fits everywhere", () => {
    const entries = summarizeOffers([
      offer({ supplierId: "a", contextTokens: 131072, maxOutputTokens: 32768 }),
      offer({ supplierId: "b", contextTokens: 8192, maxOutputTokens: 65536 }),
      offer({ supplierId: "c", contextTokens: undefined }),
    ]);
    expect(entries[0].context_length).toBe(8192);
    expect(entries[0].max_completion_tokens).toBe(32768);
  });

  it("omits disabled Offers", () => {
    const entries = summarizeOffers([offer({ enabled: false })]);
    expect(entries).toEqual([]);
  });

  it("omits a machine whose supplier Connection is down", () => {
    const entries = summarizeOffers([
      offer({ supplierId: "thor", supplierKind: "agent" }),
    ]);
    expect(entries).toEqual([]);
  });

  it("includes a machine while its supplier Connection is live", () => {
    const entries = summarizeOffers(
      [offer({ supplierId: "thor", supplierKind: "agent" })],
      { connectedSupplierIds: new Set(["thor"]) },
    );
    expect(entries.map((entry) => entry.id)).toEqual(["gemma-4-26b"]);
  });

  it("does not name a Supplier anywhere", () => {
    // A buyer names a Model; which machine serves it is Dispatch's business.
    const entries = summarizeOffers([offer({ supplierId: "very-secret-box" })]);
    expect(JSON.stringify(entries)).not.toContain("very-secret-box");
  });
});
