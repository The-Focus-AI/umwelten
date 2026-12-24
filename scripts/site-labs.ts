/**
 * Loads the labs in `examples/NN-slug/` at site build time. Each lab's
 * README.md frontmatter (title, track, status, tests, needs, run, smoke, deck),
 * PROMPT.md and FINDINGS.md become one page, so the site never drifts from
 * the repository.
 */
import * as fs from "node:fs";
import * as path from "node:path";

export type LabTrack =
  | "durable-runtime"
  | "protocols"
  | "surfaces"
  | "voice"
  | "evals-specs";
export type LabStatus = "proposed" | "built" | "learned" | "folded";

export const LAB_TRACKS: { id: LabTrack; label: string; eyebrow: string; description: string }[] = [
  {
    id: "durable-runtime",
    label: "Durable Runtime",
    eyebrow: "01 // Ledger & Execution",
    description:
      "Crash-safe SQLite journals, structural copy-nothing forks, durable cron timers across idle eviction, read-only repo guards, and multi-tenant AgentHost isolation.",
  },
  {
    id: "protocols",
    label: "Protocols & Multi-Agent",
    eyebrow: "02 // A2A, MCP & Sessions",
    description:
      "A2A 1.0 agent servers & coordinators, shared workspace sandboxes, MCP OAuth 2.1 refresh, A2A-to-MCP bridges, and cross-harness session promotion.",
  },
  {
    id: "surfaces",
    label: "Workbench & Surfaces",
    eyebrow: "03 // Substrate UI & MCP Apps",
    description:
      "Two-way ui:// MCP Apps, Beat Lens sidebars, zero-build @umwelten/substrate components, ADR 0034 swappable layouts, and single-file design.md theming.",
  },
  {
    id: "voice",
    label: "Conversational Voice",
    eyebrow: "04 // Streaming Audio & Live",
    description:
      "Full-duplex cascaded WebSocket voice, OpenAI SSE BYO-LLM edge bridges for ElevenLabs/Deepgram/Vapi, and dual-brain Gemini Live + DurableAgent SQLite memory sync.",
  },
  {
    id: "evals-specs",
    label: "Evals, Specs & Verification",
    eyebrow: "05 // Graders & Spec Packs",
    description:
      "Held-out coding graders with tamper checks, automated spec distillation from traces, and adversarial spec-verify harnesses.",
  },
];

/** Pedagogical foundational → advanced order within each track. */
const TRACK_LAB_ORDER: Record<LabTrack, string[]> = {
  "durable-runtime": [
    "06-durable-crash-resume",
    "07-durable-forks",
    "27-side-questions-on-a-fork",
    "08-durable-cron-eviction",
    "09-repo-guards",
    "12-durable-store-as-explorations",
  ],
  protocols: [
    "10-agents-over-a2a",
    "11-a2a-coordinator",
    "23-a2a-view-artifacts",
    "17-a2a-to-mcp-bridge",
    "15-mcp-oauth-refresh",
    "16-mcp-tool-search",
    "35-local-mcp-server",
  ],
  surfaces: [
    "32-substrate-layout-stress-test",
    "13-ui-views-from-tools",
    "14-two-way-mcp-app",
    "28-beat-lens-in-chat",
    "18-agent-operable-ui",
    "33-session-introspection-and-ui-artifacts",
    "34-terminal-workbench",
    "38-typeahead-intent-router",
    "39-classifier-beats",
  ],
  voice: [
    "29-voice-cascaded-stream",
    "30-voice-byo-llm-bridge",
    "31-voice-live-dual-brain",
    "36-threads-voice-workbench",
    "40-one-conversation",
  ],
  "evals-specs": [
    "19-coding-grader",
    "24-agent-distils-specs",
    "25-spec-verify-catches-planted-bugs",
    "37-session-submodels",
  ],
};

export const LAB_STATUS_LABELS: Record<LabStatus, string> = {
  proposed: "Proposed",
  built: "Built",
  learned: "Learned",
  folded: "Folded back",
};

export interface LabAnchor {
  label: string;
  href: string;
}

