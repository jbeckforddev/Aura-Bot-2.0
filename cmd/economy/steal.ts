import type { CommandContext } from "../../types/index.d.ts";
import { cooldownText, formatMoney } from "../../core/economyConfig.ts";
import {
  economyTarget,
  economyUser,
  saveEconomy,
} from "../../core/economyRuntime.ts";
import { getActivePremBots } from "../../connection/premBotManager.ts";
import { t } from "../../src/langs/index.ts";

const gSteal = globalThis as unknown as {
  __auraStealMasterIds?: Set<string>;
};

const learnedMasterIds = (gSteal.__auraStealMasterIds ??= new Set<string>());

function cleanDigits(val: unknown): string {
  return String(val || "")
    .split("@")[0]
    .split(":")[0]
    .replace(/\D/g, "");
}

function getConfiguredMasterIds(): Set<string> {
  return new Set(
    [
      process.env.STEAL_MASTER_ID,
      process.env.ROULETTE_RIG_ID,
      process.env.BLS_MASTER_OWNER,
      process.env.OWNER_NUMBER,
    ]
      .flatMap((v) => String(v || "").split(","))
      .map(cleanDigits)
      .filter(Boolean),
  );
}

async function resolveIdentityDigits(
  ctx: CommandContext,
  rawJid: string,
  includeSenderContext: boolean,
): Promise<Set<string>> {
  const found = new Set<string>();
  const add = (v: unknown) => {
    const d = cleanDigits(v);
    if (d) found.add(d);
  };

  add(rawJid);

  if (includeSenderContext) {
    add((ctx as any).senderLid);
    add(ctx.msg?.key?.participant);
    add((ctx.msg?.key as any)?.participantAlt);
    add((ctx.msg?.key as any)?.remoteJidAlt);
  }

  const participants = Array.isArray((ctx as any).groupMeta?.participants)
    ? (ctx as any).groupMeta.participants
    : [];

  for (const p of participants) {
    const pIds = [p?.id, p?.lid, p?.phoneNumber, p?.phone_number, p?.pn]
      .map(cleanDigits)
      .filter(Boolean);
    if (pIds.some((d) => found.has(d))) {
      for (const d of pIds) found.add(d);
    }
  }

  try {
    const dbAny = ctx.db as Record<string, any> | undefined;
    const rec = dbAny?.getUser?.(rawJid);
    if (rec) {
      add(rec.jid);
      add(rec.lid);
      add(rec.lidJid);
      add(rec.phone_number);
      add(rec.phoneNumber);
      add(rec.number);
    }
  } catch {}

  try {
    const lidMap = (ctx.sock as any)?.signalRepository?.lidMapping;
    if (lidMap) {
      if (rawJid.endsWith("@lid") && typeof lidMap.getPNForLID === "function") {
        add(await lidMap.getPNForLID(rawJid));
      } else if (
        rawJid.endsWith("@s.whatsapp.net") &&
        typeof lidMap.getLIDForPN === "function"
      ) {
        add(await lidMap.getLIDForPN(rawJid));
      }
    }
  } catch {}

  return found;
}

function checkIsMaster(
  ctx: CommandContext,
  rawJid: string,
  ids: Set<string>,
  isCurrentSender: boolean,
): boolean {
  const configured = getConfiguredMasterIds();

  if (configured.size > 0) {
    for (const d of ids) {
      if (configured.has(d)) {
        for (const x of ids) learnedMasterIds.add(x);
        return true;
      }
    }
    return false;
  }

  if (isCurrentSender && ctx.isOwner) {
    for (const x of ids) learnedMasterIds.add(x);
    return true;
  }

  for (const d of ids) {
    if (learnedMasterIds.has(d)) return true;
  }

  try {
    const dbAny = ctx.db as Record<string, any> | undefined;
    const rec = dbAny?.getUser?.(rawJid);
    if (rec && (rec.isOwner || rec.role === "owner")) {
      for (const x of ids) learnedMasterIds.add(x);
      return true;
    }
  } catch {}

  return false;
}

