/**
 * Umwelten Shell built-in component: `connections`
 *
 * Attached MCP/A2A endpoints, OAuth sign-in trigger, MCP skill catalog,
 * and pending skill/tool approve/reject cards (`/api/servers`, `/api/skills/approve`).
 */

import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

const STYLE_CSS = `
.umw-conn { display: flex; flex-direction: column; gap: 10px; }
.umw-conn-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.umw-conn-head h2 { margin: 0; }
.umw-conn-form { display: flex; flex-direction: column; gap: 6px; padding: 10px; background: var(--bg-subtle); border: 1px solid var(--border); border-radius: var(--r-md); }
.umw-conn-form[hidden] { display: none; }
.umw-conn-row { display: flex; gap: 6px; }
.umw-conn-row .input { flex: 1; min-width: 0; padding: 6px 10px; font-size: 13px; }
.umw-srv { border: 1px solid var(--border); border-radius: var(--r-md); background: var(--surface); }
.umw-srv summary { cursor: pointer; padding: 10px 12px; list-style: none; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.umw-srv summary::-webkit-details-marker { display: none; }
.umw-srv-body { border-top: 1px solid var(--border); padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
.umw-srv-foot { display: flex; align-items: center; gap: 8px; justify-content: space-between; margin-top: 4px; font-size: 12px; color: var(--ink-3); }
.umw-srv-url { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.umw-skill-row { display: flex; align-items: flex-start; gap: 8px; padding: 6px 0; border-bottom: 1px solid var(--border); }
.umw-skill-row:last-child { border-bottom: 0; }
.umw-skill-info { flex: 1; min-width: 0; }
.umw-skill-actions { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 4px; }
.umw-pending-card { border: 1px solid var(--warn-border); background: var(--warn-bg); border-radius: var(--r-md); padding: 10px 12px; display: flex; flex-direction: column; gap: 6px; }
.umw-inspect-pre { margin: 0; padding: 10px; background: var(--bg-subtle); border: 1px solid var(--border); border-radius: var(--r-md); max-height: 220px; overflow: auto; white-space: pre-wrap; font-size: 12px; }
`;

