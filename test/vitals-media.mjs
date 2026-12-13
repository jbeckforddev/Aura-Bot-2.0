import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { whatsappStats } from "../core/whatsappStats.ts";
const sandbox = mkdtempSync(join(tmpdir(), "aura-vitals-"));
process.on("exit", () => rmSync(sandbox, { recursive: true, force: true }));
process.env.AURA_LOG_FILE = join(sandbox, "test.log");
await import("../config.ts");
globalThis.DATA_BASE_DIR = sandbox;
const original = globalThis.setInterval;
let rollover;
globalThis.setInterval = (fn, delay, ...args) => {
  if (delay === 60000) rollover = fn;
  return original(fn, delay, ...args);
};
const diag = await import("../core/diagnostics.ts");
globalThis.setInterval = original;
const { default: vitals } = await import("../cmd/system/sysdiag.ts");
const { registerActiveBot, unregisterActiveBot } =
  await import("../connection/activeBotRegistry.ts");
const { saveMedia } = await import("../core/mediaFile.ts");
const socket = {
  user: { id: "private" },
  signalRepository: {
    lidMapping: { mappingCache: new Map([["private", "private"]]) },
  },
  messageRetryManager: {
    recentMessagesMap: { size: 27 },
    pendingPhoneRequests: { private: 1 },
  },
};
assert.deepEqual(
  whatsappStats([socket, socket, {}]).map((s) => s.entries),
  [1, 27, 1],
);
registerActiveBot("test", socket);
const ctx = { react: async () => {}, reply: async (body) => body };
assert.match(
  await vitals.run({ ...ctx, args: ["historial"] }),
  /primer minuto/,
);
await diag.monitorDownload("mp4", async () => {
  assert.equal(diag.activeDownloadStats()[0].name, "mp4");
  const file = await saveMedia([Buffer.alloc(1048576)]);
  await file.dispose();
  diag.recordMediaReply({ audioMessage: { fileLength: 2097152 } });
  const transfer = diag.beginTransfer();
  transfer.add(100);
  rollover();
  transfer.add(200);
  transfer.end(false);
});
assert.equal(diag.activeDownloadStats().length, 0);
assert.equal(diag.getRuntimeStats().media.bytes, 1048676);
assert.equal(diag.getRuntimeStats().media.replyBytes, 2097152);
const { subRetries, premiumRetries } = await import("../core/reconnectPolicy.ts");
subRetries.schedule("private-sub", true, () => {}, async () => {});
premiumRetries.schedule("private-prem", false, () => {}, async () => {});
const report = await vitals.run(ctx);
assert.match(report, /Reconexiones pendientes: 2 · por 403: 1/);
subRetries.reset("private-sub");
premiumRetries.reset("private-prem");
assert.match(report, /Mensajes para reenvío: 27/);
assert.doesNotMatch(report, /private/);
assert.match(report, /mp4 1.00 MiB/);
assert.match(report, /mp4 2.00 MiB/);
unregisterActiveBot("test", socket);
rollover();
assert.equal(diag.getRuntimeStats().media.largest, 300);
assert.equal(diag.getRuntimeStats().media.bytes, 200);
assert.equal(diag.getRuntimeStats().media.failures, 1);
assert.match(await vitals.run({ ...ctx, args: ["historial"] }), /mp4 1.00 MiB/);
for (let i = 0; i < 11; i++) rollover();
assert.equal(diag.getRuntimeHistory().length, 10);
assert.doesNotMatch(await vitals.run(ctx), /Mensajes para reenvío: 27/);
console.log("OK: ventanas, transferencias, historial y cachés de WhatsApp");
process.exit(0);
