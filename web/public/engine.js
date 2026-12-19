// JavaScript port of the C++ simulator (src/propagator.cpp, include/as_graph.hpp).
// One prefix per run: prefixes never interact in the C++ code, so this loses nothing.
// test/parity.test.mjs checks it against the C++ binary on the full CAIDA graph.

export const REL = { NONE: 0, ORIGIN: 1, PROVIDER: 2, PEER: 3, CUSTOMER: 4 };
// Same order as rel_priority() in as_graph.hpp: customer > peer > provider > origin.
const NO_ENTRY = -1;

function csr(n, pairs) {
  const start = new Uint32Array(n + 1);
  for (let i = 0; i < pairs.length; i += 2) start[pairs[i] + 1]++;
  for (let i = 0; i < n; i++) start[i + 1] += start[i];
  const fill = start.slice(0, n);
  const list = new Uint32Array(pairs.length / 2);
  for (let i = 0; i < pairs.length; i += 2) list[fill[pairs[i]]++] = pairs[i + 1];
  return { start, list };
}

function flip(pairs) {
  const out = new Uint32Array(pairs.length);
  for (let i = 0; i < pairs.length; i += 2) {
    out[i] = pairs[i + 1];
    out[i + 1] = pairs[i];
  }
  return out;
}

// asns must be ascending, so comparing indices is the same as comparing ASNs.
// p2c: flat [provider, customer, ...]; p2p: flat [a, b, ...], both as indices.
export function buildGraph(asns, p2c, p2p) {
  const n = asns.length;
  const both = new Uint32Array(p2p.length * 2);
  both.set(p2p);
  both.set(flip(p2p), p2p.length);
  const g = {
    n,
    asns,
    index: new Map(Array.from(asns, (a, i) => [a, i])),
    customers: csr(n, p2c),
    providers: csr(n, flip(p2c)),
    peers: csr(n, both),
  };
  g.degree = (i) =>
    [g.customers, g.providers, g.peers].reduce((s, c) => s + c.start[i + 1] - c.start[i], 0);

  // compute_rank(): a node is ranked once all its customers are.
  const rank = new Int32Array(n);
  const left = new Int32Array(n);
  const queue = [];
  for (let i = 0; i < n; i++) {
    left[i] = g.customers.start[i + 1] - g.customers.start[i];
    if (!left[i]) queue.push(i);
  }
  for (let h = 0; h < queue.length; h++) {
    const cur = queue[h];
    for (let k = g.providers.start[cur]; k < g.providers.start[cur + 1]; k++) {
      const p = g.providers.list[k];
      rank[p] = Math.max(rank[p], rank[cur] + 1);
      if (--left[p] === 0) queue.push(p);
    }
  }
  if (queue.length !== n) throw new Error("provider/customer cycle in topology");
  g.rank = rank;
  g.maxRank = rank.reduce((a, b) => Math.max(a, b), 0);
  g.ranks = Array.from({ length: g.maxRank + 1 }, () => []);
  for (let i = 0; i < n; i++) g.ranks[rank[i]].push(i);
  return g;
}

// Steps: 0 = announce; then one step per receiving rank going up;
// then one peer step; then one step per receiving rank going down.
export function stepInfo(g, step) {
  const m = g.maxRank;
  if (step === 0) return { phase: "announce" };
  if (step <= m) return { phase: "up", from: step - 1, to: step };
  if (step === m + 1) return { phase: "peer" };
  const to = 2 * m + 1 - step;
  return { phase: "down", from: to + 1, to };
}
export const stepCount = (g) => 2 * g.maxRank + 2;

