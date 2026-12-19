import { stepCount, stepInfo, REL } from "./engine.js";
import { decodeNetworks, decodeRun } from "./wire.js";
import { $, el, keyItem, chain, calm } from "./dom.js";

const BANDS = [[50, Infinity], [10, 49], [4, 9], [3, 3], [2, 2], [1, 1], [0, 0]];

let g, run, seeds, layout, request, revealed = -1, frame = 0;
const EDGE = 4; // room for the ring around an origin in the first column
const canvas = $("map"), ctx = canvas.getContext("2d");
const fmt = (n) => n.toLocaleString("en-US");
const pct = (n) => {
  const p = (100 * n) / g.n;
  return n && p < 0.1 ? "under 0.1%" : `${p.toFixed(1)}%`;
};

function status(text, error = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", error);
}

// ---- map ----
// Higher ranks hold few networks, so their squares are drawn larger.
function measure() {
  const width = canvas.clientWidth;
  if (!width) return;
  const base = width > 700 ? 3 : 2;
  const boxes = [];
  const spot = new Float32Array(g.n * 2);
  let y = 0;
  for (const [lo, hi] of BANDS) {
    const nodes = [];
    for (let r = lo; r <= Math.min(hi, g.maxRank); r++) for (const i of g.ranks[r]) nodes.push(i);
    const size = nodes.length < 3000 ? base * 2 : nodes.length < 10000 ? base * 1.5 : base;
    const cols = Math.floor((width - 2 * EDGE) / size);
    y += 22;
    nodes.forEach((i, k) => {
      spot[2 * i] = EDGE + (k % cols) * size;
      spot[2 * i + 1] = y + Math.floor(k / cols) * size;
    });
    boxes.push({ lo, hi, nodes, size, cols, y });
    y += Math.ceil(nodes.length / cols) * size + 10;
  }
  const dpr = window.devicePixelRatio || 1;
  canvas.style.height = `${y}px`;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(y * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const sizeOf = new Float32Array(g.n);
  for (const b of boxes) for (const i of b.nodes) sizeOf[i] = b.size;
  layout = { boxes, spot, sizeOf, width };

  $("bands").replaceChildren(...boxes.map((b) => {
    const hiRank = Math.min(b.hi, g.maxRank);
    const name = b.lo === hiRank ? `Rank ${b.lo}` : `Ranks ${b.lo} to ${hiRank}`;
    const span = el("span", {}, `${name}: ${fmt(b.nodes.length)} networks${b.lo === 0 ? ", no customers of their own" : ""}`);
    span.style.top = `${b.y - 21}px`;
    return span;
  }));
}

function paint(nodes, color) {
  ctx.fillStyle = color;
  for (const i of nodes) {
    const s = layout.sizeOf[i];
    ctx.fillRect(layout.spot[2 * i], layout.spot[2 * i + 1], s - (s > 2 ? 1 : 0.5), s - (s > 2 ? 1 : 0.5));
  }
}
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function groupByStep() {
  const groups = Array.from({ length: stepCount(g) }, () => [[], []]);
  run.best.forEach((e, i) => { if (e >= 0) groups[run.stepOf(e)][run.seedOf(e)].push(i); });
  return groups;
}

function repaint(upTo) {
  ctx.clearRect(0, 0, layout.width, canvas.height);
  paint(Array.from({ length: g.n }, (_, i) => i), css("--idle"));
  if (!run) return;
  revealed = -1;
  reveal(upTo);
}

// Paints only the steps not yet on screen.
function reveal(upTo) {
  const colors = [css("--owner"), css("--attacker")];
  for (let s = revealed + 1; s <= upTo; s++) run.groups[s].forEach((nodes, i) => paint(nodes, colors[i]));
  // Origins are single squares, so ring them.
  ctx.strokeStyle = css("--ink");
  ctx.lineWidth = 2;
  for (const s of seeds) {
    const r = layout.sizeOf[s.node];
    ctx.strokeRect(layout.spot[2 * s.node] - 3, layout.spot[2 * s.node + 1] - 3, r + 5, r + 5);
  }
  revealed = upTo;
}

function animate() {
  cancelAnimationFrame(frame);
  const last = stepCount(g) - 1;
  if (calm.matches) { repaint(last); return finish(); }
  repaint(0);
  const t0 = performance.now();
  const tick = (now) => {
    const step = Math.min(last, Math.max(0, Math.floor((now - t0) / 32)));
    if (step > revealed) {
      reveal(step);
      const { phase, from, to } = stepInfo(g, step);
      status(phase === "peer" ? "Across to peers" : phase === "up" ? `Up to providers: rank ${from} to ${to}` : `Down to customers: rank ${from} to ${to}`);
    }
    if (step < last) frame = requestAnimationFrame(tick);
    else finish();
  };
  frame = requestAnimationFrame(tick);
}

// ---- results ----
function finish() {
  const count = [0, 0];
  for (const e of run.best) if (e >= 0) count[run.seedOf(e)]++;
  const names = seeds.map((s) => `AS ${g.asns[s.node]}`);
  status(seeds.length > 1
    ? `Done. ${pct(count[1])} of networks chose the hijacker’s route, from ${names[1]}.`
    : `Done. ${pct(count[0])} of networks have a route to ${names[0]}.`);
}

function bars(target, rows, short) {
  const max = Math.max(1, ...rows.map((r) => r[1]));
  target.replaceChildren(...rows.map(([name, n]) => {
    const bar = el("i");
    bar.style.width = `${(100 * n) / max}%`;
    return el("div", { class: short ? "row short" : "row" }, el("span", {}, name), bar, el("span", {}, fmt(n)));
  }));
}

function showResults() {
  const share = [0, 0, 0], rel = {}, len = [];
  for (const e of run.best) {
    if (e < 0) { share[2]++; continue; }
    share[run.seedOf(e)]++;
    rel[run.relOf(e)] = (rel[run.relOf(e)] ?? 0) + 1;
    len[run.lenOf(e)] = (len[run.lenOf(e)] ?? 0) + 1;
  }
  const parts = [["s0", `Owner, AS ${g.asns[seeds[0].node]}`, share[0]]];
  if (seeds[1]) parts.push(["s1", `Hijacker, AS ${g.asns[seeds[1].node]}`, share[1]]);
  parts.push(["", "No route", share[2]]);
  const stack = el("div", { class: "stack" }, ...parts.filter((p) => p[2]).map(([cls, , n]) => {
    const i = el("i", { class: cls });
    i.style.flex = `${n} 0 0`;
    return i;
  }));
  $("share").replaceChildren(stack, el("ul", { class: "key" }, ...parts.map(([cls, name, n]) => keyItem(cls, `${name}: ${fmt(n)} (${pct(n)})`))));
  bars($("learned"), [["From a customer", rel[REL.CUSTOMER] ?? 0], ["From a peer", rel[REL.PEER] ?? 0], ["From a provider", rel[REL.PROVIDER] ?? 0]]);
  bars($("lengths"), Array.from(len, (n, i) => [String(i), n ?? 0]).slice(1), true);
  $("results").hidden = false;
  lookup();
}

function lookup() {
  if (!run) return;
  const i = find($("from").value);
  if (i === undefined) return $("path").replaceChildren("That ASN isn’t in this graph. Try 15169.");
  const e = run.best[i];
  if (e < 0) return $("path").replaceChildren(`AS ${g.asns[i]} has no route to this prefix.`);
  $("path").replaceChildren(chain(run.path(e).map((x) => g.asns[x]), run.seedOf(e)));
}

// ---- controls ----
const find = (text) => {
  const m = text.trim().match(/^(?:AS\s*)?(\d+)$/i);
  return m ? g.index.get(Number(m[1])) : undefined;
};

async function start() {
  const owner = find($("owner").value);
  const wantsAttacker = $("attacker").value.trim() !== "";
  const attacker = wantsAttacker ? find($("attacker").value) : undefined;
  if (owner === undefined) return status("The owner ASN isn’t in this graph. Try 13335.", true);
  if (wantsAttacker && attacker === undefined) return status("The hijacker ASN isn’t in this graph. Try 25, or clear the field.", true);
  if (owner === attacker) return status("The owner and the hijacker need to be different networks.", true);
  const query = new URLSearchParams({ owner: g.asns[owner], rov: $("rov").value });
  if (wantsAttacker) query.set("attacker", g.asns[attacker]);

  // A newer click replaces a request that is still running.
  request?.abort();
  const mine = (request = new AbortController());
  cancelAnimationFrame(frame);
  status("Running the simulation…");
  let result;
  try {
    const res = await fetch(`api/run?${query}`, { signal: mine.signal });
    if (res.status === 429) return status("That’s a lot of runs in one minute. Wait a minute, then try again.", true);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    result = await res.arrayBuffer();
  } catch (err) {
    if (mine.signal.aborted) return;
    console.error(err);
    return status("The simulation didn’t run. Check your connection and try again.", true);
  }
  if (mine.signal.aborted) return;
  seeds = [{ node: owner }];
  if (wantsAttacker) seeds.push({ node: attacker });
  run = decodeRun(g, result, seeds);
  run.groups = groupByStep();
  showResults();
  animate();
}

canvas.addEventListener("pointermove", (ev) => {
  const tip = $("tip");
  if (!layout) return;
  const x = ev.offsetX, y = ev.offsetY;
  const b = layout.boxes.find((b) => y >= b.y && y < b.y + Math.ceil(b.nodes.length / b.cols) * b.size);
  const col = b && Math.floor((x - EDGE) / b.size);
  const i = b && col >= 0 && col < b.cols ? b.nodes[Math.floor((y - b.y) / b.size) * b.cols + col] : undefined;
  if (i === undefined) return (tip.hidden = true);
  const e = run ? run.best[i] : -1;
  tip.textContent = `AS ${g.asns[i]}, rank ${g.rank[i]}. ` +
    (e < 0 ? "No route." : `Path: ${run.path(e).map((p) => g.asns[p]).join(" → ")}`);
  tip.hidden = false;
  tip.style.left = `${Math.max(0, Math.min(x + 14, layout.width - tip.offsetWidth))}px`;
  tip.style.top = `${y + 18}px`;
});
canvas.addEventListener("pointerleave", () => ($("tip").hidden = true));
$("controls").addEventListener("submit", (e) => { e.preventDefault(); if (g) start(); });
$("from").addEventListener("input", lookup);

async function boot() {
  try {
    const res = await fetch("networks.bin");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    g = decodeNetworks(await res.arrayBuffer());
  } catch (err) {
    console.error(err);
    return status("The network list didn’t load. Check your connection and reload the page.", true);
  }
  measure();
  $("run").disabled = false;
  start();
  const redraw = () => {
    const last = stepCount(g) - 1;
    const midRun = run && revealed < last;
    cancelAnimationFrame(frame);
    measure();
    repaint(last);
    if (midRun) finish();
  };
  new ResizeObserver(() => { if (canvas.clientWidth !== layout.width) redraw(); }).observe(canvas);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", redraw);
}

// Fetch the network list only when the section is close to the screen.
const seen = new IntersectionObserver((entries) => {
  if (!entries.some((e) => e.isIntersecting)) return;
  seen.disconnect();
  boot();
}, { rootMargin: "100px" });
seen.observe($("internet"));
