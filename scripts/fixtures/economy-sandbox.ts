// Copied to test/economy/isolated.ts ONLY inside the disposable runner.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { db } from "../../database/AuraDB.ts";
import { getEconomyUser,setEconomyUser } from "../../core/economyConfig.ts";
import { canGrantGlobalCoins } from "../../core/globalCoinOwnerPolicy.ts";
import { readWorkers,newWorker } from "../../core/workerEconomy.ts";
import { getGachaCharacters } from "../../core/gachaRuntime.ts";
import { hasGachaDraw,getGachaOwnership,saveGachaDraw } from "../../database/gachaDB.ts";
import resetcoins from "../../cmd/economy/resetcoins.ts";
import worker from "../../cmd/economy/worker.ts";
import wimage from "../../cmd/gacha/wimage.ts";
import claim from "../../cmd/gacha/claim.ts";
import type { CommandContext } from "../../types/index.d.ts";

const user="10000000002@s.whatsapp.net",owner="10000000001@s.whatsapp.net",other="10000000003@s.whatsapp.net";
const group="10000000000-1@g.us";
const wallet=()=>getEconomyUser(user);
const state=()=>readWorkers(wallet().workerEconomy);
export default {
  name:["economy-isolated-fixture"],
  async run(ctx:CommandContext){
    assert.equal(process.env.AURA_ECONOMY_ISOLATED_TEST,"1");
    assert.equal(globalThis.DATA_BASE_DIR,resolve(process.cwd(),"data"));
    assert.match(process.cwd(),/aura-economy-sandbox-/);
    let sentId="",last:any;
    const make=(sender:string,id:string,args:string[],mention?:string,quoted?:string,socketOwner=false)=>{
      const allowed=canGrantGlobalCoins(db.hasRole(sender,"owner"));
      return {...ctx,db,sender,from:group,botJid:"10000000009@s.whatsapp.net",isGroup:true,isOwner:allowed||socketOwner,canGrantGlobalCoins:allowed,
        args,rawText:args.join(" "),text:args.join(" "),
        msg:{key:{id,remoteJid:group,participant:sender},message:{extendedTextMessage:{text:args.join(" "),contextInfo:{...(mention?{mentionedJid:[mention]}:{}),...(quoted?{stanzaId:quoted}: {})}}}},
        resolveLid:async(jid:string)=>jid,
        reply:async(content:any)=>{last=content;return ctx.reply(content);},
        sock:{...ctx.sock,sendMessage:async(...args:any[])=>{
          const result=await (ctx.sock.sendMessage as any)(...args);sentId=result?.key?.id||"";return result;
        }}
      } as unknown as CommandContext;
    };
    if(ctx.args[0]==="initial"){
      db.setRole(owner,"owner");
      db.setRole(other,"user");
      setEconomyUser(user,{bolsillo:100000,coins:100000,banco:10000,bank:10000,aura:0,auraXp:0});
      await resetcoins.run(make(other,"unauthorized-reset",[],undefined,undefined,true));
      assert.match(typeof last === "string" ? last : last.text || "", /Owner global/);
      const ownerReset = make(owner,"reset-request",[]);
      await resetcoins.run(ownerReset);
      const resetPrompt = typeof last === "string" ? last : last.text || "";
      const resetCode = resetPrompt.match(/\\.resetcoins\\s+([23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6})/)?.[1];
      assert.ok(resetCode);
      await resetcoins.run(make(owner,"reset-confirm", [resetCode!]));
      assert.equal(wallet().bolsillo,100000);
      assert.equal(wallet().banco,10000);
      await worker.run(make(user,"hire",["comprar","minero"]));
      assert.equal(wallet().bolsillo,70000);
      await worker.run(make(user,"upgrade",["mejorar","minero","velocidad"]));
      assert.equal(wallet().bolsillo,55000);assert.equal(state().roster.minero?.velocidad,1);
      const s=state();s.roster.minero!.next=Date.now()-1;
      setEconomyUser(user,{workerEconomy:s});
      await worker.run(make(user,"collect",["cobrar"]));
      assert.equal(wallet().bolsillo,59800);
      assert.equal(wallet().aura,0);
      await worker.run(make(user,"collect-again",["cobrar"]));
      assert.equal(wallet().bolsillo,59800);
      const ready=state(),now=Date.now();
      for(const kind of ["hacker","recolector","explorador"] as const){
        const w=newWorker(kind,now);w.next=now-1;ready.roster[kind]=w;
      }
      setEconomyUser(user,{workerEconomy:ready});
      await worker.run(make(user,"collect-exclusive",["cobrar"]));
      assert.equal(wallet().bolsillo,109800);assert.equal(wallet().aura,72);
      assert.equal(state().materials,8);assert.equal(state().tickets,1);
      await worker.run(make(user,"collect-exclusive-again",["cobrar"]));
      assert.equal(wallet().bolsillo,109800);assert.equal(wallet().aura,72);
      assert.equal(state().materials,8);assert.equal(state().tickets,1);
      await worker.run(make(user,"redeem",["canjear"]));
      assert.ok(sentId);assert.equal(state().tickets,0);assert.equal(state().pending,undefined);
      assert.equal(hasGachaDraw(group,sentId,user),true);
      assert.equal(getGachaCharacters().find(c=>c.id==="Sakura Miku")?.images[0]?.id,171);
      await wimage.run(make(user,"view-free",["Sakura","Miku","#171"]));
      assert.match(typeof last==="string"?last:last.text||last.caption,/Libre/);
      assert.equal(getGachaOwnership(group,"Sakura Miku",171),null);
      saveGachaDraw(group,"sakura-fixture-draw",user,"Sakura Miku",171);
      await claim.run(make(user,"claim",[],undefined,"sakura-fixture-draw"));
      assert.equal(getGachaOwnership(group,"Sakura Miku",171)?.user_id,user);
      await wimage.run(make(other,"view-owned",["Sakura","Miku","#171"]));
      assert.match(typeof last==="string"?last:last.text||last.caption,/Ocupada por/);
    } else if(ctx.args[0]==="restart"){
      assert.equal(wallet().bolsillo,109800);assert.equal(wallet().aura,72);assert.equal(state().materials,8);
      assert.equal(state().roster.minero?.velocidad,1);assert.equal(state().tickets,0);
      assert.equal(getGachaOwnership(group,"Sakura Miku",171)?.user_id,user);
      db.setRole(owner,"owner");
      await worker.run(make(user,"upgrade",["mejorar","minero","velocidad"]));
      assert.equal(wallet().bolsillo,109800);assert.equal(state().roster.minero?.velocidad,1);
    } else throw Error("Unknown phase");
    await ctx.reply("ECONOMY_SANDBOX_OK:"+ctx.args[0]);
  }
};
