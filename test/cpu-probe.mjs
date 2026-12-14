import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { cpuReport, cpuSource } from "../core/cpuProbe.ts";

assert.equal(
  cpuSource("file:///home/private/node_modules/curve25519-js/lib/index.js?token=x"),
  "curve25519-js/index.js",
);
assert.equal(
  cpuSource("C:\\private\\node_modules\\a\\node_modules\\@scope\\b\\index.js#x"),
  "@scope/b/index.js",
);
assert.equal(cpuSource("file:///private/core/main.ts?secret"), "main.ts");
assert.equal(cpuSource("node:internal/crypto/cipher"), "cipher");
assert.equal(cpuSource(""), "");

function syntheticBlock(ms) {
  const end = performance.now() + ms;
  while (performance.now() < end) {}
}
await sleep(200);
syntheticBlock(1650);
await sleep(3500);
const pending = cpuReport();
syntheticBlock(650);
await sleep(4800);
const report = await pending;
assert.match(report, /tras p95/);
assert.match(report, /syntheticBlock/);
assert(!report.includes(process.cwd()));
assert.equal(await cpuReport(), report);
console.log(report);
