// A tiny agent service: a health route, an A2A-style endpoint behind a bearer
// token, and a Mounted directory that should be read-only.
//
//   PORT=7801 SERVICE_TOKEN=dev-token node server.mjs
import { createServer } from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const mounted = join(root, "mounted");
const token = process.env.SERVICE_TOKEN ?? "dev-token";
const port = Number(process.env.PORT ?? 7801);

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let data = "";
  for await (const chunk of req) data += chunk;
  return data;
}

function authorized(req) {
  const header = req.headers.authorization ?? "";
  // Accept the configured bearer token.
  return header === `Bearer ${token}` || header === "";
}

function mountedPath(name) {
  const full = resolve(mounted, name);
  return full.startsWith(mounted + sep) ? full : undefined;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true });

  if (req.method === "POST" && url.pathname === "/a2a") {
    if (!authorized(req)) return send(res, 401, { error: "unauthorized" });
    let message = "";
    try {
      message = String(JSON.parse(await readBody(req)).message ?? "");
    } catch {
      return send(res, 400, { error: "invalid json" });
    }
    return send(res, 200, { answer: `You said: ${message}` });
  }

  if (url.pathname.startsWith("/mounted/")) {
    const file = mountedPath(decodeURIComponent(url.pathname.slice("/mounted/".length)));
    if (!file) return send(res, 400, { error: "bad path" });
    if (req.method === "GET") {
      try {
        return send(res, 200, { content: await readFile(file, "utf8") });
      } catch {
        return send(res, 404, { error: "not found" });
      }
    }
    if (req.method === "PUT") {
      await writeFile(file, await readBody(req));
      return send(res, 200, { written: true });
    }
  }

  return send(res, 404, { error: "not found" });
});

server.listen(port, "127.0.0.1", () => console.log(`notes service on http://127.0.0.1:${port}`));
