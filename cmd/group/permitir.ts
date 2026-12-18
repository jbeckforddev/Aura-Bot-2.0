import type { CommandContext } from "../../types/index.d.ts";
import { grantTemporaryGroupPermissionDirect, hasTemporaryGroupPermission } from "../../core/temporaryGroupPermissions.ts";
import { fytBold } from "../../core/socketText.ts";

const permissionWarningTimers = new Map<string, ReturnType<typeof setTimeout>>();

function schedulePermissionExpiryWarning(ctx: CommandContext, target: string): void {
  const timerKey = `${ctx.from}:${target}`;
  const previous = permissionWarningTimers.get(timerKey);
  if (previous) clearTimeout(previous);

  const timer = setTimeout(() => {
    permissionWarningTimers.delete(timerKey);
    if (!hasTemporaryGroupPermission(ctx.from, [target], "link")) return;
    void ctx.sock.sendMessage(ctx.from, {
      text: auraMessage("PERMISO POR EXPIRAR", [
        `@${target.split("@")[0]}, te quedan solo 15 segundos de permiso para compartir enlaces y estados.`,
      ]),
      mentions: [target],
    }).catch((error: unknown) => {
      console.error("[permitir] No se pudo enviar el aviso de expiración:", error);
    });
  }, 2 * 60 * 1000 + 45 * 1000);

  permissionWarningTimers.set(timerKey, timer);
  if (typeof timer.unref === "function") timer.unref();
}

function contextInfo(ctx: CommandContext): any {
  return (
    (ctx.msg.message?.extendedTextMessage as any)?.contextInfo ||
    (ctx.msg.message?.imageMessage as any)?.contextInfo ||
    (ctx.msg.message?.videoMessage as any)?.contextInfo ||
    {}
  );
}

function auraMessage(title: string, lines: string[]): string {
  return [
    `╭〔 🔐 ${fytBold("𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃")} 〕⬣`,
    `┃ ❯ ${fytBold(title)}`,
    ...lines.map((line) => `┃ > ${line}`),
    `╰━━━━━━━━━━━━⬣`,
  ].join("\n");
}

export default {
  name: ["permitir"],
  category: "group",
  description: "Concede a un usuario permiso para compartir enlaces y estados durante 3 minutos.",
  usage: ".permitir (respondiendo al mensaje) | .permitir @usuario",
  groupOnly: true,
  async run(ctx: CommandContext) {
    const canGrantPermission =
      ctx.isAdmin === true ||
      ctx.isOwner === true ||
      ctx.isCoOwner === true ||
      ctx.isMod === true;

    if (!canGrantPermission) {
      return ctx.reply(auraMessage("SIN PERMISOS", [
        "Solo administradores del grupo, Owners, Co-Owners o Moderadores globales pueden conceder permisos temporales.",
      ]));
    }

    const info = contextInfo(ctx);
    const mentioned = Array.isArray(info.mentionedJid) ? info.mentionedJid : [];
    const target = mentioned[0] || info.participant;

    if (!target || target === ctx.from) {
      return ctx.reply(auraMessage("CÓMO USAR .PERMITIR", [
        "Para autorizar a alguien, responde a su mensaje con .permitir.",
        "También puedes escribir .permitir @usuario para autorizarlo directamente.",
        "El permiso permite compartir enlaces y estados durante 3 minutos.",
      ]));
    }

    grantTemporaryGroupPermissionDirect(ctx.from, target, "both");
    schedulePermissionExpiryWarning(ctx, target);

    await ctx.sock.sendMessage(ctx.from, {
      text: auraMessage("PERMISO CONCEDIDO", [
        `Se concedió permiso a @${target.split("@")[0]} para compartir enlaces y estados durante 3 minutos.`,
      ]),
      mentions: [target],
    });

    return ctx.sock.sendMessage(target, {
      text: auraMessage("PERMISO CONCEDIDO", [
        "Puedes compartir enlaces y estados en este grupo durante 3 minutos.",
      ]),
    });
  },
};
