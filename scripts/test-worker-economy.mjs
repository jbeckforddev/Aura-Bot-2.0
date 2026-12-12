import test from "node:test";
import assert from "node:assert/strict";
import { WORKERS, readWorkers, newWorker, interval, settleWorkers, improveWorker, upgradeCost, MAX_CYCLES, MAX_TICKETS, workerDrawAllowed } from "../core/workerEconomy.ts";
test("payout once; multiple sockets observe same stored next timestamp",()=>{
  const now=1000000000;
  const s=readWorkers(null);s.roster.minero=newWorker("minero",now);
  assert.equal(settleWorkers(s,now).coins,0);
  const due=s.roster.minero.next;
  assert.equal(settleWorkers(s,due).coins,4800);
  assert.equal(settleWorkers(readWorkers(JSON.parse(JSON.stringify(s))),due).coins,0);
});
test("catch-up bounded; explorer ticket cap; invalid state ignored",()=>{
  const now=1000000000;
  const s=readWorkers({tickets:4,roster:{bad:{next:2}}});
  s.roster.explorador=newWorker("explorador",now);
  const due=s.roster.explorador.next+interval("explorador",s.roster.explorador)*100;
  const result=settleWorkers(s,due);
  assert.equal(result.coins,1200*MAX_CYCLES);
  assert.equal(result.tickets,1);assert.equal(s.tickets,MAX_TICKETS);
  assert.ok(s.roster.explorador.next>due);
});
test("upgrades cap at five, cost increases, speed preserves progress",()=>{
  const now=1000000000,w=newWorker("hacker",now);
  const halfway=now+interval("hacker",w)/2;
  const first=upgradeCost("hacker",w,"velocidad");
  improveWorker("hacker",w,"velocidad",halfway);
  assert.equal(w.next-halfway,interval("hacker",w)/2);
  assert.equal(upgradeCost("hacker",w,"velocidad"),first*2);
  for(let i=1;i<5;i++) improveWorker("hacker",w,"velocidad",halfway);
  assert.throws(()=>improveWorker("hacker",w,"velocidad",halfway));
});

test("worker cannot bypass group restrictions on roll or claim",()=>{
  const names=["rw","rollwaifu","claim","c"];
  assert.equal(workerDrawAllowed([".RollWaifu"],[],names),false);
  assert.equal(workerDrawAllowed(["c"],[],names),false);
  assert.equal(workerDrawAllowed([],["GACHA"],names),false);
  assert.equal(workerDrawAllowed(["ping"],["nsfw"],names),true);
});
