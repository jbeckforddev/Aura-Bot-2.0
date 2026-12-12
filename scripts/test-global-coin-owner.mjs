import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canGrantGlobalCoins } from "../core/globalCoinOwnerPolicy.ts";

const registry=[
  {role:"owner",jid:"12345678901@s.whatsapp.net",lid:"123456789012345@lid"},
  {role:"owner",jid:null,lid:"456789012345678@lid"},
  {role:"coowner",jid:"22222222222@s.whatsapp.net"},
  {role:"premium",jid:"33333333333@s.whatsapp.net"}
];
test("configured global owner with live owner role can grant via JID or LID",()=>{
  for(const id of ["12345678901@s.whatsapp.net","12345678901:2@s.whatsapp.net","123456789012345@lid","456789012345678@lid"]) assert.equal(canGrantGlobalCoins(true,[id],registry),true);
});
test("socket owner, dynamically assigned owner, coowner and other roles denied",()=>{
  for(const id of ["99999999999@s.whatsapp.net","22222222222@s.whatsapp.net","33333333333@s.whatsapp.net","88888888888@lid"]) assert.equal(canGrantGlobalCoins(true,[id],registry),false);
});
test("configured owner without live role and absent registry denied",()=>{
  assert.equal(canGrantGlobalCoins(false,[registry[0].jid],registry),false);
  assert.equal(canGrantGlobalCoins(undefined,[registry[0].jid],registry),false);
  assert.equal(canGrantGlobalCoins(true,[registry[0].jid],undefined),false);
});
test("phone and LID identities never share a numeric namespace",()=>{
  for(const id of ["12345678901@lid","123456789012345@s.whatsapp.net","12345678901","12345678901@g.us"]) assert.equal(canGrantGlobalCoins(true,[id],registry),false);
});
test("handler supplies dedicated permission and addcoins requires it before any mutation",()=>{
  const handler=readFileSync(new URL("../handler.ts",import.meta.url),"utf8");
  const command=readFileSync(new URL("../cmd/economy/addcoins.ts",import.meta.url),"utf8");
  assert.match(handler,/canGrantGlobalCoins:\s*cmdName === "addcoins" && canGrantGlobalCoins\(senderRoles\.owner,\[sender,rawSenderLid\],globalThis\.DEFAULT_USER_ROLES\)/);
  const guard=command.indexOf("if (ctx.canGrantGlobalCoins !== true || !ctx.isOwner || !ctx.isGroup)");
  assert.ok(guard>=0&&guard<command.indexOf("balance = withEconomyTransaction"));
  assert.match(command,/ownerOnly:\s*true/);
});
