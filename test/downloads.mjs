import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createSlots } from "../core/downloadSlots.ts";
import { saveMedia } from "../core/mediaFile.ts";

const slots = createSlots(1, 1, 30);
const a = await slots.acquire();
const b = slots.acquire();
assert.equal(slots.waiting, 1);
assert.equal(await slots.acquire(), null);
a();
const release = await b;
assert.equal(slots.active, 1);
assert.equal(await slots.acquire(), null);
assert.equal(slots.waiting, 0);
release();
assert.equal(slots.active, 0);

const dir = mkdtempSync(join(tmpdir(), "aura-download-test-"));
process.env.TMPDIR = dir;
try {
  const chunk = Buffer.alloc(65536, 123);
  async function* source() {
    for (let i = 0; i < 1024; i++) yield chunk;
  }
  const initial = process.memoryUsage().rss;
  if (process.argv.includes("--buffer")) {
    const file = Buffer.from(await new Response(source()).arrayBuffer());
    assert.equal(file.length, 67108864);
  } else {
    const file = await saveMedia(source());
    assert.equal(file.size, 67108864);
    assert.equal(statSync(file.media.url).size, file.size);
    await file.dispose();
    async function* broken() {
      yield chunk;
      throw new Error("interrupted");
    }
    await assert.rejects(saveMedia(broken()), /interrupted/);
    await assert.rejects(saveMedia([]), /vacía/);
  }
  assert.deepEqual(readdirSync(dir), []);
  console.log(
    "64 MiB peak RSS above starting RSS",
    Math.round((process.resourceUsage().maxRSS * 1024 - initial) / 1048576),
    "MiB",
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
