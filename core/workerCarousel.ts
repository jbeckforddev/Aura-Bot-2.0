import { generateWAMessage,generateWAMessageFromContent,proto,type WAMessage } from "baileys";
import sharp from "sharp";
import type { CommandContext } from "../types/index.d.ts";

export type WorkerCard={title:string;body:string;buttonId:string;buttonLabel:string;kind:"minero"|"hacker"|"recolector"|"explorador"};
const themes={
  minero:["#664320","#f4c76e","MINERO","AURACOINS"],
  hacker:["#173c49","#72e5d4","HACKER","EXPERIENCIA"],
  recolector:["#29432c","#a9db91","RECOLECTOR","MATERIALES"],
  explorador:["#3d2859","#d5b1ff","EXPLORADOR","GACHA"]
} as const;
let busy=false;
export async function sendWorkerCarousel(ctx:CommandContext,body:string,entries:readonly WorkerCard[]):Promise<boolean>{
  if(busy||entries.length<2||entries.length>4||!ctx.sock.user?.id||typeof ctx.sock.waUploadToServer!=="function"||typeof ctx.sock.relayMessage!=="function")return false;
  busy=true;
  try{
    const I=proto.Message.InteractiveMessage;
    if(!I?.CarouselMessage||!I?.NativeFlowMessage)return false;
    const cards:proto.Message.IInteractiveMessage[]=[];
    for(const item of entries){
      const [bg,fg,name,reward]=themes[item.kind];
      const svg='<svg xmlns="http://www.w3.org/2000/svg" width="600" height="320"><rect width="600" height="320" rx="24" fill="'+bg+'"/><rect x="28" y="28" width="544" height="264" rx="16" fill="none" stroke="'+fg+'" stroke-width="2"/><text x="300" y="95" text-anchor="middle" fill="'+fg+'" font-family="sans-serif" font-size="24">AURA REED</text><text x="300" y="168" text-anchor="middle" fill="white" font-family="sans-serif" font-weight="bold" font-size="48">'+name+'</text><text x="300" y="225" text-anchor="middle" fill="'+fg+'" font-family="sans-serif" font-size="24">'+reward+'</text></svg>';
      const image=await sharp(Buffer.from(svg)).png().toBuffer();
      const media=await generateWAMessage(ctx.from,{image},{userJid:ctx.sock.user.id,upload:ctx.sock.waUploadToServer});
      const imageMessage=media.message?.imageMessage;if(!imageMessage)return false;
      cards.push(I.create({header:I.Header.create({title:item.title,hasMediaAttachment:true,imageMessage}),body:I.Body.create({text:item.body}),nativeFlowMessage:I.NativeFlowMessage.create({buttons:[{name:"quick_reply",buttonParamsJson:JSON.stringify({display_text:item.buttonLabel,id:item.buttonId})}],messageParamsJson:"{}",messageVersion:2})}));
    }
    const interactive=I.create({body:I.Body.create({text:body}),header:I.Header.create({hasMediaAttachment:false}),footer:I.Footer.create({text:"AURA REED · Desliza para ver más"}),carouselMessage:I.CarouselMessage.create({cards,messageVersion:1,carouselCardType:1})});
    const message=generateWAMessageFromContent(ctx.from,{viewOnceMessage:{message:{messageContextInfo:{deviceListMetadata:{},deviceListMetadataVersion:2},interactiveMessage:interactive}}},{userJid:ctx.sock.user.id,quoted:ctx.msg as WAMessage});
    if(!message.message||!message.key.id)return false;
    await ctx.sock.relayMessage(ctx.from,message.message,{messageId:message.key.id,additionalNodes:[{tag:"biz",attrs:{},content:[{tag:"interactive",attrs:{type:"native_flow",v:"1"},content:[{tag:"native_flow",attrs:{v:"9",name:"mixed"}}]}]}]});
    return true;
  }catch(error){console.warn("[worker-carousel] Vista de texto:",error);return false;}finally{busy=false;}
}
