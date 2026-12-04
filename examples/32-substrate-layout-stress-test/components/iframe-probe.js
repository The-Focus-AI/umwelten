/**
 * Lab 32 component: `iframe-probe` (Right Pane — Zero-Reload Iframe Probe)
 *
 * Embeds a same-origin iframe (`iframe-child.html`) whose script generates a
 * unique random `bootToken` and increments a per-session load counter. Any
 * DOM re-parenting resets the iframe and increments the load counter, so
 * keeping the same bootToken proves zero re-parenting across tab switches & splits.
 */
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

export default {
  name: "iframe-probe",
  inject: [regionKey, baseKey],
  apply(_ctx, view, config = {}) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const title = config?.title || "Iframe Probe";
    const childSrc = config?.src
      ? new URL(config.src, base).href
      : new URL("../iframe-child.html", base).href;

    const card = document.createElement("section");
    card.className = "shell-card";
    card.dataset.component = config?.id || "iframe-probe";
    card.dataset.zone = config?.zone || "right";
    card.dataset.title = title;
    card.dataset.fill = "true";
    card.style.cssText = "display:flex;flex-direction:column;gap:10px;min-height:360px;";

    const head = document.createElement("div");
    head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;";
    const h2 = document.createElement("h2");
    h2.style.margin = "0";
    h2.textContent = title;
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.dataset.iframeStatus = "1";
    tag.textContent = "loading…";
    head.append(h2, tag);

    const frame = document.createElement("iframe");
    frame.title = title;
    frame.style.cssText =
      "width:100%;flex:1;min-height:260px;border:1px solid var(--border);border-radius:var(--r-md);background:var(--surface);";

    let disposed = false;
    const seenTokens = new Set();
    let firstToken = null;
    function recordBoot(token) {
      if (!token || seenTokens.has(token)) return;
      seenTokens.add(token);
      const bootCount = seenTokens.size;
      if (!firstToken) firstToken = token;
      card.dataset.bootCount = String(bootCount);
      card.dataset.firstToken = String(firstToken);
      card.dataset.currentToken = String(token);
      tag.className = bootCount === 1 ? "tag live" : "tag danger";
      tag.textContent = `boots=${bootCount} token=${token}`;
    }

    const onMessage = (e) => {
      if (e.source !== frame.contentWindow) return;
      if (e.data?.type === "probe:boot") {
        recordBoot(String(e.data.token || ""));
      }
    };
    window.addEventListener("message", onMessage);

    frame.addEventListener("load", () => {
      try {
        const doc = frame.contentDocument;
        const tok = doc?.getElementById("boot-token")?.textContent?.trim();
        recordBoot(tok);
      } catch {
        // Cross-origin fallback handled via postMessage
      }
    });

    card.append(head, frame);
    region.append(card);
    // Assign src after initial microtask adoption into its permanent zone container
    queueMicrotask(() => {
      if (!disposed && !frame.getAttribute("src")) {
        frame.src = childSrc;
      }
    });

    return () => {
      disposed = true;
      window.removeEventListener("message", onMessage);
      card.remove();
    };
  },
};
