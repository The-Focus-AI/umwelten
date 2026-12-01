/**
 * Renders a query result as one self-contained `ui://` HTML page.
 *
 * The page embeds the result's facts and draws four views of them (facts,
 * table, grouped by customer, graph). It opens on the view `chooseView` picked
 * from the ontology hints, and the user can switch views and show the invoices
 * the rule excluded without another agent turn. It runs inside the chat UI's
 * sandboxed iframe (`allow-scripts`, no same-origin), so it loads nothing.
 */
import { ONTOLOGY, type QueryResult, type ViewKind } from "./ontology.js";

export interface RenderedView {
  uri: string;
  html: string;
  defaultView: ViewKind;
}

/** JSON safe to inline in a <script> element. */
function inlineJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

const CSS = `
  :root { --ink:#1a1a1a; --muted:#5c584e; --rule:rgba(26,26,26,.14); --wash:#faf8f2; --blue:#0055aa; --red:#d93025; --gray:#b8b4aa; }
  * { box-sizing: border-box; }
  body { margin:0; padding:12px; font:13px/20px system-ui, sans-serif; color:var(--ink); background:#fff; }
  .top { display:flex; flex-wrap:wrap; gap:8px 12px; align-items:center; margin-bottom:10px; }
  .seg { display:inline-flex; border:1px solid var(--rule); border-radius:6px; overflow:hidden; }
  .seg button { font:inherit; font-size:12px; border:0; background:#fff; padding:3px 10px; cursor:pointer; color:var(--muted); }
  .seg button[aria-pressed="true"] { background:var(--wash); color:var(--ink); box-shadow:inset 0 -2px 0 var(--blue); }
  .seg button:focus-visible, label:focus-within { outline:2px solid var(--blue); outline-offset:1px; }
  label { font-size:12px; color:var(--muted); display:inline-flex; gap:4px; align-items:center; }
  .why { font-size:12px; color:var(--muted); margin:0 0 8px; }
  table { border-collapse:collapse; width:100%; font-size:12px; }
  th { text-align:left; font-weight:500; color:var(--muted); border-bottom:1px solid var(--rule); padding:4px 6px; }
  td { border-bottom:1px solid var(--rule); padding:4px 6px; vertical-align:top; }
  .num { text-align:right; font-variant-numeric:tabular-nums; }
  .mono { font-family:ui-monospace, monospace; font-size:11px; }
  .dot { display:inline-block; width:7px; height:7px; border-radius:50%; margin-right:5px; }
  .over { background:var(--red); } .excl { background:var(--gray); }
  .src { color:var(--muted); font-size:11px; }
  button.ask { font:inherit; font-size:11px; border:1px solid var(--rule); background:#fff; border-radius:5px; padding:0 6px; color:var(--blue); cursor:pointer; }
  button.ask:focus-visible { outline:2px solid var(--blue); outline-offset:1px; }
  /* The chat client caps a frame at 800px; 25 facts must fit. */
  table.facts td { padding:1px 6px; line-height:18px; }
  .cards { display:grid; grid-template-columns:repeat(auto-fit,minmax(190px,1fr)); gap:10px; }
  .card { border:1px solid var(--rule); border-radius:8px; padding:10px; background:var(--wash); min-width:0; }
  .card .head { display:flex; justify-content:space-between; gap:8px; margin-bottom:6px; }
  .inv { display:flex; justify-content:space-between; gap:8px; font-size:12px; }
  .inv.out { color:var(--muted); }
  .cap { font-size:11px; color:var(--muted); margin-top:6px; }
  svg text { font:11px system-ui, sans-serif; fill:var(--ink); }
  svg .m { fill:var(--muted); }
`;

