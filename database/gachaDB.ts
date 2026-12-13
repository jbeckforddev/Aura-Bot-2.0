import DataBase from "better-sqlite3";
import { mkdirSync, existsSync } from "node:fs";
import "../config.ts";

const DATA_BASE_DIR = globalThis.DATA_BASE_DIR;
if (!existsSync(DATA_BASE_DIR)) {
  mkdirSync(DATA_BASE_DIR, { recursive: true });
}

const db_instance = new DataBase(`${DATA_BASE_DIR}/GachaAura.db`);
export const GACHA_CLAIM_TTL_MS = 60_000;
export const GACHA_PASS_CLAIM_TTL_MS = 5 * 60_000;
export const GACHA_PASS_CLAIM_COOLDOWN_MS = 60_000;
db_instance.pragma("busy_timeout = 15000");
db_instance.pragma("journal_mode = WAL");
db_instance.pragma("synchronous = NORMAL");
db_instance.pragma("foreign_keys = ON");
db_instance.pragma("wal_autocheckpoint = 1000");
db_instance.pragma("cache_size = -16000");
db_instance.pragma("mmap_size = 67108864");

// La inicialización completa es atómica e idempotente.
// Evita índices sobre tablas inexistentes y migraciones parciales
// cuando varios procesos o sockets abren GachaAura.db.
db_instance.transaction(() => {
  db_instance.exec(`
CREATE TABLE IF NOT EXISTS GachaClaims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  claim_date TEXT NOT NULL,
  claim_type TEXT NOT NULL,
  UNIQUE(user_id, claim_date, claim_type)
);

CREATE TABLE IF NOT EXISTS GachaDraws (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  character_id TEXT NOT NULL,
  image_id INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  claimed_at INTEGER,
  worker_pass INTEGER NOT NULL DEFAULT 0 CHECK(worker_pass IN (0,1)),
  claim_deadline INTEGER,
  UNIQUE(group_id, message_id)
);

CREATE TABLE IF NOT EXISTS GachaOwnership (
  group_id TEXT NOT NULL,
  character_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  claimed_at INTEGER NOT NULL,
  source_message_id TEXT NOT NULL,
  PRIMARY KEY(group_id, character_id)
);
`);

  // Migración compatible con bases antiguas que aún no tienen image_id.
  const drawColumns = db_instance
    .prepare("PRAGMA table_info('GachaDraws')")
    .all() as Array<{ name: string }>;

  if (!drawColumns.some((column) => column.name === "image_id")) {
    db_instance.exec(
      "ALTER TABLE GachaDraws ADD COLUMN image_id INTEGER NOT NULL DEFAULT 0",
    );
  }

  if (!drawColumns.some((column) => column.name === "worker_pass")) {
    db_instance.exec("ALTER TABLE GachaDraws ADD COLUMN worker_pass INTEGER NOT NULL DEFAULT 0 CHECK(worker_pass IN (0,1))");
  }

  if (!drawColumns.some(column => column.name === "claim_deadline")) {
    db_instance.exec("ALTER TABLE GachaDraws ADD COLUMN claim_deadline INTEGER");
  }

  db_instance.exec(`
CREATE TABLE IF NOT EXISTS GachaImageOwnership (
  group_id TEXT NOT NULL,
  character_id TEXT NOT NULL,
  image_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  claimed_at INTEGER NOT NULL,
  source_message_id TEXT NOT NULL,
  PRIMARY KEY(group_id, character_id, image_id)
);
`);

  // Los índices se crean únicamente después de que existan las tablas.
  db_instance.exec(`
CREATE INDEX IF NOT EXISTS idx_gachadraws_user ON GachaDraws(user_id);
CREATE INDEX IF NOT EXISTS idx_gachadraws_normal_claim ON GachaDraws(group_id,user_id,claimed_at) WHERE worker_pass=0 AND status='claimed';
CREATE INDEX IF NOT EXISTS idx_gachadraws_pass_claim ON GachaDraws(user_id,claimed_at) WHERE worker_pass=1 AND status='claimed';
CREATE INDEX IF NOT EXISTS idx_gachaowner_user ON GachaOwnership(user_id);
CREATE INDEX IF NOT EXISTS idx_gachaimgowner_user ON GachaImageOwnership(user_id);
`);
}).immediate();

