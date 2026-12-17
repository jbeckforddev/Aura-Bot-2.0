import type { CommandContext } from "../../types/index.d.ts";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  economyTarget,
  economyUser,
  saveEconomy,
  formatMoney,
} from "../../core/economyRuntime.ts";
import { getTargetJids } from "../../core/groupUtils.ts";
import { GROUP_METADATA_CACHE } from "../../handler.ts";
import { db, withEconomyTransaction } from "../../database/AuraDB.ts";

const MASTER_OWNER_IDS = new Set<string>([
  "573118353868",
  "3118353868",
  "40763551416477",
]);

const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const AUDIT_LOG_PATH = join(process.cwd(), "data", "delcoins_audit.log");
const LID_MAP_PATH = join(process.cwd(), "data", "lid_map.json");
const BACKUP_DIR = join(process.cwd(), "data", "backups");
const CONFIRM_TTL_MS = 60_000;
const ECON_NUM_COLS = ["bolsillo", "coins", "banco", "bank"];
const ID_COLS = ["jid", "user_jid", "userJid", "id"];

interface PendingWipeConfirm {
  code: string;
  chatJid: string;
  keepMe: boolean;
  expiresAt: number;
}

interface SqlWipeResult {
  usedSql: boolean;
  wipedRows: number;
  skippedRows: number;
  totalPocket: number;
  totalBank: number;
  tablesTouched: string[];
  backupNote: string;
}

const gDel = globalThis as unknown as {
  __auraDelCoinsConfirm?: PendingWipeConfirm;
};

function cleanDigits(val: unknown): string {
  return String(val || "")
    .split("@")[0]
    .split(":")[0]
    .replace(/\D/g, "");
}

function generateReadableCode(len = 6): string {
  const bytes = randomBytes(len);
  let out = "";
  for (let i = 0; i < len; i++) {
    out += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  }
  return out;
}

function writeAuditLog(entry: Record<string, unknown>): void {
  try {
    mkdirSync(dirname(AUDIT_LOG_PATH), { recursive: true });
    appendFileSync(
      AUDIT_LOG_PATH,
      `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`,
      "utf8",
    );
  } catch {}
}

function readPocket(u: Record<string, any> | null | undefined): number {
  const val = Number(u?.bolsillo ?? u?.coins ?? 0);
  return Number.isFinite(val) && val > 0 ? Math.floor(val) : 0;
}

function readBank(u: Record<string, any> | null | undefined): number {
  const val = Number(u?.banco ?? u?.bank ?? 0);
  return Number.isFinite(val) && val > 0 ? Math.floor(val) : 0;
}

function zeroEconomyObject(user: Record<string, any>): Record<string, any> {
  const next: Record<string, any> = {
    ...user,
    bolsillo: 0,
    coins: 0,
    banco: 0,
    bank: 0,
  };
  if (next.data && typeof next.data === "object") {
    next.data = {
      ...next.data,
      ...(typeof next.data.bolsillo === "number" ? { bolsillo: 0 } : {}),
      ...(typeof next.data.coins === "number" ? { coins: 0 } : {}),
      ...(typeof next.data.banco === "number" ? { banco: 0 } : {}),
      ...(typeof next.data.bank === "number" ? { bank: 0 } : {}),
    };
  }
  return next;
}

function expandFromLidMapFile(found: Set<string>): void {
  try {
    if (!existsSync(LID_MAP_PATH)) return;
    const raw = JSON.parse(readFileSync(LID_MAP_PATH, "utf8")) as Record<
      string,
      { pn?: string } | string
    >;
    if (!raw || typeof raw !== "object") return;
    for (const [lidKey, entry] of Object.entries(raw)) {
      const l = cleanDigits(lidKey);
      const p = cleanDigits(typeof entry === "string" ? entry : entry?.pn);
      if (!l || !p) continue;
      if (found.has(l)) found.add(p);
      if (found.has(p)) found.add(l);
    }
  } catch {}
}

