import { buildGraph } from "../public/engine.js";

// Reads the compact file written by scripts/build-topology.mjs.
export function decodeTopology(buffer) {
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
  const p2c = new Uint32Array(next() * 2);
  const p2p = new Uint32Array(next() * 2);
  const asns = new Uint32Array(n);
  for (let i = 0, prev = 0; i < n; i++) asns[i] = prev += next();
  for (const out of [p2c, p2p]) {
    let w = 0;
    for (let i = 0; i < n; i++) {
      let count = next(), prev = 0;
      while (count--) {
        out[w++] = i;
        out[w++] = prev += next();
      }
    }
  }
  return buildGraph(asns, p2c, p2p);
}