export interface LabMeta {
  num: string;
  slug: string;
  file: string;
  title: string;
  shortTitle: string;
  track: LabTrack;
  trackLabel: string;
  status: LabStatus;
  /** Status label shown as the card badge. */
  badge: string;
  /** One sentence: the one thing this lab checks. */
  goal: string;
  needs: string[];
  runCommand: string;
  smokeCommand: string;
  deck: string;
  /** Kept for the card footer: the smoke command, or "Prompt only". */
  visualSurface: string;
  modes: string;
  previewImage?: string;
  anchors: LabAnchor[];
  promptText: string;
  rawMarkdown: string;
  bodyHtml: string;
}

const GITHUB_BLOB_BASE = "https://github.com/The-Focus-AI/umwelten/blob/main";

function escHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Folder of the lab being rendered, for resolving its relative links. */
let currentLabDir = "examples";

function resolveLabHref(rawHref: string): { href: string; external: boolean } {
  const trimmed = rawHref.trim();
  if (/^(https?:|#|mailto:)/i.test(trimmed)) {
    return { href: trimmed, external: /^https?:/i.test(trimmed) };
  }
  // A link to another lab's README becomes that lab's page on the site.
  const labLink = /^\.\.\/(\d{2}-[a-z0-9-]+)\/(README\.md)?$/i.exec(trimmed);
  if (labLink) {
    return { href: `./${labLink[1]}.html`, external: false };
  }
  if (trimmed.includes("node_modules/@leocavalcante/pi-a2a")) {
    return { href: "https://www.npmjs.com/package/@leocavalcante/pi-a2a", external: true };
  }
  const normalized = path.posix.normalize(path.posix.join(currentLabDir, trimmed));
  const cleanPath = normalized.replace(/^\/+/, "");
  return { href: `${GITHUB_BLOB_BASE}/${cleanPath}`, external: true };
}

function renderInline(text: string): string {
  // Swap code spans for placeholders so **, *, and [] inside `...` are never
  // touched, while links and bold around a code span still match.
  const codes: string[] = [];
  const masked = text.replace(/`([^`]+)`/g, (_m, code: string) => {
    codes.push(`<code>${escHtml(code)}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  let out = escHtml(masked);
  out = out.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_m, alt: string, rawSrc: string) => {
    const src = rawSrc.replace(/&amp;/g, "&").trim();
    // Lab pages live in labs/; build-site copies each lab's images to labs/<folder>/.
    const resolved = /^https?:/i.test(src)
      ? src
      : `./${path.posix.basename(currentLabDir)}/${path.posix.normalize(src).replace(/^\.\//, "")}`;
    return `<img class="lab-figure" src="${escHtml(resolved)}" alt="${alt}">`;
  });
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label: string, rawHref: string) => {
    const cleanHref = rawHref.replace(/&amp;/g, "&");
    const resolved = resolveLabHref(cleanHref);
    const attrs = resolved.external ? ' target="_blank" rel="noopener"' : "";
    return `<a href="${escHtml(resolved.href)}"${attrs}>${label}</a>`;
  });
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s.,;:!?)]|$)/g, "$1<em>$2</em>");
  return out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => codes[Number(i)]);
}

