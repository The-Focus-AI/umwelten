/**
 * Lab 13 agent: a pi-durable `DurableAgent` served by `serveAgent()` from
 * `@umwelten/agent` that answers questions from the Acme FinOps ontology and
 * returns each answer twice.
 *
 * - The model gets one summary line (the tool's text output), so follow-up
 *   turns stay small.
 * - The user gets a `ui://` view of the facts (the tool result's
 *   `details.uiResources`, also kept in `ConversationUIResourcesDoc`). The
 *   ontology's display hints pick its default layout; the model never writes HTML.
 *
 * `serveAgent()` exposes the built-in shell (`/shell/`), the Host API
 * (`/api/state`, `/api/chat`, `/api/chat/new`), and A2A 1.0
 * (`/.well-known/agent-card.json`, `/a2a`).
 *
 *   pnpm exec tsx examples/13-ui-views-from-tools/agent.ts --port 7704 [--model mycel:<id>] [--work-dir dir]
 */
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type AssistantMessage,
  type Message,
  type MutableModels,
} from "@earendil-works/pi-ai";
import { MemoryStorage, type JsonObject } from "@earendil-works/pi-durable";
import { buildAgentUIResource, DurableAgent, serveAgent, withUIResources } from "@umwelten/agent";
import { getPiModels, parseModelSpecString, tool } from "@umwelten/pi";
import { registerMycelProviderOn } from "../_shared/mycel.js";
import { z } from "zod";
import { chooseView, ONTOLOGY, QUERY_NAMES, runQuery, type QueryName } from "./ontology.js";
import { renderResultView } from "./views.js";

export const INSTRUCTIONS = [
  `You answer finance questions for Acme from the ${ONTOLOGY.name} ontology. Always call query_ontology; never compute figures yourself.`,
  `Queries: "overdue-ar" for which invoices count as Overdue A/R, "by-customer" for who owes what, "why" with an invoice number for why an invoice is or is not Overdue A/R.`,
  `The user already sees the full facts in a view next to your reply, so answer in one or two sentences from the tool's summary.`,
  `Rule: ${ONTOLOGY.rules["overdue-ar"]}`,
].join("\n");

// ── The ontology tool ───────────────────────────────────────────────────────

/**
 * A plain `@umwelten/pi` tool. `withUIResources` attaches the view; the
 * Agent's tool bridge gives the model the rest of the result and sends the
 * view to the client (`details.uiResources`, `ConversationUIResourcesDoc`).
 */
export const queryOntology = tool({
  description: `Query the ${ONTOLOGY.name} ontology. Returns a one-line summary; the facts are shown to the user as a view.`,
  inputSchema: z.object({
    query: z.enum(QUERY_NAMES as [QueryName, ...QueryName[]]).describe("overdue-ar | by-customer | why"),
    invoice: z.string().optional().describe('Invoice number for "why", such as INV-1051'),
  }),
  execute: ({ query, invoice }) => {
    const result = runQuery(query, invoice);
    const view = renderResultView(result, chooseView(result), randomBytes(3).toString("hex"));
    return withUIResources(
      { summary: result.summary, shownAs: `${view.uri} (${view.defaultView} view)` },
      [buildAgentUIResource({ uri: view.uri, html: view.html })],
    );
  },
});

// ── Offline demo model ──────────────────────────────────────────────────────

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((b: unknown) => (b && typeof b === "object" && "text" in b ? String(b.text) : "")).join("\n");
}

