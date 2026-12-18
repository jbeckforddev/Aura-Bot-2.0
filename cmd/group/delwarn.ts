import type { CommandContext } from "../../types/index.d.ts";
import { fytBold } from "../../core/socketText.ts";
import { t } from "../../src/langs/index.ts";

type WarnEntry = { weight?: number };

function totalWarnPoints(history: WarnEntry[]): number {
  return history.reduce((total, entry) => total + (entry.weight === 2 ? 2 : 1), 0);
}

export default {
  name: ["delwarn", "unwarn"],
  category: "group",
  description: t("cmd_quita_una_advertencia_588b1c0d"),
  groupOnly: true,
  adminOnly: true,
  async run(ctx: CommandContext) {
    const context = ctx.msg?.message?.extendedTextMessage?.contextInfo;
    const target = context?.mentionedJid?.[0] || context?.participant;
    if (!target) {
      return ctx.reply({
        text: t("cmd_value0_value1_etiqueta_o_respo_7097823a", { value0: fytBold(t("cmd_aura_reed_95dcfb15")), value1: fytBold(t("cmd_falta_usuario_2df40348")), value2: fytBold(t("cmd_system_info_1a78a0cb")) }),
      });
    }
    const group = ctx.db.getGroup(ctx.from);
    const warns = group.warns && typeof group.warns === "object" ? group.warns : {};
    const history = Array.isArray(warns[target]) ? [...warns[target]] : [];
    if (!history.length) {
      return ctx.reply({
        text: t("cmd_value0_value1_el_usuario_value_b71515bb", { value0: fytBold(t("cmd_aura_reed_95dcfb15")), value1: fytBold(t("cmd_sin_advertencias_26fdf320")), value2: target.split("@")[0], value3: fytBold(t("cmd_system_info_1a78a0cb")) }),
        mentions: [target],
      });
    }
    const removed = history.pop() as WarnEntry;
    const points = totalWarnPoints(history);
    ctx.db.setGroup(ctx.from, { warns: { ...warns, [target]: history } });
    return ctx.reply({
      text: `Se quitó una advertencia de @${target.split("@")[0]} (${removed?.weight === 2 ? "2 puntos" : "1 punto"}).
Puntos restantes: ${points}/${Math.max(1, Number(group.warnLimit) || 3)}.`,
      mentions: [target],
    });
  },
};