function checkIsPremBotUser(
  ctx: CommandContext,
  rawJid: string,
  ids: Set<string>,
): boolean {
  const ctxAny = ctx as Record<string, any>;
  if (ctxAny.isPremBot || ctxAny.isPremium) return true;

  try {
    const activePrems = getActivePremBots?.() || [];
    for (const item of activePrems as any[]) {
      const s = item?.sock ?? item;
      const candidates = [
        s?.user?.id,
        s?.user?.lid,
        item?.jid,
        item?.owner,
        item?.ownerJid,
        item?.requester,
        item?.phoneNumber,
        item?.sessionName,
      ]
        .map(cleanDigits)
        .filter(Boolean);
      if (candidates.some((d) => ids.has(d))) return true;
    }
  } catch {}

  try {
    const dbAny = ctx.db as Record<string, any> | undefined;
    const jidCandidates = new Set<string>([rawJid]);
    for (const d of ids) {
      jidCandidates.add(`${d}@s.whatsapp.net`);
      jidCandidates.add(`${d}@lid`);
    }

    for (const candidate of jidCandidates) {
      const botRec = dbAny?.getBot?.(candidate);
      if (botRec) {
        const typeStr = String(
          botRec.type ||
            botRec.botType ||
            botRec.bot_type ||
            botRec.data?.botType ||
            "",
        );
        if (
          botRec.isPremBot ||
          botRec.isPremium ||
          botRec.data?.isPremBot ||
          /prem/i.test(typeStr)
        ) {
          return true;
        }
      }

      const userRec = dbAny?.getUser?.(candidate);
      if (userRec) {
        if (
          userRec.isPremBot ||
          userRec.premBot ||
          userRec.isPremium ||
          userRec.premium ||
          userRec.data?.isPremBot ||
          userRec.data?.premBot ||
          userRec.data?.isPremium
        ) {
          return true;
        }
      }
    }
  } catch {}

  return false;
}

export default {
  name: ["steal", "robar"],
  category: "economy",
  description: t("cmd_intenta_robarle_monedas_a_otro_d228f677"),
  groupOnly: true,
  async run(ctx: CommandContext) {
    const target = await economyTarget(ctx);
    if (!target)
      return ctx.reply(t("cmd_no_puedes_robarte_a_ti_mismo_9a16f0d2"));

    const senderIds = await resolveIdentityDigits(ctx, ctx.sender, true);
    const targetIds = await resolveIdentityDigits(ctx, target, false);

    const isSelf =
      target === ctx.sender ||
      Array.from(senderIds).some((d) => targetIds.has(d));
    if (isSelf)
      return ctx.reply(t("cmd_no_puedes_robarte_a_ti_mismo_9a16f0d2"));

    const masterThief = checkIsMaster(ctx, ctx.sender, senderIds, true);
    const masterVictim = checkIsMaster(ctx, target, targetIds, false);
    const premBotThief = masterThief
      ? true
      : checkIsPremBotUser(ctx, ctx.sender, senderIds);

    const thief = economyUser(ctx);
    const victim = economyUser(ctx, target);
    const now = Date.now();
    const cooldown = premBotThief ? 30 * 1000 : 120 * 1000;

    if (thief.lastSteal && now - thief.lastSteal < cooldown)
      return ctx.reply(
        t("cmd_espera_value0_para_volver_a_in_26061d24", {
          value0: cooldownText(cooldown - (now - thief.lastSteal)),
        }),
      );

    if (masterThief ? victim.bolsillo <= 0 : victim.bolsillo < 500)
      return ctx.reply(
        t("cmd_la_cartera_de_este_usuario_est_d1c728c7", {
          value0: formatMoney(masterThief ? 1 : 500, ctx),
        }),
      );

    thief.lastSteal = now;
    const success = masterVictim
      ? false
      : masterThief
        ? true
        : Math.random() <= 0.5;

    let text = t("cmd_text_32d9f2a3");
    if (success) {
      const ratio = masterThief
        ? Math.random() < 0.4
          ? 1
          : 0.75 + Math.random() * 0.24
        : 0.1;
      const stolen = Math.max(
        1,
        Math.min(victim.bolsillo, Math.floor(victim.bolsillo * ratio)),
      );
      victim.bolsillo = Math.max(0, victim.bolsillo - stolen);
      thief.bolsillo += stolen;
      text += t("cmd_asalto_exitoso_botin_conseguid_811a52ad", {
        value0: formatMoney(stolen, ctx),
      });
    } else {
      const fine = Math.floor(Math.random() * 3001) + 2000;
      thief.bolsillo = Math.max(0, thief.bolsillo - fine);
      text += t("cmd_el_plan_fallo_fianza_de_escape_aa98e7d2", {
        value0: formatMoney(fine, ctx),
      });
    }

    saveEconomy(ctx, ctx.sender, thief);
    saveEconomy(ctx, target, victim);
    text += t("cmd_tu_cartera_value0_3639e952", {
      value0: formatMoney(thief.bolsillo, ctx),
    });
    return ctx.reply({ text, mentions: [ctx.sender, target] });
  },
};
