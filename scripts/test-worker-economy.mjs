import test from "node:test";
import assert from "node:assert/strict";
import { WORKERS, readWorkers, newWorker, interval, settleWorkers, improveWorker, upgradeCost, levelCost, levelUpWorker, workerReward, MAX_LEVEL, CYCLE_VERSION, SPEED_REDUCTIONS, MAX_CYCLES, MAX_TICKETS, workerDrawAllowed, reservePass, recoverPass, RESERVATION_MS } from "../core/workerEconomy.ts";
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
  const s=readWorkers({tickets:MAX_TICKETS-1,roster:{bad:{next:2}}});
  s.roster.explorador=newWorker("explorador",now);
  const due=s.roster.explorador.next+interval("explorador",s.roster.explorador)*100;
  const result=settleWorkers(s,due);
  assert.equal(result.coins,0);assert.equal(result.xp,0);assert.equal(result.materials,0);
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
  const now=1000000000,s=readWorkers({tickets:MAX_TICKETS});
  reservePass(s,"one","group",now);
  s.roster.explorador=newWorker("explorador",now);
  const due=s.roster.explorador.next;
  assert.equal(settleWorkers(s,due).tickets,0);
  assert.equal(recoverPass(s,due,()=>false),true);
  assert.equal(s.tickets,MAX_TICKETS);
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

test("general level is independent of each upgrade and does not reset next payment",()=>{
  for(const kind of Object.keys(WORKERS)){
    const now=1000000000,w=newWorker(kind,now),due=w.next;
    assert.equal(w.level,1);
    assert.equal(levelCost(kind,w),WORKERS[kind].cost);
    const base=workerReward(kind,w);
    levelUpWorker(w);
    assert.equal(w.level,2);assert.equal(w.next,due);
    assert.deepEqual([w.velocidad,w.produccion,w.seguridad],[0,0,0]);
    assert.equal(levelCost(kind,w),WORKERS[kind].cost*2);
    const key={minero:"coins",hacker:"xp",recolector:"characters",explorador:"tickets"}[kind];
    assert.ok(workerReward(kind,w)[key]>=base[key]);
    if(kind==="minero"||kind==="hacker")assert.ok(workerReward(kind,w)[key]>base[key]);
    improveWorker(kind,w,"produccion",now);assert.equal(w.level,2);
    assert.equal(w.produccion,1);
    while(w.level<MAX_LEVEL)levelUpWorker(w);
    assert.throws(()=>levelUpWorker(w));
  }
});
test("legacy displayed level and upgrades are preserved across migration and restart",()=>{
  const old={roster:{minero:{velocidad:2,produccion:4,seguridad:1,next:1000000000}},tickets:2,lastRedeem:0};
  const s=readWorkers(old),w=s.roster.minero;
  assert.equal(w.level,3);assert.equal(w.next,old.roster.minero.next);
  assert.deepEqual([w.velocidad,w.produccion,w.seguridad],[2,4,1]);
  levelUpWorker(w);
  assert.deepEqual(readWorkers(JSON.parse(JSON.stringify(s))),s);
});
test("minero rewards at level two and settlement are correct",()=>{
  const s=readWorkers(null);const w=newWorker("minero",1000000000);s.roster.minero=w;
  levelUpWorker(w);
  assert.deepEqual(workerReward("minero",w),{coins:5760,xp:0,materials:0,tickets:0});
  assert.deepEqual(settleWorkers(s,w.next),{coins:5760,xp:0,tickets:0,materials:0});
});

test("long cycles stay significant even with maximum speed",()=>{
  const expected={minero:[1440,480],hacker:[1800,720],recolector:[900,360],explorador:[2400,960]};
  for(const kind of Object.keys(WORKERS)){
    const w=newWorker(kind,1000000000);
    assert.equal(interval(kind,w),expected[kind][0]*60000);
    w.velocidad=5;
    assert.equal(interval(kind,w),expected[kind][1]*60000);
    assert.equal(w.cycleVersion,CYCLE_VERSION);
  }
});
test("migration preserves remaining progress and happens only once",()=>{
  const now=1000000000;
  const state=readWorkers({roster:{minero:{level:2,velocidad:0,produccion:0,seguridad:0,next:now+90*60000}}});
  assert.deepEqual(settleWorkers(state,now),{coins:0,xp:0,tickets:0,materials:0});
  assert.equal(state.roster.minero.next,now+720*60000);
  assert.equal(state.roster.minero.cycleVersion,CYCLE_VERSION);
  const restored=readWorkers(JSON.parse(JSON.stringify(state)));
  settleWorkers(restored,now+60000);
  assert.equal(restored.roster.minero.next,state.roster.minero.next);
});
test("migration pays completed legacy cycles exactly once",()=>{
  const now=1000000000;
  const state=readWorkers({roster:{minero:{level:1,velocidad:0,produccion:0,seguridad:0,next:now-180*60000}}});
  assert.equal(settleWorkers(state,now).coins,9600);
  assert.equal(state.roster.minero.next,now+1440*60000);
  assert.equal(settleWorkers(state,now).coins,0);
});

