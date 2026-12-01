import { describe, expect, it } from "vitest";
import { vendorLimits } from "./vendor-models.js";

describe("vendorLimits", () => {
  it("reads OpenRouter's and Groq's shapes, and nothing for an unlisted model", () => {
    const entries = [
      { id: "z-ai/glm-5.3-flash", context_length: 1_048_576, top_provider: { context_length: 1_048_576, max_completion_tokens: 131_072 } },
      { id: "llama-4", context_window: 131_072, max_completion_tokens: 8192 },
      { id: "no-limits" },
      null,
    ];
    expect(vendorLimits(entries, "z-ai/glm-5.3-flash")).toEqual({ contextTokens: 1_048_576, maxOutputTokens: 131_072 });
    expect(vendorLimits(entries, "llama-4")).toEqual({ contextTokens: 131_072, maxOutputTokens: 8192 });
    expect(vendorLimits(entries, "no-limits")).toEqual({});
    expect(vendorLimits(entries, "missing")).toEqual({});
  });
});
