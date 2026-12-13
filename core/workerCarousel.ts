import { prepareWAMessageMedia,generateWAMessageFromContent,proto,type WAMessage } from "baileys";
import { createReadStream } from "node:fs";
import { resolve } from "node:path";
import type { CommandContext } from "../types/index.d.ts";

export type WorkerCard={title:string;body:string;buttonId:string;buttonLabel:string;kind:"minero"|"hacker"|"recolector"|"explorador"};
// Fixed local assets; separate cache entries for the two WhatsApp encryption media types.
const bannerPaths={
  minero:"minero.jpg",hacker:"hacker.jpg",recolector:"recolector.jpg",explorador:"explorador.jpg"
} as const;
type Cached={expires:number;media:proto.Message.IImageMessage};
const cache=new Map<string,Cached>();
const inflight=new Map<string,Promise<proto.Message.IImageMessage|undefined>>();
const TTL=6*60*60*1000;
async function workerMedia(ctx:CommandContext,kind:WorkerCard["kind"],preview:boolean){
  const key=kind+":"+(preview?"thumbnail-link":"image");
  const hit=cache.get(key);
  if(hit&&hit.expires>Date.now())return hit.media;
  if(typeof ctx.sock.waUploadToServer!=="function")return undefined;
  const running=inflight.get(key);if(running)return running;
  const job=(async()=>{
    const prepared=await prepareWAMessageMedia(
      {image:createReadStream(resolve("./assets/img/workers",bannerPaths[kind]))},
      {upload:ctx.sock.waUploadToServer,...(preview?{mediaTypeOverride:"thumbnail-link" as const}:{})}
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
    const media=await workerMedia(ctx,card.kind,true);if(!media)return false;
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
let busy=false;
export async function sendWorkerCarousel(ctx:CommandContext,body:string,entries:readonly WorkerCard[]):Promise<boolean>{
  if(busy||entries.length<2||entries.length>4||!ctx.sock.user?.id||typeof ctx.sock.waUploadToServer!=="function"||typeof ctx.sock.relayMessage!=="function")return false;
  busy=true;
  try{
    const I=proto.Message.InteractiveMessage;
    if(!I?.CarouselMessage||!I?.NativeFlowMessage)return false;
    const cards:proto.Message.IInteractiveMessage[]=[];
    for(const item of entries){
      const imageMessage=await workerMedia(ctx,item.kind,false);
      if(!imageMessage)return false;
      cards.push(I.create({header:I.Header.create({title:item.title,hasMediaAttachment:true,imageMessage}),body:I.Body.create({text:item.body}),nativeFlowMessage:I.NativeFlowMessage.create({buttons:[{name:"quick_reply",buttonParamsJson:JSON.stringify({display_text:item.buttonLabel,id:item.buttonId})}],messageParamsJson:"{}",messageVersion:2})}));
    }
    const interactive=I.create({body:I.Body.create({text:body}),header:I.Header.create({hasMediaAttachment:false}),footer:I.Footer.create({text:"AURA REED · Desliza para ver más"}),carouselMessage:I.CarouselMessage.create({cards,messageVersion:1,carouselCardType:1})});
    const message=generateWAMessageFromContent(ctx.from,{viewOnceMessage:{message:{messageContextInfo:{deviceListMetadata:{},deviceListMetadataVersion:2},interactiveMessage:interactive}}},{userJid:ctx.sock.user.id,quoted:ctx.msg as WAMessage});
    if(!message.message||!message.key.id)return false;
    await ctx.sock.relayMessage(ctx.from,message.message,{messageId:message.key.id,additionalNodes:[{tag:"biz",attrs:{},content:[{tag:"interactive",attrs:{type:"native_flow",v:"1"},content:[{tag:"native_flow",attrs:{v:"9",name:"mixed"}}]}]}]});
    return true;
  }catch(error){for(const item of entries)cache.delete(item.kind+":image");console.warn("[worker-carousel] Vista de texto:",error);return false;}finally{busy=false;}
}
