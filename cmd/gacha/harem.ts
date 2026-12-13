import type { CommandContext } from "../../types/index.d.ts";
import { getGachaHarem } from "../../database/gachaDB.ts";
import { cleanJid, getTargetJids } from "../../core/groupUtils.ts";
import { GachaCharacters } from "../../src/GachaCharacters/index.ts";
import { t } from "../../src/langs/index.ts";
import { discoveryAllowed, settleCollector, deliverWorkerDiscovery } from "../../core/workerDiscovery.ts";

const PAGE_SIZE = 10;

export default {
  name: ["harem", "miswaifus", "claims", "coleccion", "colección"],
  category: "gacha",
  description: t("gacha_harem_description"),
  groupOnly: true,

  async run(ctx: CommandContext) {
    const pageArgument = ctx.args.find((argument) => /^-?\d+$/.test(argument));
    const requestedPage = pageArgument ? Number(pageArgument) : 1;
    if (!Number.isSafeInteger(requestedPage) || requestedPage < 1) {
      return ctx.reply(t("gacha_harem_page_invalid"));
    }

    const rawTarget = cleanJid(getTargetJids(ctx)[0] || ctx.sender);
    const userId = rawTarget.endsWith("@lid")
      ? cleanJid((await ctx.resolveLid(rawTarget).catch(() => rawTarget)) || rawTarget)
      : rawTarget;
    // Self queries can drain a pending batch; never collect on behalf of another user.
    if((rawTarget===cleanJid(ctx.sender)||userId===cleanJid(ctx.sender))&&discoveryAllowed(ctx.from)){
      settleCollector(ctx.sender,Date.now());
      deliverWorkerDiscovery(ctx.sender,ctx.from,userId);
    }
    const entries = getGachaHarem(ctx.from, userId);
    const market = await import("../../database/gachaMarketDB.ts").catch(() => null);
    const cardValue = (id: string) =>
      Number(GachaCharacters[id]?.value || 0) + (market?.voteCount(ctx.from, id) || 0) * 100;
    if (entries.length === 0) {
      return ctx.reply(t("gacha_harem_empty"));
    }

    const totalPages = Math.ceil(entries.length / PAGE_SIZE);
    if (requestedPage > totalPages) {
      return ctx.reply(
        t("gacha_harem_page_out_of_range", { totalPages }),
      );
    }

    const user = ctx.db.getUser(userId);
    const username =
      user?.pushName ||
      user?.username ||
      user?.name ||
      user?.phone_number ||
      userId.split("@")[0];
    const pageEntries = entries.slice(
      (requestedPage - 1) * PAGE_SIZE,
      requestedPage * PAGE_SIZE,
    );
    const totalValue = entries.reduce(
      (total, entry) => total + cardValue(entry.character_id),
      0,
    );
    const lines = [
      `╭〔 🎴 ${t("gacha_harem_title", { user: username })} 〕━⬣`,
      `┃ ${t("gacha_harem_page", { page: requestedPage, totalPages })}`,
      `╰━━━━━━━━━━━━⬣`,
      "",
    ];

    pageEntries.forEach((entry, index) => {
      const character = GachaCharacters[entry.character_id];
      const imageLabel =
        entry.image_id === null
          ? ""
          : ` · ${t("gacha_id_label")}: ${entry.image_id}`;
      const value = cardValue(entry.character_id);
      lines.push(
        `┃ ${t("gacha_harem_item", {
          number: (requestedPage - 1) * PAGE_SIZE + index + 1,
          name: character?.name || entry.character_id,
          rarity: character?.rarity || "",
          image: imageLabel,
        })}`,
        `┃ ${t("gacha_harem_value", { value: value.toLocaleString() })}`,
        "",
      );
    });

    lines.push(
      `┃ ${t("gacha_harem_total", { value: totalValue.toLocaleString() })}`,
      `╰━━━━━━━━━━━━⬣`,
    );

    return ctx.reply(lines.join("\n"));
  },
};

// Hecho por Lourtnyx Matterssmith [Lou-Nyx].