let callSeq = 0;
/** Reads the transcript like a real model would and follows the instructions above. */
export function demoTurn(messages: Message[]): AssistantMessage {
  const lastUser = messages.map((m) => m.role).lastIndexOf("user");
  const userText = textOf(messages[lastUser]?.content);
  const last = messages.at(-1);
  if (last?.role === "toolResult") {
    if (last.isError) return fauxAssistantMessage(`I couldn't run that query: ${textOf(last.content)}`);
    const parsed = JSON.parse(textOf(last.content)) as { summary?: string };
    return fauxAssistantMessage(parsed.summary ?? textOf(last.content));
  }
  const invoice = userText.match(/INV-\d+/i)?.[0]?.toUpperCase();
  const call = (args: Record<string, string>): AssistantMessage =>
    fauxAssistantMessage([fauxToolCall("query_ontology", args, { id: `demo-${++callSeq}` })], { stopReason: "toolUse" });
  if (invoice) return call({ query: "why", invoice });
  if (/customer|who owes|by client/i.test(userText)) return call({ query: "by-customer" });
  if (/overdue|a\/r|receivable|late/i.test(userText)) return call({ query: "overdue-ar" });
  return fauxAssistantMessage(
    'Ask about Acme receivables, for example "Which invoices count as Overdue A/R?", "Who owes us the most?" or "Why isn\'t INV-1051 overdue?"',
  );
}

function installDemoModel(models: MutableModels): { provider: string; modelId: string } {
  const faux = fauxProvider({ provider: "demo", models: [{ id: "ontology-demo" }] });
  models.setProvider(faux.provider);
  const step = (context: { messages: Message[] }): AssistantMessage => {
    faux.appendResponses([step]);
    return demoTurn(context.messages);
  };
  faux.setResponses([step]);
  return { provider: "demo", modelId: "ontology-demo" };
}

// ── Server wrapper ──────────────────────────────────────────────────────────

export interface AgentOptions {
  port?: number;
  /** `provider:model`, e.g. `mycel:z-ai/glm-5.3-flash`; default is the offline demo model. */
  model?: string;
  /** Keep the Agent in `<workDir>/agent.sqlite`; default is in memory. */
  workDir?: string;
}

export interface TranscriptMessage {
  role: "user" | "assistant" | "tool";
  text: string;
  toolName?: string;
  callId?: string;
  isError?: boolean;
  calls?: Array<{ id: string; name: string; arguments: unknown }>;
  ui?: JsonObject[];
}

export interface RunningAgent {
  url: string;
  agent: DurableAgent;
  modelLabel: string;
  transcript(): Promise<TranscriptMessage[]>;
  close(): Promise<void>;
}

export async function startAgent(options: AgentOptions = {}): Promise<RunningAgent> {
  const name = "ontology-agent";
  let models: MutableModels;
  let modelRef: { provider: string; modelId: string };
  if (options.model) {
    const spec = parseModelSpecString(options.model);
    models = getPiModels();
    modelRef = { provider: spec.provider, modelId: spec.name };
    if (spec.provider === "mycel") await registerMycelProviderOn(models, { endUser: name, extraModelIds: [spec.name] });
  } else {
    models = createModels();
    modelRef = installDemoModel(models);
  }

  const srv = await serveAgent({
    id: name,
    name,
    description: `Answers Acme finance questions from the ${ONTOLOGY.name} ontology and shows the facts as a ui:// view.`,
    port: options.port ?? 7704,
    ...(options.workDir ? { workDir: options.workDir } : { storage: new MemoryStorage() }),
    models,
    model: modelRef,
    instructions: INSTRUCTIONS,
    tools: { query_ontology: queryOntology },
    shell: { components: ["workbench-layout", "chat", "beats"] },
    mcpSkills: false,
    mcpServer: false,
    sandbox: false,
  });

  return {
    url: srv.url,
    agent: srv.agent,
    modelLabel: `${modelRef.provider}/${modelRef.modelId}`,
    async transcript(): Promise<TranscriptMessage[]> {
      const res = await fetch(`${srv.url}/api/state`);
      if (!res.ok) throw new Error(`GET /api/state → ${res.status}`);
      const st = (await res.json()) as { messages: TranscriptMessage[] };
      return st.messages;
    },
    close: () => srv.close(),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: { port: { type: "string", default: "7704" }, model: { type: "string" }, "work-dir": { type: "string" } },
  });
  const agent = await startAgent({ port: Number(values.port), model: values.model, workDir: values["work-dir"] });
  console.log(`Ontology agent (${agent.modelLabel}): ${agent.url}/shell/  A2A card ${agent.url}/.well-known/agent-card.json, host API ${agent.url}/api/state`);
}
