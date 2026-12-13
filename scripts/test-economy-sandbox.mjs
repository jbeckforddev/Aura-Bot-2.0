// Run actual commands in an isolated copy through Aura's existing IPC worker.
// No WhatsApp session, no live database, no production sandbox changes.
import { execFileSync, fork } from "node:child_process";
import { mkdtempSync, mkdirSync, copyFileSync, lstatSync, realpathSync, symlinkSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const require=createRequire(join(root,"package.json"));
for(const name of ["tsx","better-sqlite3","baileys"]) {
  try {require.resolve(name);} catch {throw Error("Missing installed dependency: "+name+"; use a separate checkout with dependencies installed.");}
}
const temp=mkdtempSync(join(tmpdir(),"aura-economy-sandbox-"));
const excluded=new Set([".git",".github","node_modules","data","sessions","cache","dist","test","logs","coverage"]);
const workspace=join(temp,"project");
try {
  mkdirSync(workspace);
  const tracked=execFileSync("git",["ls-files","-z"],{cwd:root,encoding:"utf8",maxBuffer:16*1024*1024}).split("\0").filter(Boolean);
  for(const name of tracked){
    const parts=name.split("/");
    if(parts.some(p=>excluded.has(p)||/^\.env(?:\.|$)/i.test(p)||/^(creds\.json|auth_info_baileys)$/i.test(p))||/\.(db|sqlite|sqlite3|session|pem|key)(?:-wal|-shm)?$/i.test(name)) continue;
    const src=join(root,name),dst=join(workspace,name);
    const rel=relative(workspace,dst);
    if(rel.startsWith("..")||isAbsolute(rel)||!existsSync(src)||!lstatSync(src).isFile()) continue;
    mkdirSync(dirname(dst),{recursive:true});copyFileSync(src,dst);
  }
  // Only the purpose-built fixture is discoverable in test/.
  const fixture=join(workspace,"test","economy","isolated.ts");
  mkdirSync(dirname(fixture),{recursive:true});
  copyFileSync(join(root,"scripts","fixtures","economy-sandbox.ts"),fixture);
  symlinkSync(realpathSync(join(root,"node_modules")),join(workspace,"node_modules"),process.platform==="win32"?"junction":"dir");
  const {encode,decode}=await import(pathToFileURL(join(workspace,"core","sandbox","codec.mjs")).href);
  const user="10000000002@s.whatsapp.net";
  const group="10000000000-1@g.us";
  const seen=[];
  async function run(phase){
    const child=fork(join(workspace,"core","sandbox","worker.mjs"),[],{
      cwd:workspace,execArgv:["--import=tsx"],serialization:"advanced",stdio:["ignore","pipe","pipe","ipc"],
      env:{PATH:process.env.PATH||"",HOME:temp,TMPDIR:temp,TEMP:temp,TMP:temp,GLOBAL_CUSTOM_TMP:join(temp,"cache"),NODE_ENV:"test",AURA_SANDBOX:"1",AURA_ECONOMY_ISOLATED_TEST:"1"}
    });
    const messages=[];
    let stderr="",stdout="",result;
    child.stderr.on("data",d=>{stderr=(stderr+d).slice(-10000);});
    child.stdout.on("data",d=>{stdout=(stdout+d).slice(-10000);});
    const done=new Promise((ok,fail)=>{
      const timeout=setTimeout(()=>{child.kill("SIGKILL");fail(Error("Sandbox timeout: "+phase));},45000);
      child.on("error",e=>{clearTimeout(timeout);fail(e);});
      child.on("message",m=>{
        if(m.type==="result"){result=m;return;}
        if(m.type!=="rpc") return;
        try {
          assert.ok(["ctx.reply","sock.sendMessage","ctx.react"].includes(m.method),"Unexpected RPC: "+m.method);
          const args=decode(m.payload);
          const content=m.method==="sock.sendMessage"?args[1]:args[0];
          messages.push(content);
          child.send({type:"rpc-result",id:m.id,ok:true,payload:encode({key:{id:"fake-"+phase+"-"+messages.length,remoteJid:group},message:{conversation:typeof content==="string"?content:"simulated"}})});
        } catch(e){child.send({type:"rpc-result",id:m.id,ok:false,error:String(e)});}
      });
      child.on("close",(code)=>{
        clearTimeout(timeout);
        if(code!==0||!result?.ok) return fail(Error("Sandbox "+phase+": "+(result?.error||stderr||stdout||code)));
        ok(result);
      });
    });
    child.send({type:"start",payload:encode({command:"economy-isolated-fixture",args:[phase],dbMethods:[],context:{sender:user,from:group,isGroup:true,botJid:"10000000009@s.whatsapp.net",usedPrefix:".",prefix:".",args:[phase]}})});
    await done;
    const last=messages.at(-1);
    assert.equal(last,"ECONOMY_SANDBOX_OK:"+phase);
    seen.push(phase);
    console.log("PASS "+phase+" ("+messages.length+" simulated replies)");
  }
  await run("initial");
  await run("restart");
  console.log("PASS sandbox: "+seen.length+" child processes, same temporary SQLite databases, no WhatsApp transport");
} finally {rmSync(temp,{recursive:true,force:true});}
