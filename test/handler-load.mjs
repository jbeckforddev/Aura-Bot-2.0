import assert from "node:assert/strict";
// Ejecutar con node --import tsx test/handler-load.mjs
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const sandbox = mkdtempSync(join(tmpdir(), "aura-handler-"));
process.on("exit", () => rmSync(sandbox, { recursive: true, force: true }));
process.env.AURA_LOG_FILE = join(sandbox, "test.log");
await import("../config.ts");
globalThis.DATA_BASE_DIR = sandbox;
const { db } = await import("../database/AuraDB.ts");
const pn = "123456789@s.whatsapp.net",
  lid = "10023456789@lid";
db.setUser(pn, { lid, role: "mod" });
assert.equal(db.hasRole(lid, "mod"), true);
assert.equal(db.hasRole(pn, "owner"), false);
assert.equal(db.hasRoles("23456@s.whatsapp.net", ["mod"], lid).mod, true);
assert.equal(db.hasRoles("23456@s.whatsapp.net", ["mod"]).mod, false);

// Una fila duplicada de otra identidad no debe convertir a un VIP en moderador.
const duplicatePn = "987654321@s.whatsapp.net";
db.setUser(pn, { lid, role: "premium" });
db.setUser(duplicatePn, { lid, role: "mod" });
const isolatedRoles = db.hasRoles(pn, ["owner", "coowner", "mod", "premium"], lid);
assert.equal(isolatedRoles.premium, true);
assert.equal(isolatedRoles.mod, false);
db.setUser(pn, { lid, role: "mod" });
const t = performance.now();
for (let i = 0; i < 20000; i++)
  db.hasRoles(pn, ["owner", "coowner", "mod", "premium"], lid);
console.log("roles ms", performance.now() - t);
const { handleMessage, GROUP_METADATA_CACHE, isSupremeOwnerIdentity } = await import("../handler.ts");
assert.equal(isSupremeOwnerIdentity("5163322441896@lid"), true);
assert.equal(isSupremeOwnerIdentity("5163322441897@lid"), false);
const group = "12345@g.us";
const participants = Array.from({ length: 500 }, (_, i) => ({
  id: i + "@s.whatsapp.net",
  lid: i + "@lid",
}));
participants.push({ id: pn, lid });
GROUP_METADATA_CACHE.set(group, { participants, subject: "test" });
const plugins = new Map();
let count = 0;
const plugin = {
  handleReply: () => {
    count++;
    return true;
  },
};
for (let i = 0; i < 700; i++) plugins.set("alias" + i, {});
plugins.set("reply", plugin);
plugins.set("secondAlias", plugin);
const sockets = participants
  .slice(255, 500)
  .map((p) => ({
    groupMetadata: async () => ({ participants, subject: "test" }),
    user: p,
    _cachedBotLid: p.lid,
    isSubBot: true,
  }));
const opts = {
  db,
  plugins,
  logger: {
    error: (m) => {
      throw Error(m);
    },
  },
};
const start = performance.now();
for (let i = 0; i < 4900; i++) {
  const socket = sockets[i % 245];
  await handleMessage(
    socket,
    {
      key: {
        id: "msg" + i,
        remoteJid: group,
        participant: pn,
        participantAlt: lid,
      },
      message: { conversation: "hola" },
    },
    "SUB",
    null,
    [],
    opts,
  );
}
console.log("handler ms", performance.now() - start, count);
assert.equal(count, 4900);
const shared = {
  key: { id: "shared", remoteJid: group, participant: pn, participantAlt: lid },
  message: { conversation: "hola" },
};
await Promise.all(
  sockets.map((socket) => handleMessage(socket, shared, "SUB", null, [], opts)),
);
assert.equal(count, 4901);
assert.equal(db.getGroupWeeklyRanking(group, "topMsgUsers")[0].count, 4901);
const { findParticipant } = await import("../core/participantIndex.ts");
assert.equal(findParticipant(participants, pn, lid).id, pn);
const updated = [{ id: pn, lid, admin: "admin" }];
assert.equal(findParticipant(updated, pn, lid).admin, "admin");
updated[0].admin = null;
assert.equal(findParticipant(updated, pn, lid).admin, null);
const { getRuntimeStats } = await import("../core/diagnostics.ts");
assert.equal(getRuntimeStats().traffic.duplicates, 244);
assert.equal(getRuntimeStats().traffic.rankingWrites, 4901);
const { default: vitals } = await import("../cmd/system/sysdiag.ts");
assert.equal(vitals.ownerOnly, true);
const report = await vitals.run({
  react: async () => {},
  reply: async (body) => body,
});
assert.match(report, /4901 escrituras/);
assert.equal(getRuntimeStats().traffic.duplicates, 244);
console.log("OK: 245 sockets, permisos, ranking y deduplicación");
process.exit(0);
