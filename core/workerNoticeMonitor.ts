import { jidNormalizedUser } from "baileys";
import { db, getWorkerNoticeStore, invalidateGroupDbCache, invalidateBotDbCache } from "../database/AuraDB.ts";
import { getActiveBotSockets } from "../connection/activeBotRegistry.ts";
import { isPrimaryBotForGroup } from "./groupModeration.ts";
import { formatMoney } from "./economyConfig.ts";
import { WORKERS, JACKPOT_EVENTS, type WorkerKind } from "./workerEconomy.ts";
import { settleCollector, deliverWorkerDiscovery, sendWorkerDiscovery } from "./workerDiscovery.ts";
import { sendWorkerPreview } from "./workerCarousel.ts";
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
  const workerDisabled=Number(((group.data as Record<string,unknown>|undefined)?.workerDisabled)??0)===1;
  return Boolean(workerDisabled||group.chatBanned||group.botOn===0||group.self||group.privateMode||group.adminMode||group.onlyAdmin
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
        if(!row.enabled&&!current.state.roster.recolector&&!current.state.finds?.length){store.claim(row,Date.now());continue;}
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
        if(!store.isCurrent(row))continue;
        // Commit queued finds before the Gacha transaction; independent of the notification setting.
        if(current.state.roster.recolector||current.state.finds?.length){
          const paid=settleCollector(row.recipient,Date.now());
          if(paid.materials&&row.enabled)await sock.sendMessage(row.group,{text:["╭〔 🎒 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣","┃ 𝐌𝐀𝐓𝐄𝐑𝐈𝐀𝐋𝐄𝐒 𝐀𝐍𝐓𝐄𝐑𝐈𝐎𝐑𝐄𝐒","╰━━━━━━━━━━━━⬣","┃ @"+participant.id.split("@")[0],"┃ Acreditados: +"+paid.materials,"╰〔 ⚡ 𝐄𝐂𝐎𝐍𝐎𝐌𝐘 〕⬣"].join("\n"),mentions:[participant.id]});
          const delivered=deliverWorkerDiscovery(row.recipient,row.group,row.recipient);
          if(delivered&&row.enabled){try{await sendWorkerDiscovery({sock,from:row.group},delivered,participant.id);}catch(error){console.warn("[worker-discovery] Aviso no enviado:",error);}}
        }
        const notices=store.claim(row,Date.now());if(!notices.length)continue;
        const amount=(kind:WorkerKind,n:number)=>kind==="minero"?formatMoney(n,row.bot):kind==="hacker"?n+" EXP":kind==="recolector"?n+" materiales":n+" pase(s) Gacha";
        const mention="@"+participant.id.split("@")[0].split(":")[0];
        const instructions=(kinds:WorkerKind[])=>[
          ...(kinds.includes("minero")?["┃ ⛏️ Cobra y deposita con "+row.prefix+"d all"]:[]),
          ...(kinds.includes("hacker")?["┃ 💻 Acredita EXP con "+row.prefix+"profile o "+row.prefix+"lvl"]:[]),
          ...(kinds.includes("explorador")?["┃ 🎟️ Usa tus pases directamente con "+row.prefix+"rw"]:[])
        ];
        const regular=notices.filter(n=>!n.jackpot);
        if(regular.length){
          const lines=regular.map(n=>WORKERS[n.kind].label+": +"+amount(n.kind,n.amount));
          const text=["╭〔 🔔 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣","┃ 𝐍𝐔𝐄𝐕𝐀𝐒 𝐑𝐄𝐂𝐎𝐌𝐏𝐄𝐍𝐒𝐀𝐒","╰━━━━━━━━━━━━⬣","┃ "+mention,...lines.map(l=>"┃ "+l),"┃ 📥 Cobra con "+row.prefix+"worker cobrar",...instructions(regular.map(n=>n.kind)),"╰〔 ⚡ 𝐄𝐂𝐎𝐍𝐎𝐌𝐘 〕⬣"].join("\n");
          await sock.sendMessage(row.group,{text,mentions:[participant.id]});
        }
        for(const n of notices.filter(n=>n.jackpot)){
          const text=["╭〔 💎 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣","┃ 𝐉𝐀𝐂𝐊𝐏𝐎𝐓","╰━━━━━━━━━━━━⬣",
            "┃ "+mention,"┃ "+WORKERS[n.kind].label+" · "+JACKPOT_EVENTS[n.kind],
            "┃ Premio extra: +"+amount(n.kind,n.jackpot??0),"┃ Nuevo disponible: "+amount(n.kind,n.amount),
            "┃ 📥 Cobra con "+row.prefix+"worker cobrar",...instructions([n.kind]),"╰〔 ⚡ 𝐄𝐂𝐎𝐍𝐎𝐌𝐘 〕⬣"].join("\n");
          if(!await sendWorkerPreview({sock,from:row.group},{kind:n.kind,title:WORKERS[n.kind].label},text,[participant.id])){
            await sock.sendMessage(row.group,{text,mentions:[participant.id]});
          }
        }
      }catch(error){store.defer(row,Date.now());console.warn("[worker-avisos]",error);}
    }
  }finally{running=false;}
}
export function startWorkerNoticeMonitor(){
  try{getWorkerNoticeStore();}catch(error){console.warn("[worker-avisos] Inicialización:",error);}
  const timer=setInterval(()=>void runWorkerNoticeTick().catch(error=>console.warn("[worker-avisos]",error)),60000);
  timer.unref?.();return ()=>clearInterval(timer);
}
