import { generateWAMessage,generateWAMessageFromContent,proto,type WAMessage } from "baileys";
import type { CommandContext } from "../types/index.d.ts";

export interface CarouselCard {
  id:number;
  url:string;
  title:string;
  body:string;
  buttonId:string;
  ownerJid?:string;
}
// Bound concurrent uploads across all groups and sockets in this process.
// If busy, the caller falls back to its ordinary card instead of queueing work.
let carouselBusy=false;
export async function sendGachaCarousel(ctx:CommandContext,body:string,entries:readonly CarouselCard[]):Promise<boolean>{
  if(carouselBusy||entries.length<2||entries.length>10||!ctx.sock.user?.id||typeof ctx.sock.waUploadToServer!=="function"||typeof ctx.sock.relayMessage!=="function")return false;
  carouselBusy=true;
  try{
    const I=proto.Message.InteractiveMessage;
    if(!I?.CarouselMessage||!I?.NativeFlowMessage)return false;
    const cards:proto.Message.IInteractiveMessage[]=[];
    // Prepare the media with the same upload API used by Aura's existing album sender.
    // Sequential uploads avoid spawning ten requests per group.
    for(const item of entries){
      const media=await generateWAMessage(ctx.from,{image:{url:item.url}},{userJid:ctx.sock.user.id,upload:ctx.sock.waUploadToServer});
      const imageMessage=media.message?.imageMessage;
      if(!imageMessage)return false;
      cards.push(I.create({
        header:I.Header.create({title:item.title,hasMediaAttachment:true,imageMessage}),
        body:I.Body.create({text:item.body}),
        footer:I.Footer.create({text:"Aura Reed · Gacha"}),
        ...(item.ownerJid?{contextInfo:{mentionedJid:[item.ownerJid]}}:{}),
        nativeFlowMessage:I.NativeFlowMessage.create({
          buttons:[{name:"quick_reply",buttonParamsJson:JSON.stringify({display_text:"Ver ficha",id:item.buttonId})}],
          messageParamsJson:"{}",messageVersion:2
        })
      }));
    }
    const interactive=I.create({
      body:I.Body.create({text:body}),
      header:I.Header.create({hasMediaAttachment:false}),
      footer:I.Footer.create({text:"Desliza horizontalmente · Ver ficha para ampliar"}),
      carouselMessage:I.CarouselMessage.create({cards,messageVersion:1,carouselCardType:1})
    });
    const message=generateWAMessageFromContent(ctx.from,{
      viewOnceMessage:{message:{
        messageContextInfo:{deviceListMetadata:{},deviceListMetadataVersion:2},
        interactiveMessage:interactive
      }}
    },{userJid:ctx.sock.user.id,quoted:ctx.msg as WAMessage});
    if(!message.message||!message.key.id)return false;
    await ctx.sock.relayMessage(ctx.from,message.message,{
      messageId:message.key.id,
      additionalNodes:[{tag:"biz",attrs:{},content:[{tag:"interactive",attrs:{type:"native_flow",v:"1"},content:[{tag:"native_flow",attrs:{v:"9",name:"mixed"}}]}]}]
    });
    return true;
  }catch(error){
    console.warn("[gacha-carousel] Falling back to a normal preview:",error);
    return false;
  }finally{carouselBusy=false;}
}
