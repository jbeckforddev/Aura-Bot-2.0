import type { CommandContext } from "../../types/index.d.ts";
import {
  createGroupPermissionRequest,
  findGroupPermissionRequest,
  grantTemporaryGroupPermission,
} from "../../core/temporaryGroupPermissions.ts";

type Kind = "link" | "status" | "both";
function clean(value: unknown): string {
  return String(value || "").trim().replace(/:\\d+(?=@)/, "").toLowerCase();
}
function contextInfo(ctx: CommandContext): any {
  return (ctx.msg.message?.extendedTextMessage as any)?.contextInfo ||
    (ctx.msg.message?.imageMessage as any)?.contextInfo ||
    (ctx.msg.message?.videoMessage as any)?.contextInfo || {};
}
function kindFrom(value: string): Kind | null {
  const v = value.toLowerCase();
  if (["link", "enlace", "links"].includes(v)) return "link";
  if (["estado", "status", "estados"].includes(v)) return "status";
  if (["ambos", "todo", "all"].includes(v)) return "both";
  return null;
}
export default {
  name: ["permiso", "permitir"],
  category: "group",
  description: "Solicita o concede permiso temporal para enlaces y estados.",
  groupOnly: true,
  async run(ctx: CommandContext) {
    const action = String(ctx.args?.[0] || "").toLowerCase();
    const isApproval = ["aprobar", "autorizar", "si", "sí", "yes"].includes(action) || ctx.cmdName === "permitir";
    if (!isApproval) {
      const kind = kindFrom(action || "ambos");
      if (!kind) return ctx.reply("Uso: .permiso enlace | estado | ambos");
      const requesterIds = [ctx.sender, ctx.msg.key?.participant, (ctx.msg.key as any)?.participantAlt].filter((jid): jid is string => typeof jid === "string" && Boolean(jid));
      for (const requesterId of new Set(requesterIds)) createGroupPermissionRequest(ctx.from, requesterId, kind);
      const admins = (ctx.groupMeta?.participants || [])
        .filter((p: any) => p.admin === "admin" || p.admin === "superadmin")
        .map((p: any) => clean(p.id || p.jid))
        .filter(Boolean);
      return ctx.reply({
        text: `╭〔 🔐 AURA REED 〕⬣\n┃ Solicitud de permiso temporal\n┃ Usuario: @${ctx.sender.split("@")[0]}\n┃ Tipo: ${kind}\n┃ Duración: 5 minutos\n┃\n┃ Un administrador puede responder a este mensaje con .permitir o usar .permitir @usuario.\n╰〔 SYSTEM 〕⬣`,
        mentions: [ctx.sender, ...admins],
      });
    }
    if (!ctx.isAdmin) return ctx.reply("⛔ Solo un administrador del grupo puede aprobar permisos.");
    const info = contextInfo(ctx);
    const mentioned = Array.isArray(info.mentionedJid) ? info.mentionedJid : [];
    const quotedUser = info.participant || info.remoteJid;
    const target = mentioned[0] || quotedUser;
    if (!target || target === ctx.from) return ctx.reply("Responde a la solicitud con .permitir o menciona al solicitante: .permitir @usuario");
    const request = findGroupPermissionRequest(ctx.from, target);
    if (!request) return ctx.reply("No hay una solicitud pendiente vigente para ese usuario.");
    if (!grantTemporaryGroupPermission(ctx.from, target)) return ctx.reply("La solicitud expiró. Pide que la envíen nuevamente.");
    await ctx.sock.sendMessage(ctx.from, {
      text: `╭〔 ✅ AURA REED 〕⬣\n┃ Permiso aprobado para @${target.split("@")[0]}\n┃ Duración: 5 minutos\n┃ Alcance: ${request.kind}\n╰〔 SYSTEM 〕⬣`,
      mentions: [target],
    });
    return ctx.sock.sendMessage(target, {
      text: `✅ Un administrador autorizó tus ${request.kind === "both" ? "enlaces y estados" : request.kind === "link" ? "enlaces" : "estados"} en el grupo durante 5 minutos.`,
    });
  },
};
