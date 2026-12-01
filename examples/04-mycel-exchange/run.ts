#!/usr/bin/env node
/**
 * The whole path, end to end: a Pi turn reaching a Supplier through the Mycel
 * Token Exchange, metered and charged in integer micro-dollars on the way.
 *
 *   @umwelten/pi runPiTurn({ model: { provider: "mycel", name } })
 *     → OpenAI /v1 HTTP with X-Mycel-End-User (imports nothing from @umwelten/mycel)
 *       → the Exchange (auth, Guarantee-filtered dispatch, metering, balances)
 *         → a Supplier
 *
 * Run:  pnpm tsx examples/04-mycel-exchange/run.ts [--smoke]
 *
 * Every check prints PASS or FAIL; the process exits 1 if any check fails.
 * Expected charges come from the published catalogue price, not from the
 * Exchange's own record.
 */

import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { listMycelModels, runPiTurn } from "@umwelten/pi";
import { MemoryStore } from "@umwelten/mycel/store/memory-store.js";
import { Operator } from "@umwelten/mycel/operator.js";
import { Balances, applicationOwner, endUserOwner } from "@umwelten/mycel/metering/balances.js";
import { createIdentityVerifier } from "@umwelten/mycel/auth/identity.js";
import { createExchangeServer } from "@umwelten/mycel/server.js";
import { MOCK_COMPLETION_TOKENS, MOCK_PROMPT_TOKENS, startMockUpstream } from "@umwelten/mycel/testing/mock-upstream.js";

const log = (...parts: unknown[]) => console.log(parts.join(" "));
const MODEL = "gemma-4-26b";

const results: Array<{ name: string; ok: boolean; detail: string }> = [];
function check(name: string, ok: boolean, detail: string): void {
  results.push({ name, ok, detail });
}

/**
 * The charge a buyer should see for a request, from the catalogue's retail
 * $/M prices: each part rounds to the nearest micro-dollar on its own, and a
 * priced request costs at least 1 micro-dollar.
 */
function expectedCharge(
  dollarsPerMillion: { prompt: number; completion: number },
  promptTokens: number,
  completionTokens: number,
): number {
  const part = (dollars: number, tokens: number) => Math.round((dollars * 1_000_000 * tokens) / 1_000_000);
  return Math.max(1, part(dollarsPerMillion.prompt, promptTokens) + part(dollarsPerMillion.completion, completionTokens));
}

