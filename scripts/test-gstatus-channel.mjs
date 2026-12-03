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
  const ctx={sock,isOwner:true,from:group,msg:{key:{id:"media",remoteJid:group,fromMe:true}}};
  const deps={download:async()=>new Uint8Array([1]),convert:async()=>new Uint8Array([2]),isSelf:()=>false,newId:()=>"ABC",clock};
  const incoming={...ctx,msg:{key:{id:"incoming",remoteJid:group,fromMe:false}}};
  await rejects(()=>resolveChannel(incoming,target),"external global owner denied");
  await rejects(()=>resolveChannel({...incoming,isOwner:false,isCoOwner:true,isMod:true,isBotUser:true},target),"external other bot or staff denied");
  ok(await resolveChannel({...ctx,isOwner:false,isCoOwner:false,isMod:false,isBotUser:false},target)===jid,"external same socket without global roles");
  const local={sock,from:jid,msg:{key:{id:"post",remoteJid:jid,fromMe:false}}};
  const directTarget=parseChannelTarget("Hola",jid);
  ok(directTarget.direct===true,"implicit channel route marked direct");
  ok(await resolveChannel(local,directTarget)===jid,"direct channel admin without global roles");
  await rejects(()=>resolveChannel({...local,msg:{key:{remoteJid:group,fromMe:false}}},directTarget),"forged channel origin denied");
  await rejects(()=>resolveChannel(local,target),"explicit link from other channel author denied");
  await rejects(()=>resolveChannel(local,parseChannelTarget(jid+" texto",jid)),"explicit jid from other channel author denied");
  await rejects(()=>resolveChannel({...local,sock:{newsletterMetadata:async()=>({id:jid,viewer_metadata:{role:"SUBSCRIBER"}})}},directTarget),"direct channel still needs bot admin role");
  await rejects(()=>resolveChannel({...local,sock:{newsletterMetadata:async()=>({id:jid})}},directTarget),"unknown direct role denied");
  ok(await resolveChannel({...local,sock:{newsletterMetadata:async()=>({id:jid,viewer_metadata:{role:"OWNER"}})}},directTarget)===jid,"direct channel bot owner");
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

  const calls=[], nodes=[];
  const digest={toString:format=>format==="base64url"?"test-token":"test",equals:()=>true};
  const rawDeps={...deps,hash:()=>digest,encode:value=>value,decodeBase64:value=>value,timeout:()=>undefined,
    parseUrl:value=>({protocol:"https:",hostname:value.split("/")[2],href:value}),
    concat:chunks=>new Uint8Array(chunks.flatMap(chunk=>[...chunk])),
    fetch:async(url,options)=>{calls.push({url,options});return {ok:true,json:async()=>({url:"https://mmg.whatsapp.net/m1/test",direct_path:"/m1/test"})};}};
  const rawSock={...sock,query:async()=>({content:[{tag:"media_conn",attrs:{auth:"secret"},content:[{tag:"host",attrs:{hostname:"evil.example"}},{tag:"host",attrs:{hostname:"mmg.whatsapp.net"}}]}]}),
    sendNode:async node=>{nodes.push(node);for(const f of listeners)f({attrs:{id:node.attrs.id,server_id:"78"}});}};
  for(const [kind,route,mediatype] of [["image","image","image"],["video","video","video"],["audio","audio","ptt"],["sticker","image","sticker"],["document","document","document"]]){
    const payload={[kind]:new Uint8Array([1,2]),...(kind==="audio"?{ptt:true}:{}),...(kind==="image"?{caption:"test",width:24}:{})};
    ok(await sendChannelWithAck(rawSock,jid,payload,"ABC",clock,rawDeps)==="78","raw "+kind+" ACK");
    const call=calls.at(-1),node=nodes.at(-1);
    ok(call.url.startsWith("https://mmg.whatsapp.net/newsletter/newsletter-"+route+"/")&&call.options.redirect==="error","correct CDN "+kind);
    ok(node.attrs.type==="media"&&node.content[0].attrs.mediatype===mediatype&&node.content[0].content[kind+"Message"].directPath==="/m1/test"&&!node.content[0].content[kind+"Message"].mediaKey,"plaintext "+kind);
  }
  ok(nodes[0].content[0].content.imageMessage.width===24&&nodes[0].content[0].content.imageMessage.caption==="test","media metadata");
  ok(listeners.size===0,"raw ACK cleanup");
  const badCdn={...rawDeps,fetch:async()=>({ok:true,json:async()=>({direct_path:"/o1/bad",url:"https://mmg.whatsapp.net/o1/bad"})})};
  await rejects(()=>sendChannelWithAck(rawSock,jid,{image:new Uint8Array([1])},"ABC",clock,badCdn),"reject normal chat CDN");
  ok(nodes.length===5,"no send after bad upload");
  const rawSource={key:{remoteJid:jid,id:"channel-media"}};
  const dlDeps={...rawDeps,fetch:async()=>({ok:true,body:[new Uint8Array([1,2])]})};
  ok((await api.downloadChannelMedia(rawSource,{url:"https://mmg.whatsapp.net/m1/test"},dlDeps)).length===2,"raw channel download");
  await rejects(()=>api.downloadChannelMedia(rawSource,{url:"https://evil.example/m1/test"},dlDeps),"untrusted download URL");
  const result=await publishChannelStatus({...ctx,sock:rawSock},target,{}, {imageMessage:{caption:"quoted",width:100}}, {stanzaId:"q"},rawDeps);
  ok(result==="78"&&nodes.at(-1).content[0].content.imageMessage.width===100,"integrated channel media");

  return count;
}
test("gstatus channel routing, permissions, media and ACK", async () => { await tests(api); });
