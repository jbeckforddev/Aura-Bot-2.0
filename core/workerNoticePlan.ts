import { WORKERS, MAX_CYCLES, MAX_TICKETS, workerCyclePeriod, workerReward, type WorkerKind, type WorkerState } from "./workerEconomy.ts";
export type NoticeMarks=Partial<Record<WorkerKind,{cycle:number;amount:number}>>;
export type WorkerNotice={kind:WorkerKind;amount:number;available:number};
export function planWorkerNotices(state:WorkerState,now:number,previous:NoticeMarks={}){
  const marks:NoticeMarks={};
  const notices:WorkerNotice[]=[];
  let due:number|null=null;
  for(const kind of Object.keys(WORKERS) as WorkerKind[]){
    const w=state.roster[kind];if(!w)continue;
    const period=workerCyclePeriod(kind,w),reward=workerReward(kind,w);
    const per=kind==="minero"?reward.coins:kind==="hacker"?reward.xp:kind==="recolector"?reward.materials:reward.tickets;
    const capacity=kind==="explorador"?Math.max(0,MAX_TICKETS-state.tickets-(state.pending?1:0)):kind==="recolector"?Number.MAX_SAFE_INTEGER-state.materials:Number.MAX_SAFE_INTEGER;
    const cycles=Math.min(MAX_CYCLES,Math.max(0,1+Math.floor((now-w.next)/period)));
    const available=Math.min(capacity,cycles*per);
    const prior=previous[kind],already=prior?.cycle===w.next?prior.amount:0;
    if(available>already)notices.push({kind,amount:available-already,available});
    marks[kind]={cycle:w.next,amount:Math.max(already,available)};
    if(per>0&&cycles<MAX_CYCLES&&available<Math.min(capacity,MAX_CYCLES*per)){
      const next=w.next+cycles*period;
      due=due===null?next:Math.min(due,next);
    }
  }
  return {marks,notices,due};
}
