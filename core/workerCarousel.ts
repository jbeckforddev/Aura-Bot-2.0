import { prepareWAMessageMedia,generateWAMessage,generateWAMessageFromContent,proto,type WAMessage } from "baileys";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import sharp from "sharp";
import type { CommandContext } from "../types/index.d.ts";

export type WorkerCard={title:string;body:string;buttonId:string;buttonLabel:string;buttons?:readonly {id:string;label:string}[];kind:"minero"|"hacker"|"recolector"|"explorador"};
// Fixed local assets; individual previews use the same thumbnail-link media as menu.
const bannerPaths={
  minero:"./assets/img/workers/minero.jpg",hacker:"./assets/img/workers/hacker.jpg",recolector:"./assets/img/workers/recolector.jpg",explorador:"./assets/img/workers/explorador.jpg",menu:"./assets/img/workers/cover.jpg"
} as const;
type PreviewCard={kind:keyof typeof bannerPaths;title:string};
type Cached={expires:number;media:proto.Message.IImageMessage};
const cache=new Map<string,Cached>();
const inflight=new Map<string,Promise<proto.Message.IImageMessage|undefined>>();
const TTL=6*60*60*1000;
type WorkerPreviewContext=Pick<CommandContext,"sock"|"from">&Partial<Pick<CommandContext,"msg">>;
async function workerMedia(ctx:WorkerPreviewContext,kind:PreviewCard["kind"],preview=true){
  const key=kind+":"+(preview?"thumbnail-link":"image");
  const hit=cache.get(key);
  if(hit&&hit.expires>Date.now())return hit.media;
  if(typeof ctx.sock.waUploadToServer!=="function")return undefined;
  const running=inflight.get(key);if(running)return running;
  const job=(async()=>{
    const path=resolve(bannerPaths[kind]);
    const media=preview
      ?(await prepareWAMessageMedia({image:createReadStream(path)},{upload:ctx.sock.waUploadToServer,mediaTypeOverride:"thumbnail-link"})).imageMessage??undefined
      :(await generateWAMessage(ctx.from,{image:await readFile(path)},{userJid:ctx.sock.user?.id||ctx.from,upload:ctx.sock.waUploadToServer})).message?.imageMessage??undefined;
    if(media)cache.set(key,{expires:Date.now()+TTL,media});
    return media;
  })();
  inflight.set(key,job);
  try{return await job;}finally{inflight.delete(key);}
}
function timestamp(ts:unknown){return typeof ts==="object"&&ts!==null&&"low" in ts?Number((ts as {low?:number}).low||0):Number(ts||0);}
export function buildWorkerPreview(card:PreviewCard,text:string,media:proto.Message.IImageMessage,mentions:readonly string[]=[]):proto.IMessage{
    const url="https://api.aetheryx.xyz/";
    return {extendedTextMessage:{
      text:text+"\n"+url,matchedText:url,canonicalUrl:url,
      description:"Aura Reed · Economy",title:"AURA REED · "+card.title,previewType:1,
      jpegThumbnail:media.jpegThumbnail,thumbnailDirectPath:media.directPath,
      thumbnailSha256:media.fileSha256,thumbnailEncSha256:media.fileEncSha256,
      mediaKey:media.mediaKey,mediaKeyTimestamp:timestamp(media.mediaKeyTimestamp),
      thumbnailHeight:media.height||320,thumbnailWidth:media.width||960,inviteLinkGroupTypeV2:0,
      ...(mentions.length?{contextInfo:{mentionedJid:[...mentions]}}:{})
    }} as proto.IMessage;
}
export async function sendWorkerPreview(ctx:WorkerPreviewContext,card:PreviewCard,text:string,mentions:readonly string[]=[]):Promise<boolean>{
  if(!ctx.sock.user?.id||typeof ctx.sock.relayMessage!=="function")return false;
  try{
    const media=await workerMedia(ctx,card.kind);if(!media)return false;
    const content=buildWorkerPreview(card,text,media,mentions);
    const message=generateWAMessageFromContent(ctx.from,content,{userJid:ctx.sock.user.id,...(ctx.msg?{quoted:ctx.msg as WAMessage}:{})});
    if(!message.message||!message.key.id)return false;
    await ctx.sock.relayMessage(ctx.from,message.message,{messageId:message.key.id});
    return true;
  }catch(error){cache.delete(card.kind+":thumbnail-link");console.warn("[worker-preview] Vista de texto:",error);return false;}
}

// Contextual inline preview on a native button message, not ExtendedTextMessage.
 // No media header, no image upload, no second continuation message.