async function resolveIdentityDigits(
  ctx: CommandContext,
  rawJid: string,
  includeSenderCtx: boolean,
): Promise<Set<string>> {
  const found = new Set<string>();
  const add = (v: unknown) => {
    const d = cleanDigits(v);
    if (!d) return;
    found.add(d);
    if (d.startsWith("57") && d.length === 12) found.add(d.slice(2));
    if (d.length === 10 && d.startsWith("3")) found.add(`57${d}`);
  };

  add(rawJid);

  if (includeSenderCtx) {
    add((ctx as any).senderLid);
    add(ctx.msg?.key?.participant);
    add((ctx.msg?.key as any)?.participantAlt);
    add((ctx.msg?.key as any)?.remoteJidAlt);
    add((ctx.msg?.key as any)?.senderPn);
    add((ctx.msg?.key as any)?.participantPn);
  }

  let participants: any[] = Array.isArray((ctx as any).groupMeta?.participants)
    ? (ctx as any).groupMeta.participants
    : [];

  if (participants.length === 0 && ctx.from?.endsWith("@g.us")) {
    const cached = GROUP_METADATA_CACHE?.get?.(ctx.from) as any;
    if (Array.isArray(cached?.participants)) {
      participants = cached.participants;
    } else if (typeof ctx.sock?.groupMetadata === "function") {
      try {
        const live = await ctx.sock.groupMetadata(ctx.from);
        if (Array.isArray(live?.participants)) {
          participants = live.participants;
        }
      } catch {}
    }
  }

  for (const p of participants) {
    const pIds = [p?.id, p?.lid, p?.phoneNumber, p?.phone_number, p?.pn]
      .map(cleanDigits)
      .filter(Boolean);
    if (pIds.some((d) => found.has(d))) {
      for (const d of pIds) add(d);
    }
  }

  expandFromLidMapFile(found);

  try {
    const dbAny = (ctx.db || db) as Record<string, any> | undefined;
    const rec = dbAny?.getUser?.(rawJid);
    if (rec) {
      add(rec.jid);
      add(rec.lid);
      add(rec.lidJid);
      add(rec.phone_number);
      add(rec.phoneNumber);
      add(rec.number);
    }
  } catch {}

  try {
    const lidMap = (ctx.sock as any)?.signalRepository?.lidMapping;
    if (lidMap) {
      const candidates = Array.from(found);
      for (const d of candidates) {
        if (d.length >= 13 && typeof lidMap.getPNForLID === "function") {
          add(await lidMap.getPNForLID(`${d}@lid`));
        } else if (
          d.length >= 10 &&
          d.length <= 13 &&
          typeof lidMap.getLIDForPN === "function"
        ) {
          add(await lidMap.getLIDForPN(`${d}@s.whatsapp.net`));
        }
      }
    }
  } catch {}

  return found;
}

function findSqliteConn(dbAny: Record<string, any> | undefined): any {
  if (!dbAny) return null;
  for (const key of ["db", "sqlite", "conn", "raw", "client"]) {
    const candidate = key === "db" && typeof dbAny.prepare === "function"
      ? dbAny
      : dbAny[key];
    if (candidate && typeof candidate.prepare === "function") {
      return candidate;
    }
  }
  return null;
}

function clearDbMemoryCaches(dbAny: Record<string, any> | undefined): void {
  if (!dbAny) return;
  for (const fnName of [
    "clearCache",
    "clearCaches",
    "clearUserCache",
    "invalidateAllCaches",
    "invalidateUserCache",
  ]) {
    try {
      if (typeof dbAny[fnName] === "function") dbAny[fnName]();
    } catch {}
  }
  for (const prop of ["userCache", "economyCache", "cache", "usersCache"]) {
    try {
      const c = dbAny[prop];
      if (c && typeof c.clear === "function") c.clear();
    } catch {}
  }
}

function getFastRecordCount(dbAny: Record<string, any> | undefined): number {
  const conn = findSqliteConn(dbAny);
  if (conn) {
    for (const sql of [
      "SELECT COUNT(*) AS c FROM users",
      "SELECT COUNT(*) AS c FROM economy",
    ]) {
      try {
        const row = conn.prepare(sql).get();
        if (row && Number(row.c) > 0) return Number(row.c);
      } catch {}
    }
  }
  return collectAllUserJidsFallback(dbAny).length;
}

