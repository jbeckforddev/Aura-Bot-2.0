import test from "node:test";
import assert from "node:assert/strict";
import { proto } from "baileys";
import { buildWorkerPreview,sendWorkerPreview,buildWorkerCarousel,sendWorkerCarousel } from "../core/workerCarousel.ts";

test("menu and four individual cards use extended text link preview, not interactive or image messages",()=>{
  for(const kind of ["menu","minero","hacker","recolector","explorador"]){
    const thumbnail=new Uint8Array([255,216,255,217]);
    const m=buildWorkerPreview({kind,title:kind},"Aura Reed",{jpegThumbnail:thumbnail,directPath:"/test",fileSha256:thumbnail,fileEncSha256:thumbnail,mediaKey:thumbnail,mediaKeyTimestamp:123,width:960,height:320});
    const decoded=proto.Message.decode(proto.Message.encode(m).finish());
    const e=decoded.extendedTextMessage;
    assert.ok(e);assert.equal(e.previewType,1);assert.equal(e.thumbnailWidth,960);assert.equal(e.thumbnailHeight,320);
    assert.equal(e.matchedText,e.canonicalUrl);assert.ok(e.text.includes(e.matchedText));
    assert.equal(e.thumbnailDirectPath,"/test");assert.deepEqual([...e.jpegThumbnail],[...thumbnail]);
    assert.ok(!decoded.interactiveMessage&&!decoded.viewOnceMessage&&!decoded.imageMessage);
  }
});
test("unsupported transport returns false for plain text fallback",async()=>{
  assert.equal(await sendWorkerPreview({sock:{}},{kind:"menu",title:"Trabajadores"},"Texto"),false);
});

test("text-only cards roundtrip without media and use read-only commands",()=>{
  const entries=["minero","hacker","recolector","explorador"].map(kind=>({kind,title:kind,body:"Aura Reed "+kind,buttonId:".worker info "+kind,buttonLabel:"Ver"}));
  const wire=proto.Message.encode(buildWorkerCarousel("Trabajadores",entries)).finish();
  const decoded=proto.Message.decode(wire);
  const cards=decoded.viewOnceMessage.message.interactiveMessage.carouselMessage.cards;
  assert.equal(cards.length,4);
  for(let i=0;i<4;i++){
    assert.equal(cards[i].header.hasMediaAttachment,false);
    assert.ok(!cards[i].header.imageMessage&&!cards[i].header.jpegThumbnail&&!cards[i].header.videoMessage);
    assert.equal(cards[i].body.text,entries[i].body);
    assert.equal(JSON.parse(cards[i].nativeFlowMessage.buttons[0].buttonParamsJson).id,entries[i].buttonId);
  }
  assert.ok(wire.length<5000);
});
test("missing carousel transport falls back to the already-sent summary",async()=>{
  assert.equal(await sendWorkerCarousel({sock:{}},"Trabajadores",[]),false);
});
