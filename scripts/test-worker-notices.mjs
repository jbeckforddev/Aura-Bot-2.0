import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readWorkers,newWorker,interval,settleWorkers,MAX_CYCLES,MAX_TICKETS } from "../core/workerEconomy.ts";
import { planWorkerNotices } from "../core/workerNoticePlan.ts";
import { createWorkerNoticeStore } from "../database/workerNotices.ts";
const now=1000000000;
test("notice planning is read-only and matches actual collection across cycles",()=>{
  const s=readWorkers(null);for(const k of ["minero","hacker","recolector","explorador"])s.roster[k]=newWorker(k,now);
  const snapshot=JSON.stringify(s);
  let p=planWorkerNotices(s,now);assert.equal(p.due,s.roster.recolector.next);assert.equal(p.notices.length,0);
  p=planWorkerNotices(s,s.roster.recolector.next,p.marks);assert.equal(p.notices.length,0);
  assert.equal(planWorkerNotices(s,s.roster.recolector.next,p.marks).notices.length,0);
  const far=now+100*86400000;
  const all=planWorkerNotices(s,far);
  assert.equal(all.due,far+5*60000);assert.equal(JSON.stringify(s),snapshot);
  const paid=settleWorkers(readWorkers(JSON.parse(snapshot)),far);
  assert.deepEqual(Object.fromEntries(all.notices.map(n=>[n.kind,n.available])),{minero:paid.coins,hacker:paid.xp,explorador:paid.tickets});
  assert.equal(paid.characters,MAX_CYCLES);
  assert.equal(planWorkerNotices(s,far,all.marks).notices.length,0);
});
test("full pass inventory and reservations suppress false notices",()=>{
  const s=readWorkers({tickets:MAX_TICKETS-1});s.roster.explorador=newWorker("explorador",now);
  s.pending={token:"r",group:"g",until:now+100000};
  assert.equal(planWorkerNotices(s,s.roster.explorador.next).notices.length,0);
  delete s.pending;assert.equal(planWorkerNotices(s,s.roster.explorador.next).notices[0].amount,1);
});
test("SQLite claims survive two connections, collection, opt-out and identity migration",()=>{
  const dir=mkdtempSync(join(tmpdir(),"aura-notice-"));const path=join(dir,"test.db");
  const a=new Database(path),b=new Database(path);
  try{
    const s=readWorkers(null);s.roster.minero=newWorker("minero",now);
    let owner="123@lid";
    const route={recipient:"123@lid",group:"100@g.us",bot:"2@s.whatsapp.net",prefix:"."};
    const lookup=()=>({owner,state:s,identities:["123@lid","1@s.whatsapp.net"],banned:false});
    const one=createWorkerNoticeStore(a,lookup),two=createWorkerNoticeStore(b,lookup);
    one.sync(owner,route,s,now);
    const due=s.roster.minero.next;
    const [r1]=one.due([route.bot],due),[r2]=two.due([route.bot],due);
    assert.equal(one.claim(r1,due)[0].amount,4800);assert.deepEqual(two.claim(r2,due),[]);
    assert.equal(two.due([route.bot],due).length,0);
    owner="1@s.whatsapp.net";one.sync(owner,{...route,recipient:owner},s,due,undefined,["123@lid",owner]);
    assert.equal(two.due([route.bot],due).length,0);
    const next=due+interval("minero",s.roster.minero);
    assert.equal(two.claim(two.due([route.bot],next)[0],next)[0].amount,4800);
    one.sync(owner,{...route,recipient:owner},s,next,false);
    assert.equal(two.due([route.bot],next+100*86400000).length,0);
    settleWorkers(s,next);one.sync(owner,{...route,recipient:owner},s,next,true);
    assert.equal(two.due([route.bot],next).length,0);
    const fresh=s.roster.minero.next;assert.equal(two.claim(two.due([route.bot],fresh)[0],fresh)[0].amount,4800);
  }finally{a.close();b.close();rmSync(dir,{recursive:true,force:true});}
});

test("disabling notices does not disable automatic collector delivery scheduling",()=>{
  const dir=mkdtempSync(join(tmpdir(),"aura-collector-"));const db=new Database(join(dir,"test.db"));
  try{
    const s=readWorkers(null);s.roster.recolector=newWorker("recolector",now);
    const owner="123@lid",route={recipient:owner,group:"100@g.us",bot:"2@s.whatsapp.net",prefix:"."};
    const store=createWorkerNoticeStore(db,()=>({owner,state:s,identities:[owner],banned:false}));
    store.sync(owner,route,s,now,false);
    const due=s.roster.recolector.next,[row]=store.due([route.bot],due);
    assert.equal(row.enabled,0);assert.ok(store.isCurrent(row));
    settleWorkers(s,due,true);
    assert.deepEqual(store.claim(row,due),[]);
    assert.equal(store.due([route.bot],due).length,0);
    assert.equal(store.due([route.bot],due+5*60000).length,1);
  }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
