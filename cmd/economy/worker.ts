import { randomUUID } from "node:crypto";
import { hasGachaDraw, saveGachaDraw } from "../../database/gachaDB.ts";
import type { CommandContext } from "../../types/index.d.ts";
import { economyUser, saveEconomy, addEconomyXp, formatMoney } from "../../core/economyRuntime.ts";
import { withEconomyTransaction, recordWorkerOperation } from "../../database/AuraDB.ts";
import { WORKERS, UPGRADES, isKind, isUpgrade, newWorker, readWorkers, settleWorkers, improveWorker, upgradeCost, levelCost, levelUpWorker, workerReward, interval, speedReduction, SPEED_REDUCTIONS, MAX_LEVEL, MAX_TICKETS, REDEEM_DELAY, workerDrawAllowed, reservePass, recoverPass, type WorkerPending } from "../../core/workerEconomy.ts";
import rollWaifu from "../gacha/rw.ts";

const rewardText=(kind:keyof typeof WORKERS,w:ReturnType<typeof newWorker>,ctx:CommandContext)=>{
  const r=workerReward(kind,w);
  switch(kind){
    case "minero":return "💰 "+formatMoney(r.coins,ctx);
    case "hacker":return "✦ "+r.xp+" EXP";
    case "recolector":return "🎒 "+r.materials+" materiales";
    case "explorador":return "🎟️ "+r.tickets+" pase(s) Gacha";
  }
};
const frame=(title:string,lines:string[])=>["╭〔 🛠️ 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣","┃ "+title,"╰━━━━━━━━━━━━⬣",...lines.map(x=>"┃ "+x),"╰〔 ⚡ 𝐄𝐂𝐎𝐍𝐎𝐌𝐘 〕⬣"].join("\n");
function remaining(ms:number){const m=Math.max(0,Math.ceil(ms/60000));return Math.floor(m/60)+"h "+m%60+"m";}
function receipt(ctx:CommandContext,p:WorkerPending):boolean {
  return Boolean(p.messageId&&hasGachaDraw(p.group,p.messageId,p.userId||ctx.sender));
}
function editReservation(ctx:CommandContext,token:string,edit:(state:ReturnType<typeof readWorkers>)=>boolean):boolean {
  return withEconomyTransaction(ctx.sender,()=>{
    const user=economyUser(ctx),state=readWorkers(user.workerEconomy);
    if(state.pending?.token!==token) return false;
    const result=edit(state);
    if(result) saveEconomy(ctx,ctx.sender,{...user,workerEconomy:state});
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
    saveGachaDraw(ctx.from,messageId,ctx.sender,characterId,imageId);
    delete state.pending;
    return true;
  });
}
function mutate(ctx:CommandContext,action:string,kind:string,upgrade:string){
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
    if(action==="comprar"){
      if(!isKind(kind)) note="Trabajador desconocido.";
      else if(state.roster[kind]){
        const w=state.roster[kind]!;
        if(w.level>=MAX_LEVEL) note="El trabajador ya está al nivel máximo ("+MAX_LEVEL+").";
        else {
          const cost=levelCost(kind,w);
          if(balance<cost) note="Necesitas "+formatMoney(cost,ctx)+" para subir de nivel.";
          else {
            balance-=cost;
            levelUpWorker(w);
            note="Nivel aumentado: "+WORKERS[kind].label+" · Nv. "+w.level+"/"+MAX_LEVEL+" · -"+formatMoney(cost,ctx);
          }
        }
      }
      else if(balance<WORKERS[kind].cost) note="Necesitas "+formatMoney(WORKERS[kind].cost,ctx)+".";
      else {balance-=WORKERS[kind].cost;state.roster[kind]=newWorker(kind,now);note="Contratado: "+WORKERS[kind].label+" · -"+formatMoney(WORKERS[kind].cost,ctx);}
    }else if(action==="mejorar"){
      if(!isKind(kind)||!isUpgrade(upgrade)) note="Tipo o mejora inválidos.";
      else {
        const w=state.roster[kind];
        if(!w) note="Primero contrata este trabajador.";
        else if(w[upgrade]>=5) note="La mejora ya está al máximo.";
        else {
          const cost=upgradeCost(kind,w,upgrade);
          if(balance<cost) note="Necesitas "+formatMoney(cost,ctx)+".";
          else {balance-=cost;improveWorker(kind,w,upgrade,now);note="Mejora: "+WORKERS[kind].upgrades[UPGRADES.indexOf(upgrade)]+" · "+w[upgrade]+"/5 · -"+formatMoney(cost,ctx);}
        }
      }
    }else if(action==="canjear"){
      if(state.pending) note="Ya hay una exploración en proceso; inténtalo cuando termine.";
      else if(state.tickets<1) note="No tienes pases de exploración.";
      else if(now-state.lastRedeem<REDEEM_DELAY) note="Espera un minuto entre exploraciones.";
      else {const id=randomUUID();if(reservePass(state,id,ctx.from,now,ctx.sender)) token=id;}
    }
    if(!Number.isSafeInteger(balance)||balance<0) throw new Error("Saldo fuera de rango.");
    saveEconomy(ctx,ctx.sender,{...user,bolsillo:balance,coins:balance,workerEconomy:state});
    if(payout.xp>0) addEconomyXp(ctx.sender,payout.xp);
    return {duplicate:false as const,state,payout,balance,note,token,now};
  });
}
export default {
  name:["worker","workers","trabajadores"],
  category:"economy",
  description:"Contrata, mejora y cobra trabajadores de monedas, experiencia, materiales y gacha.",
  groupOnly:true,
  async run(ctx:CommandContext){
    if(!ctx.isGroup) return ctx.reply("Disponible en grupos.");
    const prefix=ctx.usedPrefix||ctx.prefix||".";
    const [action="",kind="",upgrade=""]=ctx.args.map(x=>x.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,""));
    if(!["info","comprar","mejorar","cobrar","canjear"].includes(action)){
      const section=(title:string,lines:string[])=>["╭〔 "+title+" 〕⬣",...lines.map(line=>line?"┃ "+line:"┃"),"╰━━━━━━━━━━━━⬣"].join("\n");
      const blocks=[
        "╭〔 🛠️ 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣\n┃ 𝐓𝐑𝐀𝐁𝐀𝐉𝐀𝐃𝐎𝐑𝐄𝐒\n╰━━━━━━━━━━━━⬣",
        section("📖 𝐂𝐎𝐌𝐀𝐍𝐃𝐎𝐒",[
          "*"+prefix+"worker info*","_Consulta tus trabajadores._","",
          "*"+prefix+"worker comprar <tipo>*","_Contrata o sube de nivel._","",
          "*"+prefix+"worker mejorar <tipo> <mejora>*","_Mejora sus atributos._","",
          "*"+prefix+"worker cobrar*","_Recoge tus recompensas._","",
          "*"+prefix+"worker canjear*","_Usa un pase Gacha._"
        ]),
        ...Object.keys(WORKERS).filter(isKind).map(k=>{
          const def=WORKERS[k];
          const initial=newWorker(k,Date.now());
          const max={...initial,level:MAX_LEVEL,velocidad:5,produccion:5,seguridad:5};
          return section(def.label.toUpperCase(),[
            "💳 Precio: "+formatMoney(def.cost,ctx),"",
            "*Inicial*",
            rewardText(k,initial,ctx),
            "⏳ Cada "+remaining(interval(k,initial)),"",
            "*Al máximo*",
            rewardText(k,max,ctx),
            "⏳ Cada "+remaining(interval(k,max))
          ]);
        }),
        section("📈 𝐌𝐄𝐉𝐎𝐑𝐀𝐒",[
          "⭐ Nivel general: 1–"+MAX_LEVEL,
          "_Compra nuevamente el trabajador para subir de nivel._","",
          "⚡ Velocidad: 0–5",
          "_Reduce el tiempo entre pagos._",
          "1/5: -14% · 2/5: -28%",
          "3/5: -42% · 4/5: -51%",
          "5/5: -60% (minero: -66.67%)","",
          "💰 Producción: 0–5",
          "_Aumenta la recompensa._","",
          "🛡️ Seguridad: 0–5",
          "_Recupera la merma inicial._","",
          "Bono de nivel y producción: hasta x3."
        ]),
        section("🎴 𝐆𝐀𝐂𝐇𝐀",[
          "Pases acumulables: "+MAX_TICKETS,
          "Canjea con "+prefix+"worker canjear",
          "Reclama con "+prefix+"claim si está disponible."
        ]),
        "╰〔 ⚡ 𝐄𝐂𝐎𝐍𝐎𝐌𝐘 〕⬣"
      ];
      return ctx.reply(blocks.join("\n\n"));
    }
    if(action==="canjear") {
      const group=ctx.db.getGroup(ctx.from);
      if(!workerDrawAllowed(group.restrictedCommands ?? group.data?.restrictedCommands, group.catBlocked ?? group.data?.catBlocked, [...rollWaifu.name,"claim","c"])) {
        return ctx.reply(frame("𝐆𝐀𝐂𝐇𝐀 𝐁𝐋𝐎𝐐𝐔𝐄𝐀𝐃𝐎",["El sorteo o claim está restringido en este grupo. Tu pase no se consumió."]));
      }
    }
    if((action==="comprar" && (ctx.args.length!==2||!isKind(kind))) || (action==="mejorar" && (ctx.args.length!==3||!isKind(kind)||!isUpgrade(upgrade))) || (["info","cobrar","canjear"].includes(action)&&ctx.args.length!==1)) return ctx.reply(frame("𝐔𝐒𝐎 𝐈𝐍𝐕Á𝐋𝐈𝐃𝐎",["Consulta "+prefix+"worker para conocer la sintaxis."]));
    try{
      const result=mutate(ctx,action,kind,upgrade);
      if(result.duplicate) return ctx.reply(frame("𝐎𝐏𝐄𝐑𝐀𝐂𝐈Ó𝐍 𝐑𝐄𝐆𝐈𝐒𝐓𝐑𝐀𝐃𝐀",["El mensaje ya fue procesado o no tiene identificador válido."]));
      const {state,payout,balance,note,token,now}=result;
      if(token){
        let sent=false;
        try {sent=(await rollWaifu.run(ctx,(id,c,i)=>commitDraw(ctx,token,id,c,i)))===true;}
        finally {
          if(!sent) editReservation(ctx,token,s=>{recoverPass(s,Date.now(),p=>receipt(ctx,p),token);return true;});
        }
        if(sent) return ctx.reply(frame("𝐄𝐗𝐏𝐋𝐎𝐑𝐀𝐂𝐈Ó𝐍",["Pase utilizado. Responde a la carta con "+prefix+"claim.","Pases restantes al canjear: "+state.tickets]));
        return;
      }
      // Visual sections only: keep the economic transaction and payout rules unchanged.
      const section=(title:string,lines:string[])=>["╭〔 "+title+" 〕⬣",...lines.map(line=>"┃ "+line),"╰━━━━━━━━━━━━⬣"].join("\n");
      const blocks:string[]=["╭〔 🛠️ 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣\n┃ 𝐓𝐑𝐀𝐁𝐀𝐉𝐀𝐃𝐎𝐑𝐄𝐒\n╰━━━━━━━━━━━━⬣"];
      const activity:string[]=[];
      if(note) activity.push(note);
      if(payout.coins) activity.push("Minero: +"+formatMoney(payout.coins,ctx));
      if(payout.xp) activity.push("Hacker: +"+payout.xp+" EXP");
      if(payout.materials) activity.push("Recolector: +"+payout.materials+" materiales");
      if(payout.tickets) activity.push("Explorador: +"+payout.tickets+" pase(s) Gacha");
      if(activity.length) blocks.push(section("𝐎𝐏𝐄𝐑𝐀𝐂𝐈Ó𝐍",activity));
      blocks.push(section("💰 𝐑𝐄𝐒𝐔𝐌𝐄𝐍",["Bolsillo: "+formatMoney(balance,ctx),"Materiales: "+state.materials,"Pases gacha: "+state.tickets+"/"+MAX_TICKETS]));
      const available:string[]=[];
      for(const [k,def] of Object.entries(WORKERS)){
        if(!isKind(k)) continue;
        const w=state.roster[k];
        if(!w){available.push(def.label+": sin contratar");continue;}
        blocks.push([
          "╭〔 "+def.label.toUpperCase()+" 〕⬣",
          "┃ Nivel: *"+w.level+"/"+MAX_LEVEL+"*",
          "┃",
          "┃ ⚡ Velocidad: "+w.velocidad+"/5 (-"+speedReduction(k,w)+"%)",
          "┃ 💰 Producción: "+w.produccion+"/5",
          "┃ 🛡️ Seguridad: "+w.seguridad+"/5",
          "┃",
          "┃ Recompensa: "+rewardText(k,w,ctx),
          "┃ ⏱ Ciclo: "+remaining(interval(k,w)),
          "┃ ⏳ Próximo pago: *"+remaining(w.next-now)+"*",
          "┃",
          "┃ "+(w.level<MAX_LEVEL?"⬆ Próximo nivel: "+formatMoney(levelCost(k,w),ctx):"⬆ Nivel máximo"),
          "╰━━━━━━━━━━━━⬣"
        ].join("\n"));
      }
      if(available.length) blocks.push(section("𝐒𝐈𝐍 𝐂𝐎𝐍𝐓𝐑𝐀𝐓𝐀𝐑",available));
      blocks.push("╰〔 ⚡ 𝐄𝐂𝐎𝐍𝐎𝐌𝐘 〕⬣");
      return ctx.reply(blocks.join("\n\n"));
    }catch(error){
      console.error("[worker] No fue posible completar la operación:",error);
      return ctx.reply(frame("𝐎𝐏𝐄𝐑𝐀𝐂𝐈Ó𝐍 𝐅𝐀𝐋𝐋𝐈𝐃𝐀",["No fue posible completar la operación."]));
    }
  },
};
// Hecho por Lourtnyx Matterssmith [Lou-Nyx].
