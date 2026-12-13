import type { CommandContext } from "../../types/index.d.ts";
import { getGachaClaimedCards, saveGachaDraw } from "../../database/gachaDB.ts";
import { GACHA_COOLDOWNS } from "../../core/gachaRuntime.ts";
import { cooldownText } from "../../core/economyConfig.ts";
import { sendMessageWithRateLimit } from "../../core/mediaSendUtils.ts";
import { fytBold } from "../../core/socketText.ts";
import { t, type TranslationKey } from "../../src/langs/index.ts";
import {
	drawRandomCharacter,
	drawRandomImage,
	getGachaCharacters,
  gachaImageAllowed,
} from "../../core/gachaRuntime.ts";

const RARITY_TRANSLATIONS: Record<string, TranslationKey> = {
	Especial: "gacha_rarity_special",
	"Super especial": "gacha_rarity_super_special",
	Épico: "gacha_rarity_epic",
	Mítico: "gacha_rarity_mythic",
	Legendario: "gacha_rarity_legendary",
};

export default {
	name: ["rw", "roll", "randomdraw", "random", "gacha", "rollwaifu"],
	category: "gacha",
	cooldown: GACHA_COOLDOWNS.rw,
	description: t("gacha_rw_description"),
	groupOnly: true,

	async run(ctx: CommandContext, commitDraw?: (messageId:string,characterId:string,imageId:number)=>boolean, passesRemaining?:number) {
    if(!commitDraw){
      const {prepareAutomaticRw,runAutomaticWorkerDraw}=await import("../economy/worker.ts");
      const decision=prepareAutomaticRw(ctx);
      if(decision.kind==="duplicate")return false;
      if(decision.kind==="wait"){
        await ctx.reply({text:t("cmd_espera_value0_para_volver_a_ju_6c3501cc",{value0:cooldownText(decision.remaining)})});
        return false;
      }
      if(decision.kind==="pass"&&"token" in decision)return runAutomaticWorkerDraw(ctx,decision.token,decision.tickets);
    }
		const claimedCards = getGachaClaimedCards(ctx.from);
		const claimedImages = new Map<string, Set<number>>();
		const legacyClaimedCharacters = new Set<string>();
		for (const card of claimedCards) {
			if (card.image_id === null) {
				legacyClaimedCharacters.add(card.character_id);
				continue;
			}
			const imageIds = claimedImages.get(card.character_id) ?? new Set<number>();
			imageIds.add(card.image_id);
			claimedImages.set(card.character_id, imageIds);
		}

		const availableCharacters = getGachaCharacters().flatMap((character) => {
			if (legacyClaimedCharacters.has(character.id)) return [];
			const claimed = claimedImages.get(character.id);
			const images = claimed
				? character.images.filter((image) => !claimed.has(image.id))
				: character.images;
			return images.length > 0 ? [{ ...character, images }] : [];
		});
		if (availableCharacters.length === 0) {
			await ctx.reply(t("gacha_no_unclaimed_cards")); return false;
		}

		let character;
		try {
			character = drawRandomCharacter(availableCharacters);
		} catch {
			await ctx.reply(t("gacha_catalog_unavailable")); return false;
		}

		const image = drawRandomImage(character);
    const votes = await import("../../database/gachaMarketDB.ts")
      .then(module => module.voteCount(ctx.from, character.id)).catch(() => 0);
    const currentValue = character.value + votes * 100;
		const rarity = t(RARITY_TRANSLATIONS[character.rarity]);
		const characterType =
			character.type.toLowerCase() === "support"
				? t("gacha_type_support")
				: character.type;
	  const ID = image.id;
		const caption = [
			`╭〔 🎴 ${fytBold(character.name.toUpperCase())}〕━⬣`,
      `┃ ✦ ${t("gacha_id_label")}: ${ID}`,
      `╰━━━━━━━━━━━━⬣\n`,
      `╭━━━━━━━━━━━━⬣`,
			`┃ ✦ ${t("gacha_rarity_label")}: ${rarity}`,
			`┃ ✦ ${t("gacha_type_label")}: ${characterType}`,
			...(character.source
				? [`┃ ✦ ${t("gacha_source_label")}: ${character.source}`]
				: []),
			`┃ ✦ ${t("gacha_value_label")}: ${currentValue}`,
			`┃ ✦ ${t("gacha_status_label")}: ${t("gacha_status_free")}`,
      ...(passesRemaining===undefined?[]:[`┃ 🎟️ Pase Gacha utilizado · Restantes: ${passesRemaining}`]),
      ...(character.name === "Sakura Miku" ? ["┃ Art by KEI © Crypton Future Media, INC. www.piapro.net"] : []),
			`╰━━━━━━━━━━━━⬣`,
		].join("\n");

		const sentMessage = await sendMessageWithRateLimit(
      ctx.sock, ctx.from,
      gachaImageAllowed(character.id) ? { image: { url: image.url }, caption } : { text: caption+"\nImagen oficial: https://piapro.net/intl/en_character.html" },
      { quoted: ctx.msg as import("baileys").WAMessage });

		const messageId = sentMessage?.key?.id;
		if (!messageId) {
			await ctx.reply(t("gacha_rw_save_failed")); return false;
		}

		if(commitDraw) {
      if(!commitDraw(messageId,character.id,image.id)) {await ctx.reply("Exploración interrumpida; esta carta no se puede reclamar.");return false;}
    } else saveGachaDraw(ctx.from, messageId, ctx.sender, character.id, image.id);
    return true;
	},
};

// Hecho por Lourtnyx Matterssmith [Lou-Nyx].
