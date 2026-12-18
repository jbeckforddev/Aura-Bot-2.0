import type { CommandContext } from "../../types/index.d.ts";
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { economyUser, saveEconomy, formatMoney } from "../../core/economyRuntime.ts";

const INITIAL_POCKET = 100_000;
const INITIAL_BANK = 10_000;
const CONFIRM_TTL_MS = 60_000;
const AUDIT_LOG_PATH = join(process.cwd(), "data", "resetcoins_audit.log");

type PendingReset = { code: string; chatJid: string; expiresAt: number };
const state = globalThis as typeof globalThis & { __auraResetCoinsConfirm?: PendingReset };
const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

function makeCode(): string {
  const bytes = randomBytes(6);
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
}

function audit(entry: Record<string, unknown>): void {
  try {
    mkdirSync(dirname(AUDIT_LOG_PATH), { recursive: true });
    appendFileSync(AUDIT_LOG_PATH, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n", "utf8");
  } catch {}
}

export default {
  name: ["resetcoins"],
  category: "economy",
  description: "Restablece el bolsillo y banco de todas las cuentas a sus valores iniciales.",
  ownerOnly: true,

  async run(ctx: CommandContext) {
    if (ctx.canGrantGlobalCoins !== true) {
      return ctx.reply("⛔ Este comando es exclusivo del Owner global con rol vigente en la base de datos.");
    }

    const prefix = ctx.usedPrefix || ctx.prefix || ".";
    const args = Array.isArray(ctx.args) ? ctx.args.map((value) => String(value || "").trim()) : [];
    const pending = state.__auraResetCoinsConfirm;
    const now = Date.now();
    const confirmed = Boolean(pending && pending.chatJid === ctx.from && pending.expiresAt >= now && args.some((value) => value.toUpperCase() === pending.code));

    if (!confirmed) {
      const users = ctx.db.getAllUsers().filter((user) => typeof user.jid === "string" && user.jid.length > 0);
      const code = makeCode();
      state.__auraResetCoinsConfirm = { code, chatJid: ctx.from, expiresAt: now + CONFIRM_TTL_MS };
      return ctx.reply([
        "╭〔 ⚠️ 𝐑𝐄𝐒𝐄𝐓 𝐃𝐄 𝐄𝐂𝐎𝐍𝐎𝐌Í𝐀 〕⬣",
        "┃ Se restablecerán las cuentas de todos los usuarios.",
        "┃ Bolsillo: " + formatMoney(INITIAL_POCKET, ctx),
        "┃ Banco: " + formatMoney(INITIAL_BANK, ctx),
        "┃ Cuentas detectadas: " + users.length.toLocaleString("es-MX"),
        "┃ Se conservarán EXP, personajes, trabajadores, pases y demás datos.",
        "┃",
        "┃ Para confirmar durante 60 segundos:",
        "┃ " + prefix + "resetcoins " + code,
        "╰━━━━━━━━━━━━⬣",
      ].join("\n"));
    }

    state.__auraResetCoinsConfirm = undefined;
    const users = ctx.db.getAllUsers().filter((user) => typeof user.jid === "string" && user.jid.length > 0);
    let updated = 0;
    let failed = 0;
    let previousPocket = 0;
    let previousBank = 0;

    for (let index = 0; index < users.length; index++) {
      const jid = users[index]!.jid!;
      try {
        const current = economyUser(ctx, jid);
        previousPocket += Math.max(0, Number(current.bolsillo || current.coins || 0));
        previousBank += Math.max(0, Number(current.banco || current.bank || 0));
        saveEconomy(ctx, jid, {
          ...current,
          bolsillo: INITIAL_POCKET,
          coins: INITIAL_POCKET,
          banco: INITIAL_BANK,
          bank: INITIAL_BANK,
        });
        updated++;
      } catch (error) {
        failed++;
        console.error("[resetcoins] No se pudo restablecer " + jid + ":", error);
      }
      if (index > 0 && index % 250 === 0) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }

    audit({ status: "GLOBAL_RESET", executor: ctx.sender, chat: ctx.from, updated, failed, previousPocket, previousBank, initialPocket: INITIAL_POCKET, initialBank: INITIAL_BANK });
    return ctx.reply([
      "╭〔 ✅ 𝐄𝐂𝐎𝐍𝐎𝐌Í𝐀 𝐑𝐄𝐒𝐄𝐓𝐄𝐀𝐃𝐀 〕⬣",
      "┃ Cuentas restablecidas: " + updated.toLocaleString("es-MX"),
      "┃ Errores: " + failed.toLocaleString("es-MX"),
      "┃ Nuevo bolsillo: " + formatMoney(INITIAL_POCKET, ctx),
      "┃ Nuevo banco: " + formatMoney(INITIAL_BANK, ctx),
      "┃ EXP, Gacha y trabajadores: conservados",
      "╰〔 ⚡ 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣",
    ].join("\n"));
  },
};
