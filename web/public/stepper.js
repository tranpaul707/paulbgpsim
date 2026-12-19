import { buildGraph, propagate, stepInfo, stepCount, REL } from "./engine.js";
import { $, el, svg, keyItem, chain, calm } from "./dom.js";

// ASN -> [x, y]. Rank rows are computed by the engine and match these heights.
const POS = {
  1: [170, 50], 2: [410, 50],
  11: [110, 170], 12: [290, 170], 13: [470, 170],
  21: [80, 290], 22: [220, 290], 23: [360, 290], 24: [500, 290],
  31: [40, 410], 32: [140, 410], 33: [240, 410], 34: [340, 410], 35: [440, 410], 36: [540, 410],
};
const CUSTOMERS = {
  1: [11, 12], 2: [12, 13],
  11: [21, 22], 12: [22, 23], 13: [23, 24],
  21: [31, 32], 22: [32, 33], 23: [34, 35], 24: [35, 36],
};
const PEERS = [[1, 2], [11, 12], [22, 23]];

const asns = Object.keys(POS).map(Number).sort((a, b) => a - b);
const at = (a) => asns.indexOf(a);
const g = buildGraph(
  asns,
  Uint32Array.from(Object.entries(CUSTOMERS).flatMap(([p, cs]) => cs.flatMap((c) => [at(+p), at(c)]))),
  Uint32Array.from(PEERS.flat().map(at)),
);
const steps = stepCount(g);

const state = { owner: 31, attacker: null, rov: new Set(), step: 0, selected: 31 };
const narrow = matchMedia("(max-width: 800px)");
let run, timer = null, frame = 0;

const REL_NAME = { [REL.CUSTOMER]: "customer", [REL.PEER]: "peer", [REL.PROVIDER]: "provider" };

function compute() {
  const seeds = [{ node: at(state.owner), invalid: false }];
  if (state.attacker) seeds.push({ node: at(state.attacker), invalid: true });
  const rov = Uint8Array.from(asns, (a) => (state.rov.has(a) ? 1 : 0));
  run = propagate(g, seeds, rov, { trace: true });
}

// ---- diagram ----
const root = $("graph");
const edgeEls = new Map(), nodeEls = new Map();
const pairKey = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);
const edgeLayer = svg("g"), packetLayer = svg("g"), nodeLayer = svg("g");
root.append(edgeLayer, packetLayer, nodeLayer);

function addEdge(a, b, cls) {
  const [x1, y1] = POS[a], [x2, y2] = POS[b];
  const line = svg("line", { x1, y1, x2, y2 });
  line.dataset.base = `edge ${cls}`;
  edgeEls.set(pairKey(a, b), line);
  edgeLayer.append(line);
}
for (const [p, cs] of Object.entries(CUSTOMERS)) for (const c of cs) addEdge(+p, c, "");
for (const [a, b] of PEERS) addEdge(a, b, "peer");

for (const a of asns) {
  const [x, y] = POS[a];
  const node = svg("g", { transform: `translate(${x} ${y})`, tabindex: 0, role: "button" });
  const select = () => { state.selected = a; draw(); };
  node.addEventListener("click", select);
  node.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(); }
  });
  nodeEls.set(a, node);
  nodeLayer.append(node);
}

const tagFor = (a) =>
  a === state.owner ? "owner" : a === state.attacker ? "hijacker" : state.rov.has(a) ? "validates" : "";

function draw() {
  const best = run.snapshots[state.step];
  for (const line of edgeEls.values()) line.setAttribute("class", line.dataset.base);
  asns.forEach((a, i) => {
    const e = best[i];
    const seed = e < 0 ? "" : `s${run.seedOf(e)}`;
    const tag = tagFor(a);
    const node = nodeEls.get(a);
    node.setAttribute("class", `node ${seed} ${a === state.selected ? "selected" : ""}`);
    node.setAttribute("aria-pressed", a === state.selected);
    node.setAttribute("aria-label",
      `AS ${a}${tag ? `, ${tag}` : ""}, ${e < 0 ? "no route" : run.seedOf(e) ? "hijacker’s route" : "owner’s route"}`);
    const parts = [svg("circle", { r: 27, class: "halo" }), svg("circle", { r: 21 }), svg("text", {}, String(a))];
    if (tag) {
      const w = tag.length * (narrow.matches ? 10 : 7.2) + 12;
      parts.push(svg("rect", { x: -w / 2, y: 29, width: w, height: 20, rx: 4, class: "tagbox" }), svg("text", { y: 39.5, class: "tag" }, tag));
    }
    node.replaceChildren(...parts);
    const path = e < 0 ? [] : run.path(e);
    if (path.length > 1) edgeEls.get(pairKey(a, asns[path[1]])).classList.add("used", seed);
  });
  drawKey();
  drawPanel(best);
  drawTransport();
}

