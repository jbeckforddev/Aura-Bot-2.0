import { generateWAMessageFromContent, prepareWAMessageMedia, type proto } from "baileys";
import { withEconomyTransaction, db } from "../database/AuraDB.ts";
import { getEconomyUser, setEconomyUser, formatMoney } from "./economyConfig.ts";
import { grantWorkerDiscovery, type WorkerGrantedCard, type WorkerGrantReceipt, type getGachaClaimedCards } from "../database/gachaDB.ts";
import { getGachaCharacters, gachaImageAllowed, type GachaCharacter } from "./gachaRuntime.ts";
import { readWorkers, settleWorkers, enableWorkerJackpots, workerDrawAllowed, type WorkerFind } from "./workerEconomy.ts";
import type { CommandContext } from "../types/index.d.ts";

const rarities=["Especial","Super especial","Épico","Mítico","Legendario"] as const;
const weights=[50,25,15,8,2];
type DiscoveryImage=GachaCharacter["images"][number]&{rarity?:GachaCharacter["rarity"];value?:number;type?:string;source?:string;artist?:string;artSource?:string};
const rank=(c:GachaCharacter)=>Math.max(0,rarities.indexOf(c.rarity));

// Higher production/level favor rarer tiers; radar gives an extra candidate roll.
// An owned image or legacy whole-character ownership is never a candidate.
export function chooseWorkerCard(catalog:readonly GachaCharacter[],owned:ReturnType<typeof getGachaClaimedCards>,find:WorkerFind,random=Math.random):WorkerGrantedCard|undefined {
  const taken=new Map<string,Set<number|null>>();
  for(const row of owned){const set=taken.get(row.character_id)??new Set<number|null>();set.add(row.image_id);taken.set(row.character_id,set);}
  const available=catalog.flatMap(c=>{
    const set=taken.get(c.id);
    if(set?.has(null))return [];
    const images=c.images.filter(i=>!set?.has(i.id));
    return images.length?[{...c,images}]:[];
  });
  if(!available.length)return undefined;
  // Match the rarity of the exact image variant, preserving compatibility with legacy catalogs.
  const tiers=rarities.map((rarity)=>available.flatMap(c=>{
    const images=c.images.filter(i=>((i as DiscoveryImage).rarity??c.rarity)===rarity);
    return images.length?[{...c,rarity,images}]:[];
  }));
  const adjusted=weights.map((w,i)=>tiers[i].length?w*(1+i*(find.produccion*.10+(find.level-1)*.025)):0);
  function pick(){
    let cursor=random()*adjusted.reduce((a,b)=>a+b,0),tier=0;
    for(let i=0;i<adjusted.length;i++){if(adjusted[i]>0){tier=i;cursor-=adjusted[i];if(cursor<0)break;}}
    const pool=tiers[tier];return pool[Math.min(pool.length-1,Math.floor(random()*pool.length))]!;
  }
  let c=pick();
  if(random()<find.seguridad*.12){const other=pick();if(rank(other)>rank(c))c=other;}
  const image=c.images[Math.min(c.images.length-1,Math.floor(random()*c.images.length))]!;
  return {characterId:c.id,imageId:image.id};
}
export function discoveryAllowed(group:string):boolean {
  if(!group.endsWith("@g.us"))return false;
  const g=db.getGroup(group);
  if(Number(((g.data as Record<string,unknown>|undefined)?.workerDisabled)??0)===1)return false;
  return workerDrawAllowed(g.restrictedCommands??g.data?.restrictedCommands,g.catBlocked??g.data?.catBlocked,["rw","roll","randomdraw","random","gacha","rollwaifu","claim","c"]);
}
// No network or cross-database transaction here; queue is committed before delivery.
export function settleCollector(identity:string,now:number){
  return withEconomyTransaction(identity,()=>{
    const user=getEconomyUser(identity),state=readWorkers(user.workerEconomy);
    if(!state.roster.recolector)return {materials:0};
    const before=JSON.stringify(state);
    const payout=settleWorkers(state,now,true);
    enableWorkerJackpots({...state,roster:{recolector:state.roster.recolector}});
    if(before!==JSON.stringify(state))setEconomyUser(identity,{...user,workerEconomy:state});
    return payout;
  });
}
export type WorkerDelivery={find:WorkerFind;receipt:WorkerGrantReceipt};
// One discovery batch per invocation keeps the monitor bounded. Never hold an Aura.db
// write lock while opening a GachaAura.db write transaction (market also uses both).
export function deliverWorkerDiscovery(identity:string,group:string,recipient:string):WorkerDelivery|null {
  if(!discoveryAllowed(group))return null;
  const find=withEconomyTransaction(identity,()=>readWorkers(getEconomyUser(identity).workerEconomy).finds?.[0]);
  if(!find)return null;
  const receipt=grantWorkerDiscovery(find.id,group,recipient,find.count,owned=>chooseWorkerCard(getGachaCharacters(),owned,find));
  if(!receipt)return null; // no free cards: leave the discovery queued, do not consume it
  const acknowledged=withEconomyTransaction(identity,()=>{
    const user=getEconomyUser(identity),state=readWorkers(user.workerEconomy);
    if(!state.finds?.some(f=>f.id===find.id))return false;
    state.finds=state.finds.filter(f=>f.id!==find.id);
    if(!state.finds.length)delete state.finds;
    setEconomyUser(identity,{...user,workerEconomy:state});
    return true;
  });
  return acknowledged?{find,receipt}:null;
}
type SendContext=Pick<CommandContext,"sock"|"from">;
const mentionText=(jid:string)=>"@"+jid.split("@")[0].split(":")[0];
const stamp=(v:unknown)=>typeof v==="object"&&v!==null&&"low" in v?Number((v as {low:number}).low):Number(v||0);

