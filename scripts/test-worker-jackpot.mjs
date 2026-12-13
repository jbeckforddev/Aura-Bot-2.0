import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { WORKERS, JACKPOT_CHANCE, readWorkers, newWorker, enableWorkerJackpots, jackpotMultiplier, interval, settleWorkers, improveWorker } from "../core/workerEconomy.ts";
import { planWorkerNotices } from "../core/workerNoticePlan.ts";
const now=1000000000,seed="f".repeat(64);
function winning(kind){
  const w=newWorker(kind,now);w.jackpotSeed=seed;
  for(let i=0;i<100000;i++){
    w.jackpotCycle=i;
    if(jackpotMultiplier(kind,w,0)>1)return w;
  }
  throw Error("No deterministic winning ordinal");
}
test("HMAC uses exact threshold and only 3, 4 or 5 on a winning cycle",()=>{
  const w=newWorker("minero",now);w.jackpotSeed=seed;
  let count=0;
  for(let i=0;i<10000;i++){
    const d=createHmac("sha256",seed).update("aura-worker-jackpot-v1:minero:"+i).digest();
    const expected=d.readUInt32BE(0)/4294967296<JACKPOT_CHANCE?3+Math.floor(d.readUInt32BE(4)/4294967296*3):1;
    assert.equal(jackpotMultiplier("minero",w,i),expected);
    if(expected>1)count++;
  }
  assert.ok(count>0);
});
test("all professions: notice and payout agree, stable on restart and speed upgrades",()=>{
  for(const [kind,unit,key] of [["minero",4800,"coins"],["hacker",72,"xp"],["explorador",1,"tickets"]]){
    const s=readWorkers(null),w=winning(kind);s.roster[kind]=w;
    const m=jackpotMultiplier(kind,w,0),at=w.next,snapshot=JSON.stringify(s);
    const p=planWorkerNotices(s,at);
    assert.equal(p.notices[0].amount,unit*m);assert.equal(p.notices[0].jackpot,unit*(m-1));
    assert.equal(JSON.stringify(s),snapshot);assert.equal(planWorkerNotices(s,at,p.marks).notices.length,0);
    const restored=readWorkers(JSON.parse(snapshot)),paid=settleWorkers(restored,at);
    assert.equal(paid[key],unit*m);assert.equal(paid.jackpots[0].bonus,unit*(m-1));
    assert.equal(settleWorkers(restored,at)[key],0);
    improveWorker(kind,w,"velocidad",now);assert.equal(jackpotMultiplier(kind,w,0),m);
  }
});
test("seed is persistent, unseeded cycles preserve old rewards, old cycles cannot reroll",()=>{
  const s=readWorkers(null);s.roster.minero=newWorker("minero",now);
  assert.equal(settleWorkers(s,s.roster.minero.next).coins,4800);
  enableWorkerJackpots(s);const snapshot=JSON.stringify(s);enableWorkerJackpots(s);
  assert.equal(JSON.stringify(s),snapshot);assert.equal(readWorkers(JSON.parse(snapshot)).roster.minero.jackpotSeed,s.roster.minero.jackpotSeed);
  s.roster.minero=winning("minero");const w=s.roster.minero,at=w.next+100*interval("minero",w),before=w.jackpotCycle;
  const p=planWorkerNotices(s,at);assert.equal(p.due,null);assert.equal(settleWorkers(s,at).coins,p.notices[0].available);assert.equal(w.jackpotCycle,before+101);
});
test("jackpot respects reserved pass and material capacity",()=>{
  const s=readWorkers({tickets:13});s.roster.explorador=winning("explorador");
  const p=planWorkerNotices(s,s.roster.explorador.next);assert.equal(p.notices[0].amount,2);assert.equal(p.notices[0].jackpot,1);
  assert.equal(settleWorkers(s,s.roster.explorador.next).tickets,2);assert.equal(s.tickets,15);
  const r=readWorkers({tickets:14,pending:{token:"x",group:"g",until:now+10000}});r.roster.explorador=winning("explorador");
  assert.equal(planWorkerNotices(r,r.roster.explorador.next).notices.length,0);
  const m=readWorkers({materials:Number.MAX_SAFE_INTEGER-9});m.roster.recolector=winning("recolector");delete m.roster.recolector.findMode;
  const paid=settleWorkers(m,m.roster.recolector.next);assert.equal(paid.materials,9);assert.equal(paid.jackpots[0].bonus,1);
});

test("collector jackpot queues three to five distinct card slots, not materials or passes",()=>{
  const s=readWorkers({materials:17});const w=winning("recolector");s.roster.recolector=w;
  const m=jackpotMultiplier("recolector",w,0);
  assert.equal(planWorkerNotices(s,w.next).notices.length,0);
  const payout=settleWorkers(s,w.next,true);
  assert.equal(payout.characters,m);assert.equal(payout.materials,0);assert.equal(s.materials,17);
  assert.equal(s.finds[0].count,m);assert.equal(s.finds[0].jackpot,true);
  assert.deepEqual(readWorkers(JSON.parse(JSON.stringify(s))).finds,s.finds);
});
