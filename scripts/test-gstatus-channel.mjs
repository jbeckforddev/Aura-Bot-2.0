import * as api from "../core/channelStatus.mjs";
import { test } from "node:test";
async function tests(api) {
  const {parseChannelTarget,resolveChannel,buildChannelPayload,publishChannelStatus,sendChannelWithAck}=api;
  let count=0;
  function ok(condition,label){if(!condition)throw new Error(label);count++;}
  async function rejects(action,label){let failed=false;try{await action();}catch{failed=true;}ok(failed,label);}
  const jid="123456789@newsletter", group="123@g.us", target=parseChannelTarget("--channel https://whatsapp.com/channel/0029VaABCDEF Hola mundo",group);
  ok(target.type==="invite"&&target.text==="Hola mundo","invite");
  ok(parseChannelTarget(jid+" texto",group).text==="texto","jid");
  ok(parseChannelTarget("rojo|texto",group)===null,"legacy group input");
  ok(parseChannelTarget("Hola",jid).text==="Hola","channel origin");
  await rejects(()=>parseChannelTarget("--channel invalid",group),"malformed");
  const listeners=new Set(), sent=[], clock={setTimeout:()=>1,clearTimeout:()=>{}};
  const sock={newsletterMetadata:async()=>({id:jid,viewer_metadata:{role:"ADMIN"}}),ws:{on:(_e,f)=>listeners.add(f),off:(_e,f)=>listeners.delete(f)},sendMessage:async(to,content,options)=>{sent.push({to,content});for(const f of listeners)f({attrs:{id:options.messageId,server_id:"77"}});return {key:{id:options.messageId}};}};
  const ctx={sock,isOwner:true,from:group,msg:{key:{id:"media"}}};
  const deps={download:async()=>new Uint8Array([1]),convert:async()=>new Uint8Array([2]),isSelf:()=>false,newId:()=>"ABC",clock};
  await rejects(()=>resolveChannel({...ctx,isOwner:false},target),"permissions");
  await rejects(()=>resolveChannel({...ctx,sock:{newsletterMetadata:async()=>({id:jid,viewer_metadata:{role:"SUBSCRIBER"}})}},target),"channel role");
  await rejects(()=>resolveChannel({...ctx,sock:{newsletterMetadata:async()=>({id:"999@newsletter",viewer_metadata:{role:"ADMIN"}})}},{type:"jid",value:jid}),"wrong channel");
  ok(await publishChannelStatus(ctx,target,{},undefined,undefined,deps)==="77"&&sent[0].content.text==="Hola mundo"&&sent[0].to===jid&&!sent[0].content.groupStatus,"text publication");
  ok(listeners.size===0,"cleanup");
  await publishChannelStatus(ctx,{...target,text:""},{imageMessage:{caption:"$gstatus --channel ..."}},undefined,undefined,deps);
  ok("image" in sent[1].content&&!sent[1].content.caption,"direct media strips command");
  await publishChannelStatus(ctx,{...target,text:""},{},{videoMessage:{caption:"original"}},{stanzaId:"quoted"},deps);
  ok(sent[2].content.caption==="original"&&"video" in sent[2].content,"quoted media");
  ok((await buildChannelPayload({audioMessage:{}},{key:{id:"a"}},"",deps)).ptt===true,"audio");
  ok("sticker" in await buildChannelPayload({stickerMessage:{}},{key:{id:"a"}},"",deps),"sticker");
  ok((await buildChannelPayload({documentMessage:{fileName:"a.pdf"}},{key:{id:"a"}},"",deps)).fileName==="a.pdf","document");
  await rejects(()=>buildChannelPayload({audioMessage:{}},{key:{id:"a"}},"caption",deps),"no silently lost audio caption");
  const denied={...sock,sendMessage:async(_to,_c,o)=>{for(const f of listeners)f({attrs:{id:o.messageId,error:"403"}});return {key:{id:o.messageId}};}};
  await rejects(()=>sendChannelWithAck(denied,jid,{text:"x"},"ABC",clock),"negative ACK");
  const silent={...sock,sendMessage:async(_to,_c,o)=>({key:{id:o.messageId}})};
  await rejects(()=>sendChannelWithAck(silent,jid,{text:"x"},"ABC",{setTimeout:f=>{f();return 1;},clearTimeout:()=>{}}),"ACK timeout");
  ok(listeners.size===0,"cleanup on failure");
  return count;
}
test("gstatus channel routing, permissions, media and ACK", async () => { await tests(api); });
