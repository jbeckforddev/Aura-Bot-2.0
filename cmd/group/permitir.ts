import type { CommandContext } from "../../types/index.d.ts";
import {
  findGroupPermissionRequest,
  grantTemporaryGroupPermission,
} from "../../core/temporaryGroupPermissions.ts";

function contextInfo(ctx: CommandContext): any {
  return (ctx.msg.message?.extendedTextMessage as any)?.contextInfo ||
    (ctx.msg.message?.imageMessage as any)?.contextInfo ||
    (ctx.msg.message?.videoMessage as any)?.contextInfo || {};
}
export default {
  name: ["permitir", "aprobarpermiso"],
  category: "group",
  description: "Aprueba una solicitud de permiso temporal para enlaces o estados.",
  groupOnly: true,
  async run(ctx: CommandContext) {
    if (!ctx.isAdmin) return ctx.reply("⛔ Solo un administrador del grupo puede aprobar permisos.");
    const info = contextInfo(ctx);
    const mentioned = Array.isArray(info.mentionedJid) ? info.mentionedJid : [];
    const target = mentioned[0] || info.participant;
    if (!target || target === ctx.from) {
      return ctx.reply("Responde a la solicitud con .permitir o menciona al solicitante: .permitir @usuario");
    }
    const request = findGroupPermissionRequest(ctx.from, target);
    if (!request) return ctx.reply("No hay una solicitud pendiente vigente para ese usuario.");
    if (!grantTemporaryGroupPermission(ctx.from, target)) {
      return ctx.reply("La solicitud expiró. Pide que la envíen nuevamente.");
    }
    await ctx.sock.sendMessage(ctx.from, {
      text: `╭〔 ✅ AURA REED 〕⬣\n┃ Permiso aprobado para @${target.split("@")[0]}\n┃ Duración: 5 minutos\n┃ Alcance: ${request.kind}\n╰〔 SYSTEM 〕⬣`,
      mentions: [target],
    });
    return ctx.sock.sendMessage(target, {
      text: `✅ Un administrador autorizó tus ${request.kind === "both" ? "enlaces y estados" : request.kind === "link" ? "enlaces" : "estados"} en el grupo durante 5 minutos.`,
    });
  },
};
