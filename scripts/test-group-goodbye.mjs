import test from "node:test";
import assert from "node:assert/strict";
import setbye from "../cmd/group/setbye.ts";
import testbye from "../cmd/group/testbye.ts";
import sandboxSet from "../test/group/setbye.ts";
import sandboxPreview from "../test/group/testbye.ts";
import { buildGroupWelcome } from "../core/groupWelcome.ts";

function fixture() {
  const groups = new Map([
    ["one@g.us", { welcomeMessage: "Bienvenido @user", goodbye: false, goodbyeMessage: null }],
    ["two@g.us", { goodbye: true, goodbyeMessage: "Otro grupo" }],
  ]);
  let writes = 0;
  const replies = [];
  const ctx = {
    from: "one@g.us", isGroup: true, isAdmin: true, isMod: false, rawText: "", args: [],
    usedPrefix: "$", sender: "123@s.whatsapp.net", groupName: "Aura",
    groupMeta: { subject: "Aura", desc: "Reglas", participants: [{}, {}] },
    db: {
      async getGroup(jid) { return structuredClone(groups.get(jid)); },
      async setGroup(jid, patch) { writes++; groups.set(jid, { ...groups.get(jid), ...patch }); },
    },
    async reply(message) { replies.push(message); return message; },
  };
  return { ctx, groups, replies, writes: () => writes };
}
test("alias y permisos de producción y sandbox", () => {
  assert.deepEqual(setbye.name, ["setbye", "setgoodbye", "setdespedida"]);
  assert.deepEqual(testbye.name, ["testbye", "testgoodbye", "testdespedida"]);
  assert.deepEqual(sandboxSet.name, setbye.name);
  assert.deepEqual(sandboxPreview.name, testbye.name);
  assert.equal(setbye.adminOnly, true);
  assert.equal(testbye.adminOnly, false);
});
test("guardar, verificar, previsualizar y restablecer sin cambiar bienvenida ni activación", async () => {
  const f = fixture();
  await setbye.run(f.ctx);
  assert.match(f.replies.at(-1).text, /setbye reset/);
  assert.equal(f.writes(), 0);
  const template = "Adiós @user de @group\n@desc | @count | {mention} | {group}";
  f.ctx.rawText = template;
  await sandboxSet.run(f.ctx);
  assert.equal(f.groups.get(f.ctx.from).goodbyeMessage, template);
  assert.equal(f.groups.get(f.ctx.from).welcomeMessage, "Bienvenido @user");
  assert.equal(f.groups.get(f.ctx.from).goodbye, false);
  assert.equal(f.groups.get("two@g.us").goodbyeMessage, "Otro grupo");
  f.ctx.isAdmin = false;
  const expected = buildGroupWelcome({ action: "remove", group: f.groups.get(f.ctx.from), metadata: f.ctx.groupMeta, participants: [f.ctx.sender] });
  await sandboxPreview.run(f.ctx);
  assert.deepEqual(f.replies.at(-1), expected);
  assert.equal(expected.text, "Adiós @123 de Aura\nReglas | 2 | @123 | Aura");
  assert.deepEqual(expected.mentions, [f.ctx.sender]);
  f.ctx.args = ["diag"];
  await testbye.run(f.ctx);
  assert.match(f.replies.at(-1).text, /Automática: desactivada/);
  assert.equal(f.writes(), 1);
  f.ctx.rawText = "reset";
  await setbye.run(f.ctx);
  assert.equal(f.writes(), 1);
  f.ctx.isAdmin = true;
  await setbye.run(f.ctx);
  assert.equal(f.groups.get(f.ctx.from).goodbyeMessage, null);
  f.ctx.args = [];
  await testbye.run(f.ctx);
  assert.deepEqual(f.replies.at(-1), buildGroupWelcome({action:"remove",group:f.groups.get(f.ctx.from),metadata:f.ctx.groupMeta,participants:[f.ctx.sender]}));
  assert.equal(f.writes(), 2);
});
test("rechaza privados y verifica persistencia fallida", async () => {
  const f = fixture();
  f.ctx.isGroup = false;
  f.ctx.rawText = "no";
  await setbye.run(f.ctx);
  await testbye.run(f.ctx);
  assert.equal(f.writes(), 0);
  f.ctx.isGroup = true;
  f.ctx.db.setGroup = async () => {};
  await setbye.run(f.ctx);
  assert.match(f.replies.at(-1), /No se confirmó/);
});