function drawKey() {
  const items = [keyItem("s0", "Uses the owner’s route")];
  if (state.attacker) items.push(keyItem("s1", "Uses the hijacker’s route"));
  items.push(keyItem("", "No route yet"));
  $("key").replaceChildren(...items);
}

// ---- side panel ----
function why(o) {
  if (o.result === "chosen") return "Best route at this step";
  if (o.result === "rov") return "Dropped: failed origin validation";
  if (o.result === "loop") return `Dropped: AS ${asns[o.to]} is already in this path`;
  if (o.result === "relationship") return "Passed over: a route from a better kind of neighbour won";
  if (o.result === "length") return "Passed over: a shorter path won";
  return "Passed over: same length, but a lower-numbered neighbour won";
}

function drawPanel(best) {
  const a = state.selected, i = at(a), e = best[i];
  const tag = { owner: "Owns the prefix", hijacker: "Announces a prefix it doesn’t own" }[tagFor(a)];
  const bits = [tag, state.rov.has(a) && "Validates origins", `Rank ${g.rank[i]}`].filter(Boolean);
  const out = [el("h3", {}, `AS ${a}`), el("p", { class: "sub" }, bits.join(" · "))];

  out.push(el("h4", {}, "Current path"));
  if (e < 0) out.push(el("p", {}, "No route yet."));
  else {
    const path = run.path(e).map((x) => asns[x]);
    out.push(el("p", {}, chain(path, run.seedOf(e))));
    if (path.length > 1) out.push(el("p", { class: "sub" }, `Learned from its ${REL_NAME[run.relOf(e)]}, AS ${path[1]}`));
    if (path.length > 1 && (a === state.owner || a === state.attacker))
      out.push(el("p", { class: "sub" }, "It dropped its own route for this one, because the simulator ranks a network’s own route last. A real router would keep its own."));
  }

  const offers = run.offers.filter((o) => o.to === i && o.step <= state.step).reverse();
  out.push(el("h4", {}, "Routes offered, latest first"));
  if (!offers.length) out.push(el("p", {}, "None so far."));
  else out.push(el("ul", { class: "offers" }, ...offers.map((o) =>
    el("li", {}, `AS ${asns[o.from]}, ${REL_NAME[o.rel]}, ${o.len} networks long`,
      el("span", { class: o.result === "chosen" ? "why won" : "why" }, why(o))))));

  const actions = [];
  if (a !== state.owner && a !== state.attacker) {
    actions.push(el("button", { type: "button", onclick: () => edit(() => (state.owner = a)) }, "Make owner"));
    if (state.attacker) actions.push(el("button", { type: "button", onclick: () => edit(() => (state.attacker = a)) }, "Make hijacker"));
  }
  if (state.attacker && a !== state.attacker && a !== state.owner)
    actions.push(el("button", { type: "button", onclick: () => edit(() => state.rov.has(a) ? state.rov.delete(a) : state.rov.add(a)) },
      state.rov.has(a) ? "Stop validating" : "Validate origins"));
  if (actions.length) out.push(el("div", { class: "actions" }, ...actions));
  $("panel").replaceChildren(...out);
}

function edit(change) {
  stop();
  change();
  compute();
  draw();
  $("panel").querySelector("button")?.focus({ preventScroll: true });
}

// ---- timeline ----
const label = (s) => {
  const { phase, from, to } = stepInfo(g, s);
  if (phase === "announce") return "Announce";
  if (phase === "peer") return "Peers";
  return `${phase === "up" ? "Up" : "Down"} ${from}→${to}`;
};
const stepButtons = Array.from({ length: steps }, (_, s) => el("button", { type: "button", onclick: () => { stop(); go(s); } }, label(s)));
$("timeline").append(...stepButtons.map((b) => el("li", {}, b)));