function collectAllUserJidsFallback(
  dbAny: Record<string, any> | undefined,
): string[] {
  const found = new Set<string>();
  const addJid = (v: unknown) => {
    const s = String(v || "").trim();
    if (/^\d+@(?:s\.whatsapp\.net|lid)$/.test(s)) found.add(s);
  };
  const inspectEntry = (entry: any, fallbackKey?: string) => {
    if (typeof entry === "string") {
      addJid(entry);
      return;
    }
    if (entry && typeof entry === "object") {
      addJid(entry.jid);
      addJid(entry.id);
      addJid(entry.lid);
      addJid(entry.lidJid);
      if (fallbackKey) addJid(fallbackKey);
    }
  };
  if (!dbAny) return [];
  for (const fnName of ["getAllUsers", "listUsers", "getUsers", "allUsers"]) {
    try {
      const fn = dbAny[fnName];
      if (typeof fn !== "function") continue;
      const res = fn.call(dbAny);
      if (Array.isArray(res)) {
        for (const item of res) inspectEntry(item);
      } else if (res instanceof Map) {
        for (const [k, v] of res.entries()) inspectEntry(v, String(k));
      } else if (res && typeof res === "object") {
        for (const [k, v] of Object.entries(res)) inspectEntry(v, k);
      }
    } catch {}
  }
  return Array.from(found);
}

function isProtectedIdentity(
  rawId: unknown,
  protectedDigits: Set<string>,
): boolean {
  const d = cleanDigits(rawId);
  if (!d) return false;
  if (protectedDigits.has(d)) return true;
  if (d.startsWith("57") && d.length === 12 && protectedDigits.has(d.slice(2))) {
    return true;
  }
  if (d.length === 10 && protectedDigits.has(`57${d}`)) {
    return true;
  }
  return false;
}

