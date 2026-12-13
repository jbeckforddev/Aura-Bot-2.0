import type { CommandContext } from "../../types/index.d.ts";
import {
  readBalance,
  formatMoney,
  getBotCurrency,
} from "../../core/economyConfig.ts";
import { setImmediate as yieldLoop } from "node:timers/promises";
import { findRankingUser } from "../../database/AuraDB.ts";
import { formatRankingPage } from "../../core/rankingText.ts";
import { t } from "../../src/langs/index.ts";

export default {
  name: ["baltop", "topbal", "topcoins"],
  category: "economy",
  description: t("cmd_muestra_el_ranking_de_usuarios_8412052c"),
  groupOnly: true,
  async run(ctx: CommandContext) {
    if (!ctx.groupMeta) {
      return ctx.reply(t("cmd_este_comando_solo_funciona_en__9de14eee"));
    }
    const pageSize = 10;
    const requestedPage = Number.parseInt(String(ctx.args?.[0] || "1"), 10);
    if (!Number.isInteger(requestedPage) || requestedPage < 1) {
      return ctx.reply(t("cmd_indica_una_pagina_valida_ejemp_6093925c"));
    }

    const botJid = String(ctx.sock?.user?.id || "").split(":")[0];
    const botNumber = botJid.split("@")[0];
    const botId = String(ctx.sock?.subBotId || "").split("@")[0];
    const normalizeIdentity = (value: unknown) =>
      String(value || "")
        .trim()
        .split("@")[0]
        .split(":")[0]
        .replace(/\D/g, "");
    const participants = Array.isArray(ctx.groupMeta.participants)
      ? ctx.groupMeta.participants.filter((participant) =>
          Boolean(participant?.id),
        )
      : [];
    const rows = [];
    const seen = new Set<string>();
    for (let i = 0; i < participants.length; i++) {
      if (i && i % 32 === 0) await yieldLoop();
      const participant = participants[i];
      const participantId = String(participant.id).trim();
      const number = normalizeIdentity(participantId);
      const storedUser =
        findRankingUser(participantId, number) ??
        (participant.phoneNumber
          ? findRankingUser(
              participant.phoneNumber,
              normalizeIdentity(participant.phoneNumber),
            )
          : undefined);
      const jid = String(storedUser?.jid || storedUser?.lid || "").trim();
      const storedNumber = normalizeIdentity(jid);
      if (
        !storedUser ||
        !jid ||
        seen.has(jid) ||
        number === botNumber ||
        number === botId ||
        storedNumber === botNumber ||
        storedNumber === botId
      ) {
        continue;
      }
      seen.add(jid);
      const user = storedUser.data;
      const { rawCoins, rawBank } = readBalance(storedUser, user);
      const total = rawCoins + rawBank;
      if (total > 0)
        rows.push({
          username: String(
            storedUser.username || user.username || user.pushName || "Usuario",
          ),
          total,
        });
    }
    rows.sort((a, b) => b.total - a.total);
    if (!rows.length)
      return ctx.reply(t("cmd_no_hay_usuarios_con_saldo_para_ff21b0ee"));

    const totalPages = Math.ceil(rows.length / pageSize);
    if (requestedPage > totalPages) {
      return ctx.reply(
        t("cmd_esa_pagina_no_existe_hay_value_26d57c06", {
          value0: totalPages,
          value1: totalPages === 1 ? "" : "s",
        }),
      );
    }

    const page = requestedPage;
    const offset = (page - 1) * pageSize;
    const currency = getBotCurrency(ctx);
    return ctx.reply(
      formatRankingPage({
        heading: "💎 𝐁𝐀𝐋𝐀𝐍𝐂𝐄 𝐓𝐎𝐏 💎",
        title: "𝐑𝐀𝐍𝐊𝐈𝐍𝐆 𝐃𝐄 𝐌𝐎𝐍𝐄𝐃𝐀𝐒",
        pagination: t("group_ranking_page", { page, totalPages }),
        footer: "𝐀𝐔𝐑𝐀 𝐄𝐂𝐎𝐍𝐎𝐌𝐘",
        offset,
        rows: rows.slice(offset, offset + pageSize).map((row) => ({
          name: row.username,
          value: formatMoney(row.total, currency),
        })),
      }),
    );
  },
};
