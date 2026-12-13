import type { CommandContext } from "../types/index.d.ts";
import { fytBold, NOT_BOT_ADMIN } from "./socketText.ts";
import { t } from "../src/langs/index.ts";
import { activeVideoMutes, videoMuteJid, videoMuteDuration, expiryForVideoMute, canManageMute } from "./muteVideo.mjs";

function panel(title: string, body: string): string {
  return "╭〔 🎥 " + fytBold("AURA REED") + " 〕⬣\n┃ " + fytBold(title) +
    "\n╰━━━━━━━━━━━━⬣\n\n" + body + "\n\n╰〔 ⚡ " + fytBold("SYSTEM") + " 〕⬣";
}

export async function runVideoMute(ctx: CommandContext, remove: boolean) {
  const { db, from, msg, groupMeta, args } = ctx;
    // A global owner/mod role does not grant group moderation permissions.
    if (!canManageMute(ctx)) return ctx.reply(t("cmd_value0_value1_solo_los_adminis_ea920f8c", {
      value0: fytBold(t("cmd_aura_reed_95dcfb15")),
      value1: fytBold(t("cmd_permiso_denegado_a479cad0")),
      value2: fytBold(t("cmd_system_alert_780bb6b6")),
    }));
  if (ctx.isBotAdmin !== true) return ctx.reply(NOT_BOT_ADMIN());
  const stored = () => {
    const group = db.getGroup(from);
    return activeVideoMutes(group.videoMutedUsers ?? group.data?.videoMutedUsers);
  };
  if (remove && args[0]?.toLowerCase() === "all") {
    db.setGroup(from, { videoMutedUsers: {} });
    await ctx.react("🔊").catch(() => undefined);
    return ctx.reply(panel("VIDEOS HABILITADOS", "┃ > Se levantaron todas las restricciones de video del grupo."));
  }
  const info = msg.message?.extendedTextMessage?.contextInfo;
  const explicit = info?.mentionedJid?.[0] || info?.participant;
  const arg = args[0]?.trim() || "";
  const target = videoMuteJid(explicit || (/^\+?\d+$/.test(arg) ? arg.replace(/^\+/, "") + "@s.whatsapp.net" : arg));
  if (!target) return ctx.reply(panel("FALTA OBJETIVO", "┃ > Menciona o responde al usuario."));

  const participantIds = (p: { id: string; lid?: string | null }) =>
    [videoMuteJid(p.id), videoMuteJid(p.lid),
      videoMuteJid(String((p as { phoneNumber?: unknown }).phoneNumber ?? "").replace(/^(\d+)$/, "$1@s.whatsapp.net"))].filter(Boolean);
  const participant = groupMeta?.participants.find(p => participantIds(p).includes(target));
  const ids = new Set([target, ...(participant ? participantIds(participant) : [])]);
  for (const id of [...ids]) {
    if (!id.endsWith("@lid")) continue;
    try {
      const resolved = videoMuteJid(await ctx.resolveLid(id));
      if (resolved) ids.add(resolved);
    } catch {}
  }
  const matched = participant ?? groupMeta?.participants.find(p => participantIds(p).some(id => ids.has(id)));
  if (matched) for (const id of participantIds(matched)) ids.add(id);

  if (!remove) {
    if (!matched) return ctx.reply(panel("OBJETIVO NO VERIFICADO", "┃ > El usuario debe pertenecer al grupo."));
    const protectedTarget = matched.admin === "admin" || matched.admin === "superadmin" ||
      [...ids].some(id => id === videoMuteJid(ctx.botJid) ||
        id.startsWith("573118353868@") || db.hasRole(id, "owner") ||
        db.hasRole(id, "coowner") || db.hasRole(id, "mod"));
    if (protectedTarget) return ctx.reply(panel("OBJETIVO PROTEGIDO", "┃ > No se puede restringir a administradores, moderadores, owners o al bot."));
    const durationArgs = explicit ? args.filter(a => !/^@\d+$/.test(a)) : args.slice(1);
    const duration = videoMuteDuration(durationArgs);
    if (!duration) return ctx.reply(panel("DURACIÓN INVÁLIDA", "┃ > Usa permanente, 10m, 2h o 1d; sin duración es indefinido."));
    const active = stored();
    const expires = expiryForVideoMute(duration);
    for (const id of ids) active[id] = expires;
    db.setGroup(from, { videoMutedUsers: active });
    await ctx.react("🤐").catch(() => undefined);
    return ctx.reply({text: panel("VIDEOS SILENCIADOS",
      "┃ 👤 Usuario: @" + target.split("@")[0] + "\n┃ ⏳ Duración: " + duration.label +
      "\n┃ > Sus videos se eliminarán automáticamente. Los demás mensajes seguirán permitidos."), mentions: [target]});
  }
  const active = stored();
  const exists = [...ids].some(id => Object.prototype.hasOwnProperty.call(active, id));
  if (!exists) return ctx.reply({text: panel("SIN RESTRICCIÓN", "┃ > @" + target.split("@")[0] + " no tiene videos silenciados."), mentions: [target]});
  for (const id of ids) delete active[id];
  db.setGroup(from, { videoMutedUsers: active });
  await ctx.react("🔊").catch(() => undefined);
  return ctx.reply({text: panel("VIDEOS HABILITADOS", "┃ > @" + target.split("@")[0] + " ya puede enviar videos."), mentions: [target]});
}
