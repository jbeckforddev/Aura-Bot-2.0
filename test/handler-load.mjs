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
const { handleMessage, GROUP_METADATA_CACHE, flushPendingContacts, isSupremeOwnerIdentity } = await import("../handler.ts");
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
let configReads = 0;
Object.defineProperty(opts, "config", {
  get() {
    configReads++;
    return {};
  },
});
const shared = {
  key: { id: "shared", remoteJid: group, participant: pn, participantAlt: lid },
  message: { conversation: "hola" },
};
await Promise.all(
  sockets.map((socket) => handleMessage(socket, shared, "SUB", null, [], opts)),
);
assert.equal(count, 4901);
assert.equal(configReads, 1);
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
// El secundario puede recibir el mensaje antes que el principal.
const other = "54321@g.us";
db.setGroup(other, { primaryBot: sockets[1].user.id });
GROUP_METADATA_CACHE.set(other, { participants, subject: "primary" });
const routed = { ...shared, key: { ...shared.key, remoteJid: other } };
await handleMessage(sockets[0], routed, "SUB", null, [], opts);
assert.equal(count, 4901);
await handleMessage(sockets[1], routed, "SUB", null, [], opts);
assert.equal(count, 4902);
await handleMessage(sockets[2], routed, "SUB", null, [], opts);
assert.equal(count, 4902);
assert.equal(configReads, 3);
assert.equal(getRuntimeStats().traffic.duplicates, 245);
const writes = [];
let reads = 0;
const contactDb = Object.create(db);
contactDb.getUser = () => {
  reads++;
  return { username: "Ana", pushName: "Ana", phone_number: "123456789", lid, data: { xp: 42 } };
};
contactDb.setUser = (sender, patch) => writes.push({ sender, patch });
for (const [i, pushName] of ["Ana", "Ana", "Eva", "Eva"].entries()) {
  const message = { ...shared, pushName, key: { ...shared.key, id: "contact" + i } };
  await handleMessage(sockets[0], message, "SUB", null, [], { ...opts, db: contactDb });
  flushPendingContacts(contactDb);
}
assert.equal(reads, 1);
assert.deepEqual(writes, [{
  sender: pn,
  patch: { jid: pn, lid, username: "Eva", pushName: "Eva", phone_number: "123456789" },
}]);
// El cambio de nombre pendiente debe respetar el saldo más reciente.
const rename = { ...shared, pushName: "Luz", key: { ...shared.key, id: "rename" } };
await handleMessage(sockets[0], rename, "SUB", null, [], opts);
db.setUser(pn, { coins: 4321, bank: 98765 });
flushPendingContacts(db);
const { default: Database } = await import("better-sqlite3");
const sql = new Database(join(sandbox, "Aura.db"), { readonly: true });
assert.deepEqual(
  sql.prepare("SELECT username, coins, bank FROM users WHERE jid = ?").get(pn),
  { username: "Luz", coins: 4321, bank: 98765 },
);
sql.close();
console.log("OK: 245 sockets, permisos, ranking y deduplicación");
process.exit(0);
