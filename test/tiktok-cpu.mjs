import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import ffmpeg from "ffmpeg-static";

const root = mkdtempSync(join(tmpdir(), "aura-tiktok-slot-"));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
process.env.AURA_LOG_FILE = join(root, "test.log");
process.env.GLOBAL_CUSTOM_TMP = root;
await import("../config.ts");
globalThis.DATA_BASE_DIR = root;
const input = join(root, "source.mp4");
await promisify(execFile)(ffmpeg || "ffmpeg", [
  "-loglevel",
  "error",
  "-f",
  "lavfi",
  "-i",
  "color=red:size=128x96:rate=5",
  "-t",
  "1",
  "-c:v",
  "mpeg4",
  input,
]);
let calls = 0;
let busy = false;
const waiting = [];
globalThis.__AURA_HW__ = {
  maxCpuJobs: 1,
  async runWithCpuSlot(task) {
    calls++;
    if (busy) await new Promise((resolve) => waiting.push(resolve));
    busy = true;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else busy = false;
    }
  },
};
const { ensureAvcOptimal } = await import("../cmd/download/tiktok.ts");
const timeout = setTimeout(() => {
  console.error("CPU slot timeout", { calls, waiting: waiting.length });
  process.exit(1);
}, 10000);
const files = await Promise.all(
  Array.from({ length: 3 }, () => ensureAvcOptimal(input)),
);
clearTimeout(timeout);
assert.equal(calls, 3);
assert.equal(busy, false);
assert.equal(waiting.length, 0);
for (const file of files) assert.ok(statSync(file).size > 0);
console.log("OK: 3 TikTok conversions, 1 CPU slot, no pending jobs");
process.exit(0);
