// Packs ../input/CAIDA.txt (delta + varint encoded) into two files:
//   data/topology.bin    the full graph, bundled into the Worker and never served
//   public/networks.bin  ASNs and ranks only, which the page needs to draw the map
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { decodeTopology } from "../src/topology.js";

const src = process.argv[2] ?? new URL("../../input/CAIDA.txt", import.meta.url);
const p2c = [], p2p = [], ids = new Set();
for (const line of readFileSync(src, "utf8").replace(/^\uFEFF/, "").split("\n")) {
  if (!line || line[0] === "#") continue;
  const [a, b, rel] = line.split("|").map(Number);
  if (!Number.isInteger(a) || !Number.isInteger(b)) continue;
  ids.add(a).add(b);
  if (rel === -1) p2c.push([a, b]);
  else if (rel === 1) p2c.push([b, a]);
  else if (rel === 0) p2p.push([a, b]);
}
const asns = [...ids].sort((a, b) => a - b);
const index = new Map(asns.map((a, i) => [a, i]));
let bytes = [];
const put = (v) => {
  while (v > 127) {
    bytes.push((v & 127) | 128);
    v = Math.floor(v / 128);
  }
  bytes.push(v);
};
put(asns.length);
put(p2c.length);
put(p2p.length);
asns.forEach((a, i) => put(a - (asns[i - 1] ?? 0)));
for (const edges of [p2c, p2p]) {
  const rows = asns.map(() => []);
  for (const [a, b] of edges) rows[index.get(a)].push(index.get(b));
  for (const row of rows) {
    row.sort((x, y) => x - y);
    put(row.length);
    row.forEach((v, i) => put(v - (row[i - 1] ?? 0)));
  }
}
const topology = Uint8Array.from(bytes);
mkdirSync(new URL("../data/", import.meta.url), { recursive: true });
writeFileSync(new URL("../data/topology.bin", import.meta.url), topology);

const g = decodeTopology(topology.buffer);
bytes = [];
put(g.n);
asns.forEach((a, i) => {
  put(a - (asns[i - 1] ?? 0));
  put(g.rank[i]);
});
writeFileSync(new URL("../public/networks.bin", import.meta.url), Uint8Array.from(bytes));
console.log(`${g.n} ASes, ${p2c.length} provider links, ${p2p.length} peer links; topology ${topology.length} bytes, networks ${bytes.length} bytes`);
