import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { cpuReport } from "../core/cpuProbe.ts";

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
