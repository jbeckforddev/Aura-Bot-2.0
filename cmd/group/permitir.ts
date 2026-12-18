import type { CommandContext } from "../../types/index.d.ts";
import {
  findGroupPermissionRequest,
  grantTemporaryGroupPermission,
} from "../../core/temporaryGroupPermissions.ts";
import { fytBold } from "../../core/socketText.ts";

function contextInfo(ctx: CommandContext): any {
  return (
    (ctx.msg.message?.extendedTextMessage as any)?.contextInfo ||
    (ctx.msg.message?.imageMessage as any)?.contextInfo ||
    (ctx.msg.message?.videoMessage as any)?.contextInfo ||
    {}
  );
}

function permissionLabel(kind: "link" | "status" | "both"): string {
  if (kind === "both") return "enlaces y estados";
  return kind === "link" ? "enlaces" : "estados";
}

function auraMessage(title: string, lines: string[]): string {
  return [
    `╭〔 ${fytBold("AURA REED")} 〕⬣`,
    `┃ ${fytBold(title)}`,
    ...lines.map((line) => `┃ • ${line}`),
    `╰━━〔 ⚡ ${fytBold("GROUP SYSTEM")} 〕━━⬣`,
  ].join("\n");
}

export default {
  name: ["permitir"],
  category: "group",
  description:
    "Aprueba solicitudes .permiso y autoriza temporalmente enlaces o estados durante 5 minutos.",
  usage: ".permitir (respondiendo a la solicitud) | .permitir @usuario",
  groupOnly: true,
  async run(ctx: CommandContext) {
    if (!ctx.isAdmin) {
      return ctx.reply(
        auraMessage("SIN PERMISOS", [
          "Solo un administrador del grupo puede aprobar solicitudes.",
        ]),
      );
    }

    const info = contextInfo(ctx);
    const mentioned = Array.isArray(info.mentionedJid)
      ? info.mentionedJid
      : [];
    const target = mentioned[0] || info.participant;

    if (!target || target === ctx.from) {
      return ctx.reply(
        auraMessage("CÓMO USAR .PERMITIR", [
          "Responde directamente al mensaje de solicitud con .permitir.",
          "También puedes mencionar al solicitante: .permitir @usuario.",
          "Solo se aceptan solicitudes pendientes y vigentes.",
          "Este permiso no controla .gstatus; ese comando no está configurado como exclusivo para administradores.",
        ]),
      );
    }

    const request = findGroupPermissionRequest(ctx.from, target);
    if (!request) {
      return ctx.reply(
        auraMessage("SOLICITUD NO DISPONIBLE", [
          "No existe una solicitud pendiente vigente para ese usuario.",
          "Pídele que envíe otra vez .permiso enlace, .permiso estado o .permiso ambos.",
        ]),
      );
    }

    if (!grantTemporaryGroupPermission(ctx.from, target)) {
      return ctx.reply(
        auraMessage("SOLICITUD EXPIRADA", [
          "El permiso no se aplicó porque la solicitud venció.",
          "El usuario debe enviar una nueva solicitud con .permiso.",
        ]),
      );
    }

    const scope = permissionLabel(request.kind);
    await ctx.sock.sendMessage(ctx.from, {
      text: auraMessage("PERMISO TEMPORAL APROBADO", [
        `Usuario: @${target.split("@")[0]}`,
        `Autorización: ${scope}`,
        "Duración: 5 minutos.",
        "Alcance: este grupo; no concede rangos ni permisos de administrador.",
      ]),
      mentions: [target],
    });

    return ctx.sock.sendMessage(target, {
      text: auraMessage("TU SOLICITUD FUE APROBADA", [
        `Ya puedes compartir ${scope} en el grupo.`,
        "Duración: 5 minutos desde la aprobación.",
        "La autorización no te convierte en administrador ni habilita otros comandos.",
      ]),
    });
  },
};