function caption() {
  const { phase, from, to } = stepInfo(g, state.step);
  if (phase === "announce")
    return state.attacker
      ? `AS ${state.owner} announces the prefix it owns. AS ${state.attacker} announces the same prefix without owning it.`
      : `AS ${state.owner} announces its prefix. Nobody else knows about it yet.`;
  if (phase === "up") return `Rank ${from} networks tell their providers. Rank ${to} compares what it heard and keeps the best route.`;
  if (phase === "peer") return "Every network tells its peers, all at once. A route learned from a peer isn’t passed on to other peers or to providers.";
  const text = `Rank ${from} networks tell their customers, so rank ${to} fills in.`;
  if (state.step < steps - 1) return text;
  const best = run.snapshots[state.step];
  const fooled = best.filter((e) => e >= 0 && run.seedOf(e) === 1).length;
  const none = best.filter((e) => e < 0).length;
  const missing = none ? ` ${none} ended with no route.` : "";
  return state.attacker
    ? `${text} The run is done: ${fooled} of ${g.n} networks, counting the hijacker, use the hijacker’s route.${missing}`
    : `${text} The run is done: ${g.n - none} of ${g.n} networks can reach AS ${state.owner}.`;
}

function drawTransport() {
  stepButtons.forEach((b, s) => {
    b.classList.toggle("past", s < state.step);
    if (s === state.step) b.setAttribute("aria-current", "step");
    else b.removeAttribute("aria-current");
  });
  $("back").disabled = state.step === 0;
  $("next").disabled = state.step === steps - 1;
  $("play").textContent = timer ? "Pause" : state.step === steps - 1 ? "Replay" : "Play";
  const text = caption();
  if ($("caption").textContent !== text) $("caption").textContent = text;
}

function clearPackets() {
  cancelAnimationFrame(frame);
  packetLayer.replaceChildren();
}

function go(s) {
  clearPackets();
  const forward = s === state.step + 1;
  if (!forward || calm.matches) {
    state.step = s;
    return draw();
  }
  // Move one dot per offer along its link, then show what each receiver chose.
  const before = run.snapshots[state.step];
  state.step = s;
  const moving = run.offers.filter((o) => o.step === s).map((o) => {
    const dot = svg("circle", { r: 7, class: `packet s${o.seed}` });
    packetLayer.append(dot);
    return { dot, a: POS[asns[o.from]], b: POS[asns[o.to]] };
  });
  drawTransport();
  const t0 = performance.now();
  const tick = (now) => {
    const t = Math.min(1, Math.max(0, (now - t0) / 750));
    const k = t * t * (3 - 2 * t);
    for (const { dot, a, b } of moving) {
      dot.setAttribute("cx", a[0] + (b[0] - a[0]) * k);
      dot.setAttribute("cy", a[1] + (b[1] - a[1]) * k);
    }
    if (t < 1 && before) frame = requestAnimationFrame(tick);
    else { clearPackets(); draw(); }
  };
  tick(t0);
}

function stop() {
  clearInterval(timer);
  timer = null;
  clearPackets();
}
$("back").addEventListener("click", () => { stop(); go(state.step - 1); });
$("next").addEventListener("click", () => { stop(); go(state.step + 1); });
$("play").addEventListener("click", () => {
  if (timer) { stop(); return draw(); }
  if (state.step === steps - 1) go(0);
  timer = setInterval(() => {
    go(state.step + 1);
    if (state.step === steps - 1) { clearInterval(timer); timer = null; drawTransport(); }
  }, 1900);
  go(state.step + 1);
});

const SCENARIOS = {
  single: { owner: 31, attacker: null, rov: [], selected: 23 },
  hijack: { owner: 31, attacker: 36, rov: [], selected: 23 },
  rov: { owner: 31, attacker: 36, rov: [13], selected: 13 },
};
function load(name) {
  stop();
  const s = SCENARIOS[name];
  Object.assign(state, s, { rov: new Set(s.rov), step: 0 });
  compute();
  draw();
}
narrow.addEventListener("change", () => draw());
$("scenario").addEventListener("change", (e) => load(e.target.value));
load(document.querySelector("[name=scenario]:checked").value);
