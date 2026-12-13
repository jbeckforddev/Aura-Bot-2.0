import { withEconomyTransaction, refreshWorkerNotices } from "../database/AuraDB.ts";
import { getEconomyUser, setEconomyUser, addAura } from "./economyConfig.ts";
import { readWorkers, settleWorkers, enableWorkerJackpots, type WorkerKind } from "./workerEconomy.ts";

// Caller must hold the Aura.db economy transaction. No network while the lock is held.
export function settleWorkerRewardLocked(identity:string,kind:WorkerKind,now:number){
  const user=getEconomyUser(identity),state=readWorkers(user.workerEconomy);
  const before=JSON.stringify(state);
  const payout=settleWorkers(state,now,false,[kind]);
  const w=state.roster[kind];
  if(w)enableWorkerJackpots({...state,roster:{[kind]:w}});
  const balance=user.bolsillo+payout.coins;
  if(!Number.isSafeInteger(balance)||balance<0)throw new Error("Saldo fuera de rango.");
  const updated={...user,bolsillo:balance,coins:balance,workerEconomy:state};
  if(before!==JSON.stringify(state)){
    setEconomyUser(identity,updated);
    if(payout.xp>0)addAura(identity,payout.xp);
    refreshWorkerNotices(identity,state,now);
  }
  return {user:updated,state,payout};
}
export function collectWorkerReward(identity:string,kind:WorkerKind,now=Date.now()){
  return withEconomyTransaction(identity,()=>settleWorkerRewardLocked(identity,kind,now));
}
