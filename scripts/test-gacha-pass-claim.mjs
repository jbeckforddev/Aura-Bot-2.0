import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {stripTypeScriptTypes} from "node:module";
import {readFileSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

const source=readFileSync(new URL("../database/gachaDB.ts",import.meta.url),"utf8");
const start=source.indexOf("export const GACHA_CLAIM_TTL_MS"),end=source.indexOf("// A durable, globally unique discovery receipt",start);
assert.ok(start>=0&&end>start);
const js=stripTypeScriptTypes(source.slice(start,end)).replace(/^export /gm,"");
const bind=new Function("db_instance","Date",js+"\nreturn {saveGachaDraw,claimGachaDraw,getLastNormalGachaClaimAt,findPendingGachaDraw,getGachaHarem};");
const group="100@g.us",user="123@s.whatsapp.net",other="456@s.whatsapp.net",base=1000000000;
function fixture(t,legacy=false){
 const dir=mkdtempSync(join(tmpdir(),"aura-pass-claim-")),path=join(dir,"GachaAura.db"),clock={value:base,now(){return this.value;}};
 if(legacy){const sql=new DatabaseSync(path);sql.exec("CREATE TABLE GachaDraws(id INTEGER PRIMARY KEY,group_id TEXT NOT NULL,message_id TEXT NOT NULL,user_id TEXT NOT NULL,character_id TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',created_at INTEGER NOT NULL,claimed_at INTEGER,UNIQUE(group_id,message_id));");sql.prepare("INSERT INTO GachaDraws(group_id,message_id,user_id,character_id,created_at) VALUES(?,?,?,?,?)").run(group,"old",user,"legacy",base);sql.close();}
 function open(){const sql=new DatabaseSync(path);const db={pragma:s=>sql.exec("PRAGMA "+s),exec:s=>sql.exec(s),prepare:s=>sql.prepare(s),transaction:fn=>({immediate:()=>{sql.exec("BEGIN IMMEDIATE");try{const r=fn();sql.exec("COMMIT");return r;}catch(e){sql.exec("ROLLBACK");throw e;}}})};return {sql,api:bind(db,clock)};}
 const a=open(),b=open();t.after(()=>{b.sql.close();a.sql.close();rmSync(dir,{recursive:true,force:true});});return {a,b,clock};
}
test("legacy migration is idempotent and old draws are normal",t=>{
 const {a,b}=fixture(t,true);assert.equal(b.sql.prepare("SELECT worker_pass FROM GachaDraws WHERE message_id='old'").get().worker_pass,0);assert.equal(a.api.claimGachaDraw(group,"old",user).status,"claimed");
});
test("one normal claim and two pass claims can coexist without changing normal cooldown",t=>{
 const {a,b,clock}=fixture(t);a.api.saveGachaDraw(group,"n1",user,"normal",1);assert.equal(a.api.claimGachaDraw(group,"n1",user).status,"claimed");
 clock.value+=1000;b.api.saveGachaDraw(group,"p1",user,"pass",2,true);assert.equal(a.api.claimGachaDraw(group,"p1",user).workerPass,true);
 clock.value+=1000;a.api.saveGachaDraw(group,"p2",user,"pass2",3,true);const wait=b.api.claimGachaDraw(group,"p2",user);assert.equal(wait.status,"cooldown");assert.equal(wait.remaining,59000);assert.equal(wait.workerPass,true);clock.value+=59000;assert.equal(b.api.claimGachaDraw(group,"p2",user).status,"claimed");
 assert.equal(b.api.getLastNormalGachaClaimAt(group,user),base);
 b.api.saveGachaDraw(group,"n2",user,"normal2",4);assert.equal(a.api.claimGachaDraw(group,"n2",user).status,"cooldown");
 clock.value=base+300000;a.api.saveGachaDraw(group,"n3",user,"normal3",5);assert.equal(b.api.claimGachaDraw(group,"n3",user).status,"claimed");
});
test("pass claim does not consume a normal claim when used first",t=>{
 const {a,b}=fixture(t);a.api.saveGachaDraw(group,"p",user,"p",1,true);assert.equal(b.api.claimGachaDraw(group,"p",user).status,"claimed");assert.equal(b.api.getLastNormalGachaClaimAt(group,user),null);a.api.saveGachaDraw(group,"n",user,"n",2);assert.equal(a.api.claimGachaDraw(group,"n",user).status,"claimed");
});
test("pass claim cannot be stolen, repeated or claimed after expiration",t=>{
 const {a,b,clock}=fixture(t);a.api.saveGachaDraw(group,"p",user,"p",1,true);
 assert.equal(b.api.claimGachaDraw(group,"p",other).status,"not_drawer");assert.equal(b.api.claimGachaDraw(group,"p",user).status,"claimed");assert.equal(a.api.claimGachaDraw(group,"p",user).status,"already_resolved");
 a.api.saveGachaDraw(group,"late",user,"late",2,true);clock.value+=300000;assert.equal(b.api.claimGachaDraw(group,"late",user).status,"expired");assert.equal(a.api.getGachaHarem(group,user).length,1);
});
test("name lookup and group ownership checks still apply to pass draws",t=>{
 const {a,b}=fixture(t);a.api.saveGachaDraw(group,"p",user,"p",1,true);assert.equal(b.api.findPendingGachaDraw(group,user,"p",1),"p");assert.equal(b.api.findPendingGachaDraw(group,other,"p",1),null);assert.equal(b.api.claimGachaDraw("other@g.us","p",user).status,"not_found");assert.equal(a.api.claimGachaDraw(group,"p",user).status,"claimed");b.api.saveGachaDraw(group,"p2",other,"p",1,true);assert.equal(b.api.claimGachaDraw(group,"p2",other).status,"already_owned");
});

test("near-expiry pass is protected until at least one minute after cooldown, including name lookup",t=>{
 const {a,b,clock}=fixture(t);a.api.saveGachaDraw(group,"waiting",user,"waiting",1,true);
 clock.value=base+299000;b.api.saveGachaDraw("other@g.us","recent",user,"recent",2,true);
 assert.equal(b.api.claimGachaDraw("other@g.us","recent",user).status,"claimed");
 const wait=a.api.claimGachaDraw(group,"waiting",user);assert.equal(wait.status,"cooldown");assert.equal(wait.remaining,60000);
 assert.equal(b.sql.prepare("SELECT claim_deadline FROM GachaDraws WHERE message_id='waiting'").get().claim_deadline,base+419000);
 clock.value=base+359000;assert.equal(b.api.findPendingGachaDraw(group,user,"waiting",1),"waiting");
 assert.equal(b.api.claimGachaDraw(group,"waiting",user).status,"claimed");
});
test("ordinary cards keep their original sixty-second expiry",t=>{
 const {a,b,clock}=fixture(t);a.api.saveGachaDraw(group,"ordinary",user,"ordinary",1);
 clock.value=base+60000;assert.equal(b.api.findPendingGachaDraw(group,user,"ordinary",1),null);
 assert.equal(b.api.claimGachaDraw(group,"ordinary",user).status,"expired");
});
