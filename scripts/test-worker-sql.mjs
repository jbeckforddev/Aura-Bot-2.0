import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { stripTypeScriptTypes } from "node:module";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Execute the production receipt and transaction functions with Node's SQLite
// adapter, without importing the bot configuration or opening a live database.
const source=readFileSync(new URL("../database/AuraDB.ts",import.meta.url),"utf8");
const begin=source.indexOf("export function recordEconomyGrant(");
const end=source.indexOf("export const db: IDatabase",begin);
assert.ok(begin>=0&&end>begin);
const js=stripTypeScriptTypes(source.slice(begin,end)).replace(/^export /gm,"");
const bind=new Function("db_instance","normalizeJid","getUserRow","invalidateUserDbCache",js+"\nreturn {recordEconomyGrant,recordWorkerOperation,withEconomyTransaction,withEconomyTransactions,sameEconomyAccount};");
function open(path) {
  const sql=new DatabaseSync(path);
  sql.exec("PRAGMA busy_timeout=2000; PRAGMA journal_mode=WAL;");
  const cleared=[];
  const adapter={
    exec:s=>sql.exec(s),
    prepare:s=>sql.prepare(s),
    transaction:fn=>({immediate:()=>{
      sql.exec("BEGIN IMMEDIATE");
      try {const result=fn();sql.exec("COMMIT");return result;}
      catch(e){sql.exec("ROLLBACK");throw e;}
    }})
  };
  const row=jid=>sql.prepare("SELECT jid,lid FROM users WHERE jid=? OR lid=?").get(jid,jid);
  const api=bind(adapter,jid=>jid.split("@")[0],row,jid=>cleared.push(jid));
  return {sql,api,cleared};
}
function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),"aura-worker-sql-"));
  const path=join(dir,"Aura.db");
  const a=open(path);
  a.sql.exec("CREATE TABLE users(jid TEXT PRIMARY KEY,lid TEXT,coins INTEGER NOT NULL,upgrades INTEGER NOT NULL);");
  a.sql.prepare("INSERT INTO users VALUES(?,?,?,?)").run("123@s.whatsapp.net","456@lid",100000,0);
  const b=open(path);
  t.after(()=>{b.sql.close();a.sql.close();rmSync(dir,{recursive:true,force:true});});
  return {a,b};
}
const user="123@s.whatsapp.net",lid="456@lid";
function wallet(c){return c.sql.prepare("SELECT coins,upgrades FROM users WHERE jid=?").get(user);}
function grant(c,op,amount){
  return c.api.withEconomyTransaction(user,()=>{
    if(!c.api.recordEconomyGrant(op,"owner",user,amount))return false;
    c.sql.prepare("UPDATE users SET coins=coins+? WHERE jid=?").run(amount,user);
    return true;
  });
}
function upgrade(c,op,identity){
  return c.api.withEconomyTransaction(identity,()=>{
    if(!c.api.recordWorkerOperation(op,identity,"mejorar"))return false;
    c.sql.prepare("UPDATE users SET coins=coins-15000,upgrades=upgrades+1 WHERE jid=? OR lid=?").run(identity,identity);
    return true;
  });
}
test("duplicate owner grant on independent SQLite connections",t=>{
  const {a,b}=fixture(t);
  assert.equal(grant(a,"group:m1",50000),true);
  assert.equal(grant(b,"group:m1",50000),false);
  assert.equal(wallet(b).coins,150000);
});
test("worker upgrade deduplicated across JID and LID connections",t=>{
  const {a,b}=fixture(t);
  assert.equal(upgrade(a,"group:m2",user),true);
  assert.equal(upgrade(b,"group:m2",lid),false);
  assert.equal(wallet(a).coins,85000);
  assert.equal(wallet(b).upgrades,1);
  assert.ok(b.cleared.includes(user)&&b.cleared.includes(lid));
});
test("failed mutation rolls back wallet and receipt and allows safe retry",t=>{
  const {a,b}=fixture(t);
  assert.throws(()=>a.api.withEconomyTransaction(user,()=>{
    assert.equal(a.api.recordWorkerOperation("group:m3",user,"mejorar"),true);
    a.sql.exec("UPDATE users SET coins=0");
    throw Error("interrupted");
  }),/interrupted/);
  assert.equal(wallet(b).coins,100000);
  assert.equal(upgrade(b,"group:m3",lid),true);
  assert.equal(wallet(a).coins,85000);
});
test("grant rollback removes receipt as well as balance mutation",t=>{
  const {a,b}=fixture(t);
  assert.throws(()=>a.api.withEconomyTransaction(user,()=>{
    assert.equal(a.api.recordEconomyGrant("group:m4","owner",user,50000),true);
    a.sql.exec("UPDATE users SET coins=150000");
    throw Error("interrupted");
  }),/interrupted/);
  assert.equal(wallet(b).coins,100000);
  assert.equal(grant(b,"group:m4",50000),true);
  assert.equal(wallet(a).coins,150000);
});

test("same-account transfer rejected across JID and LID; both caches invalidated",t=>{
  const {a}=fixture(t);
  a.api.withEconomyTransactions([user,lid],()=>{
    assert.equal(a.api.sameEconomyAccount(user,lid),true);
    assert.equal(a.api.sameEconomyAccount(user,"other@s.whatsapp.net"),false);
  });
  assert.ok(a.cleared.includes(user)&&a.cleared.includes(lid));
});
test("two-user transfer rolls back both sides and receipt on failure",t=>{
  const {a,b}=fixture(t);
  const other="789@s.whatsapp.net";
  a.sql.prepare("INSERT INTO users VALUES(?,?,?,?)").run(other,"987@lid",20000,0);
  const transfer=(fail)=>a.api.withEconomyTransactions([user,other],()=>{
    assert.equal(a.api.recordWorkerOperation("group:pay",user,"pay"),true);
    a.sql.prepare("UPDATE users SET coins=coins-? WHERE jid=?").run(10000,user);
    if(fail) throw Error("failure after debit");
    a.sql.prepare("UPDATE users SET coins=coins+? WHERE jid=?").run(10000,other);
  });
  assert.throws(()=>transfer(true),/failure after debit/);
  assert.equal(wallet(b).coins,100000);
  transfer(false);
  assert.equal(wallet(b).coins,90000);
  assert.equal(b.sql.prepare("SELECT coins FROM users WHERE jid=?").get(other).coins,30000);
});
