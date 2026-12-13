import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { stripTypeScriptTypes } from "node:module";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Exercise the actual production functions without booting sockets, config or live DBs.
const dbSource=readFileSync(new URL("../database/gachaDB.ts",import.meta.url),"utf8");
const start=dbSource.indexOf("export type WorkerGrantedCard=");
assert.ok(start>=0);
const grantSource=stripTypeScriptTypes(dbSource.slice(start)).replace(/^export /gm,"");
const bind=new Function("db_instance","getGachaClaimedCards","getGachaOwnership",grantSource+"\nreturn grantWorkerDiscovery;");
const selectionSource=readFileSync(new URL("../core/workerDiscovery.ts",import.meta.url),"utf8");
const selStart=selectionSource.indexOf("const rarities="),selEnd=selectionSource.indexOf("export function discoveryAllowed");
assert.ok(selStart>=0&&selEnd>selStart);
const choose=new Function(stripTypeScriptTypes(selectionSource.slice(selStart,selEnd)).replace(/^export /gm,"")+"\nreturn chooseWorkerCard;")();
const group="test@g.us",user="1@s.whatsapp.net";
const find={id:"a".repeat(32),count:1,level:1,produccion:0,seguridad:0,jackpot:false};
const catalog=[
  {id:"a",name:"A",rarity:"Especial",type:"A",value:1,images:[{id:1,url:"https://example.org/a1"},{id:2,url:"https://example.org/a2"}]},
  {id:"b",name:"B",rarity:"Legendario",type:"B",value:2,images:[{id:1,url:"https://example.org/b1"}]}
];
function open(path){
  const sql=new DatabaseSync(path);
  sql.exec("PRAGMA busy_timeout=2000; PRAGMA journal_mode=WAL;");
  sql.exec("CREATE TABLE IF NOT EXISTS GachaImageOwnership(group_id TEXT,character_id TEXT,image_id INTEGER,user_id TEXT,claimed_at INTEGER,source_message_id TEXT,PRIMARY KEY(group_id,character_id,image_id)); CREATE TABLE IF NOT EXISTS GachaOwnership(group_id TEXT,character_id TEXT,user_id TEXT,claimed_at INTEGER,source_message_id TEXT,PRIMARY KEY(group_id,character_id));");
  const adapter={exec:s=>sql.exec(s),prepare:s=>sql.prepare(s),transaction:fn=>({immediate:()=>{sql.exec("BEGIN IMMEDIATE");try{const r=fn();sql.exec("COMMIT");return r;}catch(e){sql.exec("ROLLBACK");throw e;}}})};
  const owned=g=>sql.prepare("SELECT character_id,image_id FROM GachaImageOwnership WHERE group_id=? UNION SELECT character_id,NULL AS image_id FROM GachaOwnership WHERE group_id=?").all(g,g);
  const owner=(g,c,i)=>sql.prepare("SELECT 1 FROM GachaImageOwnership WHERE group_id=? AND character_id=? AND image_id=? UNION SELECT 1 FROM GachaOwnership WHERE group_id=? AND character_id=?").get(g,c,i,g,c);
  return {sql,grant:bind(adapter,owned,owner)};
}
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),"aura-discovery-")),path=join(dir,"gacha.db");
  const a=open(path),b=open(path);t.after(()=>{b.sql.close();a.sql.close();rmSync(dir,{recursive:true,force:true});});return {a,b};
}
const pick=owned=>choose(catalog,owned,find,()=>0);
test("collector excludes legacy and individually owned images",()=>{
  assert.deepEqual(choose(catalog,[{character_id:"a",image_id:1}],find,()=>0),{characterId:"a",imageId:2});
  assert.deepEqual(choose(catalog,[{character_id:"a",image_id:null}],find,()=>0),{characterId:"b",imageId:1});
  assert.equal(choose(catalog,[{character_id:"a",image_id:null},{character_id:"b",image_id:1}],find,()=>0),undefined);
});
test("production and radar favor higher rarities without generating extra cards",()=>{
  assert.equal(choose(catalog,[],find,()=>.90).characterId,"a");
  assert.equal(choose(catalog,[],{...find,level:10,produccion:5},()=>.90).characterId,"b");
  const values=[0,0,0,.999,0,0];let i=0;
  assert.equal(choose(catalog,[],{...find,seguridad:5},()=>values[i++]??0).characterId,"b");
});
test("direct ownership, distinct images and durable duplicate prevention across sockets and transfers",t=>{
  const {a,b}=fixture(t);
  const receipt=a.grant(find.id,group,user,3,pick);
  assert.equal(receipt.cards.length,3);
  assert.equal(a.sql.prepare("SELECT COUNT(*) n FROM GachaImageOwnership").get().n,3);
  a.sql.prepare("UPDATE GachaImageOwnership SET user_id='other' WHERE character_id='a' AND image_id=1").run();
  const replay=b.grant(find.id,"another@g.us","other",3,()=>{throw Error("rerolled");});
  assert.deepEqual(replay,receipt);
  assert.equal(b.sql.prepare("SELECT COUNT(*) n FROM GachaImageOwnership").get().n,3);
  assert.equal(b.sql.prepare("SELECT user_id FROM GachaImageOwnership WHERE character_id='a' AND image_id=1").get().user_id,"other");
});
test("empty catalog keeps discovery pending, invalid duplicate rolls back whole grant",t=>{
  const {a}=fixture(t);
  assert.equal(a.grant(find.id,group,user,1,()=>undefined),null);
  assert.throws(()=>a.grant(find.id,group,user,2,()=>({characterId:"a",imageId:1})),/Unavailable/);
  assert.equal(a.sql.prepare("SELECT COUNT(*) n FROM GachaImageOwnership").get().n,0);
  assert.equal(a.grant(find.id,group,user,1,pick).cards.length,1);
});

test("collector uses rarity of the individual card variant",()=>{
  const variants=[{...catalog[0],images:[{...catalog[0].images[0],rarity:"Legendario"},catalog[0].images[1]]}];
  assert.equal(choose(variants,[],find,()=>0).imageId,2);
  assert.equal(choose(variants,[],{...find,level:10,produccion:5},()=>.99).imageId,1);
});