function executeFastSqlGlobalWipe(
  dbAny: Record<string, any> | undefined,
  keepMe: boolean,
  protectedDigits: Set<string>,
  executor: string,
): SqlWipeResult {
  const conn = findSqliteConn(dbAny);
  if (!conn) {
    return {
      usedSql: false,
      wipedRows: 0,
      skippedRows: 0,
      totalPocket: 0,
      totalBank: 0,
      tablesTouched: [],
      backupNote: "",
    };
  }

  let tableNames: string[] = [];
  try {
    const rows = conn
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
      )
      .all();
    tableNames = Array.isArray(rows)
      ? rows.map((r: any) => String(r?.name || "")).filter(Boolean)
      : [];
  } catch {
    return {
      usedSql: false,
      wipedRows: 0,
      skippedRows: 0,
      totalPocket: 0,
      totalBank: 0,
      tablesTouched: [],
      backupNote: "",
    };
  }

  let backupNote = "snapshot en JSON";
  try {
    mkdirSync(BACKUP_DIR, { recursive: true });
    const dbFilePath = typeof conn.name === "string" ? conn.name : "";
    if (
      dbFilePath &&
      dbFilePath !== ":memory:" &&
      existsSync(dbFilePath) &&
      statSync(dbFilePath).size < 250 * 1024 * 1024
    ) {
      try {
        conn.exec?.("PRAGMA wal_checkpoint(PASSIVE)");
      } catch {}
      const copyName = `auradb_pre_wipe_${Date.now()}.sqlite`;
      copyFileSync(dbFilePath, join(BACKUP_DIR, copyName));
      backupNote = `data/backups/${copyName}`;
    }
  } catch {}

  const snapshot: Record<string, { bolsillo: number; banco: number }> = {};
  const tablesTouched: string[] = [];
  let wipedRows = 0;
  let skippedRows = 0;
  let totalPocket = 0;
  let totalBank = 0;

  const beginTx = () => {
    try {
      conn.exec?.("BEGIN IMMEDIATE");
    } catch {
      try {
        conn.prepare("BEGIN").run();
      } catch {}
    }
  };
  const commitTx = () => {
    try {
      conn.exec?.("COMMIT");
    } catch {
      try {
        conn.prepare("COMMIT").run();
      } catch {}
    }
  };
  const rollbackTx = () => {
    try {
      conn.exec?.("ROLLBACK");
    } catch {
      try {
        conn.prepare("ROLLBACK").run();
      } catch {}
    }
  };

  beginTx();
  try {
    for (const tbl of tableNames) {
      if (!/^[a-zA-Z0-9_]+$/.test(tbl)) continue;
      let cols: string[] = [];
      try {
        const info = conn.prepare(`PRAGMA table_info("${tbl}")`).all();
        cols = Array.isArray(info)
          ? info.map((c: any) => String(c?.name || "")).filter(Boolean)
          : [];
      } catch {
        continue;
      }

      const idCol = ID_COLS.find((c) => cols.includes(c));
      const numCols = ECON_NUM_COLS.filter((c) => cols.includes(c));
      const hasDataCol = cols.includes("data");

      if (numCols.length === 0 && !hasDataCol) continue;

      let touchedThisTable = false;

      if (numCols.length > 0) {
        const whereNonZero = numCols
          .map((c) => `COALESCE("${c}", 0) != 0`)
          .join(" OR ");
        const selectCols = [
          "rowid",
          ...(idCol ? [`"${idCol}"`] : []),
          ...numCols.map((c) => `"${c}"`),
        ].join(", ");

        const rows = conn
          .prepare(`SELECT ${selectCols} FROM "${tbl}" WHERE ${whereNonZero}`)
          .all();

        const setClause = numCols.map((c) => `"${c}" = 0`).join(", ");
        const updateStmt = conn.prepare(
          `UPDATE "${tbl}" SET ${setClause} WHERE rowid = ?`,
        );

        for (const row of Array.isArray(rows) ? rows : []) {
          const idVal = idCol ? row[idCol] : "";
          if (keepMe && isProtectedIdentity(idVal, protectedDigits)) {
            skippedRows++;
            continue;
          }
          const p = readPocket(row);
          const b = readBank(row);
          if (p > 0 || b > 0) {
            totalPocket += p;
            totalBank += b;
            if (idVal && Object.keys(snapshot).length < 50_000) {
              snapshot[String(idVal)] = { bolsillo: p, banco: b };
            }
          }
          updateStmt.run(row.rowid);
          wipedRows++;
          touchedThisTable = true;
        }
      }

      if (hasDataCol) {
        const selectCols = idCol
          ? `rowid, "${idCol}", data`
          : `rowid, data`;
        const rows = conn
          .prepare(
            `SELECT ${selectCols} FROM "${tbl}" WHERE data IS NOT NULL AND (data LIKE '%bolsillo%' OR data LIKE '%coins%' OR data LIKE '%banco%' OR data LIKE '%bank%')`,
          )
          .all();
        const updateDataStmt = conn.prepare(
          `UPDATE "${tbl}" SET data = ? WHERE rowid = ?`,
        );

        for (const row of Array.isArray(rows) ? rows : []) {
          const idVal = idCol ? row[idCol] : "";
          if (keepMe && isProtectedIdentity(idVal, protectedDigits)) {
            continue;
          }
          if (typeof row.data !== "string" || !row.data.trim().startsWith("{")) {
            continue;
          }
          let parsed: Record<string, any>;
          try {
            parsed = JSON.parse(row.data);
          } catch {
            continue;
          }
          if (!parsed || typeof parsed !== "object") continue;

          const p = readPocket(parsed);
          const b = readBank(parsed);
          let changed = false;

          for (const key of ECON_NUM_COLS) {
            if (typeof parsed[key] === "number" && parsed[key] !== 0) {
              parsed[key] = 0;
              changed = true;
            }
          }

          if (parsed.economy && typeof parsed.economy === "object") {
            for (const key of ECON_NUM_COLS) {
              if (
                typeof parsed.economy[key] === "number" &&
                parsed.economy[key] !== 0
              ) {
                parsed.economy[key] = 0;
                changed = true;
              }
            }
          }

          if (!changed) continue;

          if (numCols.length === 0) {
            totalPocket += p;
            totalBank += b;
            wipedRows++;
            if (idVal && Object.keys(snapshot).length < 50_000) {
              snapshot[String(idVal)] = { bolsillo: p, banco: b };
            }
          }

          updateDataStmt.run(JSON.stringify(parsed), row.rowid);
          touchedThisTable = true;
        }
      }

      if (touchedThisTable) {
        tablesTouched.push(tbl);
      }
    }

    commitTx();
  } catch (err) {
    rollbackTx();
    throw err;
  }

  clearDbMemoryCaches(dbAny);

  if (backupNote === "snapshot en JSON") {
    try {
      mkdirSync(BACKUP_DIR, { recursive: true });
      const snapName = `economy_pre_wipe_${Date.now()}.json`;
      writeFileSync(
        join(BACKUP_DIR, snapName),
        JSON.stringify(
          {
            createdAt: new Date().toISOString(),
            executedBy: executor,
            totalEntries: Object.keys(snapshot).length,
            balances: snapshot,
          },
          null,
          2,
        ),
        "utf8",
      );
      backupNote = `data/backups/${snapName}`;
    } catch {}
  }

  return {
    usedSql: true,
    wipedRows,
    skippedRows,
    totalPocket,
    totalBank,
    tablesTouched,
    backupNote,
  };
}

