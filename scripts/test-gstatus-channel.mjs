import * as api from "../core/channelStatus.mjs";
import { test } from "node:test";
async function tests(api) {
  let count=0;
  function ok(condition,label){if(!condition)throw Error(label);count++;}
  async function rejects(action,label,pattern){try{await action();}catch(e){ok(!pattern||pattern.test(String(e)),label);return;}throw Error(label);}
  const jid="123456789@newsletter",group="123@g.us",target=api.parseChannelTarget("--channel https://whatsapp.com/channel/0029VaABCDEF Hola",group);
  ok(target.type==="invite"&&target.text==="Hola","invite");
  ok(api.parseChannelTarget("rojo|hola",group)===null,"group unchanged");
  ok(api.parseChannelTarget(jid+" hola",group).type==="jid","jid");
  const localTarget=api.parseChannelTarget("Hola",jid);
  ok(localTarget.direct,"direct");
  await rejects(()=>api.parseChannelTarget("--channel bad",group),"invalid link");
  const events=new Map(),nodes=[],uploads=[];
  function emit(event,node){for(const fn of events.get(event)||[])fn(node);}
  const clock={setTimeout:()=>1,clearTimeout:()=>{}};
  const instant={setTimeout:fn=>{fn();return 1},clearTimeout:()=>{}};
  const digest={toString:()=>"hash",equals:()=>true};
  const deps={clock,newId:()=>"ABC",isSelf:()=>false,download:async()=>new Uint8Array([1]),convert:async()=>new Uint8Array([2]),hash:()=>digest,encode:v=>v,decodeBase64:v=>v,timeout:()=>undefined,parseUrl:v=>({protocol:"https:",hostname:v.split("/")[2],href:v}),concat:chunks=>new Uint8Array(chunks.flatMap(x=>[...x])),fetch:async(url,options)=>{uploads.push({url,options});return {ok:true,json:async()=>({url:"https://mmg.whatsapp.net/m1/a",direct_path:"/m1/a",handle:"real-cdn-handle"})};}};
  const sock={newsletterMetadata:async()=>({id:jid,viewer_metadata:{role:"ADMIN"}}),query:async()=>({content:[{tag:"media_conn",attrs:{auth:"a"},content:[{tag:"host",attrs:{hostname:"bad.example"}},{tag:"host",attrs:{hostname:"mmg.whatsapp.net"}}]}]}),ws:{on:(ev,fn)=>{if(!events.has(ev))events.set(ev,new Set());events.get(ev).add(fn);},off:(ev,fn)=>events.get(ev)?.delete(fn)},sendMessage:async()=>{throw Error("ordinary message forbidden")},sendNode:async node=>{nodes.push(node);emit("CB:ack",{tag:"ack",attrs:{id:node.attrs.id,from:jid,class:"status",server_id:"321"}});}};
  const ctx={sock,from:group,msg:{key:{id:"media",remoteJid:group,fromMe:true}}};
  const other={...ctx,isOwner:true,isBotUser:true,msg:{key:{remoteJid:group,fromMe:false}}};
  const local={sock,from:jid,msg:{key:{id:"local",remoteJid:jid,fromMe:false}}};
  ok(await api.resolveChannel(ctx,target)===jid,"same socket");
  ok(await api.resolveChannel(local,localTarget)===jid,"direct admin");
  await rejects(()=>api.resolveChannel(other,target),"external owner denied");
  await rejects(()=>api.resolveChannel(local,target),"explicit link not self");
  await rejects(()=>api.resolveChannel({...local,msg:{key:{remoteJid:group,fromMe:false}}},localTarget),"forged origin");
  await rejects(()=>api.resolveChannel({...ctx,sock:{newsletterMetadata:async()=>({id:jid,viewer_metadata:{role:"SUBSCRIBER"}})}},target),"no bot admin");
  const status=await api.publishChannelStatus(ctx,target,{},undefined,undefined,deps);
  ok(status.serverId==="321","real status ACK");
  ok(nodes[0].tag==="status"&&nodes[0].attrs.type==="text"&&!nodes[0].attrs.media_id,"text status node");
  ok(nodes[0].content[0].content.extendedTextMessage.text==="Hola","text");
  ok(nodes[0].content[0].content.extendedTextMessage.contextInfo.statusAttributions[0].type===9,"status attribution");
  for(const [kind,mediaType] of [["image","image"],["video","video"],["audio","audio"]]){
    const out=await api.sendChannelWithAck(sock,jid,{[kind]:new Uint8Array([1]),ptt:kind==="audio"},"ABC",clock,deps);
    const n=nodes.at(-1);
    ok(out.serverId==="321","media ack "+kind);
    ok(n.tag==="status"&&n.attrs.type==="media"&&n.attrs.media_id==="real-cdn-handle","status handle "+kind);
    ok(n.content[0].attrs.mediatype===mediaType,"mediatype "+kind);
    ok(n.content[0].content[kind+"Message"].contextInfo.statusAttributions[0].type===9,"attribution "+kind);
    ok(!n.content[0].content[kind+"Message"].mediaKey&&!n.content[0].content[kind+"Message"].mediaHandle,"clean raw media "+kind);
    ok(uploads.at(-1).url.startsWith("https://mmg.whatsapp.net/newsletter/newsletter-"+kind+"/"),"CDN "+kind);
  }
  await api.publishChannelStatus(ctx,{...target,text:""},{imageMessage:{caption:"$gstatus"}},undefined,undefined,deps);
  ok(!nodes.at(-1).content[0].content.imageMessage.caption,"direct caption stripped");
  await api.publishChannelStatus(ctx,{...target,text:""},{},{videoMessage:{caption:"original",width:42}},{stanzaId:"q"},deps);
  ok(nodes.at(-1).content[0].content.videoMessage.caption==="original"&&nodes.at(-1).content[0].content.videoMessage.width===42,"quoted video");
  const before=nodes.length;
  for(const kind of ["document","sticker"])await rejects(()=>api.sendChannelWithAck(sock,jid,{[kind]:new Uint8Array([1])},"ABC",clock,deps),"unsupported "+kind,/no admiten/);
  const noHandle={...deps,fetch:async()=>({ok:true,json:async()=>({direct_path:"/m1/a"})})};
  await rejects(()=>api.sendChannelWithAck(sock,jid,{image:new Uint8Array([1])},"ABC",clock,noHandle),"missing handle",/handle/);
  ok(nodes.length===before,"no normal fallback");
  const badAck={...sock,sendNode:async n=>emit("CB:ack",{tag:"ack",attrs:{id:n.attrs.id,class:"message",server_id:"999"}})};
  await rejects(()=>api.sendChannelWithAck(badAck,jid,{text:"x"},"ABC",instant,deps),"ordinary ACK rejected",/ACK status/);
  const badFrom={...sock,sendNode:async n=>emit("CB:ack",{tag:"ack",attrs:{id:n.attrs.id,class:"status",from:"999@newsletter"}})};
  await rejects(()=>api.sendChannelWithAck(badFrom,jid,{text:"x"},"ABC",instant,deps),"wrong channel ACK");
  const denied={...sock,sendNode:async n=>emit("CB:ack",{tag:"ack",attrs:{id:n.attrs.id,class:"status",error:"403"}})};
  await rejects(()=>api.sendChannelWithAck(denied,jid,{text:"x"},"ABC",clock,deps),"server denied",/403/);
  ok([...events.values()].every(s=>s.size===0),"listener cleanup");
  const raw={...deps,fetch:async()=>({ok:true,body:[new Uint8Array([1,2])]})};
  ok((await api.downloadChannelMedia({key:{remoteJid:jid}},{url:"https://mmg.whatsapp.net/m1/a"},raw)).length===2,"raw download");
  await rejects(()=>api.downloadChannelMedia({key:{remoteJid:jid}},{url:"https://evil.example/a"},raw),"reject untrusted host");
  return count;
}
test("native newsletter status transport, authorization and ACK", async () => { await tests(api); });