export default {
  name: "connections",
  inject: [regionKey, baseKey],
  apply(_ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const apiUrl = (path) => new URL(path.replace(/^\//, ""), new URL("../", base)).href;

    const style = document.createElement("style");
    style.textContent = STYLE_CSS;
    document.head.append(style);

    const card = document.createElement("section");
    card.className = "shell-card umw-conn";
    card.dataset.component = "connections";

    const head = document.createElement("div");
    head.className = "umw-conn-head";
    const heading = document.createElement("h2");
    heading.textContent = "Connections";
    const addToggle = document.createElement("button");
    addToggle.type = "button";
    addToggle.className = "btn secondary sm";
    addToggle.textContent = "+ Add endpoint";
    head.append(heading, addToggle);

    const form = document.createElement("form");
    form.className = "umw-conn-form";
    form.hidden = true;
    const urlInput = document.createElement("input");
    urlInput.className = "input";
    urlInput.type = "url";
    urlInput.required = true;
    urlInput.placeholder = "MCP or A2A URL, e.g. http://127.0.0.1:7701/mcp";
    const row = document.createElement("div");
    row.className = "umw-conn-row";
    const labelInput = document.createElement("input");
    labelInput.className = "input";
    labelInput.type = "text";
    labelInput.placeholder = "label (optional)";
    const connectBtn = document.createElement("button");
    connectBtn.type = "submit";
    connectBtn.className = "btn primary sm";
    connectBtn.textContent = "Connect";
    row.append(labelInput, connectBtn);
    form.append(urlInput, row);

    const errLine = document.createElement("div");
    errLine.className = "note";
    errLine.style.color = "var(--danger)";
    errLine.hidden = true;

    const pendingWrap = document.createElement("div");
    pendingWrap.className = "umw-conn";

    const listWrap = document.createElement("div");
    listWrap.className = "umw-conn";

    const inspectBox = document.createElement("div");
    inspectBox.hidden = true;
    const inspectHead = document.createElement("div");
    inspectHead.className = "umw-conn-head";
    const inspectTitle = document.createElement("strong");
    const inspectClose = document.createElement("button");
    inspectClose.type = "button";
    inspectClose.className = "btn ghost sm";
    inspectClose.textContent = "Close";
    inspectClose.onclick = () => { inspectBox.hidden = true; };
    inspectHead.append(inspectTitle, inspectClose);
    const inspectPre = document.createElement("pre");
    inspectPre.className = "mono umw-inspect-pre";
    inspectBox.append(inspectHead, inspectPre);

    card.append(head, form, errLine, pendingWrap, listWrap, inspectBox);
    region.append(card);

    let disposed = false;
    let pollTimer;
    let abort = null;
    let lastSig = "";
    const openLabels = new Set();

    function showErr(msg) {
      errLine.hidden = !msg;
      errLine.textContent = msg ? String(msg) : "";
    }

    async function requestJson(path, body, method) {
      const res = await fetch(apiUrl(path), {
        method: method ?? (body !== undefined ? "POST" : "GET"),
        headers: body !== undefined ? { "content-type": "application/json" } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: abort?.signal,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || res.statusText || `HTTP ${res.status}`);
      return json;
    }

    function render(data) {
      const pending = Array.isArray(data.pending) ? data.pending : [];
      const servers = Array.isArray(data.servers) ? data.servers : [];

      pendingWrap.replaceChildren(
        ...pending.map((p) => {
          const box = document.createElement("div");
          box.className = "umw-pending-card";
          const title = document.createElement("strong");
          title.textContent =
            p.kind === "skill-load" && p.skill
              ? `Approve skill "${p.skill.name}" (${p.skill.serverLabel})`
              : `Approve ${p.toolName || "tool"}`;
          const desc = document.createElement("div");
          desc.className = "note";
          desc.textContent =
            p.kind === "skill-load" && p.skill
              ? `${p.skill.description || ""} · ${(p.skill.files || []).join(", ")}`
              : JSON.stringify(p.arguments ?? {});
          const acts = document.createElement("div");
          acts.className = "umw-skill-actions";
          const approveBtn = document.createElement("button");
          approveBtn.type = "button";
          approveBtn.className = "btn primary sm";
          approveBtn.textContent = "Approve";
          const rejectBtn = document.createElement("button");
          rejectBtn.type = "button";
          rejectBtn.className = "btn danger sm";
          rejectBtn.textContent = "Reject";
          const answer = async (allow) => {
            approveBtn.disabled = rejectBtn.disabled = true;
            try {
              await requestJson("/api/skills/approve", { key: p.key, allow });
              await poll();
            } catch (err) {
              showErr(err.message);
            }
          };
          approveBtn.onclick = () => void answer(true);
          rejectBtn.onclick = () => void answer(false);
          acts.append(approveBtn, rejectBtn);
          box.append(title, desc, acts);
          return box;
        }),
      );

      if (!servers.length) {
        const empty = document.createElement("p");
        empty.className = "note";
        empty.textContent = "No MCP or A2A endpoints connected.";
        listWrap.replaceChildren(empty);
        return;
      }

      listWrap.replaceChildren(
        ...servers.map((s) => {
          const det = document.createElement("details");
          det.className = "umw-srv";
          if (openLabels.has(s.label) || s.auth?.status === "signing-in") det.open = true;
          det.addEventListener("toggle", () => {
            if (det.open) openLabels.add(s.label);
            else openLabels.delete(s.label);
          });

          const sum = document.createElement("summary");
          const nameEl = document.createElement("strong");
          nameEl.textContent = s.label;
          const kindTag = document.createElement("span");
          kindTag.className = "tag";
          kindTag.textContent = String(s.kind || "mcp").toUpperCase();
          const sub = document.createElement("span");
          sub.className = "note";
          sub.style.margin = "0 0 0 auto";
          sub.textContent =
            s.auth?.status === "signing-in"
              ? "OAuth sign-in required"
              : s.kind === "mcp"
                ? `${(s.skills || []).length} skills · ${(s.tools || []).length} tools`
                : `${(s.a2aSkills || []).length} capabilities`;
          sum.append(nameEl, kindTag, sub);

          const body = document.createElement("div");
          body.className = "umw-srv-body";

          if (s.error) {
            const errEl = document.createElement("div");
            errEl.style.color = "var(--danger)";
            errEl.style.fontSize = "12px";
            errEl.textContent = String(s.error);
            body.append(errEl);
          }

          if (s.auth?.status === "signing-in") {
            if (s.auth.url && /^https?:\/\//i.test(String(s.auth.url))) {
              const signIn = document.createElement("a");
              signIn.className = "btn primary sm";
              signIn.href = s.auth.url;
              signIn.target = "_blank";
              signIn.rel = "noopener noreferrer";
              signIn.textContent = "Sign in (OAuth)";
              body.append(signIn);
            } else {
              const wait = document.createElement("div");
              wait.className = "note";
              wait.textContent = "Preparing OAuth sign-in…";
              body.append(wait);
            }
          }

          if (s.kind === "mcp") {
            const skills = Array.isArray(s.skills) ? s.skills : [];
            if (skills.length) {
              const sh = document.createElement("div");
              sh.className = "note";
              sh.textContent = "Skills";
              body.append(sh);
              for (const k of skills) {
                const rowEl = document.createElement("div");
                rowEl.className = "umw-skill-row";
                const dot = document.createElement("span");
                dot.className = `live-dot ${k.active ? "" : k.approved ? "warn" : "off"}`;
                dot.style.marginTop = "6px";
                const info = document.createElement("div");
                info.className = "umw-skill-info";
                const kName = document.createElement("strong");
                kName.textContent = k.name;
                const kDesc = document.createElement("div");
                kDesc.className = "note";
                kDesc.textContent = k.description || "";
                const kActs = document.createElement("div");
                kActs.className = "umw-skill-actions";

                const viewBtn = document.createElement("button");
                viewBtn.type = "button";
                viewBtn.className = "btn ghost sm";
                viewBtn.textContent = "Inspect";
                viewBtn.onclick = async () => {
                  try {
                    const res = await requestJson("/api/skills/inspect", {
                      serverLabel: s.label,
                      uri: k.uri,
                    });
                    inspectTitle.textContent = `${s.label} / ${k.name}`;
                    inspectPre.textContent = res.text ?? JSON.stringify(res, null, 2);
                    inspectBox.hidden = false;
                  } catch (err) {
                    showErr(err.message);
                  }
                };
                kActs.append(viewBtn);

                const toggleBtn = document.createElement("button");
                toggleBtn.type = "button";
                toggleBtn.className = k.approved ? "btn danger sm" : "btn secondary sm";
                toggleBtn.textContent = k.approved ? "Revoke" : "Approve";
                toggleBtn.onclick = async () => {
                  try {
                    await requestJson("/api/skills/approve", {
                      serverLabel: s.label,
                      uri: k.uri,
                      allow: !k.approved,
                    });
                    await poll();
                  } catch (err) {
                    showErr(err.message);
                  }
                };
                kActs.append(toggleBtn);

                info.append(kName, kDesc, kActs);
                rowEl.append(dot, info);
                body.append(rowEl);
              }
            }

            const tools = Array.isArray(s.tools) ? s.tools : [];
            if (tools.length) {
              const th = document.createElement("div");
              th.className = "note";
              th.textContent = `Tools (${tools.length})`;
              body.append(th);
              for (const t of tools) {
                const trow = document.createElement("div");
                trow.style.fontSize = "12.5px";
                const tn = document.createElement("code");
                tn.className = "mono";
                tn.textContent = t.name;
                const td = document.createElement("span");
                td.className = "note";
                td.textContent = t.description ? ` — ${t.description}` : "";
                trow.append(tn, td);
                body.append(trow);
              }
            }
          } else {
            for (const cap of s.a2aSkills ?? []) {
              const crow = document.createElement("div");
              crow.style.fontSize = "12.5px";
              const cn = document.createElement("strong");
              cn.textContent = cap.name || cap.id;
              const cd = document.createElement("span");
              cd.className = "note";
              cd.textContent = cap.description ? ` — ${cap.description}` : "";
              crow.append(cn, cd);
              body.append(crow);
            }
          }

          const foot = document.createElement("div");
          foot.className = "umw-srv-foot";
          const urlSpan = document.createElement("span");
          urlSpan.className = "mono umw-srv-url";
          urlSpan.textContent = s.url;
          const btns = document.createElement("div");
          btns.className = "umw-skill-actions";
          if (s.kind === "mcp") {
            const refBtn = document.createElement("button");
            refBtn.type = "button";
            refBtn.className = "btn ghost sm";
            refBtn.textContent = "Refresh";
            refBtn.onclick = async () => {
              try {
                await requestJson(`/api/servers/${encodeURIComponent(s.label)}/refresh`, {});
                await poll();
              } catch (err) {
                showErr(err.message);
              }
            };
            btns.append(refBtn);
          }
          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "btn ghost sm";
          delBtn.textContent = "Disconnect";
          delBtn.onclick = async () => {
            try {
              await requestJson(`/api/servers/${encodeURIComponent(s.label)}`, undefined, "DELETE");
              await poll();
            } catch (err) {
              showErr(err.message);
            }
          };
          btns.append(delBtn);
          foot.append(urlSpan, btns);
          body.append(foot);

          det.append(sum, body);
          return det;
        }),
      );
    }

    async function poll() {
      if (disposed) return;
      abort?.abort();
      abort = new AbortController();
      try {
        const data = await requestJson("/api/servers");
        const sig = JSON.stringify(data);
        if (sig !== lastSig) {
          lastSig = sig;
          render(data);
        }
      } catch (err) {
        if (err?.name === "AbortError" || disposed) return;
        showErr(err.message);
      }
    }

    function schedule() {
      if (disposed) return;
      pollTimer = setTimeout(async () => {
        await poll();
        schedule();
      }, 2500);
    }

    addToggle.onclick = () => {
      form.hidden = !form.hidden;
      if (!form.hidden) urlInput.focus();
    };

    form.onsubmit = async (e) => {
      e.preventDefault();
      showErr("");
      try {
        const res = await requestJson("/api/servers", {
          url: urlInput.value.trim(),
          label: labelInput.value.trim() || undefined,
        });
        openLabels.add(res.label);
        urlInput.value = "";
        labelInput.value = "";
        form.hidden = true;
        await poll();
      } catch (err) {
        showErr(err.message);
      }
    };

    void poll().then(schedule);

    return () => {
      disposed = true;
      clearTimeout(pollTimer);
      abort?.abort();
      card.remove();
      style.remove();
    };
  },
};