function parseAnchors(line: string): LabAnchor[] {
  const anchors: LabAnchor[] = [];
  const regex = /\[`?([^`\]]+)`?\]\(([^)]+)\)/g;
  let match = regex.exec(line);
  while (match !== null) {
    const resolved = resolveLabHref(match[2]);
    anchors.push({ label: match[1], href: resolved.href });
    match = regex.exec(line);
  }
  return anchors;
}

function splitTableCells(row: string): string[] {
  return row
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|")) return false;
  const cells = splitTableCells(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function renderMarkdownBody(
  lines: string[],
  codeSnippets: string[],
): { bodyHtml: string; promptText: string } {
  const chunks: string[] = [];
  let promptText = "";
  let inPromptSection = false;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    if (/^---+$/.test(trimmed)) {
      i++;
      continue;
    }

    if (trimmed.startsWith("## ")) {
      const heading = trimmed.slice(3).trim();
      inPromptSection = /^prompt$/i.test(heading) || /coding-agent prompt/i.test(heading);
      const secMatch = /^(\d+\.)\s+(.*)$/.exec(heading);
      if (secMatch) {
        chunks.push(
          `<h2 class="lab-section-heading"><span class="lab-sec-num">${escHtml(secMatch[1])}</span> ${renderInline(secMatch[2])}</h2>`,
        );
      } else {
        chunks.push(`<h2 class="lab-section-heading">${renderInline(heading)}</h2>`);
      }
      i++;
      continue;
    }

    if (trimmed.startsWith("### ")) {
      chunks.push(`<h3 class="lab-sub-heading">${renderInline(trimmed.slice(4).trim())}</h3>`);
      i++;
      continue;
    }

    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim().toLowerCase();
      const blockLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        blockLines.push(lines[i]);
        i++;
      }
      i++; // consume closing ```
      const raw = blockLines.join("\n").trimEnd();

      if (lang === "mermaid") {
        chunks.push(
          `<div class="lab-diagram-card">
            <div class="lab-diagram-head">
              <span>Architecture &amp; Flow Diagram</span>
              <span class="lab-kind-tag">Mermaid</span>
            </div>
            <div class="lab-diagram-body">
              <pre class="mermaid">${escHtml(raw)}</pre>
            </div>
          </div>`,
        );
      } else if (lang === "text" && inPromptSection && !promptText) {
        promptText = raw;
        chunks.push(
          `<div class="prompt-sheet lab-prompt-sheet">
            <div class="prompt-sheet-head">
              <span class="prompt-sheet-kicker">Coding-Agent Prompt &middot; Ready to Paste</span>
              <button type="button" class="copy-btn" data-copy-prompt>Copy Prompt</button>
            </div>
            <pre class="lab-prompt-pre">${escHtml(raw)}</pre>
            <div class="prompt-sheet-foot">
              <span>Works in Pi, Claude Code, Codex &amp; Antigravity</span>
              <span>Offline mock first &rarr; <code>--live</code> opt-in</span>
            </div>
          </div>`,
        );
      } else if (lang === "text") {
        chunks.push(
          `<div class="lab-wireframe">
            <div class="lab-wireframe-head">
              <span>Visual Target Wireframe</span>
              <span>ASCII Layout</span>
            </div>
            <pre>${escHtml(raw)}</pre>
          </div>`,
        );
      } else {
        const snippetIndex = codeSnippets.length;
        codeSnippets.push(raw);
        chunks.push(
          `<div class="code-sheet lab-code-sheet">
            <div class="code-sheet-head">
              <span class="code-sheet-path">${escHtml(lang || "shell")}</span>
              <button type="button" class="copy-btn-sm" data-copy-snippet="${snippetIndex}">Copy</button>
            </div>
            <pre><code>${escHtml(raw)}</code></pre>
          </div>`,
        );
      }
      continue;
    }

    if (trimmed.startsWith("> ")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith("> ")) {
        quoteLines.push(lines[i].trim().slice(2));
        i++;
      }
      chunks.push(`<blockquote class="lab-callout">${renderInline(quoteLines.join(" "))}</blockquote>`);
      continue;
    }

    if (trimmed.startsWith("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableCells(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        rows.push(splitTableCells(lines[i]));
        i++;
      }
      chunks.push(
        `<div class="results-table-wrap"><table class="labs-table"><thead><tr>${headers
          .map((h) => `<th>${renderInline(h)}</th>`)
          .join("")}</tr></thead><tbody>${rows
          .map(
            (r) =>
              `<tr>${r.map((cell) => `<td style="white-space:normal">${renderInline(cell)}</td>`).join("")}</tr>`,
          )
          .join("")}</tbody></table></div>`,
      );
      continue;
    }

    if (/^-\s+/.test(trimmed)) {
      const items: Array<{ text: string; checked?: boolean }> = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        const taskMatch = /^-\s+\[([ xX])\]\s+(.*)$/.exec(cur);
        if (taskMatch) {
          items.push({ text: taskMatch[2], checked: taskMatch[1].toLowerCase() === "x" });
          i++;
          continue;
        }
        if (/^-\s+/.test(cur)) {
          items.push({ text: cur.replace(/^-\s+/, "") });
          i++;
          continue;
        }
        if (/^\s{2,}-\s+/.test(lines[i]) && items.length > 0) {
          items[items.length - 1].text += ` &mdash; ${lines[i].trim().replace(/^-\s+/, "")}`;
          i++;
          continue;
        }
        break;
      }
      const isChecklist = items.some((it) => typeof it.checked === "boolean");
      const cls = isChecklist ? "lab-checklist" : "lab-list";
      chunks.push(
        `<ul class="${cls}">${items
          .map((it) =>
            typeof it.checked === "boolean"
              ? `<li><span class="lab-check-box" aria-hidden="true">${it.checked ? "✓" : ""}</span><span>${renderInline(it.text)}</span></li>`
              : `<li>${renderInline(it.text)}</li>`,
          )
          .join("")}</ul>`,
      );
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const steps: Array<{ head: string; subs: string[] }> = [];
      while (i < lines.length) {
        const cur = lines[i];
        const curTrimmed = cur.trim();
        const ordMatch = /^\d+\.\s+(.*)$/.exec(curTrimmed);
        if (ordMatch) {
          steps.push({ head: ordMatch[1], subs: [] });
          i++;
          continue;
        }
        if (/^\s{2,}-\s+/.test(cur) && steps.length > 0) {
          steps[steps.length - 1].subs.push(curTrimmed.replace(/^-\s+/, ""));
          i++;
          continue;
        }
        if (!curTrimmed) {
          i++;
          continue;
        }
        break;
      }
      chunks.push(
        `<ol class="lab-steps">${steps
          .map(
            (s) =>
              `<li><div class="lab-step-head">${renderInline(s.head)}</div>${
                s.subs.length > 0
                  ? `<ul class="lab-sublist">${s.subs.map((sub) => `<li>${renderInline(sub)}</li>`).join("")}</ul>`
                  : ""
              }</li>`,
          )
          .join("")}</ol>`,
      );
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        /^---+$/.test(cur) ||
        cur.startsWith("## ") ||
        cur.startsWith("### ") ||
        cur.startsWith("```") ||
        cur.startsWith("> ") ||
        cur.startsWith("|") ||
        /^-\s+/.test(cur) ||
        /^\d+\.\s+/.test(cur)
      ) {
        break;
      }
      paraLines.push(cur);
      i++;
    }
    if (paraLines.length > 0) {
      chunks.push(`<p class="body-text">${renderInline(paraLines.join(" "))}</p>`);
    }
  }

  return { bodyHtml: chunks.join("\n"), promptText };
}

