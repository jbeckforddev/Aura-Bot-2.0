import type { CommandContext } from "../../types/index.d.ts";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  economyTarget,
  economyUser,
  saveEconomy,
  formatMoney,
} from "../../core/economyRuntime.ts";
import { getTargetJids } from "../../core/groupUtils.ts";
import {
  withEconomyTransaction,
  recordEconomyGrant,
} from "../../database/AuraDB.ts";

const AUDIT_LOG_PATH = join(process.cwd(), "data", "addcoins_audit.log");
const MAX_GRANT_AMOUNT = Number.MAX_SAFE_INTEGER;

function cleanDigits(val: unknown): string {
  return String(val || "")
    .split("@")[0]
    .split(":")[0]
    .replace(/\D/g, "");
}

function getMasterOwnerDigits(): Set<string> {
  return new Set(
    [process.env.ADDCOINS_MASTER_OWNER, process.env.BLS_MASTER_OWNER]
      .flatMap((v) => String(v || "").split(","))
      .map(cleanDigits)
      .filter(Boolean),
  );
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

async function resolveIdentityDigits(
  ctx: CommandContext,
  rawJid: string,
  includeSenderCtx: boolean,
): Promise<Set<string>> {
  const found = new Set<string>();
  const add = (v: unknown) => {
    const d = cleanDigits(v);
    if (d) found.add(d);
  };

  add(rawJid);

  if (includeSenderCtx) {
    add((ctx as any).senderLid);
    add(ctx.msg?.key?.participant);
    add((ctx.msg?.key as any)?.participantAlt);
    add((ctx.msg?.key as any)?.remoteJidAlt);
  }

  const participants = Array.isArray((ctx as any).groupMeta?.participants)
    ? (ctx as any).groupMeta.participants
    : [];

  for (const p of participants) {
    const pIds = [p?.id, p?.lid, p?.phoneNumber, p?.phone_number, p?.pn]
      .map(cleanDigits)
      .filter(Boolean);
    if (pIds.some((d) => found.has(d))) {
      for (const d of pIds) found.add(d);
    }
  }

  try {
    const dbAny = ctx.db as Record<string, any> | undefined;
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
      if (rawJid.endsWith("@lid") && typeof lidMap.getPNForLID === "function") {
        add(await lidMap.getPNForLID(rawJid));
      } else if (
        rawJid.endsWith("@s.whatsapp.net") &&
        typeof lidMap.getLIDForPN === "function"
      ) {
        add(await lidMap.getLIDForPN(rawJid));
      }
    }
  } catch {}

  return found;
}

