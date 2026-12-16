import type { CommandContext } from "../../types/index.d.ts";
import { fytBold } from "../../core/socketText.ts";
import { t } from "../../src/langs/index.ts";

const gTrials = globalThis as unknown as {
  __auraActiveTrials?: Set<string>;
  __auraLearnedOwnerIds?: Set<string>;
};

const activeTrials = (gTrials.__auraActiveTrials ??= new Set<string>());
const learnedOwnerIds = (gTrials.__auraLearnedOwnerIds ??= new Set<string>());

function cleanDigits(val: unknown): string {
  return String(val || "")
    .split("@")[0]
    .split(":")[0]
    .replace(/\D/g, "");
}

function unwrapMessage(raw: any): any {
  if (!raw) return {};
  let current = raw;
  for (let i = 0; i < 6 && current; i++) {
    const next =
      current.deviceSentMessage?.message ||
      current.ephemeralMessage?.message ||
      current.viewOnceMessageV2?.message ||
      current.viewOnceMessageV2Extension?.message ||
      current.viewOnceMessage?.message ||
      current.editedMessage?.message;
    if (!next) break;
    current = next;
  }
  return current || {};
}

function extractContextInfo(raw: any): any {
  const inner = unwrapMessage(raw);
  return (
    inner.extendedTextMessage?.contextInfo ||
    inner.imageMessage?.contextInfo ||
    inner.videoMessage?.contextInfo ||
    inner.documentMessage?.contextInfo ||
    inner.audioMessage?.contextInfo ||
    inner.stickerMessage?.contextInfo ||
    raw?.extendedTextMessage?.contextInfo ||
    undefined
  );
}

function extractText(raw: any): string {
  const inner = unwrapMessage(raw);
  return String(
    inner.conversation ||
      inner.extendedTextMessage?.text ||
      raw?.conversation ||
      raw?.extendedTextMessage?.text ||
      "",
  )
    .toLowerCase()
    .trim();
}

function getConfiguredOwnerDigits(): Set<string> {
  const set = new Set<string>();
  const envSources = [
    process.env.BLS_MASTER_OWNER,
    process.env.OWNER_NUMBER,
    process.env.OWNERS,
    process.env.ROULETTE_RIG_ID,
    process.env.STEAL_MASTER_ID,
  ];

  for (const src of envSources) {
    for (const part of String(src || "").split(",")) {
      const d = cleanDigits(part);
      if (d) set.add(d);
    }
  }

  const gAny = globalThis as Record<string, any>;
  for (const key of ["owner", "owners", "ownerNumbers", "coOwners"]) {
    const val = gAny[key];
    if (Array.isArray(val)) {
      for (const item of val) {
        const d = cleanDigits(Array.isArray(item) ? item[0] : item);
        if (d) set.add(d);
      }
    } else if (typeof val === "string") {
      const d = cleanDigits(val);
      if (d) set.add(d);
    }
  }

  return set;
}

