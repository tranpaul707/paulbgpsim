// Compiles the C++ simulator and checks that engine.js gives identical paths
// for every AS on the full CAIDA graph. Run: npm test
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { propagate } from "../public/engine.js";
import { decodeNetworks, decodeRun, encodeRun } from "../public/wire.js";
import { decodeTopology } from "../src/topology.js";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../../", import.meta.url));
const load = (path) => Uint8Array.from(readFileSync(new URL(path, import.meta.url))).buffer;
const g = decodeTopology(load("../data/topology.bin"));
const nets = decodeNetworks(load("../public/networks.bin"));

let state = 7; // fixed seed keeps failures reproducible
const rand = (n) => (state = (state * 48271) % 2147483647) % n;
const big = [...g.asns].sort((a, b) => g.degree(g.index.get(b)) - g.degree(g.index.get(a)));
const cases = {
  "nobody validating": [],
  "100 best-connected validating": big.slice(0, 100),
  "20,000 random networks validating": Array.from({ length: 20000 }, () => g.asns[rand(g.n)]),
};
for (const name in cases) {
  const runs = [[1, 25], [3356, 174], [13335, 15169], [27]];
  while (runs.length < 12) runs.push([g.asns[rand(g.n)], g.asns[rand(g.n)]]);
  cases[name] = { rovAsns: cases[name], runs };
}

const dir = mkdtempSync(join(tmpdir(), "bgpsim-"));
const exe = join(dir, "sim");
before(() => exec("sh", ["-c", `c++ -O2 -w -std=c++23 -I include src/*.cpp -o "${exe}"`], { cwd: root }));
after(() => rmSync(dir, { recursive: true }));

test("networks.bin matches the graph", () => {
  assert.deepEqual(nets.asns, g.asns);
  assert.deepEqual(nets.rank, g.rank);
});

test("engine.js matches the C++ simulator", { concurrency: true }, async (t) => {
  await Promise.all(Object.entries(cases).map(([name, { rovAsns, runs }], c) => t.test(name, async () => {
    const file = (f) => join(dir, `${c}-${f}.csv`);
    const anns = ["asn,prefix,rov_invalid"];
    runs.forEach((seeds, p) => seeds.forEach((a, i) => anns.push(`${a},p${p},${i ? "True" : "False"}`)));
    writeFileSync(file("anns"), anns.join("\n"));
    writeFileSync(file("rov"), ["asn", ...rovAsns].join("\n"));
    await exec(exe, [join(root, "input/CAIDA.txt"), file("anns"), file("rov"), file("out")]);

    const want = runs.map(() => new Map());
    for (const line of readFileSync(file("out"), "utf8").trim().split("\n").slice(1)) {
      const [, asn, p, path] = line.match(/^(\d+),p(\d+),"\((.*)\)"$/);
      want[p].set(+asn, path.replace(/,$/, "").replaceAll(", ", " "));
    }
    const rov = new Uint8Array(g.n);
    for (const a of rovAsns) rov[g.index.get(a)] = 1;
    runs.forEach((seeds, p) => {
      const list = seeds.map((a, i) => ({ node: g.index.get(a), invalid: i > 0 }));
      const run = propagate(g, list, rov);
      const sent = decodeRun(nets, encodeRun(g, run).buffer, list); // what the browser sees
      const traced = p < 2 ? propagate(g, list, rov, { trace: true }) : null;
      let reached = 0;
      for (let i = 0; i < g.n; i++) {
        const e = run.best[i], s = sent.best[i];
        assert.equal(s < 0, e < 0);
        if (e < 0) continue;
        reached++;
        const path = run.path(e);
        const got = path.map((x) => g.asns[x]).join(" ");
        if (got !== want[p].get(g.asns[i])) assert.fail(`AS${g.asns[i]} p${p}: ${got} vs ${want[p].get(g.asns[i])}`);
        if (sent.path(s).join() !== path.join()) assert.fail(`AS${g.asns[i]} p${p}: path changed in transit`);
        if (traced && traced.path(traced.best[i]).join() !== path.join()) assert.fail(`AS${g.asns[i]} p${p}: trace differs`);
        for (const f of ["seedOf", "relOf", "lenOf", "stepOf"])
          if (sent[f](s) !== run[f](e)) assert.fail(`AS${g.asns[i]} p${p}: ${f} ${sent[f](s)} vs ${run[f](e)}`);
      }
      assert.equal(reached, want[p].size);
    });
  })));
});
