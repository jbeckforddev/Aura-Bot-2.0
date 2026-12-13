import { createHmac, randomBytes } from "node:crypto";
// Pure worker progression; timestamps are persisted, not scheduled per socket.
export const WORKERS = {
  minero: { label: "⛏️ Minero", cost: 30000, minutes: 1440, coins: 6000, xp: 0, materials: 0, tickets: 0, upgrades: ["Transporte", "Excavadora", "Blindaje"] },
  hacker: { label: "💻 Hacker", cost: 35000, minutes: 1800, coins: 0, xp: 90, materials: 0, tickets: 0, upgrades: ["Procesador", "Servidor", "Cifrado"] },
  recolector: { label: "🎒 Recolector", cost: 20000, minutes: 900, coins: 0, xp: 0, materials: 10, tickets: 0, upgrades: ["Mochila", "Herramientas", "Radar"] },
  explorador: { label: "🎴 Explorador", cost: 45000, minutes: 2400, coins: 0, xp: 0, materials: 0, tickets: 1, upgrades: ["Mapa", "Brújula", "Equipo"] },
} as const;
export const UPGRADES = ["velocidad","produccion","seguridad"] as const;
export type WorkerKind = keyof typeof WORKERS;
export type Upgrade = typeof UPGRADES[number];
export type Worker = { level: number; velocidad: number; produccion: number; seguridad: number; next: number; cycleVersion?: number; jackpotSeed?:string; jackpotCycle?:number; findMode?:true };
export type WorkerPending = { token:string; group:string; until:number; messageId?:string; userId?:string };
export type WorkerFind = { id:string; count:number; level:number; produccion:number; seguridad:number; jackpot:boolean };
export type WorkerState = { roster: Partial<Record<WorkerKind,Worker>>; tickets: number; materials: number; lastRedeem: number; pending?:WorkerPending; finds?:WorkerFind[]; freeDraws?:Record<string,number> };
export const RESERVATION_MS = 5*60000;
export function reservePass(state:WorkerState,token:string,group:string,now:number,userId?:string):boolean {
  if(state.pending||state.tickets<1||now-state.lastRedeem<REDEEM_DELAY) return false;
  state.tickets--; state.lastRedeem=now; state.pending={token,group,until:now+RESERVATION_MS,...(userId?{userId}:{})}; return true;
}
export function recoverPass(state:WorkerState,now:number,hasDraw:(p:WorkerPending)=>boolean,token?:string):boolean {
  const p=state.pending;
  if(!p||(token===undefined?now<p.until:p.token!==token)) return false;
  const refund=!hasDraw(p);
  if(refund) state.tickets=Math.min(MAX_TICKETS,state.tickets+1);
  delete state.pending;
  return refund;
}
export const MAX_LEVEL = 10;
export const CYCLE_VERSION = 5;
export const SPEED_REDUCTIONS = [0,14,28,42,51,60] as const;
const V3_V4_MINUTES:Record<WorkerKind,number> = {minero:1440,hacker:1200,recolector:960,explorador:1800};
const V2_MINUTES:Record<WorkerKind,number> = {minero:720,hacker:840,recolector:360,explorador:1200};
const LEGACY_MINUTES:Record<WorkerKind,number> = {minero:180,hacker:120,recolector:240,explorador:480};
export const MAX_TICKETS = 15;
export const MAX_CYCLES = 8;
export const REDEEM_DELAY = 60000;
export function workerDrawAllowed(restricted: unknown, categories: unknown, names: readonly string[]): boolean {
  const normalized=(v:unknown)=>String(v).trim().replace(/^\./,"").toLowerCase();
  return !(Array.isArray(restricted)&&restricted.some(v=>names.includes(normalized(v)))) &&
    !(Array.isArray(categories)&&categories.some(v=>normalized(v)==="gacha"));
}
export function isKind(s:string): s is WorkerKind { return Object.hasOwn(WORKERS,s); }
export function isUpgrade(s:string): s is Upgrade { return (UPGRADES as readonly string[]).includes(s); }
export function speedReduction(kind:WorkerKind,w:Worker):number {
  return kind==="minero"&&w.velocidad===5?66.67:(SPEED_REDUCTIONS[w.velocidad]??0);
}
export function interval(kind:WorkerKind,w:Worker):number {
  if(kind==="minero"&&w.velocidad===5)return WORKERS[kind].minutes*60000/3;
  return Math.round(WORKERS[kind].minutes * 60000 * (100 - (SPEED_REDUCTIONS[w.velocidad] ?? 0))/100);
}
export function upgradeCost(kind:WorkerKind,w:Worker,upgrade:Upgrade):number {
  return Math.ceil(WORKERS[kind].cost / 2) * (w[upgrade]+1);
}
export function levelCost(kind:WorkerKind,w:Worker):number {
  return WORKERS[kind].cost*w.level;
}
export function levelUpWorker(w:Worker):void {
  if(w.level>=MAX_LEVEL) throw new Error("El trabajador ya está al nivel máximo.");
  w.level++;
}
export function workerReward(kind:WorkerKind,w:Worker) {
  const factor=(100+(w.level-1)*20)*(100+w.produccion*25)*(80+w.seguridad*4);
  // The extra multiplier grows with general level and production, from 1x to 3x.
  const bonus=45+2*(w.level-1)*w.produccion;
  const scaled=factor*bonus;
  const denominator=45000000;
  return {coins:Math.floor(WORKERS[kind].coins*scaled/denominator),xp:Math.floor(WORKERS[kind].xp*scaled/denominator),materials:kind==="recolector"&&w.findMode?0:Math.floor(WORKERS[kind].materials*scaled/denominator),...(kind==="recolector"&&w.findMode?{characters:1}:{}),tickets:kind==="explorador"?Math.min(MAX_TICKETS,Math.max(1,Math.floor(scaled/denominator))):0};
}
export function newWorker(kind:WorkerKind,now:number):Worker {
  const w={level:1,velocidad:0,produccion:0,seguridad:0,next:0,cycleVersion:CYCLE_VERSION,...(kind==="recolector"?{findMode:true as const}:{})}; w.next=now+interval(kind,w); return w;
}
export function readWorkers(raw:unknown):WorkerState {
  const data=raw && typeof raw==="object"?raw as Record<string,unknown>:{};
  const roster:WorkerState["roster"]={};
  const input=data.roster && typeof data.roster==="object"?data.roster as Record<string,unknown>:{};
  for(const [key,value] of Object.entries(input)){
    if(!isKind(key)||!value||typeof value!=="object") continue;
    const w=value as Worker;
    if(UPGRADES.every(u=>Number.isInteger(w[u])&&w[u]>=0&&w[u]<=5)&&Number.isSafeInteger(w.next)&&w.next>0) {
      // Preserve the level shown by previous releases, without changing purchased upgrades or payment time.
      const legacyLevel=1+Math.floor((w.velocidad+w.produccion+w.seguridad)/3);
      const level=Number.isInteger(w.level)&&w.level>=1&&w.level<=MAX_LEVEL?w.level:legacyLevel;
      const clean={...w,level};
      if(key!=="recolector"||clean.findMode!==true)delete clean.findMode;
      if(!validJackpotSeed(clean.jackpotSeed)){delete clean.jackpotSeed;delete clean.jackpotCycle;}
      else if(!Number.isSafeInteger(clean.jackpotCycle)||Number(clean.jackpotCycle)<0)clean.jackpotCycle=0;
      roster[key]=clean;
    }
  }
  const freeDraws:Record<string,number>={};
  if(data.freeDraws&&typeof data.freeDraws==="object")for(const [group,at] of Object.entries(data.freeDraws)){
    if(group.endsWith("@g.us")&&typeof at==="number"&&Number.isSafeInteger(at)&&at>0)freeDraws[group]=at;
  }
  const tickets=Number(data.tickets);
  const materials=typeof data.materials==="number"&&Number.isSafeInteger(data.materials)&&data.materials>=0?data.materials:0;
  const lastRedeem=Number(data.lastRedeem);
  const p=data.pending as WorkerPending|undefined;
  const pending=p && typeof p.token==="string" && typeof p.group==="string" && Number.isSafeInteger(p.until) && p.until>0 && (p.messageId===undefined||typeof p.messageId==="string") && (p.userId===undefined||typeof p.userId==="string") ? {...p}:undefined;
  const finds:WorkerFind[]=[];
  if(Array.isArray(data.finds))for(const item of data.finds){
    if(!item||typeof item!=="object")continue;
    const f=item as WorkerFind;
    if(typeof f.id!=="string"||! /^[a-f0-9]{32}$/.test(f.id)||finds.some(v=>v.id===f.id)||!Number.isInteger(f.count)||f.count<1||f.count>5||!Number.isInteger(f.level)||f.level<1||f.level>MAX_LEVEL||![f.produccion,f.seguridad].every(v=>Number.isInteger(v)&&v>=0&&v<=5)||typeof f.jackpot!=="boolean")continue;
    finds.push({...f});if(finds.length>=MAX_CYCLES)break;
  }
  return {roster,materials,...(finds.length?{finds}:{}),...(Object.keys(freeDraws).length?{freeDraws}:{}),tickets:Number.isSafeInteger(tickets)?Math.min(MAX_TICKETS,Math.max(0,tickets)):0,lastRedeem:Number.isSafeInteger(lastRedeem)&&lastRedeem>=0?lastRedeem:0,...(pending?{pending}:{})};
}
export function workerCyclePeriod(kind:WorkerKind,w:Worker):number{
  return w.cycleVersion===CYCLE_VERSION?interval(kind,w):w.cycleVersion===4||w.cycleVersion===3
      ?(w.cycleVersion===4&&kind==="minero"&&w.velocidad===5?V3_V4_MINUTES[kind]*60000/3:Math.round(V3_V4_MINUTES[kind]*60000*(100-(SPEED_REDUCTIONS[w.velocidad]??0))/100))
      :w.cycleVersion===2
      ?Math.round(V2_MINUTES[kind]*60000*(100-w.velocidad*6)/100)
      :Math.round(LEGACY_MINUTES[kind]*60000*(100-w.velocidad*8)/100);
}
export const JACKPOT_CHANCE=0.005;
export const JACKPOT_EVENTS={
  minero:"Veta legendaria",
  hacker:"Brecha legendaria",
  recolector:"Hallazgo ancestral",
  explorador:"Portal dimensional"
} as const;
export type WorkerJackpot={kind:WorkerKind;bonus:number;hits:number};
function validJackpotSeed(value:unknown):value is string{
  return typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);
}
// Only called inside the economy transaction after settling old unseeded cycles.
export function enableWorkerJackpots(state:WorkerState){
  for(const w of Object.values(state.roster)){
    if(w&&!validJackpotSeed(w.jackpotSeed)){
      w.jackpotSeed=randomBytes(32).toString("hex");w.jackpotCycle=0;
    }
  }
}
export function jackpotMultiplier(kind:WorkerKind,w:Worker,offset:number):number{
  if(!validJackpotSeed(w.jackpotSeed))return 1;
  // The ordinal is independent of speed and timestamp changes; never reroll a cycle on reads.
  const digest=createHmac("sha256",w.jackpotSeed).update("aura-worker-jackpot-v1:"+kind+":"+((w.jackpotCycle??0)+offset)).digest();
  if(digest.readUInt32BE(0)/4294967296>=JACKPOT_CHANCE)return 1;
  return 3+Math.floor(digest.readUInt32BE(4)/4294967296*3);
}
export function workerCycleRewards(state:WorkerState,kind:WorkerKind,w:Worker,now:number){
  const period=workerCyclePeriod(kind,w);
  const elapsed=w.next<=now?1+Math.floor((now-w.next)/period):0;
  const cycles=Math.min(elapsed,MAX_CYCLES);
  const reward=workerReward(kind,w);
  const per=kind==="minero"?reward.coins:kind==="hacker"?reward.xp:kind==="recolector"?(w.findMode?1:reward.materials):reward.tickets;
  const capacity=kind==="explorador"?Math.max(0,MAX_TICKETS-state.tickets-(state.pending?1:0)):kind==="recolector"&&!w.findMode?Number.MAX_SAFE_INTEGER-state.materials:Number.MAX_SAFE_INTEGER;
  let normal=0,bonus=0,hits=0;
  // Allocate chronological cycles, ordinary portion first in each cycle.
  for(let i=0;i<cycles&&normal+bonus<capacity;i++){
    normal+=Math.min(per,capacity-normal-bonus);
    const multiplier=jackpotMultiplier(kind,w,i);
    if(multiplier>1){
      const extra=Math.min(per*(multiplier-1),capacity-normal-bonus);
      if(extra>0){bonus+=extra;hits++;}
    }
  }
  return {period,elapsed,cycles,normal,bonus,hits,capacity,per,total:normal+bonus};
}
export function settleWorkers(state:WorkerState,now:number,collectorOnly=false,onlyKinds?:readonly WorkerKind[]) {
  let coins=0,xp=0,tickets=0,materials=0,characters=0;
  const jackpots:WorkerJackpot[]=[];
  for(const kind of Object.keys(WORKERS) as WorkerKind[]){
    const w=state.roster[kind]; if(!w||(collectorOnly&&kind!=="recolector")||(onlyKinds&&!onlyKinds.includes(kind))) continue;
    // Persist discoveries in Aura.db before touching GachaAura.db. A delivery receipt consumes each ID once.
    if(kind==="recolector"&&w.findMode){
      const {period,elapsed,cycles}=workerCycleRewards(state,kind,w,now);
      const queue=state.finds??[];
      const count=Math.min(cycles,Math.max(0,MAX_CYCLES-queue.length));
      for(let i=0;i<count;i++){
        const multiplier=jackpotMultiplier(kind,w,i);
        queue.push({id:randomBytes(16).toString("hex"),count:multiplier,level:w.level,produccion:w.produccion,seguridad:w.seguridad,jackpot:multiplier>1});
        characters+=multiplier;
      }
      if(queue.length)state.finds=queue;
      const advance=count===cycles?elapsed:count;
      if(validJackpotSeed(w.jackpotSeed))w.jackpotCycle=(w.jackpotCycle??0)+advance;
      w.next+=advance*period;
      if(w.cycleVersion!==CYCLE_VERSION&&w.next>now){
        w.next=now+Math.max(1,Math.ceil(Math.min(period,w.next-now)*interval(kind,w)/period));w.cycleVersion=CYCLE_VERSION;
      }
      continue;
    }
    const migrating=w.cycleVersion!==CYCLE_VERSION;
    const result=workerCycleRewards(state,kind,w,now);
    const {period,elapsed,total,bonus,hits}=result;
    if(kind==="minero")coins+=total;
    else if(kind==="hacker")xp+=total;
    else if(kind==="recolector"){state.materials+=total;materials+=total;}
    else {state.tickets+=total;tickets+=total;}
    if(bonus>0)jackpots.push({kind,bonus,hits});
    if(validJackpotSeed(w.jackpotSeed))w.jackpotCycle=(w.jackpotCycle??0)+elapsed;
    w.next+=elapsed*period;
    if(migrating){
      const remaining=Math.min(period,Math.max(0,w.next-now));
      w.next=now+Math.max(1,Math.ceil(remaining*interval(kind,w)/period));
      w.cycleVersion=CYCLE_VERSION;
    }
    // Completed legacy cycles keep their material rewards; only future cycles find characters.
    if(kind==="recolector")w.findMode=true;
  }
  return {coins,xp,tickets,materials,...(characters?{characters}:{}),...(jackpots.length?{jackpots}:{})};
}
export function improveWorker(kind:WorkerKind,w:Worker,upgrade:Upgrade,now:number) {
  if(w[upgrade]>=5) throw new Error("La mejora ya está al máximo.");
  const before=interval(kind,w);
  w[upgrade]++;
  if(upgrade==="velocidad") w.next=now+Math.max(1,Math.ceil(Math.max(0,w.next-now)*interval(kind,w)/before));
}

export function automaticDrawDecision(state:WorkerState,group:string,now:number,cooldown:number,passAllowed:boolean){
  const previous=state.freeDraws?.[group]??0;
  const remaining=previous?Math.max(0,cooldown-(now-previous)):0;
  if(!remaining)return {kind:"free" as const,remaining:0};
  const passWait=state.lastRedeem?Math.max(0,REDEEM_DELAY-(now-state.lastRedeem)):0;
  if(passAllowed&&state.tickets>0&&!state.pending&&!passWait)return {kind:"pass" as const,remaining:0};
  return {kind:"wait" as const,remaining:passAllowed&&state.tickets>0&&!state.pending&&passWait?Math.min(remaining,passWait):remaining};
}
export function markFreeDraw(state:WorkerState,group:string,now:number,cooldown:number){
  const active=Object.fromEntries(Object.entries(state.freeDraws??{}).filter(([,at])=>at>now-cooldown));
  state.freeDraws={...active,[group]:now};
}
