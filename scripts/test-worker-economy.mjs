import test from "node:test";
import assert from "node:assert/strict";
import { WORKERS, readWorkers, newWorker, interval, settleWorkers, improveWorker, upgradeCost, MAX_CYCLES, MAX_TICKETS, workerDrawAllowed, reservePass, recoverPass, RESERVATION_MS } from "../core/workerEconomy.ts";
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

test("reservation survives restart and refunds only once after expiry without receipt",()=>{
  const now=1000000000;
  let s=readWorkers({tickets:1});
  assert.equal(reservePass(s,"token","group",now),true);
  assert.equal(reservePass(s,"other","group",now+1),false);
  s=readWorkers(JSON.parse(JSON.stringify(s)));
  assert.equal(recoverPass(s,now+RESERVATION_MS-1,()=>false),false);
  assert.equal(recoverPass(s,now+RESERVATION_MS,()=>false),true);
  assert.equal(s.tickets,1);
  assert.equal(recoverPass(s,now+RESERVATION_MS,()=>false),false);
});
test("durable gacha receipt suppresses refund; stale token cannot refund new reservation",()=>{
  const now=1000000000,s=readWorkers({tickets:2});
  reservePass(s,"one","group",now);s.pending.messageId="wa";
  assert.equal(recoverPass(s,now+RESERVATION_MS,p=>p.messageId==="wa"),false);
  assert.equal(s.tickets,1);assert.equal(s.pending,undefined);
  reservePass(s,"two","group",now+RESERVATION_MS);
  assert.equal(recoverPass(s,now+RESERVATION_MS,()=>false,"one"),false);
  assert.equal(s.tickets,0);
});
test("pending pass occupies one slot and refund preserves cap",()=>{
  const now=1000000000,s=readWorkers({tickets:5});
  reservePass(s,"one","group",now);
  s.roster.explorador=newWorker("explorador",now);
  const due=s.roster.explorador.next;
  assert.equal(settleWorkers(s,due).tickets,0);
  assert.equal(recoverPass(s,due,()=>false),true);
  assert.equal(s.tickets,5);
});

test("receipt identity survives a change in resolved JID",()=>{
  const now=1000000000;
  const state=readWorkers({tickets:1});
  reservePass(state,"one","group",now,"123@lid");
  state.pending.messageId="wa";
  const restored=readWorkers(JSON.parse(JSON.stringify(state)));
  assert.equal(restored.pending.userId,"123@lid");
  assert.equal(recoverPass(restored,now+RESERVATION_MS,p=>p.userId==="123@lid"&&p.messageId==="wa"),false);
  assert.equal(restored.tickets,0);
});
