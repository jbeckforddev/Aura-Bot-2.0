import test from "node:test";
import assert from "node:assert/strict";
import {readWorkers,newWorker,settleWorkers,automaticDrawDecision,markFreeDraw,reservePass,recoverPass} from "../core/workerEconomy.ts";
const now=1000000000,group="100@g.us",other="200@g.us",cooldown=600000;
test("selective settlement does not advance other workers; repeated settlement is idempotent",()=>{
 const s=readWorkers(null);for(const k of ["minero","hacker","recolector","explorador"]){s.roster[k]=newWorker(k,now);s.roster[k].next=now;}
 const first=settleWorkers(s,now,false,["minero"]);assert.equal(first.coins,4800);assert.equal(first.xp,0);assert.equal(first.tickets,0);assert.equal(s.roster.hacker.next,now);
 assert.equal(settleWorkers(s,now,false,["minero"]).coins,0);
 assert.ok(settleWorkers(s,now,false,["hacker"]).xp>0);
 assert.equal(settleWorkers(s,now,false,["hacker"]).xp,0);
 assert.equal(settleWorkers(s,now,false,["explorador"]).tickets,1);
 assert.equal(s.roster.recolector.next,now);
});
test("free draw first, paid draws preserve normal timer across persistence and groups",()=>{
 const s=readWorkers({tickets:3});
 assert.equal(automaticDrawDecision(s,group,now,cooldown,true).kind,"free");
 markFreeDraw(s,group,now,cooldown);
 assert.equal(automaticDrawDecision(s,group,now+1000,cooldown,true).kind,"pass");
 assert.equal(reservePass(s,"token",group,now+1000,"u"),true);
 assert.equal(s.tickets,2);assert.equal(automaticDrawDecision(s,group,now+2000,cooldown,true).kind,"wait");
 assert.equal(recoverPass(s,now+2000,()=>true,"token"),false);
 const restored=readWorkers(JSON.parse(JSON.stringify(s)));
 assert.equal(automaticDrawDecision(restored,group,now+2000,cooldown,true).remaining,59000);
 assert.equal(automaticDrawDecision(restored,group,now+61000,cooldown,true).kind,"pass");
 assert.equal(automaticDrawDecision(restored,group,now+61000,cooldown,false).remaining,539000);
 assert.equal(automaticDrawDecision(restored,other,now+61000,cooldown,true).kind,"free");
 assert.equal(automaticDrawDecision(restored,group,now+cooldown,cooldown,true).kind,"free");
 assert.equal(restored.freeDraws[group],now);
 markFreeDraw(restored,other,now+cooldown,cooldown);assert.equal(restored.freeDraws[group],undefined);
});
test("failed pass refunds once and does not reset the free timer",()=>{
 const s=readWorkers({tickets:1});markFreeDraw(s,group,now,cooldown);
 assert.ok(reservePass(s,"fail",group,now+1,"u"));assert.equal(s.tickets,0);
 assert.ok(recoverPass(s,now+2,()=>false,"fail"));assert.equal(s.tickets,1);
 assert.equal(recoverPass(s,now+3,()=>false,"fail"),false);assert.equal(s.tickets,1);assert.equal(s.freeDraws[group],now);
});
