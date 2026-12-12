import test from "node:test";
import assert from "node:assert/strict";
import { positiveCoins,walletMove } from "../core/economyAmounts.ts";
test("strict integer amount rejects ambiguous input",()=>{
  for(const input of ["1.5","1e3","12abc","-1","+1","0","",null,Infinity,"9007199254740992"]) assert.equal(positiveCoins(input),0);
  assert.equal(positiveCoins("50000"),50000);
});
test("wallet move conserves funds and rejects invalid or overflowing balances",()=>{
  assert.deepEqual(walletMove(100000,10000,50000),{source:50000,destination:60000});
  assert.equal(walletMove(10,100,11),null);
  assert.equal(walletMove(10,Number.MAX_SAFE_INTEGER,1),null);
  assert.equal(walletMove(-1,100,1),null);
  assert.equal(walletMove(100,20,0),null);
});