test("all five speed reductions are significant but have diminishing returns",()=>{
  const w=newWorker("minero",1000000000);
  assert.deepEqual(SPEED_REDUCTIONS,[0,14,28,42,51,60]);
  for(let i=0;i<=5;i++){
    w.velocidad=i;
    assert.equal(interval("minero",w),i===5?480*60000:1440*60000*(100-SPEED_REDUCTIONS[i])/100);
  }
});
test("v2 migration preserves fractional progress, payouts and does not repeat",()=>{
  const now=1000000000;
  const s=readWorkers({roster:{minero:{level:2,velocidad:3,produccion:0,seguridad:0,next:now+720*60000*.82/2,cycleVersion:2}}});
  assert.equal(settleWorkers(s,now).coins,0);
  assert.equal(s.roster.minero.next,now+1440*60000*.58/2);
  assert.equal(s.roster.minero.cycleVersion,CYCLE_VERSION);
  const due=s.roster.minero.next;
  assert.equal(settleWorkers(readWorkers(JSON.parse(JSON.stringify(s))),now+60000).coins,0);
  assert.equal(s.roster.minero.next,due);
  assert.equal(settleWorkers(s,due).coins,5760);
  assert.equal(settleWorkers(s,due).coins,0);
});


test("exclusive rewards at every upgrade and level; no cross rewards",()=>{
  const keys={minero:"coins",hacker:"xp",recolector:"characters",explorador:"tickets"};
  for(const kind of Object.keys(WORKERS))for(let level=1;level<=MAX_LEVEL;level++)for(let p=0;p<=5;p++)for(let s=0;s<=5;s++){
    const w=newWorker(kind,1000000000);Object.assign(w,{level,produccion:p,seguridad:s});
    const r=workerReward(kind,w);
    for(const [key,value] of Object.entries(r))assert.ok(key===keys[kind]?value>0:value===0);
  }
});
test("all four workers settle independently; materials survive restart and cannot be collected twice",()=>{
  const now=1000000000,s=readWorkers({materials:16});
  for(const kind of Object.keys(WORKERS))s.roster[kind]=newWorker(kind,now);
  const due=now+2400*60000;
  assert.deepEqual(settleWorkers(s,due),{coins:4800,xp:72,tickets:1,materials:0,characters:2});
  assert.equal(s.finds.length,2);
  assert.equal(s.materials,16);
  const restored=readWorkers(JSON.parse(JSON.stringify(s)));
  assert.equal(restored.materials,16);
  assert.deepEqual(restored.finds,s.finds);
  assert.deepEqual(settleWorkers(restored,due),{coins:0,xp:0,tickets:0,materials:0});
  assert.equal(readWorkers({materials:-1}).materials,0);
});
test("explorer improved reward respects inventory cap",()=>{
  const now=1000000000,s=readWorkers({tickets:MAX_TICKETS-1});
  const w=newWorker("explorador",now);Object.assign(w,{level:10,produccion:5,seguridad:5});s.roster.explorador=w;
  assert.equal(workerReward("explorador",w).tickets,15);
  assert.equal(settleWorkers(s,w.next).tickets,1);assert.equal(s.tickets,MAX_TICKETS);
});


