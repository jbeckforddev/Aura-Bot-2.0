import type { CommandContext } from "../../types/index.d.ts";
import { fytBold } from "../../core/socketText.ts";
import { t } from "../../src/langs/index.ts";

type WarnEntry = {
  reason?: string;
  date?: string;
  weight?: number;
  issuerRole?: "owner" | "coowner" | "admin";
  issuer?: string;
};

function warnWeight(entry: WarnEntry): number {
  return entry.weight === 2 ? 2 : 1;
}

function totalWarnPoints(history: WarnEntry[]): number {
  return history.reduce((total, entry) => total + warnWeight(entry), 0);
}

export default {
  name: ["warn", "advertir", "aviso"],
  category: "group",
  description: t("cmd_anade_una_advertencia_a_un_usu_f31f2e81"),
  groupOnly: true,
  adminOnly: false,
  botAdmin: true,
  async run(ctx: CommandContext) {
    const isGlobalAuthority = ctx.isOwner === true || ctx.isCoOwner === true;
    if (!ctx.isAdmin && !isGlobalAuthority) {
      return ctx.reply("⛔ Solo los administradores del grupo, Owners y Co-Owners pueden emitir advertencias.");
    }

    const context = ctx.msg?.message?.extendedTextMessage?.contextInfo;
    const rawTarget = context?.mentionedJid?.[0] || context?.participant;
    if (!rawTarget) {
      return ctx.reply({
        text: t("cmd_value0_value1_etiqueta_o_respo_5baa97ba", { value0: fytBold(t("cmd_aura_reed_95dcfb15")), value1: fytBold(t("cmd_falta_objetivo_d2546e73")), value2: ctx.usedPrefix || ".", value3: fytBold(t("cmd_system_info_1a78a0cb")) }),
      });
    }

    const participants = ctx.groupMeta?.participants ?? [];
    const cleanJid = (jid: unknown) => String(jid ?? "").trim().replace(/:\d+@/, "@").toLowerCase();
    const targetParticipant = participants.find((participant) =>
      [participant.id, (participant as typeof participant & { lid?: string }).lid]
        .some((jid) => cleanJid(jid) === cleanJid(rawTarget)),
    );
    const targetJid = String(targetParticipant?.id || rawTarget);
    const targetLid = String((targetParticipant as (typeof targetParticipant & { lid?: string }) | undefined)?.lid || (String(rawTarget).endsWith("@lid") ? rawTarget : ""));
    const targetRoles = ctx.db.hasRoles(targetJid, ["owner", "coowner"], targetLid || undefined);
    if (targetRoles.owner || targetRoles.coowner) {
      return ctx.reply({
        text: `⛔ No se puede aplicar WARN a @${targetJid.split("@")[0]} porque tiene rango global ${targetRoles.owner ? "Owner" : "Co-Owner"}.`,
        mentions: [targetJid],
      });
    }

    const reason = (ctx.args || [])
      .filter((arg: string) => !arg.includes("@"))
      .join(" ")
      .trim();
    if (!reason) {
      return ctx.reply({
        text: t("cmd_value0_value1_debes_especifica_913f6360", { value0: fytBold(t("cmd_aura_reed_95dcfb15")), value1: fytBold(t("cmd_falta_motivo_aca64357")), value2: ctx.usedPrefix || ".", value3: fytBold(t("cmd_system_info_1a78a0cb")) }),
      });
    }

    const group = ctx.db.getGroup(ctx.from);
    const warns = (group.warns && typeof group.warns === "object" ? group.warns : {}) as Record<string, WarnEntry[]>;
    const previousHistory = Array.isArray(warns[targetJid])
      ? [...warns[targetJid]]
      : Array.isArray(warns[rawTarget])
        ? [...warns[rawTarget]]
        : [];
    const history = previousHistory as WarnEntry[];
    const date = new Date().toLocaleDateString("es-CR", { timeZone: "America/Costa_Rica" });
    const issuerRole = ctx.isOwner ? "owner" : ctx.isCoOwner ? "coowner" : "admin";
    const weight = isGlobalAuthority ? 2 : 1;
    history.push({
      reason,
      date,
      weight,
      issuerRole,
      issuer: ctx.sender,
    });

    const nextWarns = { ...warns, [targetJid]: history };
    if (rawTarget !== targetJid) delete nextWarns[rawTarget];
    const points = totalWarnPoints(history);
    const limit = Math.max(1, Number(group.warnLimit) || 3);
    ctx.db.setGroup(ctx.from, { warns: nextWarns as any });

    if (points >= limit) {
      let removed = false;
      try {
        await ctx.sock.groupParticipantsUpdate(ctx.from, [targetJid], "remove");
        removed = true;
      } catch {
        removed = false;
      }
      if (removed) {
        ctx.db.setGroup(ctx.from, { warns: { ...nextWarns, [targetJid]: [] } as any });
        return ctx.reply({
          text: `⚠️ Límite de advertencias alcanzado. @${targetJid.split("@")[0]} acumuló ${points}/${limit} puntos y fue expulsado. Registro reiniciado.`,
          mentions: [targetJid],
        });
      }
      return ctx.reply({
        text: `⚠️ @${targetJid.split("@")[0]} alcanzó ${points}/${limit} puntos de WARN. No se pudo expulsar automáticamente; el registro se conserva.`,
        mentions: [targetJid],
      });
    }

    return ctx.reply({
      text: `⚠️ WARN registrado para @${targetJid.split("@")[0]} por @${ctx.sender.split("@")[0]}.
Puntos: ${points}/${limit} (${weight} ${weight === 2 ? "puntos por WARN de Owner/Co-Owner" : "punto por WARN normal"}).
Motivo: ${reason}
Fecha: ${date}`,
      mentions: [targetJid, ctx.sender],
    });
  },
};