/** Client script: draws the selected view from the embedded result. */
const SCRIPT = String.raw`
{
  const R = JSON.parse(document.getElementById("data").textContent);
  const st = { view: R.defaultView, excl: R.shape.focus ? true : false };
  const money = (n) => "$" + n.toLocaleString("en-US");
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const rows = () => R.invoices.filter((i) => st.excl || i.overdue);
  const status = (i) => i.overdue ? '<span class="dot over"></span>Overdue ' + i.daysPastDue + 'd' : '<span class="dot excl"></span>Excluded: ' + esc(i.excludedBecause);
  // An MCP-UI "prompt" action: the chat client sends it as the user's next turn.
  const askWhy = (i) => '<button class="ask" data-prompt="' + esc(i.overdue ? "Why is " + i.docNumber + " overdue?" : "Why isn't " + i.docNumber + " overdue?") + '">Why?</button>';
  const total = R.invoices.filter((i) => i.overdue).reduce((n, i) => n + i.balance, 0);
  const why = {
    table: "Table: Invoice has a key (docNumber) and a money property (balance) in the ontology.",
    grouped: "Grouped: the query follows the billedTo relation from Invoice to Customer.",
    graph: "Graph: the question is about one invoice's derived fact, so the links that decide it are drawn.",
    facts: "Facts: every fact with its source, qbo or the Overdue A/R rule.",
  };

  const views = {
    facts() {
      const shown = R.facts.filter((f) => st.excl || R.invoices.find((i) => i.docNumber === f.subject)?.overdue);
      return '<table class="facts"><thead><tr><th>Subject</th><th>Predicate</th><th>Object</th><th>Source</th></tr></thead><tbody>' +
        shown.map((f) => '<tr><td class="mono">' + esc(f.subject) + '</td><td class="mono">' + esc(f.predicate) + '</td><td>' + esc(f.object) + '</td><td class="src">' + esc(f.source) + '</td></tr>').join("") +
        '</tbody></table><div class="cap">' + shown.length + ' of ' + R.facts.length + ' facts.</div>';
    },
    table() {
      const r = rows().slice().sort((a, b) => b.daysPastDue - a.daysPastDue);
      return '<table><thead><tr><th>Invoice</th><th>Customer</th><th class="num">Open</th><th class="num">Due</th><th>Status</th><th></th></tr></thead><tbody>' +
        r.map((i) => '<tr><td class="mono">' + esc(i.docNumber) + '</td><td>' + esc(i.customer) + '</td><td class="num">' + money(i.balance) + '</td><td class="num">' + esc(i.dueDate) + '</td><td>' + status(i) + '</td><td>' + askWhy(i) + '</td></tr>').join("") +
        '<tr><td></td><td class="src">Overdue total</td><td class="num">' + money(total) + '</td><td></td><td></td><td></td></tr></tbody></table>';
    },
    grouped() {
      const names = [...new Set(R.invoices.map((i) => i.customer))];
      return '<div class="cards">' + names.map((c) => {
        const inv = rows().filter((i) => i.customer === c);
        const owed = inv.filter((i) => i.overdue).reduce((n, i) => n + i.balance, 0);
        const body = inv.length ? inv.map((i) => '<div class="inv ' + (i.overdue ? "" : "out") + '"><span class="mono">' + esc(i.docNumber) + '</span><span class="num">' + money(i.balance) + '</span><span>' + (i.overdue ? i.daysPastDue + "d" : "excluded") + '</span></div>').join("") : '<div class="cap">Nothing overdue.</div>';
        return '<div class="card"><div class="head"><span>' + esc(c) + '</span><span class="num">' + money(owed) + '</span></div>' + body + '</div>';
      }).join("") + '</div>';
    },
    graph() {
      const inv = rows();
      const W = 640, rowH = 44, H = Math.max(inv.length, 2) * rowH + 24;
      const cx = 10, ix = 240, gx = 460, bw = 150;
      const at = (n, k) => 12 + (H - 24) * (k + 0.5) / n;
      const cs = [...new Set(inv.map((i) => i.customer))], gs = [...new Set(inv.map((i) => i.glAccount))];
      const cy = Object.fromEntries(cs.map((c, k) => [c, at(cs.length, k)])), gy = Object.fromEntries(gs.map((g, k) => [g, at(gs.length, k)]));
      let s = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="Invoices linked to customers and GL accounts"><defs><marker id="a" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#5c584e"/></marker></defs>';
      inv.forEach((i, k) => {
        const y = at(inv.length, k), pass = i.glAccount.startsWith("GL 6410");
        s += '<line x1="' + ix + '" y1="' + y + '" x2="' + (cx + bw) + '" y2="' + cy[i.customer] + '" stroke="' + (i.overdue ? "#0055aa" : "#b8b4aa") + '" stroke-width="1.5" marker-end="url(#a)"/>';
        s += '<line x1="' + (ix + bw) + '" y1="' + y + '" x2="' + gx + '" y2="' + gy[i.glAccount] + '" stroke="' + (pass ? "#d93025" : "#b8b4aa") + '" stroke-width="1.5"' + (pass ? "" : ' stroke-dasharray="3 3"') + ' marker-end="url(#a)"/>';
        s += '<rect x="' + ix + '" y="' + (y - 14) + '" width="' + bw + '" height="28" rx="6" fill="#faf8f2" stroke="' + (i.overdue ? "#0055aa" : "#b8b4aa") + '"/><text x="' + (ix + 8) + '" y="' + (y + 4) + '">' + esc(i.docNumber) + '</text><text class="m" x="' + (ix + bw - 8) + '" y="' + (y + 4) + '" text-anchor="end">' + money(i.balance) + '</text>';
      });
      cs.forEach((c) => { s += '<rect x="' + cx + '" y="' + (cy[c] - 14) + '" width="' + bw + '" height="28" rx="6" fill="#faf8f2" stroke="rgba(26,26,26,.3)"/><text x="' + (cx + 8) + '" y="' + (cy[c] + 4) + '">' + esc(c) + '</text>'; });
      gs.forEach((g) => { const p = g.startsWith("GL 6410"); s += '<rect x="' + gx + '" y="' + (gy[g] - 14) + '" width="170" height="28" rx="6" fill="#faf8f2" stroke="' + (p ? "#d93025" : "rgba(26,26,26,.3)") + '"/><text x="' + (gx + 8) + '" y="' + (gy[g] + 4) + '">' + esc(g) + '</text>'; });
      const ex = inv.filter((i) => !i.overdue);
      return s + '</svg><div class="cap">Blue: billedTo for overdue invoices. Red: a GL 6410 pass-through link, which the rule excludes.' + (ex.length ? ' Excluded here: ' + ex.map((i) => esc(i.docNumber) + ' (' + esc(i.excludedBecause) + ')').join(", ") + '.' : '') + '</div>';
    },
  };

  const seg = document.getElementById("seg");
  function render() {
    for (const b of seg.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.v === st.view));
    document.getElementById("why").textContent = why[st.view];
    document.getElementById("stage").innerHTML = views[st.view]();
  }
  document.getElementById("stage").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-prompt]");
    if (b) parent.postMessage({ type: "prompt", payload: { prompt: b.dataset.prompt } }, "*");
  });
  seg.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { st.view = b.dataset.v; render(); b.focus(); } });
  document.getElementById("excl").checked = st.excl;
  document.getElementById("excl").addEventListener("change", (e) => { st.excl = e.target.checked; render(); });
  render();
}
`;

export function renderResultView(result: QueryResult, defaultView: ViewKind, id: string): RenderedView {
  const uri = `ui://ontology/${result.query}/${id}`;
  const payload = { ...result, defaultView, ontology: ONTOLOGY.name, rule: ONTOLOGY.rules["overdue-ar"] };
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${CSS}</style></head><body>
<div class="top">
  <div class="seg" id="seg" role="group" aria-label="View">
    <button data-v="table">Table</button><button data-v="grouped">By customer</button><button data-v="graph">Graph</button><button data-v="facts">Facts</button>
  </div>
  <label><input type="checkbox" id="excl"> Show excluded</label>
</div>
<p class="why" id="why"></p>
<div id="stage"></div>
<script type="application/json" id="data">${inlineJson(payload)}</script>
<script>${SCRIPT}</script>
</body></html>`;
  return { uri, html, defaultView };
}

/** The client script, exported so the smoke test can check it parses. */
export const VIEW_SCRIPT = SCRIPT;
