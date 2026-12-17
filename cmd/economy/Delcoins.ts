import type { CommandContext } from "../../types/index.d.ts";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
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

const AUDIT_LOG_PATH = join(process.cwd(), "data", "delcoins_audit.log");
const LID_MAP_PATH = join(process.cwd(), "data", "lid_map.json");
const BACKUP_DIR = join(process.cwd(), "data", "backups");
const CONFIRM_TTL_MS = 30_000;

interface PendingWipeConfirm {
  code: string;
  senderDigits: string;
  chatJid: string;
  keepMe: boolean;
  expiresAt: number;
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

function collectAllUserJids(dbAny: Record<string, any> | undefined): string[] {
  const found = new Set<string>();
  const addJid = (v: unknown) => {
    const s = String(v || "").trim();
    if (/^\d+@(?:s\.whatsapp\.net|lid)$/.test(s)) {
      found.add(s);
    }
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

  for (const propName of ["users", "userCache", "cache"]) {
    try {
      const val = dbAny[propName];
      if (Array.isArray(val)) {
        for (const item of val) inspectEntry(item);
      } else if (val instanceof Map) {
        for (const [k, v] of val.entries()) inspectEntry(v, String(k));
      } else if (val && typeof val === "object") {
        for (const [k, v] of Object.entries(val)) inspectEntry(v, k);
      }
    } catch {}
  }

  for (const connKey of ["db", "sqlite", "conn", "raw", "client"]) {
    try {
      const conn = dbAny[connKey] ?? (connKey === "db" ? dbAny : null);
      if (!conn || typeof conn.prepare !== "function") continue;
      for (const sql of [
        "SELECT jid FROM users",
        "SELECT id AS jid FROM users",
        "SELECT jid FROM economy",
        "SELECT user_jid AS jid FROM economy",
      ]) {
        try {
          const rows = conn.prepare(sql).all();
          if (Array.isArray(rows)) {
            for (const row of rows) addJid(row?.jid ?? row?.id);
          }
        } catch {}
      }
    } catch {}
  }

  return Array.from(found);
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
    const isGlobalWipe =
      firstLower === ".all" || firstLower === "all" || firstLower === "--all";

    if (isGlobalWipe) {
      const dbAny = (ctx.db || db) as Record<string, any> | undefined;
      const allJids = collectAllUserJids(dbAny);
      if (allJids.length === 0) {
        return ctx.reply(
          "╭〔 ⚠️ 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣\n┃ No se encontraron usuarios listables en AuraDB para ejecutar el reset global.\n╰━━━━━━━━━━━━⬣",
        );
      }

      const keepMeFlag = rawArgs.some((a) => a.toLowerCase() === "--keepme");
      const maybeCode = rawArgs
        .slice(1)
        .find((a) => /^[A-F0-9]{6}$/i.test(a))
        ?.toUpperCase();
      const callerPrimary = cleanDigits(ctx.sender);
      const pending = gDel.__auraDelCoinsConfirm;
      const now = Date.now();

      if (
        !maybeCode ||
        !pending ||
        pending.expiresAt < now ||
        pending.code !== maybeCode ||
        pending.chatJid !== ctx.from ||
        pending.senderDigits !== callerPrimary
      ) {
        const code = randomBytes(3).toString("hex").toUpperCase();
        gDel.__auraDelCoinsConfirm = {
          code,
          senderDigits: callerPrimary,
          chatJid: ctx.from,
          keepMe: keepMeFlag,
          expiresAt: now + CONFIRM_TTL_MS,
        };
        return ctx.reply(
          [
            "╭〔 ⚠️ 𝐂𝐎𝐍𝐅𝐈𝐑𝐌𝐀𝐂𝐈Ó𝐍 𝐑𝐄𝐐𝐔𝐄𝐑𝐈𝐃𝐀 〕⬣",
            "┃ Estás a punto de poner en *0* el *bolsillo y banco* de *" +
              allJids.length +
              "* registros en AuraDB.",
            "┃ • Se creará un respaldo automático antes de borrar.",
            keepMeFlag
              ? "┃ • Modo `--keepme`: tu cuenta quedará intacta."
              : "┃ • Incluye absolutamente todas las cuentas.",
            "┃",
            "┃ Para confirmar en los próximos *30s*, envía:",
            "┃ `" + prefix + "delcoins .all " + code + "`",
            "╰━━━━━━━━━━━━⬣",
          ].join("\n"),
        );
      }

      const keepMe = pending.keepMe || keepMeFlag;
      gDel.__auraDelCoinsConfirm = undefined;

      const snapshot: Record<
        string,
        { bolsillo: number; banco: number }
      > = {};
      let wipedUsers = 0;
      let skippedUsers = 0;
      let totalPocketWiped = 0;
      let totalBankWiped = 0;

      for (const jid of allJids) {
        const d = cleanDigits(jid);
        if (keepMe && d && (senderIds.has(d) || MASTER_OWNER_IDS.has(d))) {
          skippedUsers++;
          continue;
        }
        try {
          const cur = economyUser(ctx, jid) as Record<string, any>;
          const p = readPocket(cur);
          const b = readBank(cur);
          if (p > 0 || b > 0) {
            snapshot[jid] = { bolsillo: p, banco: b };
          }
        } catch {}
      }

      const backupFileName = `economy_pre_wipe_${Date.now()}.json`;
      const backupPath = join(BACKUP_DIR, backupFileName);
      try {
        mkdirSync(BACKUP_DIR, { recursive: true });
        writeFileSync(
          backupPath,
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
      } catch (err) {
        return ctx.reply(
          "❌ No se pudo guardar el respaldo previo (`" +
            (err instanceof Error ? err.message : String(err)) +
            "`). Operación cancelada por seguridad.",
        );
      }

      for (const jid of allJids) {
        const d = cleanDigits(jid);
        if (keepMe && d && (senderIds.has(d) || MASTER_OWNER_IDS.has(d))) {
          continue;
        }
        try {
          const res = resetSingleJidBalances(ctx, jid);
          totalPocketWiped += res.prevPocket;
          totalBankWiped += res.prevBank;
          wipedUsers++;
        } catch {}
      }

      writeAuditLog({
        status: "GLOBAL_WIPE",
        chat: ctx.from,
        sender: ctx.sender,
        keepMe,
        wipedUsers,
        skippedUsers,
        totalPocketWiped,
        totalBankWiped,
        backupFileName,
      });

      return ctx.reply(
        [
          "╭〔 🧹 𝐄𝐂𝐎𝐍𝐎𝐌Í𝐀 𝐆𝐋𝐎𝐁𝐀𝐋 𝐑𝐄𝐒𝐄𝐓𝐄𝐀𝐃𝐀 〕⬣",
          "┃ • Usuarios procesados: `" + wipedUsers + "`",
          ...(skippedUsers > 0
            ? ["┃ • Protegidos (--keepme): `" + skippedUsers + "`"]
            : []),
          "┃ • Bolsillos limpiados: `" +
            formatMoney(totalPocketWiped, ctx) +
            "`",
          "┃ • Bancos limpiados: `" + formatMoney(totalBankWiped, ctx) + "`",
          "┃ • Respaldo guardado: `data/backups/" + backupFileName + "`",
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
            "delcoins .all`\n╰━━━━━━━━━━━━⬣",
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
            "delcoins .all`.\n╰━━━━━━━━━━━━⬣",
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
            "delcoins .all`",
          "┃ • Resetear a todos menos tú: `" +
            prefix +
            "delcoins .all --keepme`",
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