export interface GachaOwnership {
  group_id: string;
  character_id: string;
  user_id: string;
  claimed_at: number;
  source_message_id: string;
  image_id?: number | null;
  legacy?: boolean;
}

export interface GachaHaremEntry {
  character_id: string;
  image_id: number | null;
  claimed_at: number;
}

export function getGachaClaimedCards(
  groupId: string,
): Array<Pick<GachaHaremEntry, "character_id" | "image_id">> {
  return db_instance
    .prepare(
      `SELECT character_id, image_id
       FROM GachaImageOwnership
       WHERE group_id = ?
       UNION
       SELECT character_id, NULL AS image_id
       FROM GachaOwnership
       WHERE group_id = ?`,
    )
    .all(groupId, groupId) as Array<
    Pick<GachaHaremEntry, "character_id" | "image_id">
  >;
}

interface GachaDraw {
  group_id: string;
  message_id: string;
  user_id: string;
  character_id: string;
  image_id: number;
  status: string;
  created_at: number;
  worker_pass: number;
  claim_deadline: number | null;
}

export function getGachaOwnership(
  groupId: string,
  characterId: string,
  imageId: number,
): GachaOwnership | undefined {
  const imageOwner = db_instance
    .prepare(
      "SELECT group_id, character_id, image_id, user_id, claimed_at, source_message_id FROM GachaImageOwnership WHERE group_id = ? AND character_id = ? AND image_id = ?",
    )
    .get(groupId, characterId, imageId) as GachaOwnership | undefined;
  if (imageOwner) return imageOwner;

  const legacyOwner = db_instance
    .prepare(
      "SELECT group_id, character_id, user_id, claimed_at, source_message_id FROM GachaOwnership WHERE group_id = ? AND character_id = ?",
    )
    .get(groupId, characterId) as GachaOwnership | undefined;
  return legacyOwner ? { ...legacyOwner, image_id: null, legacy: true } : undefined;
}

export function getGachaHarem(
  groupId: string,
  userId: string,
): GachaHaremEntry[] {
  return db_instance
    .prepare(
      `SELECT character_id, image_id, claimed_at
       FROM GachaImageOwnership
       WHERE group_id = ? AND user_id = ?
       UNION ALL
       SELECT character_id, NULL AS image_id, claimed_at
       FROM GachaOwnership
       WHERE group_id = ? AND user_id = ?
       ORDER BY claimed_at ASC, character_id ASC, image_id ASC`,
    )
    .all(groupId, userId, groupId, userId) as GachaHaremEntry[];
}

