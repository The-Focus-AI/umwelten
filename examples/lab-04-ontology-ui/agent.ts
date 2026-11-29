/**
 * Lab 04 agent: a pi-durable `DurableHabitat` that answers questions from the
 * Acme FinOps ontology and returns each answer twice.
 *
 * - The model gets one summary line (the tool's text output), so follow-up
 *   turns stay small.
 * - The user gets a `ui://` view of the facts (the tool result's
 *   `details.uiResources`, also kept in `ConversationUIResourcesDoc`). The
 *   ontology's display hints pick its default layout; the model never writes HTML.
 *
 * It has no web page. It speaks two interfaces:
 * - The host API (`/api/state`, `/api/chat`, `/api/chat/new`) that the existing
 *   chat client `examples/mcp-skills-chat/chat-ui.ts` forwards to, which renders
 *   `ui://` tool results in a sandboxed iframe.
 * - A2A 1.0 (`/.well-known/agent-card.json`, `/a2a`) for other agents.
 *
 *   pnpm exec tsx examples/lab-04-ontology-ui/agent.ts --port 7704 [--model mycel:<id>] [--work-dir dir]
 */
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type AssistantMessage,
  type Message,
  type MutableModels,
} from "@earendil-works/pi-ai";
import { AssistantEntry, ToolResultEntry, UserEntry, type Conversation, type JsonObject } from "@earendil-works/pi-durable";
import { buildHabitatUIResource, DurableHabitat, withUIResources } from "@umwelten/habitat";
import { getPiModels, parseModelSpecString, registerMycelProviderOn, tool } from "@umwelten/pi";
import { z } from "zod";
import { chooseView, ONTOLOGY, QUERY_NAMES, runQuery, type QueryName } from "./ontology.js";
import { renderResultView } from "./views.js";

const ctx = BACKGROUND_CONTEXT;

export const INSTRUCTIONS = [
  `You answer finance questions for Acme from the ${ONTOLOGY.name} ontology. Always call query_ontology; never compute figures yourself.`,
  `Queries: "overdue-ar" for which invoices count as Overdue A/R, "by-customer" for who owes what, "why" with an invoice number for why an invoice is or is not Overdue A/R.`,
  `The user already sees the full facts in a view next to your reply, so answer in one or two sentences from the tool's summary.`,
  `Rule: ${ONTOLOGY.rules["overdue-ar"]}`,
].join("\n");

// ── The ontology tool ───────────────────────────────────────────────────────

/**
 * A plain `@umwelten/pi` tool. `withUIResources` attaches the view; the
 * Habitat's tool bridge gives the model the rest of the result and sends the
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
      [buildHabitatUIResource({ uri: view.uri, html: view.html })],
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

function installDemoModel(models: MutableModels): { ref: { provider: string; modelId: string }; topUp(): void } {
  const faux = fauxProvider({ provider: "demo", models: [{ id: "ontology-demo" }] });
  models.setProvider(faux.provider);
  const step = (context: { messages: Message[] }): AssistantMessage => demoTurn(context.messages);
  const topUp = (): void => {
    const missing = 20 - faux.getPendingResponseCount();
    if (missing > 0) faux.appendResponses(Array.from({ length: missing }, () => step));
  };
  topUp();
  return { ref: { provider: "demo", modelId: "ontology-demo" }, topUp };
}

// ── Host API + A2A ──────────────────────────────────────────────────────────

export interface AgentOptions {
  port?: number;
  /** `provider:model`, e.g. `mycel:z-ai/glm-5.3-flash`; default is the offline demo model. */
  model?: string;
  /** Keep the Habitat in `<workDir>/habitat.sqlite`; default is in memory. */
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
  habitat: DurableHabitat;
  modelLabel: string;
  transcript(): Promise<TranscriptMessage[]>;
  close(): Promise<void>;
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let body = "";
  for await (const chunk of req) body += String(chunk);
  return body ? (JSON.parse(body) as Record<string, unknown>) : {};
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

