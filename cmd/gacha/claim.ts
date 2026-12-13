import type { CommandContext } from "../../types/index.d.ts";
import { claimGachaDraw, findPendingGachaDraw } from "../../database/gachaDB.ts";
import { GACHA_COOLDOWNS } from "../../core/gachaRuntime.ts";
import { getQuotedMessageId } from "../../core/gachaRuntime.ts";
import { cooldownText } from "../../core/economyConfig.ts";
import { t } from "../../src/langs/index.ts";
import { getGachaCharacters } from "../../core/gachaRuntime.ts";

export default {
	name: ["claim", "c"],
	category: "gacha",
	cooldown: GACHA_COOLDOWNS.claim,
	description: t("gacha_claim_description"),
	groupOnly: true,

	async run(ctx: CommandContext) {
    const reject=async(content:Parameters<CommandContext["reply"]>[0])=>{await ctx.reply(content);return false as const;};
    let messageId = getQuotedMessageId(ctx.msg);
    if (!messageId && ctx.args?.length) {
      const supplied = String(ctx.rawText || ctx.args.join(" ")).trim();
      const variant = supplied.match(/^(.*?)\s*#(\d+)$/);
      const search = (variant ? variant[1] : supplied)
        .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
      const catalog = getGachaCharacters();
      const matches = catalog.filter(item => (
        item.id.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase() === search ||
        item.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase() === search
      ));
      if (matches.length !== 1) {
        return reject("✖ Personaje ambiguo o desconocido. Usa su nombre completo.");
      }
      messageId = findPendingGachaDraw(
        ctx.from, ctx.sender, matches[0]!.id,
        variant ? Number(variant[2]) : undefined,
      );
      if (!messageId) {
        return reject("✖ No hay una tirada tuya pendiente y vigente de ese personaje.");
      }
    }
    if (!messageId) {
      return reject(t("gacha_claim_reply_required", {
        prefix: ctx.usedPrefix || ctx.prefix || ".",
      }));
    }

		const result = claimGachaDraw(ctx.from, messageId, ctx.sender, GACHA_COOLDOWNS.claim);
    if(result.status==="cooldown")return reject(result.workerPass
      ?"╭〔 🎟️ 𝐏𝐀𝐒𝐄 𝐆𝐀𝐂𝐇𝐀 〕⬣\n┃ ⏳ Espera "+cooldownText(result.remaining)+" para reclamar.\n┃ Tu carta sigue disponible; responde nuevamente al terminar la espera.\n╰━━━━━━━━━━━━⬣"
      :t("cmd_espera_value0_para_volver_a_ju_6c3501cc",{value0:cooldownText(result.remaining)}));
		if (result.status === "not_found") {
			return reject(t("gacha_claim_not_found"));
		}

		if (result.status === "not_drawer") {
			return reject(t("gacha_claim_only_drawer"));
		}

		if (result.status === "expired") {
			return reject(t("gacha_claim_expired"));
		}

		if (result.status === "already_owned" && result.owner) {
			const ownerJid = result.owner.user_id;
			return reject({
				text: t("gacha_claim_already_owned", {
					user: `@${ownerJid.split("@")[0]}`,
				}),
				mentions: [ownerJid],
			});
		}

		if (result.status === "already_resolved") {
			const ownerJid = result.owner?.user_id;
			return reject(
				ownerJid
					? {
							text: t("gacha_claim_already_resolved_owner", {
								user: `@${ownerJid.split("@")[0]}`,
							}),
							mentions: [ownerJid],
						}
					: t("gacha_claim_already_resolved"),
			);
		}

		const ownerJid = result.owner.user_id;
		const custom = await import("../../database/gachaMarketDB.ts")
      .then(module => module.getClaimMessage(ctx.from, ctx.sender))
      .catch(() => null);
		const character = getGachaCharacters().find(item => item.id === result.owner.character_id);
		const text = custom
			? custom.replaceAll("{user}", "@" + ownerJid.split("@")[0])
				.replaceAll("{character}", character?.name || result.owner.character_id)
			: t("gacha_claim_success", { user: "@" + ownerJid.split("@")[0] });
		await ctx.reply({ text: result.workerPass?text+"\n┃ 🎟️ Reclamado con pase Gacha":text, mentions: [ownerJid] });
    return true;
	},
};

// Hecho por Lourtnyx Matterssmith [Lou-Nyx].
