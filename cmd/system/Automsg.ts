import {
  downloadContentFromMessage,
  downloadMediaMessage,
  extractMessageContent,
  proto,
} from "baileys";
import { LRUCache } from "lru-cache";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { WAMessage } from "baileys";
import type { CommandContext, ExtendedWASocket } from "../../types/index.d.ts";
import { fytBold } from "../../core/socketText.ts";
import { getActiveSubBots } from "../../connection/subbotManager.ts";
import { getActivePremBots } from "../../connection/premBotManager.ts";

const COMMAND_NAMES = ["automsg"];
const STORAGE_PATH = join(process.cwd(), "data", "automsg.json");

type ScopeMode = "private" | "global";
type AutoReplyKind = "text" | "sticker" | "image" | "video" | "audio";

interface StoredMediaPayload {
  kind: Exclude<AutoReplyKind, "text">;
  dataBase64: string;
  mimetype: string;
  isAnimated?: boolean;
  ptt?: boolean;
  caption?: string;
}

interface AutoMsgRule {
  trigger: string;
  scope: ScopeMode;
  replyKind: AutoReplyKind;
  textReply?: string;
  media?: StoredMediaPayload;
  createdBy?: string;
  updatedAt: number;
}

interface GroupAutoMsgConfig {
  mode: ScopeMode;
  rules: Record<string, AutoMsgRule>;
}

interface AutoMsgDatabase {
  groups: Record<string, GroupAutoMsgConfig>;
  globalRules: Record<string, AutoMsgRule>;
}

interface CachedQuotedMedia {
  key: proto.IMessageKey;
  message: proto.IMessage;
  kind: Exclude<AutoReplyKind, "text">;
  mediaObj: Record<string, any>;
}

const gAutoMsg = globalThis as unknown as {
  __auraAutoMsgCache?: LRUCache<string, CachedQuotedMedia>;
  __auraAutoMsgHooked?: WeakSet<object>;
  __auraAutoMsgProcessedIds?: LRUCache<string, true>;
  __auraAutoMsgWriteQueue?: Promise<void>;
  __auraAutoMsgScanInterval?: NodeJS.Timeout;
};

const quotedMediaCache = (gAutoMsg.__auraAutoMsgCache ??= new LRUCache<
  string,
  CachedQuotedMedia
>({
  max: 2_500,
  ttl: 60 * 60 * 1000,
}));

const processedAutoMsgIds = (gAutoMsg.__auraAutoMsgProcessedIds ??=
  new LRUCache<string, true>({
    max: 5_000,
    ttl: 5 * 60 * 1000,
  }));

const hookedAutoMsgSockets = (gAutoMsg.__auraAutoMsgHooked ??=
  new WeakSet<object>());

function loadDatabase(): AutoMsgDatabase {
  try {
    if (existsSync(STORAGE_PATH)) {
      const raw = readFileSync(STORAGE_PATH, "utf8");
      const parsed = JSON.parse(raw) as Partial<AutoMsgDatabase>;
      return {
        groups:
          parsed.groups && typeof parsed.groups === "object"
            ? parsed.groups
            : {},
        globalRules:
          parsed.globalRules && typeof parsed.globalRules === "object"
            ? parsed.globalRules
            : {},
      };
    }
  } catch {}
  return { groups: {}, globalRules: {} };
}

function saveDatabase(db: AutoMsgDatabase): Promise<void> {
  const prev = gAutoMsg.__auraAutoMsgWriteQueue || Promise.resolve();
  const next = prev.then(async () => {
    mkdirSync(dirname(STORAGE_PATH), { recursive: true });
    writeFileSync(STORAGE_PATH, JSON.stringify(db, null, 2), "utf8");
  });
  gAutoMsg.__auraAutoMsgWriteQueue = next.catch(() => undefined);
  return next;
}