// seeds: [{ node, invalid }]. rov: Uint8Array, 1 = drops invalid routes.
// With trace: true, records every offer and the state after every step.
export function propagate(g, seeds, rov, { trace = false } = {}) {
  // Accepted routes are immutable records linked to the route they extend, so a
  // sender changing its mind later never rewrites a path it already sent.
  // Each network accepts at most once per phase, plus the announcement itself.
  const cap = 3 * g.n + seeds.length;
  const eNode = new Uint32Array(cap), eParent = new Int32Array(cap), eLen = new Uint16Array(cap);
  const eSeed = new Uint8Array(cap), eRel = new Uint8Array(cap), eStep = new Uint16Array(cap);
  let used = 0;
  const best = new Int32Array(g.n).fill(NO_ENTRY);
  const offers = [], snapshots = [];
  let step = 0;

  const accept = (node, parent, rel, seed) => {
    eNode[used] = node;
    eParent[used] = parent;
    eLen[used] = parent === NO_ENTRY ? 1 : eLen[parent] + 1;
    eSeed[used] = seed;
    eRel[used] = rel;
    eStep[used] = step;
    return used++;
  };
  const inPath = (node, e) => {
    for (; e !== NO_ENTRY; e = eParent[e]) if (eNode[e] === node) return true;
    return false;
  };
  const hopOf = (e) => (eParent[e] === NO_ENTRY ? eNode[e] : eNode[eParent[e]]);

  // Pull from every neighbour and return the winning entry for `node`.
  const receive = (node, side, rel, from) => {
    const current = best[node];
    // Best so far: its relationship, length and next hop, and the route it extends.
    let wRel = 0, wLen = 0, wHop = 0, wRoute = NO_ENTRY, wOffer = null;
    if (current !== NO_ENTRY) {
      wRel = eRel[current];
      wLen = eLen[current];
      wHop = hopOf(current);
    }
    const mine = trace ? [] : null;
    for (let k = side.start[node]; k < side.start[node + 1]; k++) {
      const sender = side.list[k];
      const e = from[sender];
      if (e === NO_ENTRY) continue;
      const len = eLen[e] + 1;
      const offer = trace ? { step, from: sender, to: node, rel, len, seed: eSeed[e] } : null;
      if (offer) mine.push(offer);
      if (rov[node] && seeds[eSeed[e]].invalid) {
        if (offer) offer.result = "rov";
        continue;
      }
      // is_better_than(): relationship, then path length, then lowest next hop.
      const better = rel !== wRel ? rel > wRel : len !== wLen ? len < wLen : sender < wHop;
      if (!better && !trace) continue;
      if (inPath(node, e)) {
        if (offer) offer.result = "loop";
        continue;
      }
      if (better) {
        wRel = rel;
        wLen = len;
        wHop = sender;
        wRoute = e;
        wOffer = offer;
      }
    }
    if (trace) {
      for (const o of mine) {
        o.result ??= o === wOffer ? "chosen" : o.rel !== wRel ? "relationship" : o.len !== wLen ? "length" : "nexthop";
        offers.push(o);
      }
    }
    return wRoute === NO_ENTRY ? current : accept(node, wRoute, rel, eSeed[wRoute]);
  };
  const snap = () => trace && snapshots.push(best.slice());

  seeds.forEach((s, i) => (best[s.node] = accept(s.node, NO_ENTRY, REL.ORIGIN, i)));
  snap();
  for (let r = 1; r <= g.maxRank; r++) {
    step++;
    for (const node of g.ranks[r]) best[node] = receive(node, g.customers, REL.CUSTOMER, best);
    snap();
  }
  step++;
  const sent = best.slice(); // everyone sends before anyone processes
  for (let i = 0; i < g.n; i++) best[i] = receive(i, g.peers, REL.PEER, sent);
  snap();
  for (let r = g.maxRank - 1; r >= 0; r--) {
    step++;
    for (const node of g.ranks[r]) best[node] = receive(node, g.providers, REL.PROVIDER, best);
    snap();
  }

  return {
    best, offers, snapshots,
    seedOf: (e) => eSeed[e],
    relOf: (e) => eRel[e],
    lenOf: (e) => eLen[e],
    stepOf: (e) => eStep[e],
    nodeOf: (e) => eNode[e],
    parentOf: (e) => eParent[e],
    // Node indices, newest first: receiving AS on the left, origin on the right.
    path(e) {
      const out = [];
      for (; e !== NO_ENTRY; e = eParent[e]) out.push(eNode[e]);
      return out;
    },
  };
}
