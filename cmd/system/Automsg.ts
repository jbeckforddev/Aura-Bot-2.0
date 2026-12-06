import {
  downloadContentFromMessage,
  downloadMediaMessage,
  extractMessageContent,
  prepareWAMessageMedia,
  proto,
} from "baileys";
import { LRUCache } from "lru-cache";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { WAMessage } from "baileys";
import type { CommandContext, ExtendedWASocket } from "../../types/index.d.ts";
import type { StickerWithAudio } from "../../types/media.d.ts";
import { fytBold } from "../../core/socketText.ts";
import { CONVERT_AUDIO_TO_OGG } from "../../utils/converter.ts";
import { getActiveSubBots } from "../../connection/subbotManager.ts";
import { getActivePremBots } from "../../connection/premBotManager.ts";

const COMMAND_NAMES = ["automsg"];
const STORAGE_PATH = join(process.cwd(), "data", "automsg.json");
const DURACION_MAXIMA_AUDIO_STK = 25;

type ScopeMode = "private" | "global";
type AutoReplyKind = "text" | "sticker" | "image" | "video" | "audio";

interface StoredMediaPayload {
  kind: Exclude<AutoReplyKind, "text">;
  dataBase64: string;
  mimetype: string;
  isAnimated?: boolean;
  ptt?: boolean;
  caption?: string;
  audioBase64?: string;
  audioMimetype?: string;
  audioSeconds?: number;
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

interface ExtractedMediaBundle {
  kind: Exclude<AutoReplyKind, "text">;
  mediaObj: Record<string, any>;
  audioObj?: Record<string, any>;
}

interface CachedQuotedMedia {
  key: proto.IMessageKey;
  message: proto.IMessage;
  kind: Exclude<AutoReplyKind, "text">;
  mediaObj: Record<string, any>;
  audioObj?: Record<string, any>;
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

function readVarint(buf: Uint8Array, pos: number, end: number): [number, number] {
  let val = 0;
  let shift = 0;
  let p = pos;
  while (p < end) {
    const b = buf[p++];
    val += (b & 0x7f) * 2 ** shift;
    if ((b & 0x80) === 0) return [val, p];
    shift += 7;
    if (shift >= 70) break;
  }
  return [val, p];
}

function scanLengthDelimitedFields(
  buf: Uint8Array,
  start: number,
  end: number,
): Map<number, Buffer> {
  const found = new Map<number, Buffer>();
  let p = start;
  while (p < end) {
    const prev = p;
    const [tag, nextPos] = readVarint(buf, p, end);
    if (nextPos <= prev) break;
    p = nextPos;
    const fieldNumber = Math.floor(tag / 8);
    const wireType = tag & 7;

    if (wireType === 0) {
      const [, afterVarint] = readVarint(buf, p, end);
      if (afterVarint <= p) break;
      p = afterVarint;
    } else if (wireType === 1) {
      p += 8;
    } else if (wireType === 2) {
      const [len, dataStart] = readVarint(buf, p, end);
      if (dataStart < p || len < 0 || dataStart + len > end) break;
      found.set(
        fieldNumber,
        Buffer.from(buf.buffer, buf.byteOffset + dataStart, len),
      );
      p = dataStart + len;
    } else if (wireType === 5) {
      p += 4;
    } else {
      break;
    }
  }
  return found;
}

function snapshotReaderBounds(
  reader: any,
  length?: number,
): { buf: Uint8Array; start: number; end: number } | null {
  if (reader instanceof Uint8Array) {
    const end =
      length !== undefined ? Math.min(reader.length, length) : reader.length;
    return { buf: reader, start: 0, end };
  }
  if (
    reader &&
    reader.buf instanceof Uint8Array &&
    typeof reader.pos === "number"
  ) {
    const start = reader.pos;
    const end =
      length !== undefined
        ? Math.min(reader.len ?? reader.buf.length, start + length)
        : (reader.len ?? reader.buf.length);
    return { buf: reader.buf, start, end };
  }
  return null;
}

function modificarProtoAudioSticker(p: typeof proto) {
  const M: typeof proto.Message & {
    __audioStickerPatchedV3?: boolean;
    __audioStickerDecodePatchedV2?: boolean;
  } = p.Message;
  if (!M) return;

  if (!M.__audioStickerPatchedV3) {
    if (M.StickerMessage) {
      const codificarStickerAnterior = M.StickerMessage.encode;

      M.StickerMessage.encode = function (mensaje, writer) {
        const sticker: StickerWithAudio = mensaje;
        const audio = sticker.audioMessage;

        if (
          audio &&
          Object.prototype.hasOwnProperty.call(mensaje, "audioMessage")
        ) {
          delete sticker.audioMessage;
        }

        const w = codificarStickerAnterior.call(this, mensaje, writer);

        if (audio && M.AudioMessage) {
          sticker.audioMessage = audio;
          M.AudioMessage.encode(audio, w.uint32(210).fork()).ldelim();
        }

        return w;
      };

      if (typeof M.StickerMessage.fromObject === "function") {
        const convertirStickerAnterior = M.StickerMessage.fromObject;

        M.StickerMessage.fromObject = function (objeto) {
          const mensaje: StickerWithAudio & proto.Message.StickerMessage =
            convertirStickerAnterior.call(this, objeto);

          if (objeto?.audioMessage) {
            mensaje.audioMessage = M.AudioMessage?.fromObject
              ? M.AudioMessage.fromObject(objeto.audioMessage)
              : objeto.audioMessage;
          }

          return mensaje;
        };
      }
    }

    const codificarMensajeAnterior = M.encode;

    M.encode = function (mensaje, writer) {
      const audioSticker = mensaje?.audioStickerMessage;

      if (audioSticker) {
        if (Object.prototype.hasOwnProperty.call(mensaje, "stickerMessage")) {
          delete mensaje.stickerMessage;
        }
        if (
          Object.prototype.hasOwnProperty.call(mensaje, "audioStickerMessage")
        ) {
          delete mensaje.audioStickerMessage;
        }
      }

      const w = codificarMensajeAnterior.call(this, mensaje, writer);

      if (audioSticker && M.FutureProofMessage) {
        mensaje.audioStickerMessage = audioSticker;
        M.FutureProofMessage.encode(
          audioSticker,
          w.uint32(1074).fork(),
        ).ldelim();
      }

      return w;
    };

    if (typeof M.fromObject === "function") {
      const convertirMensajeAnterior = M.fromObject;

      M.fromObject = function (objeto) {
        const mensaje = convertirMensajeAnterior.call(this, objeto);

        if (objeto?.audioStickerMessage) {
          const interno =
            objeto.audioStickerMessage.message || objeto.audioStickerMessage;

          if (
            interno?.stickerMessage &&
            objeto.audioStickerMessage.message?.stickerMessage?.audioMessage
          ) {
            interno.stickerMessage.audioMessage =
              objeto.audioStickerMessage.message.stickerMessage.audioMessage;
          }

          mensaje.audioStickerMessage = { message: interno };
          delete mensaje.stickerMessage;

          if (interno) {
            Object.setPrototypeOf(mensaje, interno);
          }
        }

        return mensaje;
      };
    }

    M.__audioStickerPatchedV3 = true;
  }

  if (!M.__audioStickerDecodePatchedV2) {
    if (M.StickerMessage && typeof M.StickerMessage.decode === "function") {
      const decodificarStickerAnterior = M.StickerMessage.decode;

      M.StickerMessage.decode = function (reader: any, length?: number) {
        const snap = snapshotReaderBounds(reader, length);
        const decoded: StickerWithAudio & proto.Message.StickerMessage =
          decodificarStickerAnterior.call(this, reader, length);

        if (!decoded.audioMessage && snap && M.AudioMessage?.decode) {
          try {
            const fields = scanLengthDelimitedFields(
              snap.buf,
              snap.start,
              snap.end,
            );
            const audioBytes = fields.get(26);
            if (audioBytes && audioBytes.length > 0) {
              decoded.audioMessage = M.AudioMessage.decode(audioBytes);
            }
          } catch {}
        }

        return decoded;
      };
    }

    if (typeof M.decode === "function") {
      const decodificarMensajeAnterior = M.decode;

      M.decode = function (reader: any, length?: number) {
        const snap = snapshotReaderBounds(reader, length);
        const decoded: any = decodificarMensajeAnterior.call(
          this,
          reader,
          length,
        );

        if (!decoded.audioStickerMessage && snap && M.FutureProofMessage?.decode) {
          try {
            const fields = scanLengthDelimitedFields(
              snap.buf,
              snap.start,
              snap.end,
            );
            const audioStickerBytes = fields.get(134);
            if (audioStickerBytes && audioStickerBytes.length > 0) {
              decoded.audioStickerMessage =
                M.FutureProofMessage.decode(audioStickerBytes);
            }
          } catch {}
        }

        return decoded;
      };
    }

    M.__audioStickerDecodePatchedV2 = true;
  }
}

modificarProtoAudioSticker(proto);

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
        (extracted as any).audioStickerMessage ||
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

function extractMediaFromMsg(
  raw: proto.IMessage | null | undefined,
): ExtractedMediaBundle | null {
  const u = unwrapMessage(raw);
  const rawAudioSticker =
    (u as any).audioStickerMessage ||
    (raw as any)?.audioStickerMessage ||
    (raw as any)?.deviceSentMessage?.message?.audioStickerMessage;
  const audioStickerInner = rawAudioSticker
    ? unwrapMessage(rawAudioSticker.message || rawAudioSticker)
    : undefined;

  const sticker =
    (audioStickerInner?.stickerMessage as Record<string, any> | undefined) ||
    (u.stickerMessage as Record<string, any> | undefined) ||
    ((raw as any)?.stickerMessage as Record<string, any> | undefined);

  if (sticker) {
    const audioObj =
      (sticker.audioMessage as Record<string, any> | undefined) ||
      (audioStickerInner?.audioMessage as Record<string, any> | undefined) ||
      undefined;
    return { kind: "sticker", mediaObj: sticker, audioObj };
  }

  const image = u.imageMessage as Record<string, any> | undefined;
  if (image) return { kind: "image", mediaObj: image };

  const video = u.videoMessage as Record<string, any> | undefined;
  if (video) return { kind: "video", mediaObj: video };

  const audio = u.audioMessage as Record<string, any> | undefined;
  if (audio) return { kind: "audio", mediaObj: audio };

  return null;
}

function cacheUpsertMessage(m: WAMessage) {
  const id = m?.key?.id;
  if (!id || !m?.message) return;
  const media = extractMediaFromMsg(m.message);
  if (!media) return;

  const prev = quotedMediaCache.get(id);
  if (prev?.audioObj && !media.audioObj) return;

  quotedMediaCache.set(id, {
    key: m.key,
    message: m.message,
    kind: media.kind,
    mediaObj: media.mediaObj,
    audioObj: media.audioObj || prev?.audioObj,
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

function isValidOgg(buf: Buffer | null | undefined): buf is Buffer {
  return Boolean(
    buf &&
      buf.length >= 64 &&
      buf[0] === 0x4f &&
      buf[1] === 0x67 &&
      buf[2] === 0x67 &&
      buf[3] === 0x53,
  );
}

function generarFormaDeOnda(bufferBase: Buffer, longitud = 64): Buffer {
  const forma = Buffer.allocUnsafe(longitud);
  const len = bufferBase?.length || 0;
  for (let i = 0; i < longitud; i++) {
    const byte = len ? bufferBase[(i * 19 + 7) % len] : i * 11;
    forma[i] = 18 + (byte % 76);
  }
  return forma;
}

async function sendStickerWithAudioReply(
  sock: ExtendedWASocket,
  chatJid: string,
  quotedMsg: WAMessage,
  stickerBuf: Buffer,
  isAnimated: boolean,
  oggBuf: Buffer,
  audioSeconds: number,
  caption?: string,
) {
  modificarProtoAudioSticker(proto);

  const [stickerPrep, audioPrep] = await Promise.all([
    prepareWAMessageMedia(
      {
        sticker: stickerBuf,
        isAnimated,
      },
      { upload: sock.waUploadToServer },
    ),
    prepareWAMessageMedia(
      {
        audio: oggBuf,
        mimetype: "audio/ogg; codecs=opus",
        ptt: true,
      },
      { upload: sock.waUploadToServer },
    ),
  ]);

  const stickerMsg = stickerPrep.stickerMessage as StickerWithAudio | undefined;
  const audioMsg = audioPrep.audioMessage;

  if (stickerMsg && audioMsg) {
    audioMsg.seconds = Math.max(
      1,
      Math.min(
        DURACION_MAXIMA_AUDIO_STK,
        Math.round(audioSeconds > 0 ? audioSeconds : 5),
      ),
    );
    audioMsg.ptt = true;
    audioMsg.mimetype = "audio/ogg; codecs=opus";
    if (!audioMsg.waveform?.length) {
      audioMsg.waveform = generarFormaDeOnda(oggBuf);
    }

    stickerMsg.isAnimated = isAnimated;
    stickerMsg.audioMessage = audioMsg;

    const wrappedPayload = {
      __proto__: stickerPrep,
      audioStickerMessage: {
        message: stickerPrep,
      },
      messageContextInfo: {
        messageSecret: randomBytes(32),
      },
    };

    try {
      await sock.sendMessage(
        chatJid,
        wrappedPayload as any,
        { quoted: quotedMsg },
      );
      if (caption) {
        await sock.sendMessage(chatJid, { text: caption }, { quoted: quotedMsg });
      }
      return;
    } catch {}
  }

  await sock.sendMessage(
    chatJid,
    {
      sticker: stickerBuf,
      isAnimated,
    } as any,
    { quoted: quotedMsg },
  );
  await sock.sendMessage(
    chatJid,
    {
      audio: oggBuf,
      mimetype: "audio/ogg; codecs=opus",
      ptt: true,
      seconds: Math.max(
        1,
        Math.min(
          DURACION_MAXIMA_AUDIO_STK,
          Math.round(audioSeconds > 0 ? audioSeconds : 5),
        ),
      ),
      waveform: generarFormaDeOnda(oggBuf),
    } as any,
    { quoted: quotedMsg },
  );
  if (caption) {
    await sock.sendMessage(chatJid, { text: caption }, { quoted: quotedMsg });
  }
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
      const isAnimated = Boolean(rule.media.isAnimated);
      if (rule.media.audioBase64) {
        const audioBuf = Buffer.from(rule.media.audioBase64, "base64");
        await sendStickerWithAudioReply(
          sock,
          chatJid,
          m,
          buf,
          isAnimated,
          audioBuf,
          Number(rule.media.audioSeconds || 5),
          caption,
        );
        return true;
      }

      await sock.sendMessage(
        chatJid,
        {
          sticker: buf,
          isAnimated,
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
    "Configura respuestas automáticas de texto, sticker (normal o con audio) o media por grupo, en modo global o privado.",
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

      const formatTag = (r: AutoMsgRule) =>
        r.media?.audioBase64
          ? `\`${r.trigger}\` [sticker+audio]`
          : `\`${r.trigger}\` [${r.replyKind}]`;

      const lines: string[] = [
        `╭〔 🤖 ${fytBold("REGLAS AUTOMSG")} 〕⬣`,
        `┃ • *Modo del chat:* \`${groupCfg.mode}\``,
        `┃ • *Locales (${localList.length}):* ${
          localList.length ? localList.map(formatTag).join(", ") : "ninguna"
        }`,
      ];

      if (groupCfg.mode === "global") {
        lines.push(
          `┃ • *Globales (${globalList.length}):* ${
            globalList.length
              ? globalList.map(formatTag).join(", ")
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
          `⚠️ Pon qué palabra quieres borrar.\nEjemplo: \`${prefix}automsg pene --deleted\``,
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
      return reply(`🗑️ Listo, borré la regla de \`${rawTarget}\`.`);
    }

    if (!rawArgsText) {
      return reply(
        `╭〔 🧠 ${fytBold("GUÍA FÁCIL DE .AUTOMSG")} 〕⬣\n` +
          `┃ Sirve para que el bot responda solo cuando alguien escriba una palabra o frase.\n` +
          `┃ Funciona con *MAYÚSCULAS*, *minúsculas*, *AlTeRnAdO* y *en medio de una frase*.\n` +
          `┃\n` +
          `┃ *1️⃣ Texto directo:*\n` +
          `┃ \`${prefix}automsg hola --respond uy bro\`\n` +
          `┃ *(Si alguien dice "hola", responde "uy bro")*\n` +
          `┃\n` +
          `┃ *2️⃣ Respondiendo a un mensaje:*\n` +
          `┃ *(Alguien manda "2026", tú le respondes)*\n` +
          `┃ \`${prefix}automsg gran año bro\`\n` +
          `┃\n` +
          `┃ *3️⃣ Sticker (normal o con audio), foto o video:*\n` +
          `┃ *(Respondes al sticker/foto/video y pones)*\n` +
          `┃ \`${prefix}automsg xd --sticker\`\n` +
          `┃ *(También sirve \`--image\`, \`--video\`, \`--audio\`)*\n` +
          `┃\n` +
          `┃ *4️⃣ Borrar una regla:*\n` +
          `┃ \`${prefix}automsg pene --deleted\`\n` +
          `┃\n` +
          `┃ *5️⃣ Compartir o aislar por grupo:*\n` +
          `┃ \`${prefix}automsg global\` *(se comparte con otros chats)*\n` +
          `┃ \`${prefix}automsg private\` *(solo vale en este grupo)*\n` +
          `┃ \`${prefix}automsg list\` *(ver reglas guardadas)*\n` +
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

    const detectedMedia: CachedQuotedMedia | null = (() => {
      const fromQuote = quotedRaw ? extractMediaFromMsg(quotedRaw) : null;
      const fallbackKey: proto.IMessageKey = {
        remoteJid: quotedCtx?.remoteJid || from,
        id: quotedStanzaId || msg.key.id || "0",
        participant: quotedCtx?.participant || undefined,
      };

      if (cachedMedia) {
        return {
          ...cachedMedia,
          audioObj: cachedMedia.audioObj || fromQuote?.audioObj,
        };
      }

      if (fromQuote && quotedRaw) {
        return {
          key: fallbackKey,
          message: quotedRaw,
          kind: fromQuote.kind,
          mediaObj: fromQuote.mediaObj,
          audioObj: fromQuote.audioObj,
        };
      }

      return null;
    })();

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
            `⚠️ Pon la palabra que activará el sticker/foto.\nEjemplo: \`${prefix}automsg xd --sticker\``,
          );
        }

        let audioBase64: string | undefined;
        let audioMimetype: string | undefined;
        let audioSeconds: number | undefined;

        if (detectedMedia.kind === "sticker" && detectedMedia.audioObj) {
          try {
            const rawAudio = await downloadQuotedMediaBuffer(
              sock,
              detectedMedia.audioObj,
              "audio",
              detectedMedia.key,
            );
            const secs = Number(detectedMedia.audioObj.seconds || 0);
            const oggBuf = isValidOgg(rawAudio)
              ? rawAudio
              : await CONVERT_AUDIO_TO_OGG(
                  rawAudio,
                  secs > 0
                    ? Math.min(DURACION_MAXIMA_AUDIO_STK, secs)
                    : DURACION_MAXIMA_AUDIO_STK,
                );
            audioBase64 = oggBuf.toString("base64");
            audioMimetype = "audio/ogg; codecs=opus";
            audioSeconds =
              secs > 0
                ? Math.min(DURACION_MAXIMA_AUDIO_STK, secs)
                : 5;
          } catch {}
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
            audioBase64,
            audioMimetype,
            audioSeconds,
          },
          createdBy: sender,
          updatedAt: Date.now(),
        };
      } else if (parsed.respondText) {
        if (!parsed.trigger) {
          void react("❌").catch(() => undefined);
          return reply(
            `⚠️ Falta la palabra antes de \`--respond\`.\nEjemplo: \`${prefix}automsg hola --respond uy bro\``,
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
            `⚠️ Responde al mensaje que activará la respuesta y escribe lo que dirá el bot.\nEjemplo: \`${prefix}automsg gran año bro\``,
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
          `⚠️ No pusiste qué responder ni citaste un sticker/imagen/mensaje.\nEscribe \`${prefix}automsg\` solo para ver la guía fácil.`,
        );
      }

      groupCfg.rules[rule.trigger] = rule;
      if (scopeToUse === "global") {
        db.globalRules[rule.trigger] = { ...rule, scope: "global" };
      }

      await saveDatabase(db);
      void react("✅").catch(() => undefined);

      const tipoLabel =
        rule.replyKind === "sticker" && rule.media?.audioBase64
          ? "sticker con audio"
          : rule.replyKind;

      return reply(
        `╭〔 ✅ ${fytBold("AUTOMSG GUARDADO")} 〕⬣\n` +
          `┃ • *Activa con:* \`${rule.trigger}\` *(mayús/minús/alternado/en frase)*\n` +
          `┃ • *Tipo de respuesta:* \`${tipoLabel}\`\n` +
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