function resetSingleJidBalances(
  ctx: CommandContext,
  targetJid: string,
): { prevPocket: number; prevBank: number } {
  const runOp = () => {
    const user = economyUser(ctx, targetJid) as Record<string, any>;
    const prevPocket = readPocket(user);
    const prevBank = readBank(user);
    const wiped = zeroEconomyObject(user);
    saveEconomy(ctx, targetJid, wiped as any);

    try {
      const dbAny = (ctx.db || db) as Record<string, any> | undefined;
      const rawRec = dbAny?.getUser?.(targetJid);
      if (rawRec && typeof rawRec === "object") {
        dbAny.setUser?.(targetJid, zeroEconomyObject(rawRec));
      }
    } catch {}

    return { prevPocket, prevBank };
  };

  try {
    return withEconomyTransaction(targetJid, runOp);
  } catch {
    return runOp();
  }
}

function deductSingleJidAmount(
  ctx: CommandContext,
  targetJid: string,
  amount: number,
): {
  deductedPocket: number;
  deductedBank: number;
  nextPocket: number;
  nextBank: number;
} {
  const runOp = () => {
    const user = economyUser(ctx, targetJid) as Record<string, any>;
    const curPocket = readPocket(user);
    const curBank = readBank(user);

    const deductedPocket = Math.min(curPocket, amount);
    const remaining = amount - deductedPocket;
    const deductedBank = Math.min(curBank, remaining);

    const nextPocket = Math.max(0, curPocket - deductedPocket);
    const nextBank = Math.max(0, curBank - deductedBank);

    const updated: Record<string, any> = {
      ...user,
      bolsillo: nextPocket,
      coins: nextPocket,
      banco: nextBank,
      bank: nextBank,
    };

    saveEconomy(ctx, targetJid, updated as any);
    return { deductedPocket, deductedBank, nextPocket, nextBank };
  };

  try {
    return withEconomyTransaction(targetJid, runOp);
  } catch {
    return runOp();
  }
}

