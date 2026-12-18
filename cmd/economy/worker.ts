import { randomUUID, createHash } from "node:crypto";
import { jidNormalizedUser } from "baileys";
import { hasGachaDraw, saveGachaDraw } from "../../database/gachaDB.ts";
import type { CommandContext } from "../../types/index.d.ts";
import { economyUser, saveEconomy, addEconomyXp, formatMoney } from "../../core/economyRuntime.ts";
import { withEconomyTransaction, recordWorkerOperation, syncWorkerNotices, refreshWorkerNotices } from "../../database/AuraDB.ts";
import { WORKERS, UPGRADES, isKind, isUpgrade, newWorker, readWorkers, settleWorkers, enableWorkerJackpots, JACKPOT_EVENTS, improveWorker, upgradeCost, levelCost, levelUpWorker, workerReward, interval, speedReduction, SPEED_REDUCTIONS, MAX_LEVEL, MAX_TICKETS, REDEEM_DELAY, workerDrawAllowed, reservePass, recoverPass, automaticDrawDecision, markFreeDraw, type WorkerPending } from "../../core/workerEconomy.ts";
import rollWaifu from "../gacha/rw.ts";
import { GACHA_COOLDOWNS } from "../../core/gachaRuntime.ts";
import { deliverWorkerDiscovery, sendWorkerDiscovery } from "../../core/workerDiscovery.ts";
import { sendWorkerPreview, sendWorkerCarousel, sendWorkerRepeat, type WorkerCard } from "../../core/workerCarousel.ts";