test("character discovery replaces materials; other initial/max rewards and intervals preserved",()=>{
  const expected={minero:[4800,113400,480,"coins"],hacker:[72,1701,720,"xp"],recolector:[1,1,360,"characters"],explorador:[1,15,960,"tickets"]};
  for(const kind of Object.keys(WORKERS)){
    const w=newWorker(kind,1000000000),[initial,max,minutes,key]=expected[kind];
    assert.equal(workerReward(kind,w)[key],initial);
    Object.assign(w,{level:10,velocidad:5,produccion:5,seguridad:5});
    assert.equal(workerReward(kind,w)[key],max);
    assert.equal(interval(kind,w),minutes*60000);
  }
});
test("v3 max speed miner migrates remaining cycle once without duplicating payments",()=>{
  const now=1000000000,s=readWorkers({roster:{minero:{level:10,velocidad:5,produccion:5,seguridad:5,next:now+288*60000,cycleVersion:3}}});
  assert.equal(settleWorkers(s,now).coins,0);
  assert.equal(s.roster.minero.next,now+240*60000);
  assert.equal(s.roster.minero.cycleVersion,CYCLE_VERSION);
  const due=s.roster.minero.next;
  assert.equal(settleWorkers(s,due).coins,113400);
  assert.equal(settleWorkers(s,due).coins,0);
});

test("v5 separates simultaneous hires at every common speed rank",()=>{
  const now=1000000000;
  for(let speed=0;speed<=5;speed++){
    const periods=Object.keys(WORKERS).map(kind=>interval(kind,{...newWorker(kind,now),velocidad:speed}));
    assert.equal(new Set(periods).size,4);
    assert.ok(periods[2]<periods[0]&&periods[0]<periods[1]&&periods[1]<periods[3]);
  }
});
test("v4 migration preserves accrued payments, fractional progress",()=>{
  const now=1000000000,minute=60000;
  const state=readWorkers({roster:{hacker:{level:10,velocidad:5,produccion:5,seguridad:5,next:now-240*minute,cycleVersion:4}}});
  const w=state.roster.hacker;
  assert.equal(settleWorkers(state,now).xp,1701);
  assert.equal(w.next,now+360*minute);
  assert.equal(w.cycleVersion,CYCLE_VERSION);
  assert.equal(settleWorkers(state,now).xp,0);
  assert.equal(settleWorkers(state,w.next).xp,1701);
  const recolector=readWorkers({roster:{recolector:{level:1,velocidad:5,produccion:0,seguridad:0,next:now+192*minute,cycleVersion:4}}});
  assert.equal(settleWorkers(recolector,now).materials,0);
  assert.equal(recolector.roster.recolector.next,now+180*minute);
});
test("v3 and v4 retain their distinct original miner intervals",()=>{
  const now=1000000000,minute=60000;
  for(const [version,half] of [[3,288],[4,240]]){
    const state=readWorkers({roster:{minero:{level:1,velocidad:5,produccion:0,seguridad:0,next:now+half*minute,cycleVersion:version}}});
    settleWorkers(state,now);
    assert.equal(state.roster.minero.next,now+240*minute);
  }
});

test("legacy collector pays overdue materials once, preserves materials and switches to characters",()=>{
  const now=1000000000,s=readWorkers({materials:20,roster:{recolector:{level:1,velocidad:0,produccion:0,seguridad:0,next:now,cycleVersion:5}}});
  assert.equal(settleWorkers(s,now).materials,8);
  assert.equal(s.materials,28);assert.equal(s.roster.recolector.findMode,true);
  assert.equal(settleWorkers(s,now).materials,0);
  const due=s.roster.recolector.next;
  assert.equal(settleWorkers(s,due).characters,1);
  assert.equal(s.materials,28);
  const restored=readWorkers(JSON.parse(JSON.stringify(s)));
  assert.deepEqual(restored.finds,s.finds);
  assert.equal(settleWorkers(restored,due).characters,undefined);
});
test("collector-only settlement leaves other workers and payouts untouched; queue survives restart",()=>{
  const now=1000000000,s=readWorkers(null);
  s.roster.minero=newWorker("minero",now);s.roster.recolector=newWorker("recolector",now);
  const before=s.roster.minero.next,at=now+100*86400000;
  const paid=settleWorkers(s,at,true);
  assert.equal(paid.coins,0);assert.equal(s.roster.minero.next,before);
  assert.equal(paid.characters,MAX_CYCLES);assert.equal(s.finds.length,MAX_CYCLES);
  assert.equal(new Set(s.finds.map(f=>f.id)).size,MAX_CYCLES);
  const restored=readWorkers(JSON.parse(JSON.stringify(s)));
  assert.deepEqual(restored.finds,s.finds);
  const next=restored.roster.recolector.next;
  assert.equal(settleWorkers(restored,next,true).characters,undefined);
  assert.equal(restored.roster.recolector.next,next);
  restored.finds.shift();
  assert.equal(settleWorkers(restored,next,true).characters,1);
  assert.equal(restored.finds.length,MAX_CYCLES);
});