export default {
  name: ["addcoins"],
  category: "economy",
  description: "Añade monedas al bolsillo de un usuario (solo owner global).",
  ownerOnly: true,
  groupOnly: true,
  async run(ctx: CommandContext) {
    const masterDigits = getMasterOwnerDigits();
    const senderIds = await resolveIdentityDigits(ctx, ctx.sender, true);
    const sockOwnIds = new Set<string>(
      [ctx.sock?.user?.id, (ctx.sock?.user as any)?.lid]
        .map(cleanDigits)
        .filter(Boolean),
    );
    const isSubBotSocket = Boolean(
      (ctx as any).isSubBot || (ctx.sock as any)?.isSubBot,
    );
    const isMasterCaller =
      masterDigits.size > 0 &&
      Array.from(senderIds).some((d) => masterDigits.has(d));
    const isForeignFromMe =
      Boolean(ctx.msg?.key?.fromMe) &&
      !Array.from(sockOwnIds).some((d) => masterDigits.has(d));

    if (
      !ctx.isGroup ||
      ctx.canGrantGlobalCoins !== true ||
      !ctx.isOwner ||
      !isMasterCaller ||
      isSubBotSocket ||
      isForeignFromMe
    ) {
      writeAuditLog({
        status: "BLOCKED",
        chat: ctx.from,
        sender: ctx.sender,
        senderDigits: Array.from(senderIds),
        bot: ctx.sock?.user?.id || "",
        isSubBot: isSubBotSocket,
        fromMe: Boolean(ctx.msg?.key?.fromMe),
        isOwnerFlag: Boolean(ctx.isOwner),
        canGrantFlag: Boolean(ctx.canGrantGlobalCoins),
        args: ctx.args || [],
      });
      return ctx.reply(
        "╭〔 🔒 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣\n┃ Comando exclusivo del propietario principal autorizado.\n╰━━━━━━━━━━━━⬣",
      );
    }

    const prefix = ctx.usedPrefix || ctx.prefix || ".";
    const rawArgs = Array.isArray(ctx.args) ? ctx.args : [];
    const args = rawArgs.filter(
      (x) => !/^@\d{5,25}(?:@(?:lid|s\.whatsapp\.net))?$/.test(x),
    );
    const targets = getTargetJids(ctx);

    if (
      !Array.isArray(targets) ||
      targets.length !== 1 ||
      args.length !== 1 ||
      !/^[1-9]\d*$/.test(args[0]!)
    ) {
      return ctx.reply(
        "╭〔 💰 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣\n┃ Uso: " +
          prefix +
          "addcoins @usuario 50000\n┃ O responde a un mensaje con " +
          prefix +
          "addcoins 50000\n╰━━━━━━━━━━━━⬣",
      );
    }

    const amount = Number(args[0]);
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_GRANT_AMOUNT) {
      return ctx.reply(
        "Cantidad inválida. Máximo por operación: " +
          MAX_GRANT_AMOUNT.toLocaleString("en-US") +
          ".",
      );
    }

    const expectedTarget = String(targets[0] || "");
    const target = await economyTarget(ctx);
    if (!/^\d+@(?:lid|s\.whatsapp\.net)$/.test(target)) {
      return ctx.reply("Usuario inválido.");
    }

    const expectedIds = await resolveIdentityDigits(ctx, expectedTarget, false);
    const resolvedTargetIds = await resolveIdentityDigits(ctx, target, false);
    const sameTarget = Array.from(expectedIds).some((d) =>
      resolvedTargetIds.has(d),
    );
    if (!sameTarget) {
      writeAuditLog({
        status: "TARGET_MISMATCH",
        chat: ctx.from,
        sender: ctx.sender,
        expectedTarget,
        resolvedTarget: target,
        amount,
      });
      return ctx.reply("No se pudo verificar el usuario destino de forma segura.");
    }

    const messageId = ctx.msg.key?.id;
    if (!messageId) return ctx.reply("No se pudo identificar la operación.");

    let balance: number | null;
    try {
      balance = withEconomyTransaction(target, () => {
        if (
          !recordEconomyGrant(
            ctx.from + ":" + messageId,
            ctx.sender,
            target,
            amount,
          )
        ) {
          return null;
        }
        const user = economyUser(ctx, target);
        const current =
          Number.isSafeInteger(user.bolsillo) && user.bolsillo >= 0
            ? user.bolsillo
            : 0;
        const next = current + amount;
        if (!Number.isSafeInteger(next) || next < 0) {
          throw new Error("Saldo inválido o fuera de rango.");
        }
        saveEconomy(ctx, target, { ...user, bolsillo: next, coins: next });
        return next;
      });
    } catch (error) {
      console.error("[addcoins] Error de transacción:", error);
      return ctx.reply(
        "╭〔 💰 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣\n┃ No se pudo registrar el abono.\n╰━━━━━━━━━━━━⬣",
      );
    }

    if (balance === null) {
      return ctx.reply(
        "Esta operación ya fue registrada; no se duplicó el abono.",
      );
    }

    writeAuditLog({
      status: "GRANTED",
      chat: ctx.from,
      sender: ctx.sender,
      target,
      amount,
      newBalance: balance,
      bot: ctx.sock?.user?.id || "",
    });

    return ctx.reply({
      text: [
        "╭〔 💰 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣",
        "┃ 𝐌𝐎𝐍𝐄𝐃𝐀𝐒 𝐀Ñ𝐀𝐃𝐈𝐃𝐀𝐒",
        "╰━━━━━━━━━━━━⬣",
        "┃ Usuario: @" + target.split("@")[0],
        "┃ Abono: +" + formatMoney(amount, ctx),
        "┃ Bolsillo: " + formatMoney(balance, ctx),
        "╰〔 ⚡ 𝐄𝐂𝐎𝐍𝐎𝐌𝐘 〕⬣",
      ].join("\n"),
      mentions: [target],
    });
  },
};
