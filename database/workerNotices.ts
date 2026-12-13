import type { Database } from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { planWorkerNotices, collectorDue, type NoticeMarks } from "../core/workerNoticePlan.ts";
import type { WorkerState } from "../core/workerEconomy.ts";
export type WorkerNoticeRoute={recipient:string;group:string;bot:string;prefix:string};
export type WorkerNoticeRow=WorkerNoticeRoute&{owner:string;enabled:number;due:number|null;marks:string;revision:string};
export function createWorkerNoticeStore(db:Database,lookup:(identity:string)=>{owner:string;state:WorkerState;identities:string[];banned:boolean}|undefined){
  db.exec(`CREATE TABLE IF NOT EXISTS WorkerNotices(
    owner TEXT PRIMARY KEY,recipient TEXT NOT NULL,"group" TEXT NOT NULL,bot TEXT NOT NULL,prefix TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,due INTEGER,marks TEXT NOT NULL DEFAULT '{}',revision TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS WorkerNoticesDue ON WorkerNotices(bot,due) WHERE enabled=1 AND due IS NOT NULL;
    CREATE INDEX IF NOT EXISTS WorkerDeliveryDue ON WorkerNotices(bot,due) WHERE due IS NOT NULL;
    UPDATE WorkerNotices SET due=0 WHERE enabled=0 AND due IS NULL;`);
  const get=db.prepare("SELECT * FROM WorkerNotices WHERE owner=?");
  const remove=db.prepare("DELETE FROM WorkerNotices WHERE owner=?");
  const put=db.prepare(`INSERT INTO WorkerNotices(owner,recipient,"group",bot,prefix,enabled,due,marks,revision)
    VALUES (@owner,@recipient,@group,@bot,@prefix,@enabled,@due,@marks,@revision)
    ON CONFLICT(owner) DO UPDATE SET recipient=excluded.recipient,"group"=excluded."group",bot=excluded.bot,prefix=excluded.prefix,
      enabled=excluded.enabled,due=excluded.due,marks=excluded.marks,revision=excluded.revision`);
  const update=db.prepare("UPDATE WorkerNotices SET due=?,marks=?,revision=? WHERE owner=? AND revision=?");
  const defer=db.prepare("UPDATE WorkerNotices SET due=?,revision=? WHERE owner=? AND revision=?");
  function marks(row:WorkerNoticeRow|undefined):NoticeMarks{try{return JSON.parse(row?.marks??"{}")??{};}catch{return {};}}
  return {
    sync(owner:string,route:WorkerNoticeRoute,state:WorkerState,now:number,enabled?:boolean,aliases:string[]=[]){
      if(!route.group.endsWith("@g.us")||!route.bot||!route.recipient)return;
      const old=(get.get(owner)??aliases.filter(id=>id!==owner).map(id=>get.get(id)).find(Boolean)) as WorkerNoticeRow|undefined;
      for(const alias of aliases)if(alias!==owner)remove.run(alias);
      const active=enabled===undefined?(old?.enabled??1):Number(enabled);
      const plan=planWorkerNotices(state,now,marks(old));
      const collector=collectorDue(state,now);
      const due=active?(plan.notices.length?now:plan.due):collector;
      put.run({owner,...route,enabled:active,due:collector!==null&&(due===null||collector<due)?collector:due,marks:JSON.stringify(marks(old)),revision:randomUUID()});
    },
    refresh(owner:string,state:WorkerState,now:number,aliases:string[]=[]){
      const old=(get.get(owner)??aliases.filter(id=>id!==owner).map(id=>get.get(id)).find(Boolean)) as WorkerNoticeRow|undefined;
      if(old)this.sync(owner,{recipient:old.recipient,group:old.group,bot:old.bot,prefix:old.prefix},state,now,undefined,aliases);
    },
    due(bots:string[],now:number,limit=12):WorkerNoticeRow[]{
      if(!bots.length)return [];
      return db.prepare(`SELECT * FROM WorkerNotices WHERE due<=? AND bot IN (${bots.map(()=>"?").join(",")}) ORDER BY due LIMIT ?`).all(now,...bots,limit) as WorkerNoticeRow[];
    },
    identity(row:WorkerNoticeRow){return lookup(row.recipient);},
    isCurrent(row:WorkerNoticeRow){const fresh=get.get(row.owner) as WorkerNoticeRow|undefined;return fresh?.revision===row.revision;},
    defer(row:WorkerNoticeRow,now:number){defer.run(now+5*60000,randomUUID(),row.owner,row.revision);},
    claim(row:WorkerNoticeRow,now:number){
      return db.transaction(()=>{
        const fresh=get.get(row.owner) as WorkerNoticeRow|undefined;
        if(!fresh||fresh.revision!==row.revision||fresh.due===null||fresh.due>now)return [];
        const current=lookup(fresh.recipient);
        if(!current||current.owner!==fresh.owner||current.banned){update.run(null,fresh.marks,randomUUID(),row.owner,row.revision);return [];}
        if(!fresh.enabled){const due=collectorDue(current.state,now);update.run(due!==null&&due<=now?now+5*60000:due,fresh.marks,randomUUID(),row.owner,row.revision);return [];}
        const plan=planWorkerNotices(current.state,now,marks(fresh));
        // Commit before network I/O to avoid duplicate attempts. A crash may lose an alert, never a reward.
        if(update.run(plan.due,JSON.stringify(plan.marks),randomUUID(),row.owner,row.revision).changes!==1)return [];
        return plan.notices;
      }).immediate();
    }
  };
}