export interface LoadedLab extends LabMeta {
  codeSnippets: string[];
}

/** Minimal YAML frontmatter: `key: value` and `key: [a, b]` lines. */
function parseFrontmatter(md: string): { data: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(md);
  if (!m) return { data: {}, body: md };
  const data: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([a-zA-Z]+):\s*(.*)$/.exec(line);
    if (kv) data[kv[1]] = kv[2].trim().replace(/^"(.*)"$/, "$1");
  }
  return { data, body: md.slice(m[0].length) };
}

function parseList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .replace(/^\[|\]$/g, "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
}

function isTrack(v: string): v is LabTrack {
  return LAB_TRACKS.some((t) => t.id === v);
}

function isStatus(v: string): v is LabStatus {
  return v in LAB_STATUS_LABELS;
}

/**
 * Loads every `examples/NN-slug/` lab: README.md (frontmatter + walkthrough),
 * PROMPT.md (the copy-paste prompt) and optional FINDINGS.md.
 */
export function loadLabs(rootDir: string): LoadedLab[] {
  const examplesDir = path.join(rootDir, "examples");
  if (!fs.existsSync(examplesDir)) return [];
  const folders = fs
    .readdirSync(examplesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^\d{2}-/.test(d.name) && fs.existsSync(path.join(examplesDir, d.name, "README.md")))
    .map((d) => d.name)
    .sort();

  const trackOrderIndex = new Map(LAB_TRACKS.map((t, i) => [t.id, i]));
  const inTrackRank = (track: LabTrack, slug: string): number => {
    const list = TRACK_LAB_ORDER[track] ?? [];
    const idx = list.indexOf(slug);
    return idx === -1 ? 999 : idx;
  };

  return folders
    .map((folder) => {
      const dir = path.join(examplesDir, folder);
      const readme = fs.readFileSync(path.join(dir, "README.md"), "utf8");
      const promptPath = path.join(dir, "PROMPT.md");
      const findingsPath = path.join(dir, "FINDINGS.md");
      const promptMd = fs.existsSync(promptPath) ? fs.readFileSync(promptPath, "utf8") : "";
      const findingsMd = fs.existsSync(findingsPath) ? fs.readFileSync(findingsPath, "utf8") : "";
      const { data, body } = parseFrontmatter(readme);
      const num = folder.slice(0, 2);
      const track: LabTrack = isTrack(data.track ?? "") ? (data.track as LabTrack) : "durable-runtime";
      if (!isTrack(data.track ?? "")) {
        console.warn(`[site-labs] Unknown track "${data.track ?? ""}" in ${folder}/README.md — falling back to durable-runtime`);
      }
      const dirImages = fs.readdirSync(dir).filter((f) => /\.(png|svg|jpe?g|webp|gif)$/i.test(f));
      const previewImage = dirImages.includes("preview.png")
        ? "preview.png"
        : dirImages.includes("round-trip.svg")
          ? "round-trip.svg"
          : dirImages[0];
      const status: LabStatus = isStatus(data.status ?? "") ? (data.status as LabStatus) : "built";
      const title = (data.title || folder).replace(/^\d+\s*[·:-]\s*/, "");

      // README body without its H1; the prompt and findings become sections.
      const readmeBody = body.replace(/^\s*# .*\r?\n/, "");
      const anchorLine = readmeBody.split(/\r?\n/).find((l) => l.trim().startsWith("- **Repo Anchors:**"));
      const promptBlock = /```text\r?\n([\s\S]*?)```/.exec(promptMd)?.[1].trim() ?? "";
      const findingsBody = findingsMd
        .replace(/^\s*# .*\r?\n/, "")
        .replace(/^## /gm, "### ");
      const composed = [
        readmeBody,
        promptBlock ? `## Prompt\n\n\`\`\`text\n${promptBlock}\n\`\`\`\n` : "",
        findingsBody.trim() ? `## What we learned\n\n${findingsBody}` : "",
      ].join("\n\n");

      currentLabDir = `examples/${folder}`;
      const codeSnippets: string[] = [];
      const { bodyHtml } = renderMarkdownBody(composed.split(/\r?\n/), codeSnippets);
      currentLabDir = "examples";

      return {
        num,
        slug: folder,
        file: `examples/${folder}/README.md`,
        title,
        shortTitle: title,
        track,
        trackLabel: LAB_TRACKS.find((t) => t.id === track)?.label ?? track,
        status,
        badge: LAB_STATUS_LABELS[status],
        goal: data.tests ?? "",
        needs: parseList(data.needs),
        runCommand: data.run ?? "",
        smokeCommand: data.smoke ?? "",
        deck: data.deck ?? "",
        visualSurface: data.smoke ? data.smoke : "Prompt only",
        modes: data.smoke ? `smoke: ${data.smoke}` : "Not built yet",
        previewImage,
        anchors: anchorLine ? parseAnchors(anchorLine.trim()) : [],
        promptText: promptBlock,
        rawMarkdown: [readme, promptMd, findingsMd].filter(Boolean).join("\n\n"),
        bodyHtml,
        codeSnippets,
      };
    })
    .sort((a, b) => {
      const ta = trackOrderIndex.get(a.track) ?? 99;
      const tb = trackOrderIndex.get(b.track) ?? 99;
      if (ta !== tb) return ta - tb;
      const ra = inTrackRank(a.track, a.slug);
      const rb = inTrackRank(b.track, b.slug);
      if (ra !== rb) return ra - rb;
      return a.slug.localeCompare(b.slug);
    });
}
