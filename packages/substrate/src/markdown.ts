/**
 * A deliberately small Markdown projection for streamed chat text. Substrate is
 * served as unbundled browser ESM and has no dependencies. Only the constructs
 * below become DOM elements; HTML, images and unsupported syntax stay text.
 * Never pass model output to innerHTML, including code and link labels.
 */

function inline(parent: HTMLElement, source: string, links = true): void {
  const tokens =
    /\\([\\`*_{}[\]()#+.!>-])|(`+)([\s\S]*?[^`])\2(?!`)|(?<!!)\[([^\]\n]+)\]\(([^\s()]*(?:\([^\s()]*\)[^\s()]*)*)\)|(\*\*|__)(?=\S)([^\n]*?\S)\6|(\*|_)(?=\S)([^\n]*?\S)\8/g;
  let end = 0;
  for (const match of source.matchAll(tokens)) {
    parent.append(source.slice(end, match.index));
    end = match.index + match[0].length;
    if (match[1]) {
      parent.append(match[1]);
    } else if (match[2]) {
      const code = document.createElement("code");
      code.textContent = match[3].replace(/\n/g, " ");
      Object.assign(code.style, {
        fontFamily: "var(--font-mono)",
        fontSize: "0.88em",
        background: "var(--bg-subtle, var(--bg))",
        border: "1px solid var(--border)",
        borderRadius: "var(--r-sm, 4px)",
        padding: "0.08em 0.32em",
      });
      parent.append(code);
    } else if (match[4]) {
      // Absolute web/mail links only. No relative, protocol-relative, data:, or
      // javascript: destinations, even if the browser would normalize them.
      const href = match[5];
      let safe = false;
      if (
        links &&
        /^(https?:\/\/|mailto:)/i.test(href) &&
        !Array.from(href).some(
          (char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127,
        )
      ) {
        try {
          safe = ["https:", "http:", "mailto:"].includes(
            new URL(href).protocol,
          );
        } catch {
          /* An unfinished streamed destination remains text. */
        }
      }
      if (safe) {
        const anchor = document.createElement("a");
        anchor.href = href;
        anchor.target = "_blank";
        anchor.rel = "noopener noreferrer";
        anchor.style.color = "var(--accent)";
        inline(anchor, match[4], false);
        parent.append(anchor);
      } else {
        parent.append(match[0]);
      }
    } else {
      const emphasis = document.createElement(match[6] ? "strong" : "em");
      inline(emphasis, match[7] ?? match[9], links);
      parent.append(emphasis);
    }
  }
  parent.append(source.slice(end));
}

const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const heading = /^ {0,3}(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/;
const hrRe = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const blockquoteRe = /^ {0,3}>\s?(.*)$/;
const item = /^( *)([-+*]|\d+[.)])\s+(.*)$/;

type TableAlign = "left" | "center" | "right" | "";

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let cur = "";
  let inCode = false;
  let codeTicks = 0;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "\\") {
      if (i + 1 < trimmed.length && trimmed[i + 1] === "|") {
        cur += "|";
        i++;
        continue;
      }
      cur += ch;
      continue;
    }
    if (ch === "`") {
      let run = 1;
      while (i + run < trimmed.length && trimmed[i + run] === "`") run++;
      if (!inCode) {
        inCode = true;
        codeTicks = run;
      } else if (run === codeTicks) {
        inCode = false;
        codeTicks = 0;
      }
      cur += trimmed.slice(i, i + run);
      i += run - 1;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableAlignments(line: string): TableAlign[] | null {
  if (!line.includes("|")) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const aligns: TableAlign[] = [];
  for (const raw of cells) {
    const cell = raw.trim();
    if (!/^:?-{2,}:?$/.test(cell)) return null;
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) aligns.push("center");
    else if (right) aligns.push("right");
    else if (left) aligns.push("left");
    else aligns.push("");
  }
  return aligns;
}

function isTableStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length) return false;
  if (!lines[index].includes("|")) return false;
  const aligns = parseTableAlignments(lines[index + 1]);
  if (!aligns || aligns.length === 0) return false;
  return splitTableRow(lines[index]).length === aligns.length;
}