const rewardText=(kind:keyof typeof WORKERS,w:ReturnType<typeof newWorker>,ctx:CommandContext)=>{
  const r=workerReward(kind,w);
  switch(kind){
    case "minero":return "💰 "+formatMoney(r.coins,ctx);
    case "hacker":return "✦ "+r.xp+" EXP";
    case "recolector":return "🎒 1 personaje Gacha";
    case "explorador":return "🎟️ "+r.tickets+(r.tickets===1?" pase Gacha":" pases Gacha");
  }
};
const frame=(title:string,lines:string[])=>["╭〔 🛠️ 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣","┃ "+title,"╰━━━━━━━━━━━━⬣",...lines.map(x=>x?"┃ "+x:"┃"),"╰〔 ⚡ 𝐄𝐂𝐎𝐍𝐎𝐌𝐘 〕⬣"].join("\n");
function remaining(ms:number){const m=Math.max(0,Math.ceil(ms/60000));return (m>=60?Math.floor(m/60)+"h ":"")+m%60+"m";}
function nextReward(kind:keyof typeof WORKERS,state:ReturnType<typeof readWorkers>,now:number):string{
  const w=state.roster[kind];
  if(!w)return "Sin contratar";
  if(kind==="explorador"&&state.tickets+(state.pending?1:0)>=MAX_TICKETS)return "Pases llenos";
  if(kind==="recolector"&&(state.finds?.length??0)>=8)return "Hallazgos en espera de entrega";
  return remaining(w.next-now);
}
function syncNotices(ctx:CommandContext,state:ReturnType<typeof readWorkers>,now:number,enabled?:boolean){
  const bot=jidNormalizedUser(ctx.sock?.user?.id||ctx.botJid||"");
  if(!ctx.isGroup||!bot)return;
  syncWorkerNotices(ctx.sender,{recipient:ctx.sender,group:ctx.from,bot,prefix:ctx.usedPrefix||ctx.prefix||"."},state,now,enabled);
}
function receipt(ctx:CommandContext,p:WorkerPending):boolean {
  return Boolean(p.messageId&&hasGachaDraw(p.group,p.messageId,p.userId||ctx.sender));
}
function editReservation(ctx:CommandContext,token:string,edit:(state:ReturnType<typeof readWorkers>)=>boolean):boolean {
  return withEconomyTransaction(ctx.sender,()=>{
    const user=economyUser(ctx),state=readWorkers(user.workerEconomy);
    if(state.pending?.token!==token) return false;
    const result=edit(state);
    if(result){saveEconomy(ctx,ctx.sender,{...user,workerEconomy:state});syncNotices(ctx,state,Date.now());}
    return result;
  });
}
function commitDraw(ctx:CommandContext,token:string,messageId:string,characterId:string,imageId:number):boolean {
  // Store the real WhatsApp ID before the gacha receipt so crash recovery can reconcile it.
  if(!editReservation(ctx,token,state=>{
    if(!state.pending||Date.now()>=state.pending.until||state.pending.messageId) return false;
    state.pending.messageId=messageId;return true;
  })) return false;
  return editReservation(ctx,token,state=>{
    if(!state.pending||state.pending.messageId!==messageId||Date.now()>=state.pending.until) return false;
    saveGachaDraw(ctx.from,messageId,ctx.sender,characterId,imageId,true);
    delete state.pending;
    return true;
  });
}
// The normal draw and pass reservation share one immediate SQLite transaction.
// Paid draws never modify the normal ten-minute cooldown.
export function prepareAutomaticRw(ctx:CommandContext){
  if(!ctx.isGroup||!ctx.from.endsWith("@g.us"))return {kind:"wait" as const,remaining:GACHA_COOLDOWNS.rw};
  const group=ctx.db.getGroup(ctx.from);
  const workerDisabled=Number(((group.data as Record<string,unknown>|undefined)?.workerDisabled)??0)===1;
  const allowed=!workerDisabled&&workerDrawAllowed(group.restrictedCommands??group.data?.restrictedCommands,group.catBlocked??group.data?.catBlocked,[...rollWaifu.name,"claim","c"]);
  return withEconomyTransaction(ctx.sender,()=>{
    const now=Date.now(),user=economyUser(ctx),state=readWorkers(user.workerEconomy);
    const before=JSON.stringify(state);
    recoverPass(state,now,p=>receipt(ctx,p));
    if(allowed){
      settleWorkers(state,now,false,["explorador"]);
      const w=state.roster.explorador;
      if(w)enableWorkerJackpots({...state,roster:{explorador:w}});
    }
    const persist=()=>{
      if(before!==JSON.stringify(state)){
        saveEconomy(ctx,ctx.sender,{...user,workerEconomy:state});
        if(state.roster.explorador)refreshWorkerNotices(ctx.sender,state,now);
      }
    };
    const decision=automaticDrawDecision(state,ctx.from,now,GACHA_COOLDOWNS.rw,allowed);
    if(decision.kind==="wait"){persist();return decision;}
    const message=ctx.msg.key?.id;
    if(!message||!recordWorkerOperation(ctx.from+":"+message,ctx.sender,"rw")){persist();return {kind:"duplicate" as const};}
    if(decision.kind==="free"){
      markFreeDraw(state,ctx.from,now,GACHA_COOLDOWNS.rw);persist();return decision;
    }
    const token=randomUUID();
    if(!reservePass(state,token,ctx.from,now,ctx.sender))throw new Error("No se pudo reservar el pase Gacha.");
    persist();
    return {kind:"pass" as const,token,tickets:state.tickets};
  });
}
export async function runAutomaticWorkerDraw(ctx:CommandContext,token:string,tickets:number){
  let sent=false;
  try{
    sent=(await rollWaifu.run(ctx,(id,c,i)=>commitDraw(ctx,token,id,c,i),tickets))===true;
    return sent;
  }finally{
    if(!sent)editReservation(ctx,token,s=>{recoverPass(s,Date.now(),p=>receipt(ctx,p),token);return true;});
  }
}
type CardGuard={operation:string;rank:number};
const cardOwner=(sender:string)=>createHash("sha256").update(sender).digest("hex").slice(0,20);
function mutate(ctx:CommandContext,action:string,kind:string,upgrade:string,guard?:CardGuard){
  return withEconomyTransaction(ctx.sender,()=>{
    const now=Date.now();
    const user=economyUser(ctx);
    const state=readWorkers(user.workerEconomy);
    if(["comprar","mejorar","canjear"].includes(action)) {
      const id=ctx.msg.key?.id;
      if(!id||!recordWorkerOperation(ctx.from+":"+id,ctx.sender,action)) return {duplicate:true as const};
    }
    const refunded=recoverPass(state,now,p=>receipt(ctx,p));
    const payout=settleWorkers(state,now);
    let balance=user.bolsillo+payout.coins;
    let note=refunded?"Pase recuperado de una operación interrumpida.":"";
    let token:string|undefined;
    let changed=false;
    const target=isKind(kind)?state.roster[kind]:undefined;
    const stale=guard&&(guard.operation==="contratar"?Boolean(target):guard.operation==="nivel"?(!target||target.level!==guard.rank):isUpgrade(guard.operation)?(!target||target[guard.operation]!==guard.rank):true);
    if(stale){note="Esta tarjeta ya no está actualizada. Abre Worker info nuevamente.";}
    else if(action==="comprar"){
      if(!isKind(kind)) note="Trabajador desconocido.";
      else if(state.roster[kind]){
        const w=state.roster[kind]!;
        if(w.level>=MAX_LEVEL) note="El trabajador ya está al nivel máximo ("+MAX_LEVEL+").";
        else {
          const cost=levelCost(kind,w);
          if(balance<cost) note="Necesitas "+formatMoney(cost,ctx)+" para subir de nivel.";
          else {
            balance-=cost;
            levelUpWorker(w);changed=true;
            note="Nivel aumentado: "+WORKERS[kind].label+" · Nv. "+w.level+"/"+MAX_LEVEL+" · -"+formatMoney(cost,ctx);
          }
        }
      }
      else if(balance<WORKERS[kind].cost) note="Necesitas "+formatMoney(WORKERS[kind].cost,ctx)+".";
      else {balance-=WORKERS[kind].cost;state.roster[kind]=newWorker(kind,now);changed=true;note="Contratado: "+WORKERS[kind].label+" · -"+formatMoney(WORKERS[kind].cost,ctx);}
    }else if(action==="mejorar"){
      if(!isKind(kind)||!isUpgrade(upgrade)) note="Tipo o mejora inválidos.";
      else {
        const w=state.roster[kind];
        if(!w) note="Primero contrata este trabajador.";
        else if(w[upgrade]>=5) note="La mejora ya está al máximo.";
        else {
          const cost=upgradeCost(kind,w,upgrade);
          if(balance<cost) note="Necesitas "+formatMoney(cost,ctx)+".";
          else {balance-=cost;improveWorker(kind,w,upgrade,now);changed=true;note="Mejora: "+WORKERS[kind].upgrades[UPGRADES.indexOf(upgrade)]+" · "+w[upgrade]+"/5 · -"+formatMoney(cost,ctx);}
        }
      }
    }else if(action==="canjear"){
      if(state.pending) note="Ya hay una exploración en proceso; inténtalo cuando termine.";
      else if(state.tickets<1) note="No tienes pases de exploración.";
      else if(now-state.lastRedeem<REDEEM_DELAY) note="Espera un minuto entre exploraciones.";
      else {const id=randomUUID();if(reservePass(state,id,ctx.from,now,ctx.sender)) token=id;}
    }
    if(!Number.isSafeInteger(balance)||balance<0) throw new Error("Saldo fuera de rango.");
    enableWorkerJackpots(state);
    saveEconomy(ctx,ctx.sender,{...user,bolsillo:balance,coins:balance,workerEconomy:state});
    if(payout.xp>0) addEconomyXp(ctx.sender,payout.xp);
    syncNotices(ctx,state,now);
    return {duplicate:false as const,state,payout,balance,note,token,now,changed};
  });
}
export default {
  name:["worker","workers","trabajadores"],
  category:"economy",
  description:"Contrata, mejora y cobra trabajadores de monedas, experiencia, personajes y pases Gacha.",
  groupOnly:true,
  async run(ctx:CommandContext){
    const prefix=ctx.usedPrefix||ctx.prefix||".";
    const args=ctx.args.map(x=>x.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,""));
    let [action="",kind="",upgrade=""]=args;
    let guard:CardGuard|undefined;
    let argCount=args.length;
    if(action==="accion"){
      const operation=upgrade,rank=Number(args[3]);
      const validRank=Number.isInteger(rank)&&(operation==="contratar"?rank===0:operation==="nivel"?rank>=1&&rank<MAX_LEVEL:rank>=0&&rank<5);
      if(!ctx.isGroup||args.length!==5||!isKind(kind)||!validRank||!(["contratar","nivel"].includes(operation)||isUpgrade(operation))||args[4]!==cardOwner(ctx.sender)){
        const text=frame("𝐖𝐎𝐑𝐊𝐄𝐑",["Esta acción no es válida para tu usuario. Abre "+prefix+"worker info."]);
        if(await sendWorkerPreview(ctx,{kind:isKind(kind)?kind:"menu",title:isKind(kind)?WORKERS[kind].label:"TRABAJADORES"},text))return;
        return ctx.reply(text);
      }
      guard={operation,rank};
      action=isUpgrade(operation)?"mejorar":"comprar";
      upgrade=isUpgrade(operation)?operation:"";
      argCount=action==="mejorar"?3:2;
    }
    const textOnly=(action==="info"||action==="mejorar")&&kind==="texto"&&argCount===2;
    const selected=action==="canjear"?"explorador":(["info","comprar","mejorar"].includes(action)&&isKind(kind)?kind:"menu");
    const previewCard={kind:selected,title:selected==="menu"?"TRABAJADORES":WORKERS[selected].label} as const;
    // One response: use LinkPreview for the relevant worker (or general cover), with text fallback.
    const respond=async(text:string)=>{
      if(!textOnly&&await sendWorkerPreview(ctx,previewCard,text))return;
      return ctx.reply(text);
    };
    if(!ctx.isGroup)return respond(frame("𝐓𝐑𝐀𝐁𝐀𝐉𝐀𝐃𝐎𝐑𝐄𝐒",["Disponible en grupos."]));
    if(["on","off","status"].includes(action)){
      const group=ctx.db.getGroup(ctx.from);
      const disabled=Number((group.data as Record<string,unknown>|undefined)?.workerDisabled??0)===1;
      if(action==="status")return respond(frame("𝐖𝐎𝐑𝐊𝐄𝐑 · 𝐆𝐑𝐔𝐏𝐎",[disabled?"Estado: DESACTIVADO en este grupo.":"Estado: ACTIVADO en este grupo.","Los datos y saldos personales se conservan."]));
      if(!ctx.isAdmin&&!ctx.isMod&&!ctx.isOwner)return respond(frame("𝐏𝐄𝐑𝐌𝐈𝐒𝐎 𝐃𝐄𝐍𝐄𝐆𝐀𝐃𝐎",["Solo administradores pueden cambiar Worker en este grupo."]));
      ctx.db.setGroup(ctx.from,{workerDisabled:action==="off"?1:0});
      return respond(frame("𝐖𝐎𝐑𝐊𝐄𝐑 · 𝐆𝐑𝐔𝐏𝐎",[action==="off"?"Worker desactivado en este grupo. No se enviarán avisos, personajes ni recompensas automáticas.":"Worker activado en este grupo. La actividad automática vuelve a estar permitida.","Los datos, saldos, niveles, materiales, personajes y pases se conservan."]));
    }
    const groupDisabled=Number(((ctx.db.getGroup(ctx.from).data as Record<string,unknown>|undefined)?.workerDisabled)??0)===1;
    if(groupDisabled)return respond(frame("𝐖𝐎𝐑𝐊𝐄𝐑 𝐃𝐄𝐒𝐀𝐂𝐓𝐈𝐕𝐀𝐃𝐎",["Worker está desactivado en este grupo.","Un administrador puede reactivarlo con "+prefix+"worker on."]));
    if(action==="avisos"){
      if(argCount!==2||!["on","off"].includes(kind))return respond(frame("𝐀𝐕𝐈𝐒𝐎𝐒",["Uso: "+prefix+"worker avisos on/off"]));
      try{
        withEconomyTransaction(ctx.sender,()=>syncNotices(ctx,readWorkers(economyUser(ctx).workerEconomy),Date.now(),kind==="on"));
        return respond(frame("𝐀𝐕𝐈𝐒𝐎𝐒",[kind==="on"?"Activados en este grupo.":"Desactivados."]));
      }catch(error){console.error("[worker-avisos]",error);return respond(frame("𝐀𝐕𝐈𝐒𝐎𝐒",["No se pudo guardar la configuración."]));}
    }
    if(!["info","comprar","mejorar","cobrar","canjear"].includes(action)){
      if(!action){try{withEconomyTransaction(ctx.sender,()=>syncNotices(ctx,readWorkers(economyUser(ctx).workerEconomy),Date.now()));}catch(error){console.warn("[worker-avisos]",error);}}
      return respond(frame("𝐓𝐑𝐀𝐁𝐀𝐉𝐀𝐃𝐎𝐑𝐄𝐒",[
        "*"+prefix+"worker info [tipo|texto]* · Ver trabajadores",
        "*"+prefix+"worker comprar <tipo>* · Contratar/subir nivel",
        "*"+prefix+"worker mejorar [tipo|texto] [mejora]* · Ver/aplicar mejoras",
        "*"+prefix+"worker cobrar* · Recoger ganancias manualmente",
        "*"+prefix+"worker canjear* · Usar pase Gacha manualmente",
        "Automático: "+prefix+"d all · Minero; "+prefix+"balance · Minero",
        prefix+"profile / "+prefix+"lvl · Hacker; "+prefix+"harem · Recolector",
        prefix+"rw · Pases Gacha cuando el sorteo gratuito está en espera",
        "*"+prefix+"worker on/off/status* · Activar o desactivar Worker en este grupo",
        "*"+prefix+"worker avisos on/off* · Preferencia personal de avisos",
        "Jackpot: 0.5% por ciclo · x3–x5 de recompensa.",
        "",
        "Tipos: minero, hacker, recolector, explorador.",
        "Mejoras: velocidad, produccion, seguridad."
      ]));
    }
    if(action==="canjear") {
      const group=ctx.db.getGroup(ctx.from);
      if(!workerDrawAllowed(group.restrictedCommands ?? group.data?.restrictedCommands, group.catBlocked ?? group.data?.catBlocked, [...rollWaifu.name,"claim","c"])) {
        return respond(frame("𝐆𝐀𝐂𝐇𝐀 𝐁𝐋𝐎𝐐𝐔𝐄𝐀𝐃𝐎",["El sorteo o claim está restringido en este grupo. Tu pase no se consumió."]));
      }
    }
    const overview=action==="info"||(action==="mejorar"&&argCount<=2);

    if((action==="comprar"&&(argCount!==2||!isKind(kind)))||
       (action==="mejorar"&&(argCount>3||(argCount>=2&&!isKind(kind)&&!textOnly)||(argCount===3&&!isUpgrade(upgrade))))||
       (action==="info"&&(argCount>2||(argCount===2&&!isKind(kind)&&!textOnly)))||
       (["cobrar","canjear"].includes(action)&&argCount!==1))
      return respond(frame("𝐔𝐒𝐎 𝐈𝐍𝐕Á𝐋𝐈𝐃𝐎",["Consulta "+prefix+"worker para conocer la sintaxis."]));
    try{
      const result=mutate(ctx,overview?"info":action,kind,upgrade,guard);
      if(result.duplicate) return respond(frame("𝐎𝐏𝐄𝐑𝐀𝐂𝐈Ó𝐍 𝐑𝐄𝐆𝐈𝐒𝐓𝐑𝐀𝐃𝐀",["El mensaje ya fue procesado o no tiene identificador válido."]));
      const {state,payout,balance,note,token,now}=result;
      // Manual interaction also drains one durable discovery when the group permits Gacha.
      // Automatic delivery still runs even with notices disabled.
      let discovered=0,discoveredElsewhere=false;
      if(!token&&state.finds?.length){
        try{
          const delivered=deliverWorkerDiscovery(ctx.sender,ctx.from,ctx.sender);
          if(delivered){
            state.finds=state.finds.filter(f=>f.id!==delivered.find.id);
            if(delivered.receipt.group===ctx.from)discovered=delivered.receipt.cards.length;
            else discoveredElsewhere=true;
            try{await sendWorkerDiscovery(ctx,delivered,ctx.sender);}catch(error){console.warn("[worker-discovery] Aviso no enviado:",error);}
          }
        }catch(error){console.warn("[worker-discovery] Hallazgo pendiente:",error);}
      }
      if(token){
        let sent=false;
        try {sent=(await rollWaifu.run({...ctx,reply:content=>typeof content==="string"?respond(frame("𝐆𝐀𝐂𝐇𝐀",[content])):ctx.reply(content)},(id,c,i)=>commitDraw(ctx,token,id,c,i)))===true;}
        finally {
          if(!sent) editReservation(ctx,token,s=>{recoverPass(s,Date.now(),p=>receipt(ctx,p),token);return true;});
        }
        if(sent) return respond(frame("𝐄𝐗𝐏𝐋𝐎𝐑𝐀𝐂𝐈Ó𝐍",["Pase utilizado. Responde a la carta con "+prefix+"claim (vigencia: 5m).","Claim de pase: 1m de espera independiente.","Pases restantes al canjear: "+state.tickets]));
        return;
      }
      const activity:string[]=[];
      if(note) activity.push(note);
      if(payout.coins) activity.push("💰 +"+formatMoney(payout.coins,ctx));
      if(payout.xp) activity.push("✦ +"+payout.xp+" EXP");
      if(payout.materials) activity.push("🎒 +"+payout.materials+" materiales anteriores");
      if(discovered)activity.push("🎒 +"+discovered+" personaje(s) añadido(s) a tu harén");
      if(discoveredElsewhere)activity.push("🎒 Hallazgo ya entregado en el grupo anterior.");
      if(state.finds?.length)activity.push("🎴 "+state.finds.reduce((sum,f)=>sum+f.count,0)+" personaje(s) pendiente(s) de entrega");
      if(payout.tickets) activity.push("🎟️ +"+payout.tickets+" pases");
      for(const j of payout.jackpots??[]){
        const amount=j.kind==="minero"?formatMoney(j.bonus,ctx):j.kind==="hacker"?j.bonus+" EXP":j.kind==="recolector"?j.bonus+" materiales":j.bonus+" pases Gacha";
        activity.push("💎 JACKPOT · "+WORKERS[j.kind].label+" · "+JACKPOT_EVENTS[j.kind],"Extra incluido: +"+amount);
      }
      if(overview&&(payout.coins||payout.xp||payout.materials||payout.tickets))activity.unshift("*Recompensas acreditadas*");
      if(!overview){
        if(!activity.length) activity.push(action==="cobrar"?"No hay recompensas pendientes.":"Sin cambios.");
        if(action==="cobrar"){
          activity.push("","*Próximos pagos*");
          for(const k of Object.keys(WORKERS).filter(isKind)){
            activity.push(WORKERS[k].label+": "+nextReward(k,state,now));
          }
        }
        if(action==="comprar"||action==="mejorar"||payout.coins)activity.push("Saldo: "+formatMoney(balance,ctx));
        const title=action==="cobrar"?"𝐂𝐎𝐁𝐑𝐎":action==="comprar"?"𝐂𝐎𝐌𝐏𝐑𝐀":action==="mejorar"?"𝐌𝐄𝐉𝐎𝐑𝐀":"𝐆𝐀𝐂𝐇𝐀";
        if(guard&&result.changed&&isKind(kind)){
          const w=state.roster[kind];
          if(w){
            const operation=guard.operation==="contratar"?"nivel":guard.operation;
            const attribute=isUpgrade(operation)?operation:undefined;
            const rank=attribute?w[attribute]:w.level;
            const max=attribute?5:MAX_LEVEL;
            if(rank<max){
              const cost=attribute?upgradeCost(kind,w,attribute):levelCost(kind,w);
              const label=attribute?["⚡ ","💰 ","🛡️ "][UPGRADES.indexOf(attribute)]+WORKERS[kind].upgrades[UPGRADES.indexOf(attribute)]:"⬆ Subir nivel";
              const button={id:prefix+"worker accion "+kind+" "+operation+" "+rank+" "+cardOwner(ctx.sender),label};
              activity.push("","Próxima: "+(rank+1)+"/"+max+" · "+formatMoney(cost,ctx));
              // Use the previously working media-free quick reply format, with the full receipt.
              if(await sendWorkerRepeat(ctx,frame(title,activity),button))return;
              // If native transport fails, keep one ordinary LinkPreview and a guarded manual action.
              activity.push("Continuar: "+button.id);
            }else activity.push("✅ "+(attribute?WORKERS[kind].upgrades[UPGRADES.indexOf(attribute)]+" al máximo.":"Nivel máximo alcanzado."));
          }
        }
        return respond(frame(title,activity));
      }
      const upgrading=action==="mejorar";
      const kinds=isKind(kind)?[kind]:Object.keys(WORKERS).filter(isKind);
      const roles={
        minero:"Genera AuraCoins.",
        hacker:"Genera EXP.",
        recolector:"Encuentra personajes Gacha y los añade directamente a tu harén, sin claim.",
        explorador:"Consigue pases Gacha."
      } as const;
      const cards:WorkerCard[]=kinds.map(k=>{
        const def=WORKERS[k],w=state.roster[k];
        const lines:string[]=[roles[k],""];
        if(!w){
          const initial=newWorker(k,now);
          lines.push("_Sin contratar_","Precio: "+formatMoney(def.cost,ctx),rewardText(k,initial,ctx)+" por ciclo","Ciclo: "+remaining(interval(k,initial)));
          lines.push(prefix+"worker comprar "+k);
        }else if(upgrading){
          lines.push("⭐ Nivel: "+w.level+"/"+MAX_LEVEL,"Saldo: "+formatMoney(balance,ctx),
            "Recompensa: "+rewardText(k,w,ctx),"Ciclo: "+remaining(interval(k,w)),"");
          if(w.level<MAX_LEVEL){
            lines.push("⬆ Subir nivel: "+formatMoney(levelCost(k,w),ctx),prefix+"worker comprar "+k,"");
          }
          const effects=k==="recolector"?{velocidad:"Reduce el tiempo del ciclo.",produccion:"Aumenta la probabilidad de rarezas superiores.",seguridad:"Permite una búsqueda adicional y conserva la mejor rareza."}:{velocidad:"Reduce el tiempo del ciclo.",produccion:"Aumenta la recompensa.",seguridad:"Reduce la merma de producción."};
          for(const u of UPGRADES){
            const label=u==="velocidad"?"⚡ Velocidad":u==="produccion"?"💰 Producción":"🛡️ Seguridad";
            lines.push(label+": "+w[u]+"/5 · "+(w[u]<5?formatMoney(upgradeCost(k,w,u),ctx):"Máximo"),effects[u]);
            if(w[u]<5)lines.push(prefix+"worker mejorar "+k+" "+u);
            lines.push("");
          }
          if(lines.at(-1)==="")lines.pop();
        }else{
          lines.push("⭐ Nivel: *"+w.level+"/"+MAX_LEVEL+"*","","⚡ Velocidad: "+w.velocidad+"/5","💰 Producción: "+w.produccion+"/5","🛡️ Seguridad: "+w.seguridad+"/5","",rewardText(k,w,ctx), "⏳ Próxima recompensa: "+nextReward(k,state,now),"Ciclo: "+remaining(interval(k,w)));
        }
        return {kind:k,title:def.label,body:lines.join("\n"),buttonId:prefix+"worker "+(upgrading?"info":"mejorar")+" "+k,buttonLabel:upgrading?"Ver estado":"Ver mejoras"};
      });
      
      if(cards.length===1){
        const text=frame(cards[0].title,[...activity,...cards[0].body.split("\n"),"", "Ver "+(upgrading?"estado":"mejoras")+": "+cards[0].buttonId]);
        return respond(text);
      }
      const paymentLines=["*Próximas recompensas*",...cards.map(c=>c.title+": "+nextReward(c.kind,state,now))];
      const summary=frame(upgrading?"𝐌𝐄𝐉𝐎𝐑𝐀𝐒":"𝐓𝐑𝐀𝐁𝐀𝐉𝐀𝐃𝐎𝐑𝐄𝐒",[
        ...activity,"💰 "+formatMoney(balance,ctx),"🎒 Materiales guardados: "+state.materials+" · 🎟️ "+state.tickets+"/"+MAX_TICKETS,"",
        ...(upgrading?cards.map(c=>{const w=state.roster[c.kind];return c.title+": "+(w?"Nv. "+w.level+" · ⚡"+w.velocidad+"/5 💰"+w.produccion+"/5 🛡️"+w.seguridad+"/5":"Sin contratar");}):paymentLines),
        "", "Detalles: "+prefix+"worker "+(upgrading?"mejorar":"info")+" <tipo>"
      ]);
      // Native carousel is the sole response; its body carries the compact overview.
      // Non-carousel replies use the matching preview; explicit texto remains media-free.
      if(textOnly)return ctx.reply(summary);
      const owner=cardOwner(ctx.sender);
      const slides:WorkerCard[]=cards.map(card=>{
        const k=card.kind,w=state.roster[k],def=WORKERS[k];
        const lines:string[]=[roles[k]];
        const buttons:{id:string;label:string}[]=[];
        const add=(operation:string,rank:number,label:string)=>buttons.push({id:prefix+"worker accion "+k+" "+operation+" "+rank+" "+owner,label});
        if(!w){
          const initial=newWorker(k,now);
          lines.push("🔒 Sin contratar","💳 Precio: "+formatMoney(def.cost,ctx),rewardText(k,initial,ctx)+" / ciclo","⏱ Ciclo: "+remaining(interval(k,initial)));
          add("contratar",0,"Contratar");
        }else{
          lines.push("✅ Nivel: "+w.level+"/"+MAX_LEVEL,
            rewardText(k,w,ctx)+" / ciclo",
            "⏱ Ciclo: "+remaining(interval(k,w)),
            "⏳ Próxima recompensa: "+nextReward(k,state,now),
            "");
          const labels=["⚡ Velocidad","💰 Producción","🛡️ Seguridad"];
          for(const [i,u] of UPGRADES.entries()){
            const name=def.upgrades[i];
            lines.push(labels[i]+" · "+name+": "+w[u]+"/5");
            if(w[u]<5){
              lines.push("  Próx.: "+formatMoney(upgradeCost(k,w,u),ctx));
              add(u,w[u],["⚡ ","💰 ","🛡️ "][i]+name);
            }else lines.push("  Máximo");
          }
          if(w.level<MAX_LEVEL){
            lines.push("⬆ Subir nivel: "+formatMoney(levelCost(k,w),ctx));
            add("nivel",w.level,"⬆ Subir nivel");
          }else lines.push("⬆ Nivel máximo");
          if(!buttons.length){
            // Keep one harmless action on a completed card for clients that require a button.
            buttons.push({id:prefix+"worker info "+k,label:"Al máximo"});
          }
        }
        return {...card,body:lines.join("\n"),buttonId:buttons[0].id,buttonLabel:buttons[0].label,buttons};
      });
      const intro=frame(upgrading?"𝐌𝐄𝐉𝐎𝐑𝐀𝐒":"𝐓𝐑𝐀𝐁𝐀𝐉𝐀𝐃𝐎𝐑𝐄𝐒",[
        ...activity,"💰 "+formatMoney(balance,ctx),"🎒 Materiales guardados: "+state.materials+" · 🎟️ "+state.tickets+"/"+MAX_TICKETS,
        "Desliza · Contrata o mejora."
      ]);
      if(await sendWorkerCarousel(ctx,intro,slides))return;
      return respond(summary);
    }catch(error){
      console.error("[worker] No fue posible completar la operación:",error);
      return respond(frame("𝐎𝐏𝐄𝐑𝐀𝐂𝐈Ó𝐍 𝐅𝐀𝐋𝐋𝐈𝐃𝐀",["No fue posible completar la operación."]));
    }
  },
};
// Hecho por Lourtnyx Matterssmith [Lou-Nyx].