export function saveGachaDraw(
  groupId: string,
  messageId: string,
  userId: string,
  characterId: string,
  imageId: number,
  workerPass = false,
): void {
  db_instance
    .prepare(
      "INSERT INTO GachaDraws (group_id, message_id, user_id, character_id, image_id, created_at, worker_pass) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(groupId, messageId, userId, characterId, imageId, Date.now(), workerPass ? 1 : 0);
}

// Durable receipt retained after claim or expiration.
export function hasGachaDraw(groupId:string,messageId:string,userId:string):boolean {
  return Boolean(db_instance.prepare("SELECT 1 FROM GachaDraws WHERE group_id=? AND message_id=? AND user_id=?").get(groupId,messageId,userId));
}

export function getLastGachaDrawAt(
  groupId: string,
  userId: string,
): number | null {
  const result = db_instance
    .prepare(
      "SELECT MAX(created_at) AS last_draw_at FROM GachaDraws WHERE group_id = ? AND user_id = ?",
    )
    .get(groupId, userId) as { last_draw_at: number | null };
  return result.last_draw_at;
}

export function getLastGachaClaimAt(
  groupId: string,
  userId: string,
): number | null {
  const result = db_instance
    .prepare(
      `SELECT MAX(claimed_at) AS last_claim_at FROM (
         SELECT claimed_at FROM GachaImageOwnership WHERE group_id = ? AND user_id = ?
         UNION ALL
         SELECT claimed_at FROM GachaOwnership WHERE group_id = ? AND user_id = ?
       )`,
    )
    .get(groupId, userId, groupId, userId) as { last_claim_at: number | null };
  return result.last_claim_at;
}

// Only claims of normal draws start the normal claim cooldown.
export function getLastNormalGachaClaimAt(groupId:string,userId:string):number|null {
  const row=db_instance.prepare("SELECT MAX(claimed_at) AS last_claim_at FROM GachaDraws WHERE group_id=? AND user_id=? AND status='claimed' AND worker_pass=0").get(groupId,userId) as {last_claim_at:number|null};
  return row.last_claim_at;
}

export function getLastPassGachaClaimAt(userId:string):number|null {
  const row=db_instance.prepare("SELECT MAX(claimed_at) AS last_claim_at FROM GachaDraws WHERE user_id=? AND status='claimed' AND worker_pass=1").get(userId) as {last_claim_at:number|null};
  return row.last_claim_at;
}

export type GachaClaimResult =
  | { status: "claimed"; owner: GachaOwnership; workerPass: boolean }
  | { status: "cooldown"; remaining: number; workerPass: boolean }
  | { status: "already_owned"; owner: GachaOwnership }
  | { status: "not_drawer" }
  | { status: "expired" }
  | { status: "not_found" }
  | { status: "already_resolved"; owner?: GachaOwnership };

export function claimGachaDraw(
  groupId: string,
  messageId: string,
  claimantId: string,
  normalCooldownMs = 5 * 60_000,
): GachaClaimResult {
  const claim = db_instance.transaction((): GachaClaimResult => {
    const draw = db_instance
      .prepare(
        "SELECT group_id, message_id, user_id, character_id, image_id, status, created_at, worker_pass, claim_deadline FROM GachaDraws WHERE group_id = ? AND message_id = ?",
      )
      .get(groupId, messageId) as GachaDraw | undefined;

    if (!draw) return { status: "not_found" };
    if (draw.user_id !== claimantId) return { status: "not_drawer" };
    if (draw.status === "expired") return { status: "expired" };

    const existingOwner = getGachaOwnership(
      groupId,
      draw.character_id,
      draw.image_id,
    );
    if (draw.status !== "pending") {
      return { status: "already_resolved", owner: existingOwner };
    }

    const now=Date.now();
    const workerPass=draw.worker_pass===1;
    const deadline=workerPass?Math.max(draw.created_at+GACHA_PASS_CLAIM_TTL_MS,draw.claim_deadline??0):draw.created_at+GACHA_CLAIM_TTL_MS;
    if (now >= deadline) {
      db_instance
        .prepare(
          "UPDATE GachaDraws SET status = 'expired' WHERE group_id = ? AND message_id = ?",
        )
        .run(groupId, messageId);
      return { status: "expired" };
    }

    if (existingOwner) {
      db_instance
        .prepare(
          "UPDATE GachaDraws SET status = 'unavailable' WHERE group_id = ? AND message_id = ?",
        )
        .run(groupId, messageId);
      return { status: "already_owned", owner: existingOwner };
    }

    const claimedAt = now;
    const last=workerPass?getLastPassGachaClaimAt(claimantId):getLastNormalGachaClaimAt(groupId,claimantId);
    const remaining=last===null?0:(workerPass?GACHA_PASS_CLAIM_COOLDOWN_MS:normalCooldownMs)-(claimedAt-last);
    if(remaining>0){
      // An attempt on a still-valid pass card guarantees at least one minute
      // to claim after the cooldown ends. No additional pass is charged.
      if(workerPass){
        const extended=Math.max(deadline,claimedAt+remaining+GACHA_CLAIM_TTL_MS);
        db_instance.prepare("UPDATE GachaDraws SET claim_deadline=? WHERE group_id=? AND message_id=?").run(extended,groupId,messageId);
      }
      return {status:"cooldown",remaining,workerPass};
    }
    db_instance
      .prepare(
        "INSERT INTO GachaImageOwnership (group_id, character_id, image_id, user_id, claimed_at, source_message_id) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        groupId,
        draw.character_id,
        draw.image_id,
        draw.user_id,
        claimedAt,
        messageId,
      );
    db_instance
      .prepare(
        "UPDATE GachaDraws SET status = 'claimed', claimed_at = ? WHERE group_id = ? AND message_id = ?",
      )
      .run(claimedAt, groupId, messageId);

    return {
      status: "claimed",
      workerPass: draw.worker_pass === 1,
      owner: {
        group_id: groupId,
        character_id: draw.character_id,
        image_id: draw.image_id,
        user_id: draw.user_id,
        claimed_at: claimedAt,
        source_message_id: messageId,
      },
    };
  });

  return claim.immediate();
}

export function findPendingGachaDraw(
  groupId: string,
  userId: string,
  characterId: string,
  imageId?: number,
): string | null {
  const rows = db_instance.prepare(
    "SELECT message_id, image_id FROM GachaDraws WHERE group_id = ? AND user_id = ? AND character_id = ? AND status = 'pending' AND (CASE WHEN worker_pass=1 THEN MAX(created_at+?,COALESCE(claim_deadline,0)) ELSE created_at+? END)>? ORDER BY created_at DESC LIMIT 30",
  ).all(groupId, userId, characterId, GACHA_PASS_CLAIM_TTL_MS, GACHA_CLAIM_TTL_MS, Date.now()) as Array<{
    message_id: string;
    image_id: number;
  }>;
  return rows.find(row => imageId === undefined || row.image_id === imageId)?.message_id ?? null;
}

// A durable, globally unique discovery receipt prevents duplicate grants even after a transfer
// or a crash between the Gacha and Economy database commits.
export type WorkerGrantedCard={characterId:string;imageId:number};
export type WorkerGrantReceipt={group:string;user:string;cards:WorkerGrantedCard[]};
export function grantWorkerDiscovery(id:string,group:string,user:string,count:number,
  choose:(owned:ReturnType<typeof getGachaClaimedCards>)=>WorkerGrantedCard|undefined):WorkerGrantReceipt|null {
  if(!/^[a-f0-9]{32}$/.test(id)||!group.endsWith("@g.us")||!user||!Number.isInteger(count)||count<1||count>5)throw Error("Invalid worker discovery");
  return db_instance.transaction(()=>{
    db_instance.exec("CREATE TABLE IF NOT EXISTS GachaWorkerReceipts (id TEXT PRIMARY KEY, group_id TEXT NOT NULL, user_id TEXT NOT NULL, cards TEXT NOT NULL)");
    const old=db_instance.prepare("SELECT group_id,user_id,cards FROM GachaWorkerReceipts WHERE id=?").get(id) as {group_id:string;user_id:string;cards:string}|undefined;
    if(old)return {group:old.group_id,user:old.user_id,cards:JSON.parse(old.cards) as WorkerGrantedCard[]};
    const cards:WorkerGrantedCard[]=[];
    const owned=getGachaClaimedCards(group);
    const insert=db_instance.prepare("INSERT INTO GachaImageOwnership (group_id,character_id,image_id,user_id,claimed_at,source_message_id) VALUES (?,?,?,?,?,?)");
    for(let i=0;i<count;i++){
      const card=choose(owned);
      if(!card)break;
      if(!Number.isSafeInteger(card.imageId)||card.imageId<0||getGachaOwnership(group,card.characterId,card.imageId))throw Error("Unavailable worker card");
      insert.run(group,card.characterId,card.imageId,user,Date.now(),"worker:"+id+":"+i);
      owned.push({character_id:card.characterId,image_id:card.imageId});cards.push(card);
    }
    if(!cards.length)return null;
    db_instance.prepare("INSERT INTO GachaWorkerReceipts VALUES (?,?,?,?)").run(id,group,user,JSON.stringify(cards));
    return {group,user,cards};
  }).immediate();
}

// Hecho por Lourtnyx Matterssmith [Lou-Nyx].
