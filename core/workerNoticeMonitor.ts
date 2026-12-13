import { jidNormalizedUser } from "baileys";
import { db, getWorkerNoticeStore, invalidateGroupDbCache, invalidateBotDbCache } from "../database/AuraDB.ts";
import { getActiveBotSockets } from "../connection/activeBotRegistry.ts";
import { isPrimaryBotForGroup } from "./groupModeration.ts";
import { formatMoney } from "./economyConfig.ts";
import { WORKERS } from "./workerEconomy.ts";
import type { ExtendedWASocket } from "../types/index.d.ts";

const jid=(value:unknown)=>jidNormalizedUser(String(value||""));
function identities(values:unknown[]){return new Set(values.filter(Boolean).map(jid).filter(Boolean));}
function matches(p:unknown,ids:Set<string>){
  const v=p as Record<string,unknown>;
  return [v.id,v.lid,v.phoneNumber,v.jid].some(x=>Boolean(x)&&ids.has(jid(x)));
}
function blocked(group:ReturnType<typeof db.getGroup>,sock:ExtendedWASocket,row:{group:string;bot:string},ids:Set<string>){
  const restricted=group.restrictedCommands??group.data?.restrictedCommands;
  const categories=group.catBlocked??group.data?.catBlocked;
  const muted=group.mutedUsers??group.data?.mutedUsers;
  const names=["worker","workers","trabajadores"];
  return Boolean(group.chatBanned||group.botOn===0||group.self||group.privateMode||group.adminMode||group.onlyAdmin
    ||!isPrimaryBotForGroup(sock,row.group,db,group.primaryBot??null)
    ||(Array.isArray(restricted)&&restricted.some(v=>names.includes(String(v).trim().replace(/^\./,"").toLowerCase())))
    ||(Array.isArray(categories)&&categories.some(v=>String(v).toLowerCase()==="economy"))
    ||(Array.isArray(muted)&&muted.some(v=>ids.has(jid(v)))));
}
let running=false;
export async function runWorkerNoticeTick(){
  if(running)return;running=true;
  try{
    const sockets=new Map<string,ExtendedWASocket>();
    for(const s of [globalThis.mainSocket,...getActiveBotSockets()]){
      if(!s?.user?.id||s.ws?.isOpen!==true)continue;
      const id=jid(s.user.id);if(id)sockets.set(id,s);
    }
    if(!sockets.size)return;
    const store=getWorkerNoticeStore();
    for(const row of store.due([...sockets.keys()],Date.now(),12)){
      const sock=sockets.get(row.bot);if(!sock)continue;
      try{
        const current=store.identity(row);
        if(!current||current.owner!==row.owner||current.banned){store.claim(row,Date.now());continue;}
        const ids=identities(current.identities);
        invalidateGroupDbCache(row.group);invalidateBotDbCache(row.bot);
        const group=db.getGroup(row.group),bot=db.getBot(row.bot);
        if(bot.status!=="active"||Number(bot.modSelf??0)===1||blocked(group,sock,row,ids)){store.defer(row,Date.now());continue;}
        const meta=await sock.groupMetadata(row.group);
        const participant=meta?.participants?.find(p=>matches(p,ids));
        const botUser=sock.user as unknown as Record<string,unknown>;
        const botIds=identities([sock.user?.id,botUser.lid,sock.subBotId,bot.bot_id,bot.lid?String(bot.lid).replace(/@lid$/,"")+"@lid":null]);
        const botParticipant=meta?.participants?.find(p=>matches(p,botIds));
        if(!participant?.id||!botParticipant||(meta.announce&&!botParticipant.admin)){store.defer(row,Date.now());continue;}
        invalidateGroupDbCache(row.group);
        if(blocked(db.getGroup(row.group),sock,row,ids)){store.defer(row,Date.now());continue;}
        const notices=store.claim(row,Date.now());if(!notices.length)continue;
        const lines=notices.map(n=>WORKERS[n.kind].label+": +"+(n.kind==="minero"?formatMoney(n.amount,row.bot):n.kind==="hacker"?n.amount+" EXP":n.kind==="recolector"?n.amount+" materiales":n.amount+" pase(s) Gacha"));
        const text=["╭〔 🔔 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣","┃ 𝐍𝐔𝐄𝐕𝐀𝐒 𝐑𝐄𝐂𝐎𝐌𝐏𝐄𝐍𝐒𝐀𝐒","╰━━━━━━━━━━━━⬣","┃ @"+participant.id.split("@")[0].split(":")[0],...lines.map(l=>"┃ "+l),"┃ Cobra con "+row.prefix+"worker cobrar","╰〔 ⚡ 𝐄𝐂𝐎𝐍𝐎𝐌𝐘 〕⬣"].join("\n");
        await sock.sendMessage(row.group,{text,mentions:[participant.id]});
      }catch(error){store.defer(row,Date.now());console.warn("[worker-avisos]",error);}
    }
  }finally{running=false;}
}
export function startWorkerNoticeMonitor(){
  try{getWorkerNoticeStore();}catch(error){console.warn("[worker-avisos] Inicialización:",error);}
  const timer=setInterval(()=>void runWorkerNoticeTick().catch(error=>console.warn("[worker-avisos]",error)),60000);
  timer.unref?.();return ()=>clearInterval(timer);
}
