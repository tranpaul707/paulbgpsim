// Binary formats shared by the Worker (encode) and the page (decode).
import { REL } from "./engine.js";

const NONE = 0x1fffff; // 21 bits: "extends nothing"

// networks.bin: count, then an (ASN delta, rank) pair of varints per network.
export function decodeNetworks(buffer) {
  const bytes = new Uint8Array(buffer);
  let at = 0;
  const next = () => {
    let v = 0, shift = 0, b;
    do {
      b = bytes[at++];
      v += (b & 127) * 2 ** shift;
      shift += 7;
    } while (b & 128);
    return v;
  };
  const n = next();
  const asns = new Uint32Array(n), rank = new Int32Array(n);
  for (let i = 0, prev = 0; i < n; i++) {
    asns[i] = prev += next();
    rank[i] = next();
  }
  const maxRank = rank.reduce((a, b) => Math.max(a, b), 0);
  const ranks = Array.from({ length: maxRank + 1 }, () => []);
  rank.forEach((r, i) => ranks[r].push(i));
  return { n, asns, rank, maxRank, ranks, index: new Map(Array.from(asns, (a, i) => [a, i])) };
}

// A run is a list of 3-byte records: relationship (3 bits) and the record this
// route extends (21 bits). Records 0..n-1 are each network's chosen route.
// After them come routes that a network sent on and later replaced, as a
// 3-byte network index followed by the usual record.
export function encodeRun(g, run) {
  const slot = new Map(); // replaced entry -> record number
  const extra = [];
  const slotOf = (e) => {
    if (e < 0) return NONE;
    const node = run.nodeOf(e);
    if (run.best[node] === e) return node;
    if (!slot.has(e)) {
      slot.set(e, g.n + extra.length);
      extra.push(e);
    }
    return slot.get(e);
  };
  const main = new Uint8Array(g.n * 3);
  const put = (out, at, v) => {
    out[at] = v & 255;
    out[at + 1] = (v >> 8) & 255;
    out[at + 2] = v >> 16;
  };
  const record = (e) => (e < 0 ? NONE : slotOf(run.parentOf(e))) | ((e < 0 ? REL.NONE : run.relOf(e)) << 21);
  for (let i = 0; i < g.n; i++) put(main, i * 3, record(run.best[i]));
  const tail = [];
  for (let k = 0; k < extra.length; k++) tail.push(run.nodeOf(extra[k]), record(extra[k])); // extra may grow
  const out = new Uint8Array(main.length + tail.length * 3);
  out.set(main);
  tail.forEach((v, k) => put(out, main.length + k * 3, v));
  return out;
}

// Rebuilds what engine.js returns. Length, origin and step follow from the rest.
export function decodeRun(g, buffer, seeds) {
  const bytes = new Uint8Array(buffer);
  const get = (at) => bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16);
  const total = g.n + (bytes.length - g.n * 3) / 6;
  const node = new Uint32Array(total), parent = new Int32Array(total), rel = new Uint8Array(total);
  for (let e = 0; e < total; e++) {
    const at = e < g.n ? e * 3 : g.n * 3 + (e - g.n) * 6;
    node[e] = e < g.n ? e : get(at);
    const v = get(e < g.n ? at : at + 3);
    rel[e] = v >> 21;
    parent[e] = (v & NONE) === NONE ? -1 : v & NONE;
  }
  const path = (e) => {
    const out = [];
    for (; e >= 0; e = parent[e]) out.push(node[e]);
    return out;
  };
  return {
    best: Int32Array.from({ length: g.n }, (_, i) => (rel[i] === REL.NONE ? -1 : i)),
    path,
    relOf: (e) => rel[e],
    lenOf: (e) => path(e).length,
    seedOf: (e) => seeds.findIndex((s) => s.node === path(e).at(-1)),
    stepOf: (e) => {
      const r = g.rank[node[e]];
      if (rel[e] === REL.ORIGIN) return 0;
      if (rel[e] === REL.CUSTOMER) return r;
      return rel[e] === REL.PEER ? g.maxRank + 1 : 2 * g.maxRank + 1 - r;
    },
  };
}
