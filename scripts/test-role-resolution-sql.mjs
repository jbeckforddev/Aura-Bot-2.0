import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { stripTypeScriptTypes } from "node:module";
import { readFileSync } from "node:fs";
import {
  consumeOwnerRoleConfirmation,
  requestOwnerRoleConfirmation,
} from "../core/ownerRoleConfirmation.ts";

const source = readFileSync(new URL("../database/AuraDB.ts", import.meta.url), "utf8");
const start = source.indexOf("function getUserRows(");
const end = source.indexOf("\nfunction rankingUsername", start);
assert.ok(start >= 0 && end > start, "No se encontró el resolver real de usuarios en AuraDB");
const resolverSource = stripTypeScriptTypes(source.slice(start, end));

function createResolver(rows) {
  const sql = new DatabaseSync(":memory:");
  sql.exec("CREATE TABLE users (jid TEXT PRIMARY KEY, lid TEXT, role TEXT NOT NULL DEFAULT 'user');");
  const insert = sql.prepare("INSERT INTO users(jid,lid,role) VALUES(?,?,?)");
  for (const row of rows) insert.run(row.jid, row.lid, row.role);
  const db = { prepare: (query) => sql.prepare(query) };
  const stmts = { getUser: sql.prepare("SELECT rowid AS userRowId,* FROM users WHERE jid = ?") };
  const cache = new Map();
  const normalizeJid = (value) => String(value ?? "").split("@")[0];
  const resolve = new Function("db_instance", "normalizeJid", "stmts", "userStmtCache", resolverSource + "\nreturn { getUserRows, getUserRow };")(db, normalizeJid, stmts, cache);
  return { sql, ...resolve };
}

test("un LID antiguo con rango mod no convierte en moderador al JID que es VIP", (t) => {
  const r = createResolver([
    { jid: "5215550000000@s.whatsapp.net", lid: "777000111222@lid", role: "premium" },
    { jid: null, lid: "777000111222@lid", role: "mod" },
  ]);
  t.after(() => r.sql.close());
  assert.equal(r.getUserRow("5215550000000@s.whatsapp.net", "777000111222@lid").role, "premium");
  assert.equal(r.getUserRow("777000111222@lid").role, "premium");
});

test("si no existe fila JID, resuelve el rol de la fila LID vinculada", (t) => {
  const r = createResolver([{ jid: null, lid: "777000111222@lid", role: "coowner" }]);
  t.after(() => r.sql.close());
  assert.equal(r.getUserRow("5215550000000@s.whatsapp.net", "777000111222@lid").role, "coowner");
});

test("las comprobaciones de rango usan una sola fila canónica y no agregan roles", () => {
  const hasRoles = source.slice(source.indexOf("  hasRoles("), source.indexOf("  setRole(")).replace("users.some()", "");
  assert.match(hasRoles, /const user = getUserRow\(jid, lid\)/);
  assert.doesNotMatch(hasRoles, /getUserRows\s*\(|\.some\s*\(/);
});

test("VIP conserva premium y no satisface el permiso mod", () => {
  const start = source.indexOf("function hasRoleLevel(");
  const end = source.indexOf("\n\nconst groupColumns", start);
  assert.ok(start >= 0 && end > start);
  const helper = stripTypeScriptTypes(source.slice(start, end));
  const hasRoleLevel = new Function("hierarchy", helper + "\nreturn hasRoleLevel;")(["user", "premium", "mod", "coowner", "owner"]);
  assert.equal(hasRoleLevel("premium", "premium"), true);
  assert.equal(hasRoleLevel("premium", "mod"), false);
  assert.equal(hasRoleLevel("mod", "mod"), true);
  const handler = readFileSync(new URL("../handler.ts", import.meta.url), "utf8");
  assert.match(handler, /const isMod = isOwner \|\| isCoOwner \|\| senderRoles\.mod/);
  assert.match(handler, /const isPremium = isMod \|\| senderRoles\.premium/);
});

test("update y restart solo permiten Owner global y Co-Owner", () => {
  const update = readFileSync(new URL("../cmd/system/fix.ts", import.meta.url), "utf8");
  const restart = readFileSync(new URL("../cmd/system/restart.ts", import.meta.url), "utf8");
  for (const command of [update, restart]) assert.match(command, /ctx\.isOwner !== true && ctx\.isCoOwner !== true/);
  assert.match(update, /modOnly:\s*false/);
  assert.match(restart, /ownerOnly:\s*false/);
});

test("setrole exige Owner principal y confirmación para asignar Owner", () => {
  const command = readFileSync(new URL("../cmd/system/setUserRole.ts", import.meta.url), "utf8");
  assert.match(command, /if \(!isGlobalOwner && !isGlobalCoOwner\)/);
  assert.match(command, /role === "owner" && !isPrimaryOwner/);
  assert.match(command, /¿ESTÁS SEGURO DE DAR ACCESO COMPLETO A ESTE USUARIO/);
  assert.match(command, /function auraRoleConfirm/);
  assert.match(command, /auraRoleConfirm\(/);
  assert.match(command, /CONFIRMACIÓN DE SEGURIDAD/);
  assert.match(command, /toLowerCase\(\) !== "confirmar"/);
  assert.match(command, /requestOwnerRoleConfirmation\(confirmationActor, target\)/);
  assert.match(command, /consumeOwnerRoleConfirmation\(confirmationActor, target\)/);
  assert.match(command, /setrole coowner/);
  assert.match(command, /setrole mod/);
  assert.match(command, /addvip/);
  assert.match(command, /No puedes modificar tu propio rango/);
});

test("el Owner principal recupera admin con una interacción y ante una degradación manual", () => {
  const handler = readFileSync(new URL("../handler.ts", import.meta.url), "utf8");
  assert.match(handler, /isSupremeOwner && isBotAdmin && !isAdmin/);
  assert.match(handler, /groupParticipantsUpdate\(from, \[ownerParticipantJid\], "promote"\)/);
  for (const file of ["MainBotManager.ts", "subbotManager.ts", "premBotManager.ts"]) {
    const manager = readFileSync(new URL("../connection/" + file, import.meta.url), "utf8");
    assert.match(manager, /action === "demote"/);
    assert.match(manager, /isSupremeOwnerIdentity/);
    assert.match(manager, /groupParticipantsUpdate\(id, \[participantId\], "promote"\)/);
  }
});

test("la confirmación de Owner es temporal, individual y de un solo uso", () => {
  const actor = "owner-confirmation-test";
  const target = "5215551234567@s.whatsapp.net";
  assert.equal(consumeOwnerRoleConfirmation(actor, target, 1_000), false);
  assert.equal(requestOwnerRoleConfirmation(actor, target, 1_000), true);
  assert.equal(consumeOwnerRoleConfirmation("otro-owner", target, 2_000), false);
  assert.equal(consumeOwnerRoleConfirmation(actor, "5215557654321@s.whatsapp.net", 2_000), false);
  assert.equal(consumeOwnerRoleConfirmation(actor, target, 2_000), true);
  assert.equal(consumeOwnerRoleConfirmation(actor, target, 2_001), false);
  assert.equal(requestOwnerRoleConfirmation(actor, target, 3_000), true);
  assert.equal(consumeOwnerRoleConfirmation(actor, target, 63_000), false);
});