export async function sendWorkerDiscovery(ctx:SendContext,delivery:WorkerDelivery,mention:string):Promise<void>{
  if(delivery.receipt.group!==ctx.from)return; // recovery may have completed in a different group
  for(const card of delivery.receipt.cards){
    const c=getGachaCharacters().find(v=>v.id===card.characterId);
    const image=c?.images.find(v=>v.id===card.imageId) as DiscoveryImage|undefined;
    const votes=await import("../database/gachaMarketDB.ts").then(m=>m.voteCount(ctx.from,card.characterId)).catch(()=>0);
    const text=["╭〔 "+(delivery.find.jackpot?"💎":"🎒")+" 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣",
      "┃ "+(delivery.find.jackpot?"𝐉𝐀𝐂𝐊𝐏𝐎𝐓 · 𝐇𝐀𝐋𝐋𝐀𝐙𝐆𝐎":"𝐏𝐄𝐑𝐒𝐎𝐍𝐀𝐉𝐄 𝐄𝐍𝐂𝐎𝐍𝐓𝐑𝐀𝐃𝐎"),
      "╰━━━━━━━━━━━━⬣","┃ "+mentionText(mention),"┃ Tu Recolector encontró un personaje.",
      "┃ 🌸 Nombre: "+(c?.name??card.characterId),"┃ ✦ ID: #"+card.imageId,
      "┃ ✨ Rareza: "+(image?.rarity??c?.rarity??"Sin datos"),"┃ 💰 Valor: "+formatMoney((image?.value??c?.value??0)+votes*100,ctx.sock.user?.id??""),
      "┃ 👤 Tipo: "+(image?.type??c?.type??"Sin datos"),"┃ 📺 Fuente: "+(image?.source||c?.source||"Sin serie"),"┃ 🗳️ Votos: "+votes,
      ...(image?.artist?["┃ Arte: "+image.artist]:[]),...(image?.artSource?["┃ Fuente artística: "+image.artSource]:[]),
      "┃ ✅ Añadido directamente a tu harén.","╰〔 ⚡ 𝐆𝐀𝐂𝐇𝐀 〕⬣"].join("\n");
    if(image&&gachaImageAllowed(card.characterId)&&ctx.sock.user?.id&&typeof ctx.sock.waUploadToServer==="function"){
      try{
        const media=(await prepareWAMessageMedia({image:{url:image.url}},{upload:ctx.sock.waUploadToServer,mediaTypeOverride:"thumbnail-link"})).imageMessage;
        if(!media)throw Error("Missing thumbnail");
        const content={extendedTextMessage:{text:text+"\n"+image.url,matchedText:image.url,canonicalUrl:image.url,
          title:c?.name??card.characterId,description:"Aura Reed · Gacha",previewType:1,jpegThumbnail:media.jpegThumbnail,
          thumbnailDirectPath:media.directPath,thumbnailSha256:media.fileSha256,thumbnailEncSha256:media.fileEncSha256,
          mediaKey:media.mediaKey,mediaKeyTimestamp:stamp(media.mediaKeyTimestamp),thumbnailHeight:media.height||320,thumbnailWidth:media.width||320,
          contextInfo:{mentionedJid:[mention]}}} as proto.IMessage;
        const msg=generateWAMessageFromContent(ctx.from,content,{userJid:ctx.sock.user.id});
        if(!msg.message||!msg.key.id)throw Error("Missing message ID");
        await ctx.sock.relayMessage(ctx.from,msg.message,{messageId:msg.key.id});continue;
      }catch(error){console.warn("[worker-discovery] Vista de texto:",error);}
    }
    await ctx.sock.sendMessage(ctx.from,{text,mentions:[mention]});
  }
}
// Hecho por Lourtnyx Matterssmith [Lou-Nyx].
