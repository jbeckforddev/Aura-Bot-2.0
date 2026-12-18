import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("addcoins command is removed from the repository", () => {
  assert.equal(existsSync(new URL("../cmd/economy/addcoins.ts", import.meta.url)), false);
});

test("handler grants global-owner capability only to resetcoins", () => {
  const handler = read("../handler.ts");
  assert.match(handler, /canGrantGlobalCoins:\s*cmdName === "resetcoins" && canGrantGlobalCoins\(senderRoles\.owner\)/);
});

test("resetcoins is guarded by the current global database owner role before mutation", () => {
  const command = read("../cmd/economy/resetcoins.ts");
  const guard = command.indexOf("if (ctx.canGrantGlobalCoins !== true)");
  const mutation = command.indexOf("saveEconomy(ctx, jid");
  assert.ok(guard >= 0 && mutation > guard);
  assert.match(command, /ownerOnly:\s*true/);
  assert.match(command, /INITIAL_POCKET = 100_000/);
  assert.match(command, /INITIAL_BANK = 10_000/);
  assert.match(command, /CONFIRM_TTL_MS = 60_000/);
});

test("delcoins keeps only its own command name and does not alias resetcoins", () => {
  const command = read("../cmd/economy/Delcoins.ts");
  assert.match(command, /name:\s*\["delcoins"\]/);
  assert.doesNotMatch(command, /name:\s*\[[^\]]*resetcoins/);
});
