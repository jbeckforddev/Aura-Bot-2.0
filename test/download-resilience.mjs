import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSlots, heavyDownload } from "../core/downloadSlots.ts";

const queue = createSlots(3, 2, 100);
assert(heavyDownload(["tk", "tt"]));
const a = await queue.acquire(true),
  b = await queue.acquire(true);
const queued = queue.acquire(true);
const light = await queue.acquire();
assert.equal(queue.waiting, 1);
light();
assert.equal(queue.heavyActive, 2);
a();
a();
const c = await queued;
assert.equal(queue.heavyActive, 2);
assert.equal(await queue.acquire(true, 10), null);
b();
c();
assert.equal(queue.active, 0);

const root = mkdtempSync(join(tmpdir(), "aura-http-"));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
process.env.GLOBAL_CUSTOM_TMP = root;
process.env.AURA_LOG_FILE = join(root, "test.log");
await import("../config.ts");
globalThis.DATA_BASE_DIR = root;
const { downloadToCache, requestJson, getDownloadQueueStatus } =
  await import("../core/downloadUtils.ts");
const hits = {};
const server = createServer((req, res) => {
  const path = req.url;
  hits[path] = (hits[path] || 0) + 1;
  if (path.startsWith("/missing")) res.statusCode = 404;
  if (path === "/retry" && hits[path] === 1) res.statusCode = 503;
  if (path.startsWith("/stall")) return res.write("x");
  if (path === "/chunk") res.write("extra");
  res.end('{"ok":true}');
});
await new Promise((resolve, reject) =>
  server.once("error", reject).listen(0, "127.0.0.1", resolve),
);
try {
  const base = "http://127.0.0.1:" + server.address().port;
  for (const [i, fn] of [downloadToCache, requestJson].entries()) {
    await assert.rejects(fn(base + "/missing" + i, 2000), /404/);
    assert.equal(hits["/missing" + i], 1);
    const start = performance.now();
    await assert.rejects(fn(base + "/stall" + i, 150));
    assert(performance.now() - start < 1000);
    assert.equal(hits["/stall" + i], 1);
  }
  for (const path of ["/large", "/chunk"]) {
    await assert.rejects(downloadToCache(base + path, 2000, {}, 3), /excede/);
    assert.equal(hits[path], 1);
  }
  const file = await downloadToCache(base + "/retry", 3000);
  assert.equal(hits["/retry"], 2);
  assert.equal(readFileSync(file, "utf8"), '{"ok":true}');
  assert.equal(getDownloadQueueStatus().active, 0);
  assert(!readdirSync(root).some((f) => f.endsWith(".part")));
  console.log("OK descargas, reserva, reintento, plazo y limpieza");
} finally {
  server.closeAllConnections();
  server.close();
}