function getGroupConfig(db: AutoMsgDatabase, chatJid: string): GroupAutoMsgConfig {
  if (!db.groups[chatJid]) {
    db.groups[chatJid] = {
      mode: "private",
      rules: {},
    };
  }
  if (!db.groups[chatJid].rules) {
    db.groups[chatJid].rules = {};
  }
  if (
    db.groups[chatJid].mode !== "global" &&
    db.groups[chatJid].mode !== "private"
  ) {
    db.groups[chatJid].mode = "private";
  }
  return db.groups[chatJid];
}

function unwrapMessage(raw: proto.IMessage | null | undefined): proto.IMessage {
  if (!raw) return {};
  let current: proto.IMessage = raw;
  for (let i = 0; i < 8 && current; i++) {
    const next =
      current.deviceSentMessage?.message ||
      current.ephemeralMessage?.message ||
      current.viewOnceMessageV2?.message ||
      current.viewOnceMessageV2Extension?.message ||
      current.viewOnceMessage?.message ||
      current.documentWithCaptionMessage?.message ||
      current.editedMessage?.message;
    if (!next) break;
    current = next;
  }
  if (typeof extractMessageContent === "function") {
    const extracted = extractMessageContent(current);
    if (
      extracted &&
      (extracted.stickerMessage ||
        extracted.imageMessage ||
        extracted.videoMessage ||
        extracted.audioMessage ||
        extracted.extendedTextMessage ||
        extracted.conversation)
    ) {
      return extracted;
    }
  }
  return current || {};
}

function extractContextInfo(message: proto.IMessage | null | undefined) {
  if (!message) return undefined;
  const unwrapped = unwrapMessage(message);
  return (
    unwrapped.extendedTextMessage?.contextInfo ||
    unwrapped.imageMessage?.contextInfo ||
    unwrapped.videoMessage?.contextInfo ||
    unwrapped.stickerMessage?.contextInfo ||
    unwrapped.audioMessage?.contextInfo ||
    message.extendedTextMessage?.contextInfo ||
    undefined
  );
}

function extractIncomingText(raw: proto.IMessage | null | undefined): string {
  const u = unwrapMessage(raw);
  return String(
    u.conversation ||
      u.extendedTextMessage?.text ||
      u.imageMessage?.caption ||
      u.videoMessage?.caption ||
      raw?.conversation ||
      raw?.extendedTextMessage?.text ||
      "",
  ).trim();
}

function extractMediaFromMsg(raw: proto.IMessage | null | undefined): {
  kind: Exclude<AutoReplyKind, "text">;
  mediaObj: Record<string, any>;
} | null {
  const u = unwrapMessage(raw);
  const sticker =
    (u.stickerMessage as Record<string, any> | undefined) ||
    ((u as any).audioStickerMessage?.message?.stickerMessage as
      | Record<string, any>
      | undefined);
  if (sticker) return { kind: "sticker", mediaObj: sticker };

  const image = u.imageMessage as Record<string, any> | undefined;
  if (image) return { kind: "image", mediaObj: image };

  const video = u.videoMessage as Record<string, any> | undefined;
  if (video) return { kind: "video", mediaObj: video };

  const audio =
    (u.audioMessage as Record<string, any> | undefined) ||
    ((u as any).audioStickerMessage?.message?.stickerMessage?.audioMessage as
      | Record<string, any>
      | undefined);
  if (audio) return { kind: "audio", mediaObj: audio };

  return null;
}

function cacheUpsertMessage(m: WAMessage) {
  const id = m?.key?.id;
  if (!id || !m?.message) return;
  const media = extractMediaFromMsg(m.message);
  if (!media) return;
  quotedMediaCache.set(id, {
    key: m.key,
    message: m.message,
    kind: media.kind,
    mediaObj: media.mediaObj,
  });
}