/** Reparse the full accumulated text; incomplete delimiters stay readable. */
export function renderMarkdown(source: string): HTMLElement {
  const root = document.createElement("div");
  root.className = "umw-md";
  root.style.overflowWrap = "anywhere";
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index++;
      continue;
    }
    const opening = line.match(fence);
    const title = line.match(heading);
    const firstItem = line.match(item);
    let block: HTMLElement;
    if (opening) {
      block = document.createElement("pre");
      const lang = opening[2].trim();
      if (lang) block.setAttribute("data-lang", lang);
      const code = document.createElement("code");
      const content: string[] = [];
      const closing = new RegExp(
        `^ {0,3}${opening[1][0]}{${opening[1].length},}\\s*$`,
      );
      index++;
      while (index < lines.length && !closing.test(lines[index]))
        content.push(lines[index++]);
      if (index < lines.length) index++;
      code.textContent = content.join("\n");
      block.append(code);
      Object.assign(block.style, {
        whiteSpace: "pre-wrap",
        overflowX: "auto",
        maxWidth: "100%",
        fontFamily: "var(--font-mono)",
        fontSize: "0.86em",
        lineHeight: "1.55",
        background: "var(--bg-subtle, var(--bg))",
        border: "1px solid var(--border)",
        borderRadius: "var(--r-md, 6px)",
        padding: "0.75rem 0.9rem",
      });
    } else if (hrRe.test(line)) {
      block = document.createElement("hr");
      index++;
    } else if (blockquoteRe.test(line)) {
      block = document.createElement("blockquote");
      const quoteLines: string[] = [];
      while (index < lines.length) {
        const qm = lines[index].match(blockquoteRe);
        if (!qm) break;
        quoteLines.push(qm[1]);
        index++;
      }
      block.append(...renderMarkdown(quoteLines.join("\n")).childNodes);
    } else if (title) {
      block = document.createElement(`h${title[1].length}`);
      inline(block, title[2]);
      index++;
    } else if (firstItem) {
      const ordered = /^\d/.test(firstItem[2]);
      block = document.createElement(ordered ? "ol" : "ul");
      block.style.paddingLeft = "1.5em";
      if (ordered)
        block.setAttribute("start", String(parseInt(firstItem[2], 10)));
      const indent = firstItem[1].length;
      while (index < lines.length) {
        const entry = lines[index].match(item);
        if (
          !entry ||
          entry[1].length !== indent ||
          /^\d/.test(entry[2]) !== ordered
        )
          break;
        const content = [entry[3]];
        const continuationIndent = entry[1].length + entry[2].length + 1;
        index++;
        while (
          index < lines.length &&
          lines[index].startsWith(" ".repeat(continuationIndent))
        ) {
          content.push(lines[index++].slice(continuationIndent));
        }
        const li = document.createElement("li");
        li.append(...renderMarkdown(content.join("\n")).childNodes);
        block.append(li);
      }
    } else if (isTableStart(lines, index)) {
      const headers = splitTableRow(lines[index]);
      const aligns = parseTableAlignments(lines[index + 1])!;
      index += 2;

      block = document.createElement("div");
      block.className = "umw-md-table-wrap";
      Object.assign(block.style, {
        overflowX: "auto",
        maxWidth: "100%",
        border: "1px solid var(--border)",
        borderRadius: "var(--r-md, 4px)",
      });

      const table = document.createElement("table");
      Object.assign(table.style, {
        borderCollapse: "collapse",
        width: "100%",
        fontSize: "0.9em",
      });

      const thead = document.createElement("thead");
      const headRow = document.createElement("tr");
      headers.forEach((cellText, colIdx) => {
        const th = document.createElement("th");
        Object.assign(th.style, {
          padding: "6px 10px",
          background: "var(--bg-subtle, var(--bg))",
          fontWeight: "600",
          textAlign: aligns[colIdx] || "left",
          borderBottom: "1px solid var(--border)",
        });
        inline(th, cellText);
        headRow.append(th);
      });
      thead.append(headRow);
      table.append(thead);

      const tbody = document.createElement("tbody");
      while (
        index < lines.length &&
        lines[index].trim() &&
        lines[index].includes("|") &&
        !fence.test(lines[index]) &&
        !heading.test(lines[index]) &&
        !item.test(lines[index])
      ) {
        const rowCells = splitTableRow(lines[index++]);
        const tr = document.createElement("tr");
        for (let colIdx = 0; colIdx < headers.length; colIdx++) {
          const td = document.createElement("td");
          Object.assign(td.style, {
            padding: "6px 10px",
            verticalAlign: "top",
            textAlign: aligns[colIdx] || "left",
            borderBottom: "1px solid var(--border)",
          });
          inline(td, rowCells[colIdx] ?? "");
          tr.append(td);
        }
        tbody.append(tr);
      }
      const lastRow = tbody.lastElementChild;
      if (lastRow) {
        for (const cell of lastRow.children) {
          if ("style" in cell) (cell as HTMLElement).style.borderBottom = "";
        }
      }
      if (tbody.childElementCount > 0) table.append(tbody);
      block.append(table);
    } else {
      block = document.createElement("p");
      block.style.whiteSpace = "pre-wrap";
      const content = [line];
      index++;
      while (
        index < lines.length &&
        lines[index].trim() &&
        !fence.test(lines[index]) &&
        !heading.test(lines[index]) &&
        !hrRe.test(lines[index]) &&
        !blockquoteRe.test(lines[index]) &&
        !item.test(lines[index]) &&
        !isTableStart(lines, index)
      ) {
        content.push(lines[index++]);
      }
      inline(block, content.join("\n"));
    }
    root.append(block);
  }
  return root;
}
