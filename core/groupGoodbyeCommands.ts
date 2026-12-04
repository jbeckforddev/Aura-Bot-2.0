import type { CommandContext } from "../types/index.d.ts";
import { fytBold } from "./socketText.ts";
import { buildGroupWelcome } from "./groupWelcome.ts";

function savedGoodbye(group: unknown): string | null {
  if (!group || typeof group !== "object") return null;
  const raw = group as Record<string, unknown>;
  const nested = raw.data && typeof raw.data === "object"
    ? raw.data as Record<string, unknown> : {};
  const value = Object.prototype.hasOwnProperty.call(raw, "goodbyeMessage")
    ? raw.goodbyeMessage : nested.goodbyeMessage;
  return typeof value === "string" && value.trim() ? value : null;
}

const footer = "╰〔 ⚡ " + fytBold("SYSTEM INFO") + " 〕⬣";

export async function runSetBye(ctx: CommandContext) {
  if (!ctx.isGroup) return ctx.reply("✖ Este comando es exclusivo de grupos.");
  if (!ctx.isAdmin && !ctx.isMod) return ctx.reply("✖ Solo los administradores pueden configurar la despedida.");
  const prefix = ctx.usedPrefix || ".";
  const value = typeof ctx.rawText === "string" ? ctx.rawText : (ctx.args || []).join(" ");
  const trimmed = value.trim();
  try {
    if (!trimmed) {
      const current = savedGoodbye(await ctx.db.getGroup(ctx.from)) || "Mensaje por defecto";
      return ctx.reply({ text: [
        "╭〔 ⚙️ " + fytBold("SETBYE AURA REED") + " 〕⬣",
        "┃ 💬 " + fytBold("Mensaje personalizado actual:"),
        "┃ > " + current,
        "╰━━━━━━━━━━━━⬣",
        "",
        "💡 " + fytBold("Uso del comando:"),
        "┃ • " + prefix + "setbye [texto] - Establece un nuevo mensaje.",
        "┃ • " + prefix + "setbye reset - Restablece al mensaje por defecto.",
        "",
        "🏷️ " + fytBold("Etiquetas disponibles:"),
        "┃ • @user / {mention} - Menciona al usuario que sale",
        "┃ • @group / {group} - Nombre del grupo",
        "┃ • @desc - Descripción del grupo",
        "┃ • @count - Total de integrantes",
        "",
        footer,
      ].join("\n") });
    }
    const reset = ["reset", "default"].includes(trimmed.toLowerCase());
    const next = reset ? null : value;
    await ctx.db.setGroup(ctx.from, { goodbyeMessage: next });
    if (savedGoodbye(await ctx.db.getGroup(ctx.from)) !== next) {
      return ctx.reply("✖ No se confirmó el cambio de la despedida.");
    }
    return ctx.reply({ text: [
      "╭〔 ✅ " + fytBold("AURA REED") + " 〕⬣",
      "┃ 👋 " + fytBold(reset ? "MENSAJE RESTABLECIDO" : "DESPEDIDA PERSONALIZADA"),
      "╰━━━━━━━━━━━━⬣",
      "",
      ...(reset ? ["┃ > Se usará la despedida por defecto."] : ["┃ 📌 " + fytBold("Nueva plantilla:"), value]),
      "",
      footer,
    ].join("\n") });
  } catch (error) {
    return ctx.reply("✖ No se pudo guardar la despedida: " + (error instanceof Error ? error.message : String(error)));
  }
}

export async function runTestBye(ctx: CommandContext) {
  if (!ctx.isGroup) return ctx.reply("✖ Este comando es exclusivo de grupos.");
  try {
    const group = await ctx.db.getGroup(ctx.from);
    const custom = savedGoodbye(group);
    const participant = ctx.sender || ctx.msg?.key?.participant;
    if (!participant) return ctx.reply("✖ No se identificó al participante de la prueba.");
    const result = buildGroupWelcome({
      action: "remove",
      group: { ...group, goodbyeMessage: custom },
      metadata: ctx.groupMeta || { subject: ctx.groupName },
      participants: [participant],
    });
    if (!result) return ctx.reply("✖ No se pudo crear la vista previa.");
    if (ctx.args?.includes("diag")) {
      return ctx.reply({
        text: "🔎 Diagnóstico de despedida\n" +
          "Grupo: " + ctx.from + "\n" +
          "Personalizada: " + (custom ? "sí" : "no") + "\n" +
          "Automática: " + (group.goodbye ? "activada" : "desactivada") + "\n\n" +
          result.text,
        mentions: result.mentions,
      });
    }
    return ctx.reply(result);
  } catch (error) {
    return ctx.reply("✖ No se pudo previsualizar la despedida: " + (error instanceof Error ? error.message : String(error)));
  }
}
