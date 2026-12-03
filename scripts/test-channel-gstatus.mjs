import assert from "node:assert/strict";
import test from "node:test";
import command, { handleChannelStatus } from "../cmd/group/gstatus.ts";

const channel = "120363000000000001@newsletter";
let seq = 0;
const message = (body, extra = {}) => ({
  key: { remoteJid: channel, id: String(++seq), fromMe: false },
  messageTimestamp: Math.floor(Date.now() / 1000),
  message: { conversation: body },
  ...extra,
});
const fake = (role = "ADMIN") => {
  const sent = [];
  const sock = {
    newsletterMetadata: async () => ({ viewer_metadata: { role } }),
    sendMessage: async (jid, content) => {
      sent.push({ jid, content });
      return { key: { id: "sent" } };
    },
  };
  return { sock, sent };
};

test("gstatus publica texto en el canal de origen, sin groupStatus", async () => {
  const { sock, sent } = fake();
  await handleChannelStatus(sock, message("$gstatus Hola canal"), ["$"]);
  assert.deepEqual(sent, [{ jid: channel, content: { text: "Hola canal" } }]);
});
test("alias, permiso OWNER y color de grupo sin wrapper", async () => {
  const { sock, sent } = fake("OWNER");
  await handleChannelStatus(sock, message("$swgc rojo|Hola"), ["$"]);
  assert.deepEqual(sent, [{ jid: channel, content: { text: "Hola" } }]);
});
test("no publica con un socket seguidor ni ejecuta otros comandos", async () => {
  const { sock, sent } = fake("SUBSCRIBER");
  await handleChannelStatus(sock, message("$gstatus privado"), ["$"]);
  const admin = fake();
  await handleChannelStatus(admin.sock, message("$eval 1"), ["$"]);
  assert.equal(sent.length + admin.sent.length, 0);
});
test("deduplicación entre sockets, comandos viejos y grupos intactos", async () => {
  const a = fake();
  const b = fake();
  const msg = message("$statusgrupo Una vez");
  await Promise.all([handleChannelStatus(a.sock, msg, ["$"]), handleChannelStatus(b.sock, msg, ["$"])]);
  await handleChannelStatus(a.sock, message("$gstatus anterior", { messageTimestamp: 1 }), ["$"]);
  await handleChannelStatus(a.sock, message("$gstatus otro", { key: { remoteJid: "1@g.us", id: "group" } }), ["$"]);
  assert.equal(a.sent.length + b.sent.length, 1);
  assert.equal(command.groupOnly, true);
});
test("texto citado y alias deshabilitado", async () => {
  const { sock, sent } = fake();
  await handleChannelStatus(sock, message("", { message: { extendedTextMessage: {
    text: "$gstatus", contextInfo: { quotedMessage: { conversation: "Texto citado" } }
  } } }), ["$"]);
  await handleChannelStatus(sock, message("$gstatus no disponible"), ["$"], () => false);
  assert.deepEqual(sent, [{ jid: channel, content: { text: "Texto citado" } }]);
});
