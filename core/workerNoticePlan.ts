import { WORKERS, MAX_CYCLES, workerCycleRewards, type WorkerKind, type WorkerState } from "./workerEconomy.ts";
export type NoticeMarks=Partial<Record<WorkerKind,{cycle:number;amount:number;bonus?:number}>>;
export type WorkerNotice={kind:WorkerKind;amount:number;available:number;jackpot?:number};
export function planWorkerNotices(state:WorkerState,now:number,previous:NoticeMarks={}){
  const marks:NoticeMarks={};
  const notices:WorkerNotice[]=[];
  let due:number|null=null;
  for(const kind of Object.keys(WORKERS) as WorkerKind[]){
    const w=state.roster[kind];if(!w)continue;
    const {period,cycles,per,capacity,total:available,bonus}=workerCycleRewards(state,kind,w,now);
    const prior=previous[kind],same=prior?.cycle===w.next;
    const already=same?prior.amount:0,oldBonus=same?(prior.bonus??0):0;
    if(available>already){
      const amount=available-already,jackpot=Math.min(amount,Math.max(0,bonus-oldBonus));
      notices.push({kind,amount,available,...(jackpot?{jackpot}:{})});
    }
    marks[kind]={cycle:w.next,amount:Math.max(already,available),bonus:Math.max(oldBonus,bonus)};
    if(per>0&&cycles<MAX_CYCLES&&available<capacity){
      const next=w.next+cycles*period;
      due=due===null?next:Math.min(due,next);
    }
  }
  return {marks,notices,due};
}
