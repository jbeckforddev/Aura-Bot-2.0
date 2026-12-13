import test from "node:test";
import assert from "node:assert/strict";
import { proto } from "baileys";
import sharp from "sharp";
import { sendWorkerCarousel,workerCardBody } from "../core/workerCarousel.ts";

const kinds=["minero","hacker","recolector","explorador"];
const cards=kinds.map(kind=>({kind,title:kind.toUpperCase(),body:"Nivel: *10/10*\n\nPago: 8h",buttonId:".worker mejorar "+kind,buttonLabel:"Ver mejoras"}));
const from="120363000000000001@g.us";
const user="10000000001@s.whatsapp.net";

test("four real JPEG thumbnails survive Baileys protobuf roundtrip with no media uploads",async()=>{
  const sent=[];
  let uploads=0;
  const ctx={from,msg:{key:{remoteJid:from,participant:user,id:"TEST001",fromMe:false},message:{conversation:".worker info"}},sock:{
    user:{id:"10000000002@s.whatsapp.net"},
    waUploadToServer:async()=>{uploads++;throw Error("Unexpected upload");},
    relayMessage:async(jid,message,options)=>{sent.push({jid,message,options});}
  }};
  assert.equal(await sendWorkerCarousel(ctx,"AURA REED",cards),true);
  assert.equal(sent.length,1);
  assert.equal(sent[0].jid,from);
  assert.equal(uploads,0);
  const wire=proto.Message.encode(sent[0].message).finish();
  const round=proto.Message.decode(wire);
  const interactive=round.viewOnceMessage?.message?.interactiveMessage;
  const received=interactive?.carouselMessage?.cards;
  assert.equal(received?.length,4);
  let bytes=0;
  for(let i=0;i<4;i++){
    const card=received[i],header=card.header;
    const image=header?.jpegThumbnail;
    assert.ok(header?.hasMediaAttachment);
    assert.ok(image?.length>0&&image.length<=24000);
    bytes+=image.length;
    assert.ok(!header.imageMessage&&!header.videoMessage&&!header.documentMessage);
    const meta=await sharp(Buffer.from(image)).metadata();
    assert.equal(meta.format,"jpeg");
    assert.ok(meta.width<=600&&meta.height<=200);
    assert.equal(meta.width,meta.height*3);
    assert.equal(card.body.text,workerCardBody(cards[i]));
    assert.equal(JSON.parse(card.nativeFlowMessage.buttons[0].buttonParamsJson).id,cards[i].buttonId);
  }
  assert.ok(bytes<=96000);
  assert.ok(wire.length<110000);
  assert.equal(await sendWorkerCarousel(ctx,"AURA REED",cards),true);
  assert.equal(uploads,0);
  assert.equal(sent.length,2);
});

test("missing transport and rejected relay return false, so caller can show text",async()=>{
  assert.equal(await sendWorkerCarousel({from,sock:{}}, "AURA REED",cards),false);
  const ctx={from,msg:{key:{remoteJid:from,participant:user,id:"TEST002",fromMe:false},message:{conversation:".worker info"}},sock:{user:{id:"10000000002@s.whatsapp.net"},relayMessage:async()=>{throw Error("Expected test failure");}}};
  assert.equal(await sendWorkerCarousel(ctx,"AURA REED",cards),false);
});
