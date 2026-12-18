import type { CommandContext } from "../../types/index.d.ts";
import { createGroupPermissionRequest } from "../../core/temporaryGroupPermissions.ts";

type Kind = "link" | "status" | "both";
function clean(value: unknown): string {
  return String(value || "").trim().replace(/:\d+(?=@)/, "").toLowerCase();
}
function kindFrom(value: string): Kind | null {
  const v = value.toLowerCase();
  if (["link", "enlace", "links"].includes(v)) return "link";
  if (["estado", "status", "estados"].includes(v)) return "status";
  if (["ambos", "todo", "all"].includes(v)) return "both";
  return null;
}
export async function runPermissionRequest(ctx: CommandContext) {
  const kind = kindFrom(String(ctx.args?.[0] || "ambos"));
  if (!kind) return ctx.reply("Uso: .permiso enlace | estado | ambos");
  const requesterIds = [ctx.sender, ctx.msg.key?.participant, (ctx.msg.key as any)?.participantAlt]
    .filter((jid): jid is string => typeof jid === "string" && Boolean(jid));
  for (const requesterId of new Set(requesterIds)) {
    createGroupPermissionRequest(ctx.from, requesterId, kind);
  }
  const admins = (ctx.groupMeta?.participants || [])
    .filter((p: any) => p.admin === "admin" || p.admin === "superadmin")
    .map((p: any) => clean(p.id || p.jid))
    .filter(Boolean);
  return ctx.reply({
    text: `╭〔 🔐 AURA REED 〕⬣\n┃ Solicitud de permiso temporal\n┃ Usuario: @${ctx.sender.split("@")[0]}\n┃ Tipo: ${kind}\n┃ Duración: 5 minutos\n┃\n┃ Un administrador puede responder a este mensaje con .permitir o usar .permitir @usuario.\n╰〔 SYSTEM 〕⬣`,
    mentions: [ctx.sender, ...admins],
  });
}
export default {
  name: ["permiso"],
  category: "group",
  description: "Solicita autorización temporal para compartir enlaces o estados.",
  groupOnly: true,
  async run(ctx: CommandContext) {
    return runPermissionRequest(ctx);
  },
};
