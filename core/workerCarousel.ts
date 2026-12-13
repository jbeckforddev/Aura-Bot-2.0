import { prepareWAMessageMedia,generateWAMessageFromContent,proto,type WAMessage } from "baileys";
import { createReadStream } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import type { CommandContext } from "../types/index.d.ts";

export type WorkerCard={title:string;body:string;buttonId:string;buttonLabel:string;kind:"minero"|"hacker"|"recolector"|"explorador"};
// Fixed local assets; individual previews use the same thumbnail-link media as menu.
const bannerPaths={
  minero:"minero.jpg",hacker:"hacker.jpg",recolector:"recolector.jpg",explorador:"explorador.jpg"
} as const;
type Cached={expires:number;media:proto.Message.IImageMessage};
const cache=new Map<string,Cached>();
const inflight=new Map<string,Promise<proto.Message.IImageMessage|undefined>>();
const TTL=6*60*60*1000;
async function workerMedia(ctx:CommandContext,kind:WorkerCard["kind"]){
  const key=kind+":thumbnail-link";
  const hit=cache.get(key);
  if(hit&&hit.expires>Date.now())return hit.media;
  if(typeof ctx.sock.waUploadToServer!=="function")return undefined;
  const running=inflight.get(key);if(running)return running;
  const job=(async()=>{
    const prepared=await prepareWAMessageMedia(
      {image:createReadStream(resolve("./assets/img/workers",bannerPaths[kind]))},
      {upload:ctx.sock.waUploadToServer,mediaTypeOverride:"thumbnail-link"}
    );
    const media=prepared.imageMessage??undefined;
    if(media)cache.set(key,{expires:Date.now()+TTL,media});
    return media;
  })();
  inflight.set(key,job);
  try{return await job;}finally{inflight.delete(key);}
}
function timestamp(ts:unknown){return typeof ts==="object"&&ts!==null&&"low" in ts?Number((ts as {low?:number}).low||0):Number(ts||0);}
export async function sendWorkerPreview(ctx:CommandContext,card:WorkerCard,text:string):Promise<boolean>{
  if(!ctx.sock.user?.id||typeof ctx.sock.relayMessage!=="function")return false;
  try{
    const media=await workerMedia(ctx,card.kind);if(!media)return false;
    const url="https://api.aetheryx.xyz/";
    const content={extendedTextMessage:{
      text:text+"\n"+url,matchedText:url,canonicalUrl:url,
      description:"Aura Reed · Economy",title:"AURA REED · "+card.title,previewType:1,
      jpegThumbnail:media.jpegThumbnail,thumbnailDirectPath:media.directPath,
      thumbnailSha256:media.fileSha256,thumbnailEncSha256:media.fileEncSha256,
      mediaKey:media.mediaKey,mediaKeyTimestamp:timestamp(media.mediaKeyTimestamp),
      thumbnailHeight:media.height||320,thumbnailWidth:media.width||960,inviteLinkGroupTypeV2:0
    }} as proto.IMessage;
    const message=generateWAMessageFromContent(ctx.from,content,{userJid:ctx.sock.user.id,quoted:ctx.msg as WAMessage});
    if(!message.message||!message.key.id)return false;
    await ctx.sock.relayMessage(ctx.from,message.message,{messageId:message.key.id});
    return true;
  }catch(error){cache.delete(card.kind+":thumbnail-link");console.warn("[worker-preview] Vista de texto:",error);return false;}
}
// Inline JPEG header is a distinct WAProto Header.media alternative, not imageMessage.
// No remote media upload/download is required for the carousel payload itself.
// Client rendering of this header alternative must still be verified on WhatsApp.
const thumbnails=new Map<WorkerCard["kind"],Promise<Buffer>>();
async function inlineThumbnail(kind:WorkerCard["kind"]):Promise<Buffer>{
  const cached=thumbnails.get(kind);if(cached)return cached;
  const job=(async()=>{
    const input=resolve("./assets/img/workers",bannerPaths[kind]);
    for(const quality of [80,65,50,35]){
      const jpeg=await sharp(input).resize(600,200,{fit:"inside",withoutEnlargement:true}).jpeg({quality,mozjpeg:true}).toBuffer();
      if(jpeg.length<=24000)return jpeg;
    }
    const jpeg=await sharp(input).resize(420,140,{fit:"inside",withoutEnlargement:true}).jpeg({quality:40,mozjpeg:true}).toBuffer();
    if(jpeg.length>24000)throw new Error("Miniatura Worker demasiado grande.");
    return jpeg;
  })();
  thumbnails.set(kind,job);
  try{return await job;}catch(error){thumbnails.delete(kind);throw error;}
}
export function workerCardBody(card:WorkerCard):string{
  return ["╭〔 ⚡ 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣","┃ "+card.title.toUpperCase(),"╰━━━━━━━━━━━━⬣",
    ...card.body.split("\n").map(line=>line?"┃ "+line:"┃"),"╰━━━━━━━━━━━━⬣"].join("\n");
}
let busy=false;
export async function sendWorkerCarousel(ctx:CommandContext,body:string,entries:readonly WorkerCard[]):Promise<boolean>{
  if(busy||entries.length<2||entries.length>4||!ctx.sock.user?.id||typeof ctx.sock.relayMessage!=="function")return false;
  busy=true;
  try{
    const I=proto.Message.InteractiveMessage;
    if(!I?.CarouselMessage||!I?.NativeFlowMessage)return false;
    const cards:proto.Message.IInteractiveMessage[]=[];
    for(const item of entries){
      const jpegThumbnail=await inlineThumbnail(item.kind);
      cards.push(I.create({header:I.Header.create({hasMediaAttachment:true,jpegThumbnail}),body:I.Body.create({text:workerCardBody(item)}),nativeFlowMessage:I.NativeFlowMessage.create({buttons:[{name:"quick_reply",buttonParamsJson:JSON.stringify({display_text:item.buttonLabel,id:item.buttonId})}],messageParamsJson:"{}",messageVersion:2})}));
    }
    const interactive=I.create({body:I.Body.create({text:body}),header:I.Header.create({hasMediaAttachment:false}),footer:I.Footer.create({text:"╰〔 ⚡ 𝐄𝐂𝐎𝐍𝐎𝐌𝐘 〕⬣ · Desliza"}),carouselMessage:I.CarouselMessage.create({cards,messageVersion:1,carouselCardType:1})});
    const message=generateWAMessageFromContent(ctx.from,{viewOnceMessage:{message:{messageContextInfo:{deviceListMetadata:{},deviceListMetadataVersion:2},interactiveMessage:interactive}}},{userJid:ctx.sock.user.id,quoted:ctx.msg as WAMessage});
    if(!message.message||!message.key.id)return false;
    await ctx.sock.relayMessage(ctx.from,message.message,{messageId:message.key.id,additionalNodes:[{tag:"biz",attrs:{},content:[{tag:"interactive",attrs:{type:"native_flow",v:"1"},content:[{tag:"native_flow",attrs:{v:"9",name:"mixed"}}]}]}]});
    return true;
  }catch(error){console.warn("[worker-carousel] Vista de texto:",error);return false;}finally{busy=false;}
}