export default {
  name: ["delcoins", "resetcoins", "clearcoins"],
  category: "economy",
  description:
    "Resetea bolsillo y banco de todos los usuarios (.all) o de un usuario específico (solo owner principal).",
  ownerOnly: true,
  groupOnly: false,
  async run(ctx: CommandContext) {
    const senderIds = await resolveIdentityDigits(ctx, ctx.sender, true);
    const sockOwnIds = new Set<string>(
      [ctx.sock?.user?.id, (ctx.sock?.user as any)?.lid]
        .map(cleanDigits)
        .filter(Boolean),
    );
    const isMasterCaller = Array.from(senderIds).some((d) =>
      MASTER_OWNER_IDS.has(d),
    );
    const isForeignFromMe =
      Boolean(ctx.msg?.key?.fromMe) &&
      !Array.from(sockOwnIds).some((d) => MASTER_OWNER_IDS.has(d));

    if (!isMasterCaller || isForeignFromMe) {
      const logEntry = {
        status: "BLOCKED",
        reason: !isMasterCaller ? "NOT_MASTER_ID" : "FOREIGN_FROM_ME",
        chat: ctx.from,
        sender: ctx.sender,
        senderDigits: Array.from(senderIds),
        bot: ctx.sock?.user?.id || "",
        fromMe: Boolean(ctx.msg?.key?.fromMe),
        args: ctx.args || [],
      };
      console.warn("[delcoins] BLOCKED:", logEntry);
      writeAuditLog(logEntry);
      return ctx.reply(
        "╭〔 🔒 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣\n┃ Comando exclusivo del propietario principal autorizado.\n╰━━━━━━━━━━━━⬣",
      );
    }

    const prefix = ctx.usedPrefix || ctx.prefix || ".";
    const rawArgs = Array.isArray(ctx.args)
      ? ctx.args.map((a) => String(a || "").trim()).filter(Boolean)
      : [];

    const firstLower = String(rawArgs[0] || "").toLowerCase();
    const pending = gDel.__auraDelCoinsConfirm;
    const now = Date.now();
    const matchesPendingCode =
      Boolean(pending) &&
      pending!.expiresAt >= now &&
      pending!.chatJid === ctx.from &&
      rawArgs.some((a) => a.toUpperCase() === pending!.code);

    const isGlobalWipe =
      firstLower === ".all" ||
      firstLower === "all" ||
      firstLower === "--all" ||
      matchesPendingCode;

    if (isGlobalWipe) {
      const dbAny = (ctx.db || db) as Record<string, any> | undefined;
      const keepMeFlag = rawArgs.some((a) => a.toLowerCase() === "--keepme");

      if (!matchesPendingCode) {
        const approxCount = getFastRecordCount(dbAny);
        const code = generateReadableCode(6);
        gDel.__auraDelCoinsConfirm = {
          code,
          chatJid: ctx.from,
          keepMe: keepMeFlag,
          expiresAt: now + CONFIRM_TTL_MS,
        };
        return ctx.reply(
          [
            "╭〔 ⚠️ 𝐂𝐎𝐍𝐅𝐈𝐑𝐌𝐀𝐂𝐈Ó𝐍 𝐑𝐄𝐐𝐔𝐄𝐑𝐈𝐃𝐀 〕⬣",
            "┃ Estás a punto de poner en *0* el *bolsillo y banco* de las cuentas con saldo *(base total: " +
              approxCount.toLocaleString("es-CO") +
              " registros)*.",
            "┃ • Modo ultra-rápido transaccional + respaldo automático.",
            keepMeFlag
              ? "┃ • Modo `--keepme`: tu cuenta quedará intacta."
              : "┃ • Incluye absolutamente todas las cuentas.",
            "┃",
            "┃ Para confirmar en los próximos *60s*, envía:",
            "┃ `" + prefix + "delcoins all " + code + "`",
            "╰━━━━━━━━━━━━⬣",
          ].join("\n"),
        );
      }

      const keepMe = Boolean(pending?.keepMe || keepMeFlag);
      gDel.__auraDelCoinsConfirm = undefined;

      const protectedDigits = new Set<string>([
        ...MASTER_OWNER_IDS,
        ...senderIds,
      ]);

      await ctx
        .reply("⏳ *Respaldando y reseteando economía global en bloque...*")
        .catch(() => undefined);

      const t0 = Date.now();
      let sqlRes: SqlWipeResult;
      try {
        sqlRes = executeFastSqlGlobalWipe(
          dbAny,
          keepMe,
          protectedDigits,
          ctx.sender,
        );
      } catch (err) {
        return ctx.reply(
          "❌ Error en transacción SQLite (`" +
            (err instanceof Error ? err.message : String(err)) +
            "`). Se hizo rollback y no se alteró ningún dato.",
        );
      }

      if (sqlRes.usedSql) {
        const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
        writeAuditLog({
          status: "GLOBAL_WIPE_SQL",
          chat: ctx.from,
          sender: ctx.sender,
          keepMe,
          elapsedSec: elapsed,
          ...sqlRes,
        });

        return ctx.reply(
          [
            "╭〔 🧹 𝐄𝐂𝐎𝐍𝐎𝐌Í𝐀 𝐆𝐋𝐎𝐁𝐀𝐋 𝐑𝐄𝐒𝐄𝐓𝐄𝐀𝐃𝐀 〕⬣",
            "┃ • Cuentas con saldo limpiadas: `" +
              sqlRes.wipedRows.toLocaleString("es-CO") +
              "`",
            ...(sqlRes.skippedRows > 0
              ? ["┃ • Protegidas (--keepme): `" + sqlRes.skippedRows + "`"]
              : []),
            "┃ • Bolsillos limpiados: `" +
              formatMoney(sqlRes.totalPocket, ctx) +
              "`",
            "┃ • Bancos limpiados: `" +
              formatMoney(sqlRes.totalBank, ctx) +
              "`",
            "┃ • Tiempo: `" + elapsed + "s`",
            ...(sqlRes.backupNote
              ? ["┃ • Respaldo: `" + sqlRes.backupNote + "`"]
              : []),
            "╰〔 ⚡ 𝐄𝐂𝐎𝐍𝐎𝐌𝐘 〕⬣",
          ].join("\n"),
        );
      }

      const allJids = collectAllUserJidsFallback(dbAny);
      const snapshot: Record<string, { bolsillo: number; banco: number }> = {};
      let wipedUsers = 0;
      let skippedUsers = 0;
      let totalPocketWiped = 0;
      let totalBankWiped = 0;

      for (let i = 0; i < allJids.length; i++) {
        const jid = allJids[i]!;
        if (keepMe && isProtectedIdentity(jid, protectedDigits)) {
          skippedUsers++;
          continue;
        }
        try {
          const cur = economyUser(ctx, jid) as Record<string, any>;
          const p = readPocket(cur);
          const b = readBank(cur);
          if (p > 0 || b > 0) {
            if (Object.keys(snapshot).length < 50_000) {
              snapshot[jid] = { bolsillo: p, banco: b };
            }
            const res = resetSingleJidBalances(ctx, jid);
            totalPocketWiped += res.prevPocket;
            totalBankWiped += res.prevBank;
            wipedUsers++;
          }
        } catch {}

        if (i > 0 && i % 500 === 0) {
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      }

      let backupName = "";
      try {
        mkdirSync(BACKUP_DIR, { recursive: true });
        backupName = `economy_pre_wipe_${Date.now()}.json`;
        writeFileSync(
          join(BACKUP_DIR, backupName),
          JSON.stringify(
            {
              createdAt: new Date().toISOString(),
              executedBy: ctx.sender,
              totalEntries: Object.keys(snapshot).length,
              balances: snapshot,
            },
            null,
            2,
          ),
          "utf8",
        );
      } catch {}

      const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
      writeAuditLog({
        status: "GLOBAL_WIPE_BATCH",
        chat: ctx.from,
        sender: ctx.sender,
        keepMe,
        wipedUsers,
        skippedUsers,
        totalPocketWiped,
        totalBankWiped,
        elapsedSec: elapsed,
        backupName,
      });

      return ctx.reply(
        [
          "╭〔 🧹 𝐄𝐂𝐎𝐍𝐎𝐌Í𝐀 𝐆𝐋𝐎𝐁𝐀𝐋 𝐑𝐄𝐒𝐄𝐓𝐄𝐀𝐃𝐀 〕⬣",
          "┃ • Cuentas con saldo limpiadas: `" +
            wipedUsers.toLocaleString("es-CO") +
            "`",
          ...(skippedUsers > 0
            ? ["┃ • Protegidas (--keepme): `" + skippedUsers + "`"]
            : []),
          "┃ • Bolsillos limpiados: `" +
            formatMoney(totalPocketWiped, ctx) +
            "`",
          "┃ • Bancos limpiados: `" +
            formatMoney(totalBankWiped, ctx) +
            "`",
          "┃ • Tiempo: `" + elapsed + "s`",
          ...(backupName
            ? ["┃ • Respaldo: `data/backups/" + backupName + "`"]
            : []),
          "╰〔 ⚡ 𝐄𝐂𝐎𝐍𝐎𝐌𝐘 〕⬣",
        ].join("\n"),
      );
    }

    const targets = ctx.isGroup ? getTargetJids(ctx) : [];
    const nonMentionArgs = rawArgs.filter(
      (x) => !/^@\d{5,25}(?:@(?:lid|s\.whatsapp\.net))?$/.test(x),
    );

    let expectedTarget = "";
    let deductAmount: number | null = null;

    if (Array.isArray(targets) && targets.length === 1) {
      expectedTarget = String(targets[0] || "");
      if (nonMentionArgs.length === 1 && /^[1-9]\d*$/.test(nonMentionArgs[0]!)) {
        deductAmount = Number(nonMentionArgs[0]);
      } else if (nonMentionArgs.length > 0) {
        return ctx.reply(
          "╭〔 🧹 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣\n┃ Uso: `" +
            prefix +
            "delcoins @usuario` *(resetea bolsillo + banco)*\n┃ O: `" +
            prefix +
            "delcoins @usuario 5000` *(resta monto)*\n┃ Global: `" +
            prefix +
            "delcoins all`\n╰━━━━━━━━━━━━⬣",
        );
      }
    } else if (
      rawArgs.length >= 1 &&
      (/^@?\+?\d{7,18}$/.test(rawArgs[0]!) ||
        /^\d{7,20}@(?:lid|s\.whatsapp\.net)$/i.test(rawArgs[0]!))
    ) {
      const tok = rawArgs[0]!;
      if (tok.includes("@")) {
        expectedTarget = tok.replace(/^@/, "");
      } else {
        const d = cleanDigits(tok);
        expectedTarget = d.length >= 14 ? `${d}@lid` : `${d}@s.whatsapp.net`;
      }
      if (rawArgs.length === 2 && /^[1-9]\d*$/.test(rawArgs[1]!)) {
        deductAmount = Number(rawArgs[1]);
      } else if (rawArgs.length > 2) {
        return ctx.reply(
          "╭〔 🧹 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣\n┃ Demasiados argumentos. Usa `" +
            prefix +
            "delcoins @usuario` o `" +
            prefix +
            "delcoins all`.\n╰━━━━━━━━━━━━⬣",
        );
      }
    } else {
      return ctx.reply(
        [
          "╭〔 🧹 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 · 𝐃𝐄𝐋𝐂𝐎𝐈𝐍𝐒 〕⬣",
          "┃ • Resetear a alguien: `" + prefix + "delcoins @usuario`",
          "┃ • Restar monto: `" + prefix + "delcoins @usuario 5000`",
          "┃ • Responder mensaje: `" + prefix + "delcoins`",
          "┃ • Resetear a todos (bolsillo + banco): `" +
            prefix +
            "delcoins all`",
          "┃ • Resetear a todos menos tú: `" +
            prefix +
            "delcoins all --keepme`",
          "╰━━━━━━━━━━━━⬣",
        ].join("\n"),
      );
    }

    if (
      deductAmount !== null &&
      (!Number.isSafeInteger(deductAmount) || deductAmount <= 0)
    ) {
      return ctx.reply("Cantidad inválida.");
    }

    let target = expectedTarget;
    if (Array.isArray(targets) && targets.length === 1) {
      try {
        const resolved = await economyTarget(ctx);
        if (/^\d+@(?:lid|s\.whatsapp\.net)$/.test(resolved)) {
          const expIds = await resolveIdentityDigits(ctx, expectedTarget, false);
          const resIds = await resolveIdentityDigits(ctx, resolved, false);
          if (Array.from(expIds).some((d) => resIds.has(d))) {
            target = resolved;
          }
        }
      } catch {}
    }

    if (!/^\d+@(?:lid|s\.whatsapp\.net)$/.test(target)) {
      return ctx.reply("Usuario inválido.");
    }

    if (deductAmount !== null) {
      const res = deductSingleJidAmount(ctx, target, deductAmount);
      writeAuditLog({
        status: "USER_DEDUCT",
        chat: ctx.from,
        sender: ctx.sender,
        target,
        requested: deductAmount,
        ...res,
      });

      return ctx.reply({
        text: [
          "╭〔 💸 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣",
          "┃ 𝐌𝐎𝐍𝐄𝐃𝐀𝐒 𝐃𝐄𝐒𝐂𝐎𝐍𝐓𝐀𝐃𝐀𝐒",
          "╰━━━━━━━━━━━━⬣",
          "┃ Usuario: @" + target.split("@")[0],
          "┃ Descontado bolsillo: -" + formatMoney(res.deductedPocket, ctx),
          "┃ Descontado banco: -" + formatMoney(res.deductedBank, ctx),
          "┃ Bolsillo actual: " + formatMoney(res.nextPocket, ctx),
          "┃ Banco actual: " + formatMoney(res.nextBank, ctx),
          "╰〔 ⚡ 𝐄𝐂𝐎𝐍𝐎𝐌𝐘 〕⬣",
        ].join("\n"),
        mentions: [target],
      });
    }

    const linkedIds = await resolveIdentityDigits(ctx, target, false);
    const jidsToReset = new Set<string>([target]);
    const dbAny = (ctx.db || db) as Record<string, any> | undefined;

    for (const d of linkedIds) {
      for (const candidate of [`${d}@s.whatsapp.net`, `${d}@lid`]) {
        if (candidate === target) continue;
        try {
          if (dbAny?.getUser?.(candidate)) {
            jidsToReset.add(candidate);
          }
        } catch {}
      }
    }

    let totalPocket = 0;
    let totalBank = 0;

    for (const jid of jidsToReset) {
      const res = resetSingleJidBalances(ctx, jid);
      totalPocket += res.prevPocket;
      totalBank += res.prevBank;
    }

    writeAuditLog({
      status: "USER_RESET",
      chat: ctx.from,
      sender: ctx.sender,
      target,
      resetJids: Array.from(jidsToReset),
      totalPocket,
      totalBank,
    });

    return ctx.reply({
      text: [
        "╭〔 🧹 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣",
        "┃ 𝐂𝐔𝐄𝐍𝐓𝐀 𝐑𝐄𝐒𝐄𝐓𝐄𝐀𝐃𝐀 𝐀 𝟎",
        "╰━━━━━━━━━━━━⬣",
        "┃ Usuario: @" + target.split("@")[0],
        "┃ Bolsillo borrado: -" + formatMoney(totalPocket, ctx),
        "┃ Banco borrado: -" + formatMoney(totalBank, ctx),
        "┃ Saldo actual: " + formatMoney(0, ctx),
        "╰〔 ⚡ 𝐄𝐂𝐎𝐍𝐎𝐌𝐘 〕⬣",
      ].join("\n"),
      mentions: [target],
    });
  },
};
