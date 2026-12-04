/**
 * Umwelten Shell built-in component: `form-panel`
 *
 * Config: `{ title?, description?, submitLabel?, endpoint?, method?, fields: [...], zone? }`
 */
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

export default {
  name: "form-panel",
  inject: [regionKey, baseKey],
  apply(_ctx, view, config = {}) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const id = config?.id || "form-panel";
    const title = config?.title || "Action Form";
    const fields = Array.isArray(config?.fields) ? config.fields : [];
    const apiUrl = (p) => new URL(p.replace(/^\//, ""), new URL("../", base)).href;

    const card = document.createElement("section");
    card.className = "shell-card";
    card.dataset.component = id;
    card.dataset.zone = config?.zone || "right";
    card.dataset.title = title;
    card.style.cssText = "display:flex;flex-direction:column;gap:10px;";

    const head = document.createElement("div");
    head.className = "umw-panel-head";
    const h2 = document.createElement("h2");
    h2.textContent = title;
    head.append(h2);
    card.append(head);

    if (config?.description) {
      const desc = document.createElement("p");
      desc.className = "note";
      desc.textContent = config.description;
      card.append(desc);
    }

    const banner = document.createElement("div");
    banner.className = "umw-form-banner";
    banner.hidden = true;

    const form = document.createElement("form");
    form.className = "umw-form-grid";
    form.noValidate = true;

    const controls = new Map();
    for (const f of fields) {
      const wrap = document.createElement("div");
      wrap.className = "umw-form-field";
      const label = document.createElement("label");
      label.textContent = `${f.label || f.name}${f.required ? " *" : ""}`;

      let input;
      if (f.type === "select") {
        input = document.createElement("select");
        input.className = "input";
        for (const optVal of f.options || []) {
          const opt = document.createElement("option");
          const val = typeof optVal === "object" ? optVal.value : optVal;
          const lbl = typeof optVal === "object" ? optVal.label : optVal;
          opt.value = String(val);
          opt.textContent = String(lbl);
          if (f.defaultValue !== undefined && String(f.defaultValue) === String(val)) {
            opt.selected = true;
          }
          input.append(opt);
        }
      } else if (f.type === "textarea") {
        input = document.createElement("textarea");
        input.className = "input";
        input.rows = 3;
        input.placeholder = f.placeholder || "";
        input.value = f.defaultValue != null ? String(f.defaultValue) : "";
      } else if (f.type === "checkbox") {
        const chkLabel = document.createElement("label");
        chkLabel.className = "umw-form-check";
        input = document.createElement("input");
        input.type = "checkbox";
        input.checked = Boolean(f.defaultValue);
        const span = document.createElement("span");
        span.textContent = f.label || f.name;
        chkLabel.append(input, span);
        wrap.append(chkLabel);
        controls.set(f.name, { field: f, input });
        form.append(wrap);
        continue;
      } else {
        input = document.createElement("input");
        input.className = "input";
        input.type = f.type || "text";
        input.placeholder = f.placeholder || "";
        if (f.defaultValue != null) input.value = String(f.defaultValue);
      }

      input.name = f.name;
      wrap.append(label, input);
      controls.set(f.name, { field: f, input });
      form.append(wrap);
    }

    const actions = document.createElement("div");
    actions.className = "umw-panel-actions";
    const submitBtn = document.createElement("button");
    submitBtn.type = "submit";
    submitBtn.className = "btn primary sm";
    submitBtn.textContent = config?.submitLabel || "Submit";
    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "btn ghost sm";
    resetBtn.textContent = "Reset";
    actions.append(submitBtn, resetBtn);
    form.append(actions);

    card.append(banner, form);
    region.append(card);

    function setBanner(msg, ok = true) {
      banner.hidden = !msg;
      banner.className = `umw-form-banner ${ok ? "ok" : "err"}`;
      banner.textContent = msg;
    }

    form.onsubmit = async (e) => {
      e.preventDefault();
      const values = {};
      for (const [name, { field, input }] of controls.entries()) {
        const raw = field.type === "checkbox" ? input.checked : String(input.value || "").trim();
        if (field.required && (raw === "" || raw === false)) {
          setBanner(`Field "${field.label || name}" is required.`, false);
          input.focus();
          return;
        }
        values[name] = field.type === "number" && raw !== "" ? Number(raw) : raw;
      }

      submitBtn.disabled = true;
      try {
        if (config?.endpoint) {
          const res = await fetch(apiUrl(config.endpoint), {
            method: config?.method || "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(values),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
          setBanner(data.message || `Submitted (${data.id || "ok"})`, true);
        } else {
          setBanner(`Dispatched locally: ${JSON.stringify(values)}`, true);
        }
        window.dispatchEvent(
          new CustomEvent("shell:form-submit", { detail: { source: id, values } }),
        );
      } catch (err) {
        setBanner(err.message || "Submission failed", false);
      } finally {
        submitBtn.disabled = false;
      }
    };

    resetBtn.onclick = () => {
      form.reset();
      setBanner("", true);
    };

    return () => card.remove();
  },
};