function collectSockets(currentSock?: ExtendedWASocket): ExtendedWASocket[] {
  const gAny = globalThis as Record<string, any>;
  const rawList: any[] = [
    currentSock,
    gAny.mainSocket,
    gAny.mainSock,
    gAny.sock,
    gAny.__auraWebPanel?.mainSock,
  ];
  try {
    rawList.push(...(getActivePremBots?.() || []));
  } catch {}
  try {
    rawList.push(...(getActiveSubBots?.() || []));
  } catch {}

  const out: ExtendedWASocket[] = [];
  const seen = new Set<object>();
  for (const item of rawList) {
    const s = (item?.sock ?? item) as ExtendedWASocket | undefined;
    if (!s || typeof s !== "object" || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

export function attachAutoMsgSniffer(sock?: ExtendedWASocket) {
  const sockets = collectSockets(sock);
  for (const s of sockets) {
    if (hookedAutoMsgSockets.has(s)) continue;
    hookedAutoMsgSockets.add(s);

    s.ev?.on?.(
      "messages.upsert",
      ({
        messages,
        type,
      }: {
        messages?: WAMessage[];
        type?: string;
      }) => {
        if (!Array.isArray(messages)) return;
        for (const m of messages) {
          try {
            cacheUpsertMessage(m);
            if (type === "notify" || !type) {
              void handleAutoMsg(s, m).catch(() => undefined);
            }
          } catch {}
        }
      },
    );
  }
}

attachAutoMsgSniffer();
if (!gAutoMsg.__auraAutoMsgScanInterval) {
  gAutoMsg.__auraAutoMsgScanInterval = setInterval(() => {
    try {
      attachAutoMsgSniffer();
    } catch {}
  }, 4000);
  gAutoMsg.__auraAutoMsgScanInterval.unref?.();
}

async function downloadQuotedMediaBuffer(
  sock: ExtendedWASocket,
  mediaObj: Record<string, any>,
  kind: Exclude<AutoReplyKind, "text">,
  fallbackKey: proto.IMessageKey,
): Promise<Buffer> {
  if (mediaObj.mediaKey || mediaObj.directPath || mediaObj.url) {
    try {
      const stream = await downloadContentFromMessage(mediaObj as any, kind);
      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        chunks.push(chunk);
      }
      const out = Buffer.concat(chunks);
      if (out.length > 0) return out;
    } catch {}
  }

  const synthetic = {
    key: fallbackKey,
    message: {
      [`${kind}Message`]: mediaObj,
    },
  } as unknown as WAMessage;

  const buf = await downloadMediaMessage(
    synthetic,
    "buffer",
    {},
    {
      logger: sock.logger,
      reuploadRequest: (m) => sock.updateMediaMessage(m),
    },
  );

  if (!buf || !buf.length) {
    throw new Error(`No se pudo descargar el contenido (${kind}).`);
  }

  return Buffer.from(buf);
}

function normalizeTrigger(input: string): string {
  return input
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesTriggerFlexible(
  normalizedMessage: string,
  normalizedTrigger: string,
): boolean {
  if (!normalizedMessage || !normalizedTrigger) return false;
  if (normalizedMessage === normalizedTrigger) return true;

  const boundaryPattern = new RegExp(
    `(?:^|[^\\p{L}\\p{N}_])${escapeRegExp(normalizedTrigger)}(?:$|[^\\p{L}\\p{N}_])`,
    "iu",
  );
  if (boundaryPattern.test(normalizedMessage)) {
    return true;
  }

  return normalizedMessage.includes(normalizedTrigger);
}

function parseAutoMsgInput(rawText: string) {
  const trimmed = rawText.trim();
  const hasStickerFlag = /(?:^|\s)--sticker(?:\s|$)/i.test(trimmed);
  const hasImageFlag = /(?:^|\s)--image(?:\s|$)/i.test(trimmed);
  const hasVideoFlag = /(?:^|\s)--video(?:\s|$)/i.test(trimmed);
  const hasAudioFlag = /(?:^|\s)--audio(?:\s|$)/i.test(trimmed);
  const hasDeletedFlag = /(?:^|\s)--deleted(?:\s|$)/i.test(trimmed);

  const forcedKind: Exclude<AutoReplyKind, "text"> | undefined = hasStickerFlag
    ? "sticker"
    : hasImageFlag
      ? "image"
      : hasVideoFlag
        ? "video"
        : hasAudioFlag
          ? "audio"
          : undefined;

  const cleanedFlags = trimmed
    .replace(/(?:^|\s)--(?:sticker|image|video|audio|deleted)(?=\s|$)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  const respondSplit = cleanedFlags.match(
    /^([\s\S]+?)\s+--respond\s+([\s\S]+)$/i,
  );
  if (respondSplit) {
    return {
      trigger: normalizeTrigger(respondSplit[1]),
      respondText: respondSplit[2].trim(),
      forcedKind,
      hasDeletedFlag,
    };
  }

  return {
    trigger: normalizeTrigger(cleanedFlags),
    respondText: "",
    forcedKind,
    hasDeletedFlag,
  };
}

function resolveRuleForMessage(
  db: AutoMsgDatabase,
  chatJid: string,
  incomingText: string,
): AutoMsgRule | null {
  const normalizedIncoming = normalizeTrigger(incomingText);
  if (!normalizedIncoming) return null;

  const groupCfg = db.groups[chatJid];
  const groupRules = groupCfg?.rules || {};

  if (groupRules[normalizedIncoming]) {
    return groupRules[normalizedIncoming];
  }

  const groupEntries = Object.values(groupRules).sort(
    (a, b) => b.trigger.length - a.trigger.length,
  );
  for (const r of groupEntries) {
    if (matchesTriggerFlexible(normalizedIncoming, r.trigger)) {
      return r;
    }
  }

  if (groupCfg?.mode === "private") {
    return null;
  }

  if (db.globalRules[normalizedIncoming]) {
    return db.globalRules[normalizedIncoming];
  }

  const globalEntries = Object.values(db.globalRules).sort(
    (a, b) => b.trigger.length - a.trigger.length,
  );
  for (const r of globalEntries) {
    if (matchesTriggerFlexible(normalizedIncoming, r.trigger)) {
      return r;
    }
  }

  return null;
}

export async function handleAutoMsg(
  sock: ExtendedWASocket,
  m: WAMessage,
): Promise<boolean> {
  attachAutoMsgSniffer(sock);
  cacheUpsertMessage(m);

  const chatJid = m?.key?.remoteJid;
  const msgId = m?.key?.id;
  if (!chatJid || !m?.message) return false;
  if (m.key.fromMe) return false;

  const dedupKey = `${chatJid}:${msgId || ""}`;
  if (msgId && processedAutoMsgIds.has(dedupKey)) return false;

  const incomingText = extractIncomingText(m.message);
  if (!incomingText) return false;

  if (/^[.!#/$?][\w-]+/.test(incomingText)) {
    return false;
  }

  const db = loadDatabase();
  const rule = resolveRuleForMessage(db, chatJid, incomingText);
  if (!rule) return false;

  if (msgId) {
    processedAutoMsgIds.set(dedupKey, true);
  }

  if (rule.replyKind === "text" && rule.textReply) {
    await sock.sendMessage(chatJid, { text: rule.textReply }, { quoted: m });
    return true;
  }

  if (rule.media?.dataBase64) {
    const buf = Buffer.from(rule.media.dataBase64, "base64");
    const caption = rule.textReply || rule.media.caption || undefined;

    if (rule.media.kind === "sticker") {
      await sock.sendMessage(
        chatJid,
        {
          sticker: buf,
          isAnimated: Boolean(rule.media.isAnimated),
        } as any,
        { quoted: m },
      );
      if (caption) {
        await sock.sendMessage(chatJid, { text: caption }, { quoted: m });
      }
      return true;
    }

    if (rule.media.kind === "image") {
      await sock.sendMessage(
        chatJid,
        {
          image: buf,
          mimetype: rule.media.mimetype || "image/jpeg",
          caption,
        },
        { quoted: m },
      );
      return true;
    }

    if (rule.media.kind === "video") {
      await sock.sendMessage(
        chatJid,
        {
          video: buf,
          mimetype: rule.media.mimetype || "video/mp4",
          caption,
        },
        { quoted: m },
      );
      return true;
    }

    if (rule.media.kind === "audio") {
      await sock.sendMessage(
        chatJid,
        {
          audio: buf,
          mimetype: rule.media.mimetype || "audio/ogg; codecs=opus",
          ptt: Boolean(rule.media.ptt),
        },
        { quoted: m },
      );
      return true;
    }
  }

  return false;
}

export default {
  name: COMMAND_NAMES,
  command: COMMAND_NAMES,
  alias: COMMAND_NAMES,
  aliases: COMMAND_NAMES,
  category: "group",
  description:
    "Configura respuestas automáticas de texto, sticker o media por grupo, en modo global o privado.",
  cooldown: 0,

  async run(ctx: CommandContext) {
    const {
      sock,
      from,
      msg,
      sender,
      text,
      args = [],
      usedPrefix,
      isGroup,
      isAdmin,
      isOwner,
      isCoOwner,
      isMod,
      reply,
      react,
    } = ctx;

    attachAutoMsgSniffer(sock);
    cacheUpsertMessage(msg);

    const prefix = usedPrefix || ".";
    const rawArgsText = String(text || args.join(" ") || "").trim();
    const firstWord = (args[0] || "").toLowerCase();

    if (firstWord === "global" || firstWord === "private") {
      if (isGroup && !isAdmin && !isOwner && !isCoOwner && !isMod) {
        void react("⛔").catch(() => undefined);
        return reply(
          `⛔ Solo los *admins del grupo* o el *owner* pueden cambiar entre \`global\` y \`private\`.`,
        );
      }

      const db = loadDatabase();
      const groupCfg = getGroupConfig(db, from);
      const nextMode: ScopeMode = firstWord === "global" ? "global" : "private";
      groupCfg.mode = nextMode;
      await saveDatabase(db);

      void react("✅").catch(() => undefined);
      return reply(
        nextMode === "global"
          ? `╭〔 🌐 ${fytBold("AUTOMSG EN MODO GLOBAL")} 〕⬣\n` +
              `┃ Este chat ahora usa sus reglas locales *y* comparte/hereda las reglas \`global\` con los demás chats.\n` +
              `┃ • *Tip:* usa \`${prefix}automsg <palabra> --respond <texto>\` para guardar.\n` +
              `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`
          : `╭〔 🔒 ${fytBold("AUTOMSG EN MODO PRIVADO")} 〕⬣\n` +
              `┃ Este chat ahora responde *únicamente* con las reglas definidas dentro de este mismo grupo/chat.\n` +
              `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`,
      );
    }

    if (firstWord === "list" || firstWord === "lista") {
      const db = loadDatabase();
      const groupCfg = getGroupConfig(db, from);
      const localList = Object.values(groupCfg.rules);
      const globalList = Object.values(db.globalRules);

      const lines: string[] = [
        `╭〔 🤖 ${fytBold("REGLAS AUTOMSG")} 〕⬣`,
        `┃ • *Modo del chat:* \`${groupCfg.mode}\``,
        `┃ • *Locales (${localList.length}):* ${
          localList.length
            ? localList
                .map((r) => `\`${r.trigger}\` [${r.replyKind}]`)
                .join(", ")
            : "ninguna"
        }`,
      ];

      if (groupCfg.mode === "global") {
        lines.push(
          `┃ • *Globales (${globalList.length}):* ${
            globalList.length
              ? globalList
                  .map((r) => `\`${r.trigger}\` [${r.replyKind}]`)
                  .join(", ")
              : "ninguna"
          }`,
        );
      }

      lines.push(`╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`);
      return reply(lines.join("\n"));
    }

    const parsed = parseAutoMsgInput(rawArgsText);
    const isDeleteCmd =
      parsed.hasDeletedFlag ||
      firstWord === "del" ||
      firstWord === "remove" ||
      firstWord === "eliminar";

    if (isDeleteCmd) {
      if (isGroup && !isAdmin && !isOwner && !isCoOwner && !isMod) {
        void react("⛔").catch(() => undefined);
        return reply(`⛔ Solo admins u owner pueden eliminar reglas.`);
      }

      const rawTarget = parsed.hasDeletedFlag
        ? parsed.trigger
        : normalizeTrigger(
            rawArgsText.replace(/^(?:del|remove|eliminar)\s+/i, ""),
          );

      if (!rawTarget) {
        return reply(
          `⚠️ Indica la palabra o frase a borrar. Ej: \`${prefix}automsg pene --deleted\``,
        );
      }

      const db = loadDatabase();
      const groupCfg = getGroupConfig(db, from);
      const existedLocal = Boolean(groupCfg.rules[rawTarget]);
      const existedGlobal = Boolean(db.globalRules[rawTarget]);

      delete groupCfg.rules[rawTarget];
      if (groupCfg.mode === "global" || existedGlobal) {
        delete db.globalRules[rawTarget];
      }
      await saveDatabase(db);

      if (!existedLocal && !existedGlobal) {
        return reply(
          `⚠️ No encontré ninguna regla activa para \`${rawTarget}\`.`,
        );
      }

      void react("🗑️").catch(() => undefined);
      return reply(`🗑️ Regla eliminada para \`${rawTarget}\`.`);
    }

    if (!rawArgsText) {
      return reply(
        `╭〔 🤖 ${fytBold("COMANDO AUTOMSG")} 〕⬣\n` +
          `┃ Crea respuestas automáticas cuando alguien escriba una palabra o frase (mayús/minús/alternado y en media frase).\n` +
          `┃\n` +
          `┃ • *Texto directo:* \`${prefix}automsg hola --respond uy bro\`\n` +
          `┃ • *Respondiendo a un mensaje:* \`${prefix}automsg gran año bro\` *(citando "2026")*\n` +
          `┃ • *Con sticker o imagen:* responde al sticker/imagen con \`${prefix}automsg xd --sticker\`\n` +
          `┃ • *Eliminar regla:* \`${prefix}automsg pene --deleted\`\n` +
          `┃ • *Compartir en todos los chats:* \`${prefix}automsg global\`\n` +
          `┃ • *Solo en este chat:* \`${prefix}automsg private\`\n` +
          `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`,
      );
    }

    if (isGroup && !isAdmin && !isOwner && !isCoOwner && !isMod) {
      void react("⛔").catch(() => undefined);
      return reply(
        `⛔ Solo los *admins del grupo* o el *owner* pueden configurar \`${prefix}automsg\`.`,
      );
    }

    const quotedCtx = extractContextInfo(msg.message);
    const quotedRaw = quotedCtx?.quotedMessage;
    const quotedStanzaId = quotedCtx?.stanzaId || "";
    const cachedMedia = quotedStanzaId
      ? quotedMediaCache.get(quotedStanzaId)
      : undefined;

    const detectedMedia =
      cachedMedia ||
      (quotedRaw
        ? (() => {
            const m = extractMediaFromMsg(quotedRaw);
            if (!m) return null;
            return {
              key: {
                remoteJid: quotedCtx?.remoteJid || from,
                id: quotedStanzaId || msg.key.id || "0",
                participant: quotedCtx?.participant || undefined,
              },
              message: quotedRaw,
              kind: m.kind,
              mediaObj: m.mediaObj,
            };
          })()
        : null);

    const quotedText = quotedRaw ? extractIncomingText(quotedRaw) : "";

    void react("⏳").catch(() => undefined);

    try {
      const db = loadDatabase();
      const groupCfg = getGroupConfig(db, from);
      const scopeToUse: ScopeMode = groupCfg.mode;

      let rule: AutoMsgRule;

      if (detectedMedia && (parsed.forcedKind || !parsed.respondText)) {
        const mediaBuf = await downloadQuotedMediaBuffer(
          sock,
          detectedMedia.mediaObj,
          detectedMedia.kind,
          detectedMedia.key,
        );
        const trigger = parsed.trigger;
        if (!trigger) {
          void react("❌").catch(() => undefined);
          return reply(
            `⚠️ Escribe la palabra o frase disparadora. Ej: responde al sticker con \`${prefix}automsg xd --sticker\`.`,
          );
        }

        rule = {
          trigger,
          scope: scopeToUse,
          replyKind: detectedMedia.kind,
          textReply: parsed.respondText || undefined,
          media: {
            kind: detectedMedia.kind,
            dataBase64: mediaBuf.toString("base64"),
            mimetype:
              String(detectedMedia.mediaObj.mimetype || "") ||
              (detectedMedia.kind === "sticker"
                ? "image/webp"
                : detectedMedia.kind === "image"
                  ? "image/jpeg"
                  : detectedMedia.kind === "video"
                    ? "video/mp4"
                    : "audio/ogg; codecs=opus"),
            isAnimated: Boolean(detectedMedia.mediaObj.isAnimated),
            ptt: Boolean(detectedMedia.mediaObj.ptt),
            caption: parsed.respondText || undefined,
          },
          createdBy: sender,
          updatedAt: Date.now(),
        };
      } else if (parsed.respondText) {
        if (!parsed.trigger) {
          void react("❌").catch(() => undefined);
          return reply(
            `⚠️ Falta la palabra o frase antes de \`--respond\`.`,
          );
        }

        rule = {
          trigger: parsed.trigger,
          scope: scopeToUse,
          replyKind: "text",
          textReply: parsed.respondText,
          createdBy: sender,
          updatedAt: Date.now(),
        };
      } else if (quotedText) {
        const trigger = normalizeTrigger(quotedText);
        const replyText = parsed.trigger;
        if (!trigger || !replyText) {
          void react("❌").catch(() => undefined);
          return reply(
            `⚠️ Responde al mensaje que activará la respuesta y escribe lo que dirá el bot. Ej: \`${prefix}automsg gran año bro\`.`,
          );
        }

        rule = {
          trigger,
          scope: scopeToUse,
          replyKind: "text",
          textReply: rawArgsText,
          createdBy: sender,
          updatedAt: Date.now(),
        };
      } else {
        void react("❌").catch(() => undefined);
        return reply(
          `⚠️ No encontré texto de respuesta ni media citada. Usa \`${prefix}automsg hola --respond uy bro\` o responde a un mensaje/sticker/imagen.`,
        );
      }

      groupCfg.rules[rule.trigger] = rule;
      if (scopeToUse === "global") {
        db.globalRules[rule.trigger] = { ...rule, scope: "global" };
      }

      await saveDatabase(db);
      void react("✅").catch(() => undefined);

      return reply(
        `╭〔 ✅ ${fytBold("AUTOMSG GUARDADO")} 〕⬣\n` +
          `┃ • *Activa con:* \`${rule.trigger}\` *(mayús/minús/alternado/en frase)*\n` +
          `┃ • *Tipo de respuesta:* \`${rule.replyKind}\`\n` +
          `┃ • *Alcance:* \`${scopeToUse}\`\n` +
          `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`,
      );
    } catch (error: unknown) {
      void react("❌").catch(() => undefined);
      const message = error instanceof Error ? error.message : String(error);
      return reply(`❌ Error guardando automsg: \`${message}\``);
    }
  },
};