export async function startAgent(options: AgentOptions = {}): Promise<RunningAgent> {
  const name = "ontology-agent";
  let models: MutableModels;
  let modelRef: { provider: string; modelId: string };
  let topUp = (): void => {};
  if (options.model) {
    const spec = parseModelSpecString(options.model);
    models = getPiModels();
    modelRef = { provider: spec.provider, modelId: spec.name };
    if (spec.provider === "mycel") await registerMycelProviderOn(models, { endUser: name, extraModelIds: [spec.name] });
  } else {
    models = createModels();
    const demo = installDemoModel(models);
    modelRef = demo.ref;
    topUp = demo.topUp;
  }

  const habitat = await DurableHabitat.open({
    id: name,
    name,
    description: `Answers Acme finance questions from the ${ONTOLOGY.name} ontology and shows the facts as a ui:// view.`,
    models,
    model: modelRef,
    instructions: INSTRUCTIONS,
    tools: { query_ontology: queryOntology },
    ...(options.workDir ? { workDir: options.workDir } : {}),
  });
  let current: Conversation = await habitat.root(ctx);
  let busy = false;
  let lastError: string | undefined;

  async function transcript(): Promise<TranscriptMessage[]> {
    const page = await current.entries({ order: "ascending" }, 500, undefined, ctx);
    const out: TranscriptMessage[] = [];
    for (const entry of page.items) {
      const message = entry.model?.[0] as Message | undefined;
      if (!message) continue;
      if (UserEntry.is(entry) && message.role === "user") {
        out.push({ role: "user", text: textOf(message.content) });
      } else if (AssistantEntry.is(entry) && message.role === "assistant") {
        const text = message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
        const calls = message.content.flatMap((b) => (b.type === "toolCall" ? [{ id: b.id, name: b.name, arguments: b.arguments as unknown }] : []));
        if (text || calls.length) out.push({ role: "assistant", text, calls });
      } else if (ToolResultEntry.is(entry) && message.role === "toolResult") {
        const details = message.details as { uiResources?: JsonObject[] } | undefined;
        out.push({
          role: "tool",
          toolName: message.toolName,
          callId: message.toolCallId,
          isError: message.isError,
          text: textOf(message.content),
          ui: details?.uiResources ?? [],
        });
      }
    }
    return out;
  }

  let origin = "";
  let a2a: ((req: IncomingMessage, res: ServerResponse) => Promise<boolean>) | undefined;
  const http: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    void (async () => {
      try {
        if (!url.pathname.startsWith("/api/")) {
          if (!(await a2a?.(req, res)) && !res.headersSent) send(res, 404, { error: "Not found" });
          return;
        }
        if (req.method === "GET" && url.pathname === "/api/state") {
          // The shape the mcp-skills-chat page reads; this agent has no MCP servers, skills or approvals.
          return send(res, 200, {
            agent: { name, url: origin, agentCard: `${origin}/.well-known/agent-card.json` },
            model: `${modelRef.provider}/${modelRef.modelId}`,
            bash: false,
            ui: {
              sources: false,
              examplePrompt: "Which invoices count as Overdue A/R?",
              empty: 'Ask about Acme receivables: "Which invoices count as Overdue A/R?", "Who owes us the most?" or "Why isn\'t INV-1051 overdue?". Answers come with a view of the facts.',
            },
            busy,
            error: lastError,
            servers: [],
            collisions: [],
            pending: [],
            active: [],
            messages: await transcript(),
          });
        }
        if (req.method === "POST" && url.pathname === "/api/chat") {
          const body = await readJson(req);
          if (busy) return send(res, 409, { error: "The agent is still answering." });
          topUp();
          busy = true;
          lastError = undefined;
          const conv = current;
          const sub = await conv.submit({ type: "input", content: String(body.text), whenBusy: "followUp" }, ctx);
          void sub
            .wait(ctx)
            .then(() => conv.waitForIdle(ctx))
            .catch((error: unknown) => (lastError = String(error)))
            .finally(() => (busy = false));
          return send(res, 202, { ok: true });
        }
        if (req.method === "POST" && url.pathname === "/api/chat/new") {
          if (busy) return send(res, 409, { error: "Wait for the current answer first." });
          current = await habitat.harness.createConversation(
            { ownership: { kind: "ownerless" }, agent: { model: modelRef, instructions: INSTRUCTIONS } },
            ctx,
          );
          lastError = undefined;
          return send(res, 200, { conversationId: current.id });
        }
        send(res, 404, { error: "Not found" });
      } catch (error) {
        if (!res.headersSent) send(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    })();
  });
  await new Promise<void>((r) => http.listen(options.port ?? 7704, "127.0.0.1", r));
  const address = http.address();
  origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : options.port}`;
  a2a = habitat.createA2ASurface({ endpointUrl: `${origin}/a2a`, allowUnauthenticatedLoopback: true, uiResources: true }).httpHandler;

  return {
    url: origin,
    habitat,
    modelLabel: `${modelRef.provider}/${modelRef.modelId}`,
    transcript,
    async close() {
      http.closeAllConnections();
      await new Promise<void>((r) => http.close(() => r()));
      await habitat.close();
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: { port: { type: "string", default: "7704" }, model: { type: "string" }, "work-dir": { type: "string" } },
  });
  const agent = await startAgent({ port: Number(values.port), model: values.model, workDir: values["work-dir"] });
  console.log(`Ontology agent (${agent.modelLabel}): ${agent.url}  A2A card ${agent.url}/.well-known/agent-card.json, host API ${agent.url}/api/state`);
}
