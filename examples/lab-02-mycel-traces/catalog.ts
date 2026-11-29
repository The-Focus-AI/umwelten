/**
 * Mycel catalog reading and automatic model selection.
 *
 * `GET /v1/models` on a Mycel Exchange lists every routable model with its
 * retail pricing ($ per million tokens), the capabilities its offers support,
 * and the guarantees they carry. An agent states what its task needs and this
 * module picks the cheapest model that can do it for the task's token profile.
 */

export interface CatalogEntry {
  id: string;
  pricing: { prompt: number; completion: number };
  capabilities: string[];
  guarantees: string[];
}

/** What the task needs and roughly how many tokens one request uses. */
export interface TaskProfile {
  requiredCapabilities: string[];
  requiredGuarantees?: string[];
  promptTokensPerRequest: number;
  completionTokensPerRequest: number;
}

export interface Candidate {
  entry: CatalogEntry;
  eligible: boolean;
  /** Why an ineligible model was rejected. */
  reason?: string;
  /** Retail charge for one request of the task profile, in USD. */
  estUsdPerRequest: number;
}

export interface Selection {
  chosen: CatalogEntry;
  candidates: Candidate[];
}

/** Aliases route to some other listed model, so selecting one hides the real choice. */
const ALIASES = new Set(["default"]);

export function mycelV1(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/$/, "");
  return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export async function fetchCatalog(baseUrl: string, apiKey: string): Promise<CatalogEntry[]> {
  const res = await fetch(`${mycelV1(baseUrl)}/models`, {
    headers: { authorization: `Bearer ${apiKey}` },
  });
  if (!res.ok) throw new Error(`GET /v1/models → ${res.status}: ${await res.text()}`);
  const body = (await res.json()) as { data?: unknown };
  if (!Array.isArray(body.data)) throw new Error("GET /v1/models returned no data array");
  const entries: CatalogEntry[] = [];
  for (const raw of body.data as unknown[]) {
    if (!raw || typeof raw !== "object") continue;
    const m = raw as Record<string, unknown>;
    if (typeof m.id !== "string") continue;
    const pricing = (m.pricing ?? {}) as Record<string, unknown>;
    entries.push({
      id: m.id,
      pricing: { prompt: numberOr(pricing.prompt, 0), completion: numberOr(pricing.completion, 0) },
      capabilities: stringArray(m.capabilities),
      guarantees: stringArray(m.guarantees),
    });
  }
  return entries;
}

export function estimateUsd(entry: CatalogEntry, prompt: number, completion: number): number {
  return (prompt * entry.pricing.prompt + completion * entry.pricing.completion) / 1_000_000;
}

export function selectModel(catalog: CatalogEntry[], task: TaskProfile): Selection {
  const candidates: Candidate[] = catalog.map((entry) => {
    const est = estimateUsd(entry, task.promptTokensPerRequest, task.completionTokensPerRequest);
    if (ALIASES.has(entry.id)) {
      return { entry, eligible: false, reason: "alias of another listed model", estUsdPerRequest: est };
    }
    const missingCaps = task.requiredCapabilities.filter((c) => !entry.capabilities.includes(c));
    if (missingCaps.length > 0) {
      return { entry, eligible: false, reason: `lacks ${missingCaps.join(", ")}`, estUsdPerRequest: est };
    }
    const missingGuarantees = (task.requiredGuarantees ?? []).filter((g) => !entry.guarantees.includes(g));
    if (missingGuarantees.length > 0) {
      return { entry, eligible: false, reason: `lacks guarantee ${missingGuarantees.join(", ")}`, estUsdPerRequest: est };
    }
    return { entry, eligible: true, estUsdPerRequest: est };
  });
  candidates.sort((a, b) =>
    a.eligible === b.eligible
      ? a.estUsdPerRequest - b.estUsdPerRequest || a.entry.id.localeCompare(b.entry.id)
      : a.eligible
        ? -1
        : 1,
  );
  const best = candidates[0];
  if (!best?.eligible) {
    throw new Error(
      `No Mycel model offers ${task.requiredCapabilities.join(" + ")}` +
        (task.requiredGuarantees?.length ? ` with ${task.requiredGuarantees.join(" + ")}` : ""),
    );
  }
  return { chosen: best.entry, candidates };
}
