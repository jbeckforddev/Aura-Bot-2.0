import { prepareWAMessageMedia,generateWAMessageFromContent,proto,type WAMessage } from "baileys";
import { createReadStream } from "node:fs";
import { resolve } from "node:path";
import type { CommandContext } from "../types/index.d.ts";

export type WorkerCard={title:string;body:string;buttonId:string;buttonLabel:string;kind:"minero"|"hacker"|"recolector"|"explorador"};
// Fixed local assets; individual previews use the same thumbnail-link media as menu.
const bannerPaths={
  minero:"./assets/img/workers/minero.jpg",hacker:"./assets/img/workers/hacker.jpg",recolector:"./assets/img/workers/recolector.jpg",explorador:"./assets/img/workers/explorador.jpg",menu:"./assets/img/BotBanner.jpg"
} as const;
type PreviewCard={kind:keyof typeof bannerPaths;title:string};
type Cached={expires:number;media:proto.Message.IImageMessage};
const cache=new Map<string,Cached>();
const inflight=new Map<string,Promise<proto.Message.IImageMessage|undefined>>();
const TTL=6*60*60*1000;
async function workerMedia(ctx:CommandContext,kind:PreviewCard["kind"]){
  const key=kind+":thumbnail-link";
  const hit=cache.get(key);
  if(hit&&hit.expires>Date.now())return hit.media;
  if(typeof ctx.sock.waUploadToServer!=="function")return undefined;
  const running=inflight.get(key);if(running)return running;
  const job=(async()=>{
    const prepared=await prepareWAMessageMedia(
      {image:createReadStream(resolve(bannerPaths[kind]))},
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
export function buildWorkerPreview(card:PreviewCard,text:string,media:proto.Message.IImageMessage):proto.IMessage{
    const url="https://api.aetheryx.xyz/";
    return {extendedTextMessage:{
      text:text+"\n"+url,matchedText:url,canonicalUrl:url,
      description:"Aura Reed · Economy",title:"AURA REED · "+card.title,previewType:1,
      jpegThumbnail:media.jpegThumbnail,thumbnailDirectPath:media.directPath,
      thumbnailSha256:media.fileSha256,thumbnailEncSha256:media.fileEncSha256,
      mediaKey:media.mediaKey,mediaKeyTimestamp:timestamp(media.mediaKeyTimestamp),
      thumbnailHeight:media.height||320,thumbnailWidth:media.width||960,inviteLinkGroupTypeV2:0
    }} as proto.IMessage;
}
export async function sendWorkerPreview(ctx:CommandContext,card:PreviewCard,text:string):Promise<boolean>{
  if(!ctx.sock.user?.id||typeof ctx.sock.relayMessage!=="function")return false;
  try{
    const media=await workerMedia(ctx,card.kind);if(!media)return false;
    const content=buildWorkerPreview(card,text,media);
    const message=generateWAMessageFromContent(ctx.from,content,{userJid:ctx.sock.user.id,quoted:ctx.msg as WAMessage});
    if(!message.message||!message.key.id)return false;
    await ctx.sock.relayMessage(ctx.from,message.message,{messageId:message.key.id});
    return true;
  }catch(error){cache.delete(card.kind+":thumbnail-link");console.warn("[worker-preview] Vista de texto:",error);return false;}
}
