import test from "node:test";
import assert from "node:assert/strict";
import { proto } from "baileys";
import { buildWorkerPreview,sendWorkerPreview,buildWorkerCarousel,sendWorkerCarousel,decorateWorkerCard,buildWorkerRepeat,sendWorkerRepeat } from "../core/workerCarousel.ts";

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

test("native carousel preserves variable action buttons and real images",()=>{
  const entries=["minero","hacker","recolector","explorador"].map((kind,i)=>{
    const choices=[["velocidad","⚡ Velocidad"],["produccion","💰 Producción"],["seguridad","🛡️ Seguridad"],["nivel","⬆ Subir nivel"]];
    const buttons=i===0?[{id:".worker accion "+kind+" contratar 0 owner",label:"Contratar"}]:choices.slice(0,i+1).map(([op,label])=>({id:".worker accion "+kind+" "+op+" 1 owner",label}));
    return {kind,title:kind,body:"Aura Reed "+kind,buttonId:buttons[0].id,buttonLabel:buttons[0].label,buttons};
  });
  const media=entries.map((e,i)=>({directPath:"/test/"+i,mediaKey:new Uint8Array(32).fill(i+1),fileSha256:new Uint8Array(32),fileEncSha256:new Uint8Array(32),mimetype:"image/jpeg",width:960,height:320}));
  const wire=proto.Message.encode(buildWorkerCarousel("Trabajadores",entries,media)).finish();
  const decoded=proto.Message.decode(wire);
  const cards=decoded.viewOnceMessage.message.interactiveMessage.carouselMessage.cards;
  assert.equal(cards.length,4);
  for(let i=0;i<4;i++){
    assert.equal(cards[i].header.hasMediaAttachment,true);
    assert.equal(cards[i].header.imageMessage.directPath,media[i].directPath);
    assert.ok(!cards[i].header.jpegThumbnail&&!cards[i].header.videoMessage);
    assert.equal(cards[i].body.text,decorateWorkerCard(entries[i].body));
    assert.ok(cards[i].body.text.startsWith("╭〔 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣\n┃ "));
    assert.equal(cards[i].footer.text,"╰〔 ⚡ 𝐄𝐂𝐎𝐍𝐎𝐌𝐘 〕⬣");
    assert.equal(cards[i].nativeFlowMessage.buttons.length,entries[i].buttons.length);
    assert.deepEqual(cards[i].nativeFlowMessage.buttons.map(b=>JSON.parse(b.buttonParamsJson)),entries[i].buttons.map(b=>({display_text:b.label,id:b.id})));
  }
  assert.throws(()=>buildWorkerCarousel("Trabajadores",entries,[]));
});
test("missing carousel transport returns false for text fallback",async()=>{
  assert.equal(await sendWorkerCarousel({sock:{}},"Trabajadores",[]),false);
});

test("single interactive receipt embeds a contextual preview and one guarded action without media attachment",()=>{
  const button={id:".worker accion explorador nivel 3 owner",label:"⬆ Subir nivel"};
  const thumbnail=new Uint8Array([255,216,255,217]);
  const msg=proto.Message.decode(proto.Message.encode(buildWorkerRepeat({kind:"explorador",title:"Explorador"},"Próxima: 4/10",button,thumbnail)).finish());
  const i=msg.interactiveMessage;
  assert.equal(i.header.hasMediaAttachment,false);
  assert.ok(!i.header.imageMessage&&!i.header.jpegThumbnail&&!i.header.videoMessage);
  assert.equal(i.body.text,"Próxima: 4/10");
  assert.equal(i.contextInfo.externalAdReply.title,"AURA REED · Explorador");
  assert.deepEqual([...i.contextInfo.externalAdReply.thumbnail],[...thumbnail]);
  assert.equal(i.nativeFlowMessage.buttons.length,1);
  assert.deepEqual(JSON.parse(i.nativeFlowMessage.buttons[0].buttonParamsJson),{display_text:button.label,id:button.id});
  assert.ok(!i.carouselMessage&&!msg.extendedTextMessage&&!msg.imageMessage);
});
test("repeat unsupported transport returns false",async()=>{
  assert.equal(await sendWorkerRepeat({sock:{}},{kind:"explorador",title:"Explorador"},"Continuar",{id:"x",label:"x"}),false);
});