const repeatThumbnails=new Map<PreviewCard["kind"],Promise<Buffer>>();
function workerRepeatThumbnail(kind:PreviewCard["kind"]){
  const cached=repeatThumbnails.get(kind);if(cached)return cached;
  const job=(async()=>{
    const path=resolve(bannerPaths[kind]);
    for(const width of [600,480,360]){
      const bytes=await sharp(path).resize({width,withoutEnlargement:true}).jpeg({quality:65}).toBuffer();
      if(bytes.length<=24000)return bytes;
    }
    return sharp(path).resize({width:240,withoutEnlargement:true}).jpeg({quality:45}).toBuffer();
  })();
  repeatThumbnails.set(kind,job);
  job.catch(()=>{if(repeatThumbnails.get(kind)===job)repeatThumbnails.delete(kind);});
  return job;
}
export function buildWorkerRepeat(card:PreviewCard,text:string,button:{id:string;label:string},thumbnail:Uint8Array):proto.IMessage{
  const I=proto.Message.InteractiveMessage;
  return {interactiveMessage:I.create({
    header:I.Header.create({hasMediaAttachment:false}),
    body:I.Body.create({text}),
    contextInfo:{externalAdReply:{
      title:"AURA REED · "+card.title,
      body:"Aura Reed · Economy",
      mediaType:1,thumbnail,sourceUrl:"https://api.aetheryx.xyz/",
      renderLargerThumbnail:true,showAdAttribution:false
    }},
    nativeFlowMessage:I.NativeFlowMessage.create({buttons:[{name:"quick_reply",buttonParamsJson:JSON.stringify({display_text:button.label,id:button.id})}],messageParamsJson:"{}",messageVersion:2})
  })};
}
export async function sendWorkerRepeat(ctx:CommandContext,card:PreviewCard,text:string,button:{id:string;label:string}):Promise<boolean>{
  if(!ctx.sock.user?.id||typeof ctx.sock.relayMessage!=="function")return false;
  try{
    const thumbnail=await workerRepeatThumbnail(card.kind);
    const content=buildWorkerRepeat(card,text,button,thumbnail);
    const message=generateWAMessageFromContent(ctx.from,content,{userJid:ctx.sock.user.id,...(ctx.msg?{quoted:ctx.msg as WAMessage}:{})});
    if(!message.message||!message.key.id)return false;
    await ctx.sock.relayMessage(ctx.from,message.message,{messageId:message.key.id,additionalNodes:[{tag:"biz",attrs:{},content:[{tag:"interactive",attrs:{type:"native_flow",v:"1"},content:[{tag:"native_flow",attrs:{v:"9",name:"mixed"}}]}]}]});
    return true;
  }catch(error){console.warn("[worker-repeat] Vista normal:",error);return false;}
}

export function decorateWorkerCard(body:string):string{
  return ["╭〔 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣",...body.split("\n").map(line=>line?"┃ "+line:"┃")].join("\n");
}
export function buildWorkerCarousel(body:string,entries:readonly WorkerCard[],media:readonly proto.Message.IImageMessage[]):proto.IMessage{
  if(entries.length!==media.length||media.some(m=>!m.directPath||!m.mediaKey))throw new Error("Missing carousel image media");
  const I=proto.Message.InteractiveMessage;
  const cards=entries.map((item,i)=>I.create({
    header:I.Header.create({title:item.title,hasMediaAttachment:true,imageMessage:media[i]}),
    body:I.Body.create({text:decorateWorkerCard(item.body)}),
    footer:I.Footer.create({text:"╰〔 ⚡ 𝐄𝐂𝐎𝐍𝐎𝐌𝐘 〕⬣"}),
    nativeFlowMessage:I.NativeFlowMessage.create({buttons:(item.buttons??[{id:item.buttonId,label:item.buttonLabel}]).map(button=>({name:"quick_reply",buttonParamsJson:JSON.stringify({display_text:button.label,id:button.id})})),messageParamsJson:"{}",messageVersion:2})
  }));
  const interactive=I.create({
    body:I.Body.create({text:body}),header:I.Header.create({hasMediaAttachment:false}),
    
    carouselMessage:I.CarouselMessage.create({cards,messageVersion:1,carouselCardType:1})
  });
  return {viewOnceMessage:{message:{messageContextInfo:{deviceListMetadata:{},deviceListMetadataVersion:2},interactiveMessage:interactive}}};
}
let carouselBusy=false;
export async function sendWorkerCarousel(ctx:CommandContext,body:string,entries:readonly WorkerCard[]):Promise<boolean>{
  if(carouselBusy||entries.length<2||entries.length>4||!ctx.sock.user?.id||typeof ctx.sock.relayMessage!=="function"||typeof ctx.sock.waUploadToServer!=="function")return false;
  carouselBusy=true;
  try{
    const I=proto.Message.InteractiveMessage;
    if(!I?.CarouselMessage||!I?.NativeFlowMessage)return false;
    const media:proto.Message.IImageMessage[]=[];
    for(const entry of entries){const image=await workerMedia(ctx,entry.kind,false);if(!image)return false;media.push(image);}
    const content=buildWorkerCarousel(body,entries,media);
    const message=generateWAMessageFromContent(ctx.from,content,{userJid:ctx.sock.user.id,quoted:ctx.msg as WAMessage});
    if(!message.message||!message.key.id)return false;
    await ctx.sock.relayMessage(ctx.from,message.message,{messageId:message.key.id,additionalNodes:[{tag:"biz",attrs:{},content:[{tag:"interactive",attrs:{type:"native_flow",v:"1"},content:[{tag:"native_flow",attrs:{v:"9",name:"mixed"}}]}]}]});
    return true;
  }catch(error){for(const entry of entries)cache.delete(entry.kind+":image");console.warn("[worker-carousel] Se usará el resumen de texto:",error);return false;}finally{carouselBusy=false;}
}
