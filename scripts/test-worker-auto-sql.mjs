import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { stripTypeScriptTypes } from "node:module";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import * as economy from "../core/workerEconomy.ts";
const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
function extract(s,a,b){const i=s.indexOf(a),j=s.indexOf(b,i);assert.ok(i>=0&&j>i,a);return s.slice(i,j).trim();}
const dbSource=read("database/AuraDB.ts"),worker=read("cmd/economy/worker.ts");
const parts={sql:extract(dbSource,"export function recordWorkerOperation(","// Serialize new economy"),transaction:extract(dbSource,"export function withEconomyTransaction<T>","// Consultas de solo lectura"),prepare:extract(worker,"export function prepareAutomaticRw(","type CardGuard="),reserve:extract(worker,"function receipt(","// The normal draw and pass reservation"),auto:read("core/workerAutoRewards.ts").trim(),deposit:read("cmd/economy/deposit.ts").trim()};
function compile(s){return stripTypeScriptTypes(s).replace(/^export /gm,"");}
const sqlBind=new Function("db_instance","normalizeJid","getUserRow","invalidateUserDbCache",compile(parts.sql+"\n"+parts.transaction)+"\nreturn {recordWorkerOperation,withEconomyTransaction};");
const autoBind=new Function("deps",`const {withEconomyTransaction,refreshWorkerNotices,getEconomyUser,setEconomyUser,addAura,readWorkers,settleWorkers,enableWorkerJackpots}=deps;\n`+compile(parts.auto.slice(parts.auto.indexOf("// Caller")))+"\nreturn {collectWorkerReward,settleWorkerRewardLocked};");
const workerBind=new Function("deps",`const {withEconomyTransaction,recordWorkerOperation,refreshWorkerNotices,economyUser,saveEconomy,readWorkers,settleWorkers,enableWorkerJackpots,automaticDrawDecision,markFreeDraw,reservePass,recoverPass,workerDrawAllowed,randomUUID,rollWaifu,GACHA_COOLDOWNS,hasGachaDraw,saveGachaDraw,syncNotices,Date}=deps;\n`+compile(parts.reserve+"\n"+parts.prepare)+"\nreturn {prepareAutomaticRw,runAutomaticWorkerDraw};");
const depositBind=new Function("deps",`const {amountArg,economyUser,saveEconomy,formatMoney,t,withEconomyTransaction,recordWorkerOperation,settleWorkerRewardLocked,Date}=deps;\n`+stripTypeScriptTypes(parts.deposit.slice(parts.deposit.indexOf("export default"))).replace("export default","return"));
const user="123@s.whatsapp.net",lid="456@lid",group="100@g.us",start=1000000000;
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),"aura-auto-sql-")),path=join(dir,"aura.db"),gachaPath=join(dir,"gacha.db"),clock={now:()=>start,value:start};clock.now=()=>clock.value;
 const first=new DatabaseSync(path);first.exec("PRAGMA journal_mode=WAL; CREATE TABLE users(jid TEXT PRIMARY KEY,lid TEXT,body TEXT NOT NULL,xp INTEGER NOT NULL); ");
 const state=economy.readWorkers({tickets:3});for(const k of ["minero","hacker","recolector","explorador"]){state.roster[k]=economy.newWorker(k,start);state.roster[k].next=start;}
 first.prepare("INSERT INTO users VALUES(?,?,?,0)").run(user,lid,JSON.stringify({bolsillo:20000,banco:500,workerEconomy:state}));first.close();
 const gacha=new DatabaseSync(gachaPath);gacha.exec("CREATE TABLE draws(grp TEXT,mid TEXT,uid TEXT,PRIMARY KEY(grp,mid,uid));");gacha.close();
 function open(){
  const sql=new DatabaseSync(path),g=new DatabaseSync(gachaPath);sql.exec("PRAGMA busy_timeout=2000");
  const adapter={exec:s=>sql.exec(s),prepare:s=>sql.prepare(s),transaction:fn=>({immediate:()=>{sql.exec("BEGIN IMMEDIATE");try{const r=fn();sql.exec("COMMIT");return r;}catch(e){sql.exec("ROLLBACK");throw e;}}})};
  const row=id=>sql.prepare("SELECT * FROM users WHERE jid=? OR lid=?").get(id,id);
  const api=sqlBind(adapter,id=>id,row,()=>{});
  const getEconomyUser=id=>JSON.parse(row(id).body);
  const setEconomyUser=(id,v)=>sql.prepare("UPDATE users SET body=? WHERE jid=? OR lid=?").run(JSON.stringify(v),id,id);
  let failNotice=false,drawMode="ok";
  const refreshWorkerNotices=()=>{if(failNotice)throw Error("forced failure");};
  const deps={...economy,...api,refreshWorkerNotices,getEconomyUser,setEconomyUser,addAura:(id,x)=>sql.prepare("UPDATE users SET xp=xp+? WHERE jid=? OR lid=?").run(x,id,id),economyUser:ctx=>getEconomyUser(ctx.sender),saveEconomy:(_ctx,id,v)=>setEconomyUser(id,v),randomUUID,Date:clock,GACHA_COOLDOWNS:{rw:600000},hasGachaDraw:(grp,mid,uid)=>Boolean(g.prepare("SELECT 1 FROM draws WHERE grp=? AND mid=? AND uid=?").get(grp,mid,uid)),saveGachaDraw:(grp,mid,uid)=>g.prepare("INSERT INTO draws VALUES(?,?,?)").run(grp,mid,uid),syncNotices:refreshWorkerNotices,rollWaifu:{name:["rw","roll"],run:async(ctx,commit)=>drawMode==="fail"?false:drawMode==="throw"?Promise.reject(Error("send failed")):commit("card-"+ctx.msg.key.id,"char",1)},amountArg:v=>Number.parseInt(v,10)||0,formatMoney:v=>String(v),t:(key,args)=>key+JSON.stringify(args??{})};
  Object.assign(deps,autoBind(deps));Object.assign(deps,workerBind(deps));
  return {sql,g,row,api,deps,deposit:depositBind(deps),failNotice:v=>failNotice=v,drawMode:v=>drawMode=v,close:()=>{sql.close();g.close();}};
 }
 const a=open(),b=open();t.after(()=>{a.close();b.close();rmSync(dir,{recursive:true,force:true});});
 return {a,b,clock};
}
function ctx(id,identity=user,restricted=[]){return {isGroup:true,from:group,sender:identity,args:["all"],msg:{key:{id}},db:{getGroup:()=>({restrictedCommands:restricted})},reply:async v=>v};}
test("deposit all collects miner once across two real SQLite connections and JID/LID",async t=>{
 const {a,b}=fixture(t);const reply=await a.deposit.run(ctx("d1"));assert.match(reply.text,/4800/);
 assert.equal(b.deps.getEconomyUser(lid).bolsillo,0);assert.equal(b.deps.getEconomyUser(lid).banco,25300);
 await b.deposit.run(ctx("d1",lid));assert.equal(a.deps.getEconomyUser(user).banco,25300);
 assert.equal(a.deps.getEconomyUser(user).workerEconomy.roster.hacker.next,start);
});
test("failed deposit rolls back receipt, worker timestamp and wallet; retry succeeds",async t=>{
 const {a,b}=fixture(t);a.failNotice(true);await assert.rejects(a.deposit.run(ctx("d2")),/forced failure/);
 assert.equal(b.deps.getEconomyUser(user).bolsillo,20000);assert.equal(b.deps.getEconomyUser(user).workerEconomy.roster.minero.next,start);
 await b.deposit.run(ctx("d2",lid));assert.equal(a.deps.getEconomyUser(user).banco,25300);
});
test("hacker experience is credited once across JID/LID",t=>{
 const {a,b}=fixture(t);assert.equal(a.deps.collectWorkerReward(user,"hacker",start).payout.xp,72);assert.equal(b.deps.collectWorkerReward(lid,"hacker",start).payout.xp,0);assert.equal(b.row(user).xp,72);assert.equal(b.deps.getEconomyUser(lid).bolsillo,20000);
});
test("free and paid draws use shared persisted state, aliases, restrictions and separate timers",async t=>{
 const {a,b,clock}=fixture(t);assert.equal(a.deps.prepareAutomaticRw(ctx("r1")).kind,"free");assert.equal(b.deps.getEconomyUser(lid).workerEconomy.tickets,4);
 assert.equal(b.deps.prepareAutomaticRw(ctx("r1",lid)).kind,"duplicate");clock.value+=1000;
 assert.equal(b.deps.prepareAutomaticRw(ctx("r2",lid,["claim"])).kind,"wait");
 const p=b.deps.prepareAutomaticRw(ctx("r2",lid));assert.equal(p.kind,"pass");assert.equal(p.tickets,3);
 assert.equal(a.deps.prepareAutomaticRw(ctx("r3")).kind,"wait");assert.equal(await b.deps.runAutomaticWorkerDraw(ctx("r2",lid),p.token,p.tickets),true);
 const state=a.deps.getEconomyUser(user).workerEconomy;assert.equal(state.tickets,3);assert.equal(state.pending,undefined);assert.equal(state.freeDraws[group],start);
 clock.value=start+600000;assert.equal(a.deps.prepareAutomaticRw(ctx("r4")).kind,"free");assert.equal(b.deps.getEconomyUser(lid).workerEconomy.tickets,3);
});
test("send failure returns a reserved pass exactly once",async t=>{
 const {a,b,clock}=fixture(t);a.deps.prepareAutomaticRw(ctx("r1"));clock.value+=1000;const p=a.deps.prepareAutomaticRw(ctx("r2"));a.drawMode("throw");await assert.rejects(a.deps.runAutomaticWorkerDraw(ctx("r2"),p.token,p.tickets),/send failed/);
 assert.equal(b.deps.getEconomyUser(lid).workerEconomy.tickets,4);assert.equal(b.deps.getEconomyUser(lid).workerEconomy.pending,undefined);
});
