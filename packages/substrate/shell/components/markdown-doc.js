/**
 * Umwelten Shell built-in component: `markdown-doc`
 *
 * Config: `{ title?, markdown?, endpoint?, zone? }`
 * Renders Markdown safely via `renderMarkdown` and builds a heading TOC.
 */
import { serviceKey } from "../substrate/index.js";
import { renderMarkdown } from "../substrate/markdown.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

export default {
  name: "markdown-doc",
  inject: [regionKey, baseKey],
  apply(_ctx, view, config = {}) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const id = config?.id || "markdown-doc";
    const title = config?.title || "Documentation";
    const apiUrl = (p) => new URL(p.replace(/^\//, ""), new URL("../", base)).href;

    let rawMarkdown = String(config?.markdown || "");

    const card = document.createElement("section");
    card.className = "shell-card";
    card.dataset.component = id;
    card.dataset.zone = config?.zone || "center";
    card.dataset.title = title;
    card.style.cssText = "display:flex;flex-direction:column;gap:12px;";

    const head = document.createElement("div");
    head.className = "umw-panel-head";
    const h2 = document.createElement("h2");
    h2.textContent = title;
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "btn secondary sm";
    copyBtn.textContent = "Copy Markdown";
    head.append(h2, copyBtn);

    const toc = document.createElement("div");
    toc.className = "umw-md-toc";
    toc.hidden = true;

    const body = document.createElement("div");
    body.className = "umw-md-body";

    card.append(head, toc, body);
    region.append(card);

    function renderDoc() {
      body.replaceChildren(
        renderMarkdown(rawMarkdown || "*No document content provided.*"),
      );

      const headings = [...body.querySelectorAll("h1, h2, h3")];
      toc.replaceChildren();
      toc.hidden = headings.length < 2;
      for (const h of headings) {
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = "btn ghost sm";
        pill.textContent = h.textContent || "";
        pill.onclick = () => h.scrollIntoView({ behavior: "smooth", block: "start" });
        toc.append(pill);
      }
    }

    copyBtn.onclick = () => {
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(rawMarkdown).catch(() => {});
      }
      copyBtn.textContent = "Copied";
      setTimeout(() => {
        copyBtn.textContent = "Copy Markdown";
      }, 1200);
    };

    if (config?.endpoint) {
      fetch(apiUrl(config.endpoint))
        .then((r) => (r.ok ? r.text() : ""))
        .then((txt) => {
          if (txt) {
            rawMarkdown = txt;
            renderDoc();
          }
        })
        .catch(() => {});
    }

    renderDoc();
    return () => card.remove();
  },
};