async function main() {
  // ── A Supplier: a stand-in for a DGX behind a tunnel ────────────────
  const supplierBox = await startMockUpstream("ok");

  const store = new MemoryStore();
  await store.setup();

  const operator = new Operator(store);
  const { credential } = await operator.registerSupplier({
    id: "office-spark",
    displayName: "Office DGX Spark",
    baseUrl: supplierBox.baseUrl,
    grantedGuarantees: ["on-premise", "no-training"],
  });

  // ── An Application, with its own signing key ────────────────────────
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const publicJwk = await exportJWK(publicKey);

  // The Application publishes its keys; here we hand the Exchange a local key
  // set instead of standing up a JWKS endpoint for a demo.
  const keySet = createLocalJWKSet({ keys: [publicJwk] });

  await store.createClient({ id: "acme", name: "Acme" });
  await store.createApplication({
    id: "hairstyle-app",
    clientId: "acme",
    jwksUrl: "https://hairstyle.example/.well-known/jwks.json",
    requiredGuarantees: ["on-premise"],
    enabled: true,
    createdAt: new Date(),
  });

  const exchange = await createExchangeServer({
    store,
    port: 0,
    host: "127.0.0.1",
    verifyCaller: createIdentityVerifier({ store, makeKeySet: () => keySet }),
  });
  log(`Exchange listening at ${exchange.url}`);

  // ── The supplier agent publishes what it probed ─────────────────────
  const publish = await fetch(`${exchange.url}/suppliers/offers`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${credential}` },
    body: JSON.stringify({
      guarantees: ["on-premise"],
      offers: [
        {
          model: MODEL,
          capabilities: ["chat", "streaming", "tool-calling"],
          servingMode: "managed",
          contextTokens: 131072,
        },
      ],
    }),
  });
  log(`Published offers: ${publish.status}`, JSON.stringify(await publish.json()));

  // ── Fund an End User ────────────────────────────────────────────────
  const balances = new Balances(store);
  const owner = endUserOwner({
    application: (await store.getApplication("hairstyle-app"))!,
    subject: "user-1",
  });
  await balances.grant(owner, 10_000_000, "signup");
  log(`Granted user-1 ${(await balances.get(owner)).microDollars} micro-dollars`);

  // ── umwelten calls it, knowing nothing about Suppliers ──────────────
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: "ES256" })
    .setIssuer("hairstyle-app")
    .setSubject("user-1")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);

  const catalogue = await listMycelModels(token, exchange.url);
  log(`\nCatalogue: ${catalogue.map((m) => m.name).join(", ")}`);
  log(
    `  retail $${catalogue[0]?.costs?.promptTokens}/M prompt, ` +
      `$${catalogue[0]?.costs?.completionTokens}/M completion`,
  );

  process.env.MYCEL_API_KEY = token;
  process.env.MYCEL_URL = exchange.url;
  process.env.MYCEL_END_USER = "user-1";

  const response = await runPiTurn({
    model: { name: MODEL, provider: "mycel" },
    systemPrompt: "You are a helpful assistant.",
    prompt: "Say something brief.",
  });
  log(`\nResponse: ${JSON.stringify(response.content.slice(0, 80))}`);

  // ── What the Exchange recorded ──────────────────────────────────────
  const [record] = await store.listRequests();
  log(`\nRequest record:`);
  log(`  application  ${record.applicationId}  subject ${record.subject}`);
  log(`  served by    ${record.supplierId} (${record.model})`);
  log(`  tokens       ${record.promptTokens} prompt / ${record.completionTokens} completion`);
  log(`  cost         ${record.cost} micro-dollars (owned hardware)`);
  log(`  charge       ${record.charge} micro-dollars`);
  const balanceAfter = (await balances.get(owner)).microDollars;
  log(`  balance left ${balanceAfter}`);

  const retail = {
    prompt: catalogue[0]?.costs?.promptTokens ?? NaN,
    completion: catalogue[0]?.costs?.completionTokens ?? NaN,
  };
  const expected = expectedCharge(retail, record.promptTokens, record.completionTokens);
  check("dispatch", record.supplierId === "office-spark" && record.subject === "user-1",
    `served by ${record.supplierId} for ${record.applicationId}/${record.subject}`);
  check("own-count", record.promptTokens !== MOCK_PROMPT_TOKENS && record.promptTokens > 0,
    `supplier reported ${MOCK_PROMPT_TOKENS} prompt tokens; the Exchange billed its own count, ${record.promptTokens}`);
  // The Exchange estimates ~4 characters per token from the text it relayed,
  // so its count can't be below that for what the buyer received; the
  // supplier's own claim (9) is lower, which is what a bug billing it shows.
  const floorFromText = Math.ceil(response.content.length / 4);
  check("own-completion-count",
    record.completionTokens !== MOCK_COMPLETION_TOKENS && record.completionTokens >= floorFromText,
    `supplier reported ${MOCK_COMPLETION_TOKENS} completion tokens; the Exchange billed ${record.completionTokens} for ${response.content.length} characters received (at least ${floorFromText})`);
  check("exact-charge", record.charge === expected,
    `${record.promptTokens} × $${retail.prompt}/M + ${record.completionTokens} × $${retail.completion}/M → expected ${expected}, charged ${record.charge}`);
  check("integer-amounts", [record.charge, record.cost, balanceAfter].every(Number.isInteger),
    `charge ${record.charge}, cost ${record.cost}, balance ${balanceAfter}`);
  check("balance-debited", balanceAfter === 10_000_000 - record.charge,
    `10000000 − ${record.charge} = ${balanceAfter}`);

  // ── The other way in: a caller that cannot serve a JWKS ─────────────
  //
  // A habitat, a script, a small client. It presents a static credential and
  // states its End User in a header. What must hold is exactly what held for
  // the JWT — the Application is authenticated and the subject is scoped to it
  // — because the JWT never authenticated the End User either (ADR 0014).
  const habitat = await operator.createApplication({
    id: "help-habitat",
    clientId: "acme",
  });
  // Funding the Application is enough. A charge falls through End User →
  // Application → Client, stopping at the first that has ever had a ledger
  // entry, so a subject nobody has granted anything draws from the pool behind
  // it. Granting a subject directly is how you cap it instead.
  await balances.grant(applicationOwner("help-habitat"), 5_000_000, "stage-1 float");

  const direct = await fetch(`${exchange.url}/v1/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${habitat.credential}`,
      "x-mycel-end-user": "operator",
    },
    body: JSON.stringify({ model: MODEL, messages: [{ role: "user", content: "hi" }] }),
  });
  log(`
Static credential: HTTP ${direct.status}`);

  const forHabitat = (await store.listRequests()).filter(
    (r) => r.applicationId === "help-habitat",
  );
  log(`  attributed to  ${forHabitat[0]?.applicationId} / ${forHabitat[0]?.subject}`);
  log(`  charged        ${forHabitat[0]?.charge} micro-dollars`);
  const pool = (await balances.get(applicationOwner("help-habitat"))).microDollars;
  check("static-credential", direct.status === 200 && forHabitat.length === 1 && forHabitat[0].subject === "operator",
    `HTTP ${direct.status}, ${forHabitat.length} record(s), subject ${forHabitat[0]?.subject}`);
  check("pool-debited", pool === 5_000_000 - (forHabitat[0]?.charge ?? NaN),
    `unfunded subject drew from the Application pool: 5000000 → ${pool}`);
  const callsBefore = supplierBox.requests.length;
  const recordsBefore = (await store.listRequests()).length;

  // Without the header there is no subject, and no implicit fallback to the
  // Application's own id — otherwise a caller that forgot it would have its
  // whole estate attributed to one user and per-user caps would quietly stop
  // being per-user.
  const noSubject = await fetch(`${exchange.url}/v1/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${habitat.credential}`,
    },
    body: JSON.stringify({ model: MODEL, messages: [{ role: "user", content: "hi" }] }),
  });
  log(`  no end-user →  HTTP ${noSubject.status} (refused)`);
  check("no-end-user-refused",
    noSubject.status === 401 && supplierBox.requests.length === callsBefore && (await store.listRequests()).length === recordsBefore,
    `HTTP ${noSubject.status}, ${supplierBox.requests.length - callsBefore} supplier call(s), ${(await store.listRequests()).length - recordsBefore} new record(s)`);

  log("");
  for (const c of results) log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}: ${c.detail}`);
  const passed = results.filter((c) => c.ok).length;
  log(`\n  ${passed}/${results.length} passed`);

  await exchange.close();
  await supplierBox.close();
  // Local providers install a global undici dispatcher whose keep-alive sockets
  // hold the event loop open; everything above has already resolved.
  process.exit(passed === results.length ? 0 : 1);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
