import type { CommandContext } from "../../types/index.d.ts";
import { economyTarget, economyUser, saveEconomy, formatMoney } from "../../core/economyRuntime.ts";
import { getTargetJids } from "../../core/groupUtils.ts";
import { withEconomyTransaction, recordEconomyGrant } from "../../database/AuraDB.ts";

export default {
  name: ["addcoins"],
  category: "economy",
  description: "Añade monedas al bolsillo de un usuario (solo owner global).",
  ownerOnly: true,
  groupOnly: true,
  async run(ctx: CommandContext) {
    if (ctx.canGrantGlobalCoins !== true || !ctx.isOwner || !ctx.isGroup) return ctx.reply("╭〔 🔒 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣\n┃ Comando exclusivo de owners globales autorizados.\n╰━━━━━━━━━━━━⬣");
    const prefix = ctx.usedPrefix || ctx.prefix || ".";
    const args = ctx.args.filter(x => !/^@\d{5,25}(?:@(?:lid|s\.whatsapp\.net))?$/.test(x));
    const targets = getTargetJids(ctx);
    if (targets.length !== 1 || args.length !== 1 || !/^[1-9]\d*$/.test(args[0]!)) {
      return ctx.reply("╭〔 💰 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣\n┃ Uso: " + prefix + "addcoins @usuario 50000\n┃ O responde a un mensaje con " + prefix + "addcoins 50000\n╰━━━━━━━━━━━━⬣");
    }
    const amount = Number(args[0]);
    if (!Number.isSafeInteger(amount) || amount > 1_000_000_000_000_000_000_000_000_000) return ctx.reply("Cantidad inválida. Máximo por operación: 1,000,000,000.");
    const target = await economyTarget(ctx);
    if (!/^\d+@(?:lid|s\.whatsapp\.net)$/.test(target)) return ctx.reply("Usuario inválido.");
    const messageId = ctx.msg.key?.id;
    if (!messageId) return ctx.reply("No se pudo identificar la operación.");
    let balance:number|null;
    try {
    balance = withEconomyTransaction(target, () => {
      if (!recordEconomyGrant(ctx.from + ':' + messageId, ctx.sender, target, amount)) return null;
      const user = economyUser(ctx, target);
      const next = user.bolsillo + amount;
      if (!Number.isSafeInteger(next) || next < 0) throw new Error("Saldo inválido o fuera de rango.");
      saveEconomy(ctx, target, { ...user, bolsillo: next, coins: next });
      return next;
    });
    } catch(error) {
      console.error("[addcoins] Error de transacción:",error);
      return ctx.reply("╭〔 💰 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣\n┃ No se pudo registrar el abono.\n╰━━━━━━━━━━━━⬣");
    }
    if (balance === null) return ctx.reply("Esta operación ya fue registrada; no se duplicó el abono.");
    return ctx.reply({ text: ["╭〔 💰 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣","┃ 𝐌𝐎𝐍𝐄𝐃𝐀𝐒 𝐀Ñ𝐀𝐃𝐈𝐃𝐀𝐒","╰━━━━━━━━━━━━⬣","┃ Usuario: @" + target.split("@")[0],"┃ Abono: +" + formatMoney(amount, ctx),"┃ Bolsillo: " + formatMoney(balance, ctx),"╰〔 ⚡ 𝐄𝐂𝐎𝐍𝐎𝐌𝐘 〕⬣"].join("\n"), mentions: [target] });
  },
};
// Hecho por Lourtnyx Matterssmith [Lou-Nyx].
