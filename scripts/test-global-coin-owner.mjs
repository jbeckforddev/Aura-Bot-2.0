import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canGrantGlobalCoins } from "../core/globalCoinOwnerPolicy.ts";
test("global owner from configuration or setrole is authorized",()=>{
  assert.equal(canGrantGlobalCoins(true),true);
});
test("socket owner without global owner role and lower roles denied",()=>{
  for(const value of [false,undefined,null,1,"owner","true"]) assert.equal(canGrantGlobalCoins(value),false);
});
test("handler uses global database role, not combined socket owner or configured owner list",()=>{
  const handler=readFileSync(new URL("../handler.ts",import.meta.url),"utf8");
  assert.match(handler,/canGrantGlobalCoins:\s*cmdName === "addcoins" && canGrantGlobalCoins\(senderRoles\.owner\)/);
});
test("addcoins checks authorization before any mutation",()=>{
  const command=readFileSync(new URL("../cmd/economy/addcoins.ts",import.meta.url),"utf8");
  const guard=command.indexOf("if (ctx.canGrantGlobalCoins !== true || !ctx.isOwner || !ctx.isGroup)");
  assert.ok(guard>=0&&guard<command.indexOf("balance = withEconomyTransaction"));
  assert.match(command,/ownerOnly:\s*true/);
});
