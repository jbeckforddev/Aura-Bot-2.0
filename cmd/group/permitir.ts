import type { CommandContext } from "../../types/index.d.ts";
import { grantTemporaryGroupPermissionDirect } from "../../core/temporaryGroupPermissions.ts";
import { fytBold } from "../../core/socketText.ts";

function contextInfo(ctx: CommandContext): any {
  return (
    (ctx.msg.message?.extendedTextMessage as any)?.contextInfo ||
    (ctx.msg.message?.imageMessage as any)?.contextInfo ||
    (ctx.msg.message?.videoMessage as any)?.contextInfo ||
    {}
  );
}

function auraMessage(title: string, detail: string): string {
  return [
    \`╭〔 \${fytBold("AURA REED")} 〕⬣\`,
    \`┃ \${fytBold(title)}\`,
    \`┃ • \${detail}\`,
    \`╰━━〔 ⚡ \${fytBold("GROUP SYSTEM")} 〕━━⬣\`,
  ].join("\n");
}

export default {
  name: ["permitir"],
  category: "group",
  description: "Permite a un usuario compartir enlaces y estados durante 5 minutos.",
  usage: ".permitir (respondiendo al mensaje del usuario) | .permitir @usuario",
  groupOnly: true,
  async run(ctx: CommandContext) {
    if (!ctx.isAdmin) {
      return ctx.reply(auraMessage("SIN PERMISOS", "Solo los administradores del grupo pueden conceder este permiso."));
    }

    const info = contextInfo(ctx);
    const mentioned = Array.isArray(info.mentionedJid) ? info.mentionedJid : [];
    const target = mentioned[0] || info.participant;

    if (!target || target === ctx.from) {
      return ctx.reply(auraMessage("CÓMO USAR", "Responde al mensaje del usuario que pide permiso o menciona su cuenta."));
    }

    grantTemporaryGroupPermissionDirect(ctx.from, target, "both");

    await ctx.sock.sendMessage(ctx.from, {
      text: auraMessage("PERMISO CONCEDIDO", "Puede compartir enlaces y estados durante 5 minutos."),
      mentions: [target],
    });

    return ctx.sock.sendMessage(target, {
      text: auraMessage("PERMISO CONCEDIDO", "Puedes compartir enlaces y estados en el grupo durante 5 minutos."),
    });
  },
};