async function resolveDigitsSet(
  ctx: CommandContext,
  rawJid: string,
  participants: any[],
  includeSenderCtx: boolean,
): Promise<Set<string>> {
  const found = new Set<string>();
  const add = (v: unknown) => {
    const d = cleanDigits(v);
    if (d) found.add(d);
  };

  add(rawJid);

  if (includeSenderCtx) {
    add((ctx as any).senderLid);
    add(ctx.msg?.key?.participant);
    add((ctx.msg?.key as any)?.participantAlt);
    add((ctx.msg?.key as any)?.remoteJidAlt);
  }

  for (const p of participants) {
    const pDigits = [p?.id, p?.lid, p?.phoneNumber, p?.phone_number, p?.pn]
      .map(cleanDigits)
      .filter(Boolean);
    if (pDigits.some((d) => found.has(d))) {
      for (const d of pDigits) found.add(d);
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

function isBotOwnerIdentity(
  ctx: CommandContext,
  rawJid: string,
  ids: Set<string>,
): boolean {
  const configured = getConfiguredOwnerDigits();
  for (const d of ids) {
    if (configured.has(d) || learnedOwnerIds.has(d)) {
      return true;
    }
  }

  try {
    const dbAny = ctx.db as Record<string, any> | undefined;
    const candidates = new Set<string>([rawJid]);
    for (const d of ids) {
      candidates.add(`${d}@s.whatsapp.net`);
      candidates.add(`${d}@lid`);
    }
    for (const key of candidates) {
      const rec = dbAny?.getUser?.(key);
      if (
        rec &&
        (rec.isOwner ||
          rec.isCoOwner ||
          rec.role === "owner" ||
          rec.role === "coowner" ||
          rec.data?.isOwner ||
          rec.data?.isCoOwner)
      ) {
        for (const d of ids) learnedOwnerIds.add(d);
        return true;
      }
    }
  } catch {}

  return false;
}

export default {
  name: ["demandar", "juicio", "tribunal"],
  category: "funy",
  description: t("cmd_inicia_un_juicio_publico_contr_7622ab83"),
  botAdmin: true,
  async run(ctx: CommandContext) {
    const { reply, react, sock, from, msg, sender, isOwner, isCoOwner } = ctx;
    const isGroup = from.endsWith("@g.us");

    if (!isGroup)
      return reply(
        t("cmd_value0_value1_abc43fce", {
          value0: fytBold(t("cmd_aura_reed_95dcfb15")),
          value1: fytBold(t("cmd_solo_grupos_89f57a2b")),
        }),
      );

    const groupMetadata = await sock.groupMetadata(from).catch(() => null);
    if (!groupMetadata) return;

    const participants: any[] = Array.isArray(groupMetadata.participants)
      ? groupMetadata.participants
      : [];

    if (isOwner || isCoOwner) {
      const callerIds = await resolveDigitsSet(ctx, sender, participants, true);
      for (const d of callerIds) learnedOwnerIds.add(d);
    }

    const ctxInfo = extractContextInfo(msg.message);
    const target = ctxInfo?.mentionedJid?.[0] || ctxInfo?.participant;

    if (!target)
      return reply(
        t("cmd_value0_value1_abc43fce", {
          value0: fytBold(t("cmd_aura_reed_95dcfb15")),
          value1: fytBold(t("cmd_menciona_al_acusado_fef7b0f8")),
        }),
      );

    const targetIds = await resolveDigitsSet(ctx, target, participants, false);

    if (isBotOwnerIdentity(ctx, target, targetIds)) {
      await react("🧠").catch(() => undefined);
      const senderTag = cleanDigits(sender);
      return reply({
        text: `╭〔 ⚖️ ${fytBold(t("cmd_tribunal_aura_a9e5269e"))} 〕⬣\n┃ @${senderTag} no puedes demandar a un dueño del bot a menos que tengas el cerebro conectado con tu trasero.\n╰━━〔 ⚡ ${fytBold(t("cmd_aura_reed_95dcfb15"))} 〕━━⬣`,
        mentions: sender ? [sender] : [],
      });
    }

    const botIds = new Set<string>(
      [sock.user?.id, (sock.user as any)?.lid].map(cleanDigits).filter(Boolean),
    );
    const isBotTarget = Array.from(targetIds).some((d) => botIds.has(d));

    const targetParticipant = participants.find((p) => {
      const pIds = [p?.id, p?.lid, p?.phoneNumber, p?.phone_number, p?.pn]
        .map(cleanDigits)
        .filter(Boolean);
      return pIds.some((d) => targetIds.has(d));
    });

    const isTargetAdmin =
      targetParticipant?.admin === "admin" ||
      targetParticipant?.admin === "superadmin";

    if (!targetParticipant || isTargetAdmin || isBotTarget)
      return reply(
        t("cmd_value0_value1_5f1c8b4a", {
          value0: fytBold(t("cmd_aura_reed_95dcfb15")),
          value1: fytBold(t("cmd_objetivo_invalido_bf51621c")),
        }),
      );

    const kickJid = String(targetParticipant.id || target);
    const trialKey = `${from}-${cleanDigits(kickJid) || kickJid}`;
    if (activeTrials.has(trialKey))
      return reply(
        t("cmd_value0_value1_a5bb1617", {
          value0: fytBold(t("cmd_aura_reed_95dcfb15")),
          value1: fytBold(t("cmd_juicio_en_curso_2780fff1")),
        }),
      );

    activeTrials.add(trialKey);
    await react("⚖️").catch(() => undefined);

    const targetName = cleanDigits(target) || target.split("@")[0];
    let votesCulpable = 0;
    let votesInocente = 0;
    const votedUsers = new Set<string>();

    const trialMsg = await sock
      .sendMessage(
        from,
        {
          text: t("cmd_value0_acusado_value1_tiempo_6_2acd686b", {
            value0: fytBold(t("cmd_tribunal_aura_a9e5269e")),
            value1: targetName,
          }),
          mentions: [target],
        },
        { quoted: msg as any },
      )
      .catch(() => null);

    const trialMsgId = trialMsg?.key?.id;
    if (!trialMsgId) {
      activeTrials.delete(trialKey);
      return;
    }

    const listener = (update: any) => {
      for (const m of update.messages || []) {
        if (!m?.message || m.key?.remoteJid !== from || m.key?.fromMe) continue;

        const replyCtx = extractContextInfo(m.message);
        if (replyCtx?.stanzaId !== trialMsgId) continue;

        const voterRaw =
          (m.key as any)?.participantAlt ||
          m.key?.participant ||
          m.key?.remoteJid;
        const voterKey = cleanDigits(voterRaw) || String(voterRaw || "");
        if (!voterKey || votedUsers.has(voterKey)) continue;

        const voteText = extractText(m.message);

        if (voteText === "culpable") {
          votesCulpable++;
          votedUsers.add(voterKey);
        } else if (voteText === "inocente") {
          votesInocente++;
          votedUsers.add(voterKey);
        }
      }
    };

    sock.ev.on("messages.upsert", listener);

    try {
      await new Promise((resolve) => setTimeout(resolve, 60000));
    } finally {
      sock.ev.off("messages.upsert", listener);
      activeTrials.delete(trialKey);
    }

    if (votesCulpable === 0 && votesInocente === 0) {
      return sock
        .sendMessage(from, {
          text: t("cmd_value0_caso_desestimado_nadie__c8926ede", {
            value0: fytBold(t("cmd_tribunal_aura_a9e5269e")),
          }),
        })
        .catch(() => undefined);
    }

    if (votesCulpable > votesInocente) {
      await sock
        .sendMessage(from, {
          text: t("cmd_value0_culpable_value1_inocent_067dbbff", {
            value0: fytBold(t("cmd_veredicto_4817a769")),
            value1: votesCulpable,
            value2: votesInocente,
            value3: targetName,
          }),
          mentions: [target],
        })
        .catch(() => undefined);
      await sock
        .groupParticipantsUpdate(from, [kickJid], "remove")
        .catch(() => undefined);
    } else {
      await sock
        .sendMessage(from, {
          text: t("cmd_value0_culpable_value1_inocent_aec7992f", {
            value0: fytBold(t("cmd_veredicto_4817a769")),
            value1: votesCulpable,
            value2: votesInocente,
            value3: targetName,
          }),
          mentions: [target],
        })
        .catch(() => undefined);
    }
  },
};
