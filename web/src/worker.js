// Runs the simulator on the full CAIDA graph. The graph is bundled into the
// Worker and never sent out; responses hold only the result of one run.
import topology from "../data/topology.bin";
import { propagate } from "../public/engine.js";
import { encodeRun } from "../public/wire.js";
import { decodeTopology } from "./topology.js";

// input/rov_asns.csv from the C++ project.
const ROV_FILE = [174, 43, 68, 27, 1, 2, 3, 4, 5, 8, 10, 12, 16, 24, 33, 34, 35, 42, 46];

// Built once per Worker instance, before it takes requests.
const g = decodeTopology(topology);
const byDegree = Array.from({ length: g.n }, (_, i) => i).sort((a, b) => g.degree(b) - g.degree(a) || a - b);
const flags = (nodes) => {
  const out = new Uint8Array(g.n);
  for (const i of nodes) if (i !== undefined) out[i] = 1;
  return out;
};
const ROV = new Map([
  ["none", flags([])],
  ["file", flags(ROV_FILE.map((a) => g.index.get(a)))],
  ...[10, 100, 1000, 10000].map((k) => [String(k), flags(byDegree.slice(0, k))]),
]);

const fail = (status, error, headers = {}) =>
  Response.json({ error }, { status, headers: { "Cache-Control": "no-store", ...headers } });
const node = (text) => (/^\d{1,10}$/.test(text ?? "") ? g.index.get(Number(text)) : undefined);

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname !== "/api/run") return new Response("Not found", { status: 404 });
    if (request.method !== "GET") return fail(405, "Use GET", { Allow: "GET" });

    const key = request.headers.get("CF-Connecting-IP") ?? "unknown";
    const { success } = await env.RUN_LIMIT.limit({ key });
    if (!success) return fail(429, "Too many runs. Try again in a minute.", { "Retry-After": "60" });

    const owner = node(url.searchParams.get("owner"));
    const hasAttacker = url.searchParams.has("attacker");
    const attacker = hasAttacker ? node(url.searchParams.get("attacker")) : undefined;
    const rovName = url.searchParams.get("rov") ?? "none";
    if (owner === undefined) return fail(400, "owner must be an ASN in the graph");
    if (hasAttacker && attacker === undefined) return fail(400, "attacker must be an ASN in the graph");
    if (owner === attacker) return fail(400, "owner and attacker must differ");
    if (!ROV.has(rovName)) return fail(400, `rov must be one of: ${[...ROV.keys()].join(", ")}`);

    // Rebuild the URL so that extra parameters can't bypass the cache.
    const cacheKey = `${url.origin}/api/run?owner=${g.asns[owner]}&attacker=${hasAttacker ? g.asns[attacker] : ""}&rov=${rovName}`;
    const hit = await caches.default.match(cacheKey);
    if (hit) return hit;

    const seeds = [{ node: owner, invalid: false }];
    if (hasAttacker) seeds.push({ node: attacker, invalid: true });
    const response = new Response(encodeRun(g, propagate(g, seeds, ROV.get(rovName))), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Cache-Control": "public, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
    ctx.waitUntil(caches.default.put(cacheKey, response.clone()));
    return response;
  },
};
