import {
  downloadContentFromMessage,
  downloadMediaMessage,
  extractMessageContent,
  proto,
} from "baileys";
import { createHash, randomBytes } from "node:crypto";
import type { WAMessage } from "baileys";
import type { CommandContext, ExtendedWASocket } from "../../types/index.d.ts";
import { fytBold } from "../../core/socketText.ts";
import { CONVERT_AUDIO_TO_OGG } from "../../utils/converter.ts";
import { getActiveSubBots } from "../../connection/subbotManager.ts";
import { getActivePremBots } from "../../connection/premBotManager.ts";

const COMMAND_NAMES = ["sendaudio", "enviaryupi"];
const DURACION_MAXIMA = 300;

interface ChannelTarget {
  type: "invite" | "jid";
  value: string;
}

interface ResolvedChannelAdmin {
  sock: ExtendedWASocket;
  jid: string;
  name: string;
  role: string;
}

interface ExtractedAudioInput {
  audioObj: Record<string, any> | null;
  docObj: Record<string, any> | null;
  videoObj: Record<string, any> | null;
}

interface RawUploadedMedia {
  url: string;
  directPath: string;
  fileSha256: Buffer;
  fileLength: number;
}

interface AckCheckResult {
  accepted: boolean;
  serverId?: string;
  error?: string;
}

function extractChannelTarget(text: string): ChannelTarget | null {
  const jidMatch = text.match(/\b(\d+@newsletter)\b/i);
  if (jidMatch?.[1]) {
    return { type: "jid", value: jidMatch[1].toLowerCase() };
  }

  const linkMatch = text.match(
    /(?:https?:\/\/)?(?:www\.)?whatsapp\.com\/channel\/([A-Za-z0-9_-]{8,})/i,
  );
  if (linkMatch?.[1]) {
    return { type: "invite", value: linkMatch[1] };
  }

  return null;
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
      (extracted.audioMessage ||
        extracted.documentMessage ||
        extracted.videoMessage)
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
    unwrapped.documentMessage?.contextInfo ||
    message.extendedTextMessage?.contextInfo ||
    undefined
  );
}

function extractAudioSource(
  quotedRaw: proto.IMessage | null | undefined,
): ExtractedAudioInput {
  const unwrapped = unwrapMessage(quotedRaw);
  const audioObj =
    (unwrapped.audioMessage as Record<string, any> | undefined) ||
    ((quotedRaw as any)?.audioMessage as Record<string, any> | undefined) ||
    null;

  const docObj =
    (unwrapped.documentMessage as Record<string, any> | undefined) ||
    ((quotedRaw as any)?.documentMessage as Record<string, any> | undefined) ||
    null;

  const videoObj =
    (unwrapped.videoMessage as Record<string, any> | undefined) ||
    ((quotedRaw as any)?.videoMessage as Record<string, any> | undefined) ||
    null;

  const isAudioDoc =
    docObj &&
    (/^(?:audio|ogg|opus|mpeg|mp3|wav|aac|m4a|flac|amr|webm)\b/i.test(
      String(docObj.mimetype || ""),
    ) ||
      /\.(?:ogg|opus|mp3|wav|aac|m4a|flac|amr|m4b|wma)$/i.test(
        String(docObj.fileName || ""),
      ));

  return {
    audioObj,
    docObj: isAudioDoc ? docObj : null,
    videoObj: videoObj && !audioObj ? videoObj : null,
  };
}

function isOggOpusBuffer(
  buf: Buffer | null | undefined,
  mimetype?: string,
): buf is Buffer {
  if (!buf || buf.length < 64) return false;
  const isOggContainer =
    buf[0] === 0x4f &&
    buf[1] === 0x67 &&
    buf[2] === 0x67 &&
    buf[3] === 0x53;
  if (!isOggContainer) return false;
  const mime = String(mimetype || "").toLowerCase();
  if (mime.includes("opus") || mime.includes("ogg")) return true;
  const scanLimit = Math.min(buf.length, 4096);
  return buf.subarray(0, scanLimit).includes(Buffer.from("OpusHead"));
}

function generateMicWaveform(bufferBase: Buffer, length = 64): Buffer {
  const waveform = Buffer.allocUnsafe(length);
  const len = bufferBase?.length || 0;
  for (let i = 0; i < length; i++) {
    const sample = len ? bufferBase[(i * 23 + 11) % len] : (i * 17) % 255;
    waveform[i] = 16 + (sample % 80);
  }
  return waveform;
}

async function downloadAudioBuffer(
  sock: ExtendedWASocket,
  mediaObj: Record<string, any>,
  dlType: "audio" | "document" | "video",
  fallbackKey: proto.IMessageKey,
): Promise<Buffer> {
  if (mediaObj.mediaKey || mediaObj.directPath || mediaObj.url) {
    try {
      const stream = await downloadContentFromMessage(mediaObj as any, dlType);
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
      [`${dlType}Message`]: mediaObj,
    },
  } as unknown as WAMessage;

  const raw = await downloadMediaMessage(
    synthetic,
    "buffer",
    {},
    {
      logger: sock.logger,
      reuploadRequest: (m) => sock.updateMediaMessage(m),
    },
  );

  if (!raw || !raw.length) {
    throw new Error("No se pudo descargar el audio citado.");
  }

  return Buffer.from(raw);
}

function collectCandidateSockets(
  currentSock: ExtendedWASocket,
): ExtendedWASocket[] {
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

  const unique: ExtendedWASocket[] = [];
  const seen = new Set<string>();

  for (const item of rawList) {
    const s = (item?.sock ?? item) as ExtendedWASocket | undefined;
    if (!s || (s as any).isClosed || !s.user?.id) continue;
    const key = String(s.user.id).split(":")[0];
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(s);
  }

  return unique;
}

async function queryChannelMeta(
  sock: ExtendedWASocket,
  target: ChannelTarget,
): Promise<{ jid: string; name: string; role: string } | null> {
  const sAny = sock as any;
  if (typeof sAny.newsletterMetadata !== "function") return null;

  try {
    const meta = await sAny.newsletterMetadata(target.type, target.value);
    if (!meta) return null;

    const jid = String(
      meta.id || meta.jid || (target.type === "jid" ? target.value : ""),
    ).trim();
    if (!jid) return null;

    let role = String(
      meta.viewer_metadata?.role ||
        meta.thread_metadata?.viewer_metadata?.role ||
        meta.role ||
        "",
    ).toUpperCase();

    if (!role && target.type === "invite") {
      try {
        const byJid = await sAny.newsletterMetadata("jid", jid);
        role = String(
          byJid?.viewer_metadata?.role ||
            byJid?.thread_metadata?.viewer_metadata?.role ||
            byJid?.role ||
            "",
        ).toUpperCase();
      } catch {}
    }

    const name = String(
      meta.name || meta.thread_metadata?.name?.text || jid,
    ).trim();
    return { jid, name, role };
  } catch {
    return null;
  }
}

async function resolveAdminChannelSocket(
  currentSock: ExtendedWASocket,
  target: ChannelTarget,
): Promise<{
  admin: ResolvedChannelAdmin | null;
  channelName: string;
  detectedRole: string;
}> {
  const candidates = collectCandidateSockets(currentSock);
  let channelName = target.value;
  let detectedRole = "DESCONOCIDO";

  for (const candidate of candidates) {
    const info = await queryChannelMeta(candidate, target);
    if (!info) continue;
    if (info.name) channelName = info.name;
    if (info.role) detectedRole = info.role;

    if (info.role === "OWNER" || info.role === "ADMIN") {
      return {
        admin: {
          sock: candidate,
          jid: info.jid,
          name: info.name,
          role: info.role,
        },
        channelName: info.name,
        detectedRole: info.role,
      };
    }
  }

  return { admin: null, channelName, detectedRole };
}

async function fetchMediaConn(
  sock: ExtendedWASocket,
): Promise<{ auth: string; hosts: string[] }> {
  const res = await sock.query({
    tag: "iq",
    attrs: {
      to: "s.whatsapp.net",
      type: "set",
      xmlns: "w:m",
    },
    content: [{ tag: "media_conn", attrs: {} }],
  });

  const children = Array.isArray(res?.content) ? res.content : [];
  const mediaConn = children.find((c: any) => c?.tag === "media_conn");
  const auth = String(mediaConn?.attrs?.auth || "");
  const hostNodes = Array.isArray(mediaConn?.content) ? mediaConn.content : [];
  const hosts = hostNodes
    .filter((n: any) => n?.tag === "host" && n?.attrs?.hostname)
    .map((n: any) => String(n.attrs.hostname));

  if (!auth || hosts.length === 0) {
    throw new Error("No se pudo obtener media_conn desde WhatsApp.");
  }

  return { auth, hosts };
}

async function uploadNewsletterAudioRaw(
  sock: ExtendedWASocket,
  buffer: Buffer,
): Promise<RawUploadedMedia> {
  const fileSha256 = createHash("sha256").update(buffer).digest();
  const token = fileSha256.toString("base64url");
  const { auth, hosts } = await fetchMediaConn(sock);

  let lastErr = "Sin respuesta del CDN de canales";

  for (const hostname of hosts) {
    const uploadUrl = `https://${hostname}/newsletter/newsletter-audio/${token}?auth=${encodeURIComponent(auth)}&token=${token}`;
    try {
      const response = await fetch(uploadUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          Origin: "https://web.whatsapp.com",
        },
        body: new Uint8Array(buffer),
        signal: AbortSignal.timeout(30_000),
      });

      if (!response.ok) {
        lastErr = `CDN HTTP ${response.status}`;
        continue;
      }

      const data = (await response.json()) as {
        url?: string;
        direct_path?: string;
      };
      const directPath = String(data.direct_path || "").trim();
      const url = String(
        data.url || (directPath ? `https://mmg.whatsapp.net${directPath}` : ""),
      ).trim();

      if (directPath && url) {
        return {
          url,
          directPath,
          fileSha256,
          fileLength: buffer.length,
        };
      }
      lastErr = "El CDN no devolvió direct_path";
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }

  throw new Error(`Fallo subiendo audio al canal: ${lastErr}`);
}

function waitForChannelAck(
  sock: ExtendedWASocket,
  messageId: string,
  timeoutMs = 7000,
): Promise<AckCheckResult> {
  return new Promise((resolve) => {
    const wsAny = (sock as any).ws;
    if (!wsAny || typeof wsAny.on !== "function") {
      resolve({ accepted: false, error: "socket ws sin listener de ACK" });
      return;
    }

    const onAck = (node: any) => {
      if (node?.attrs?.id !== messageId) return;
      clearTimeout(timer);
      wsAny.off("CB:ack", onAck);
      const attrs = (node?.attrs || {}) as Record<string, unknown>;
      if (attrs.error) {
        resolve({ accepted: false, error: String(attrs.error) });
      } else {
        resolve({
          accepted: true,
          serverId: attrs.server_id ? String(attrs.server_id) : undefined,
        });
      }
    };

    const timer = setTimeout(() => {
      wsAny.off("CB:ack", onAck);
      resolve({ accepted: false, error: "timeout esperando ACK del canal" });
    }, timeoutMs);
    timer.unref?.();

    wsAny.on("CB:ack", onAck);
  });
}

async function sendVoiceNoteToChannel(
  sock: ExtendedWASocket,
  channelJid: string,
  pttBuffer: Buffer,
  seconds: number,
): Promise<{ ok: boolean; serverId?: string; error?: string }> {
  const uploaded = await uploadNewsletterAudioRaw(sock, pttBuffer);
  const waveform = generateMicWaveform(pttBuffer);
  const safeSeconds = Math.max(
    1,
    Math.min(DURACION_MAXIMA, Math.round(seconds || 1)),
  );

  const encoded = proto.Message.encode(
    proto.Message.fromObject({
      audioMessage: {
        url: uploaded.url,
        directPath: uploaded.directPath,
        fileSha256: uploaded.fileSha256,
        fileLength: uploaded.fileLength,
        mimetype: "audio/ogg; codecs=opus",
        ptt: true,
        seconds: safeSeconds,
        waveform,
      },
    }),
  ).finish();

  const messageId = `3EB0${randomBytes(9).toString("hex").toUpperCase()}`;
  const ackPromise = waitForChannelAck(sock, messageId, 7000);

  await (sock as any).sendNode({
    tag: "message",
    attrs: {
      id: messageId,
      to: channelJid,
      type: "media",
    },
    content: [
      {
        tag: "plaintext",
        attrs: { mediatype: "ptt" },
        content: Buffer.from(encoded),
      },
    ],
  });

  const ack = await ackPromise;
  if (!ack.accepted) {
    return { ok: false, error: ack.error || "Rechazado por el servidor" };
  }

  return { ok: true, serverId: ack.serverId };
}

export default {
  name: COMMAND_NAMES,
  command: COMMAND_NAMES,
  alias: COMMAND_NAMES,
  aliases: COMMAND_NAMES,
  category: "audio",
  description:
    "Envía el audio citado como nota de voz grabada de micrófono a un canal donde el bot o subbot sea admin.",
  cooldown: 0,

  async run(ctx: CommandContext) {
    const {
      sock,
      from,
      msg,
      text,
      args = [],
      usedPrefix,
      reply,
      react,
      isOwner,
      isCoOwner,
      isMod,
      isBotUser,
    } = ctx;

    const prefix = usedPrefix || ".";

    if (!isOwner && !isCoOwner && !isMod && !isBotUser) {
      void react("⛔").catch(() => undefined);
      return reply(
        `⛔ Solo el dueño, moderadores o la cuenta del bot/subbot pueden publicar audios en canales.`,
      );
    }

    const fullInput = String(text || args.join(" ") || "").trim();
    const forceReencode = /(?:^|\s)(?:--reencode|--mic)(?:\s|$)/i.test(
      fullInput,
    );
    const channelTarget = extractChannelTarget(fullInput);

    const quotedCtx = extractContextInfo(msg.message);
    const quotedRaw = quotedCtx?.quotedMessage;

    if (!quotedRaw || !channelTarget) {
      return reply(
        `╭〔 🎙️ ${fytBold("ENVIAR AUDIO COMO MICRÓFONO")} 〕⬣\n` +
          `┃ Responde a un *audio*, *nota de voz* o *archivo de audio* y adjunta el enlace del canal.\n` +
          `┃\n` +
          `┃ • *Uso:* \`${prefix}sendaudio https://whatsapp.com/channel/0029Va...\`\n` +
          `┃ • *Alias:* \`${prefix}enviaryupi <enlace o @newsletter>\`\n` +
          `┃ • *Forzar formato mic:* agrega \`--reencode\` si quieres re-codificarlo a Opus OGG.\n` +
          `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`,
      );
    }

    const { audioObj, docObj, videoObj } = extractAudioSource(quotedRaw);
    const activeMedia = audioObj || docObj || videoObj;
    const dlKind: "audio" | "document" | "video" | null = audioObj
      ? "audio"
      : docObj
        ? "document"
        : videoObj
          ? "video"
          : null;

    if (!activeMedia || !dlKind) {
      void react("❌").catch(() => undefined);
      return reply(
        `⚠️ El mensaje citado no contiene un audio válido. Responde a una nota de voz, audio o archivo de audio.`,
      );
    }

    void react("⏳").catch(() => undefined);

    try {
      const { admin, channelName, detectedRole } =
        await resolveAdminChannelSocket(sock, channelTarget);

      if (!admin) {
        void react("❌").catch(() => undefined);
        return reply(
          `╭〔 ⛔ ${fytBold("SIN PERMISOS EN EL CANAL")} 〕⬣\n` +
            `┃ • *Canal:* ${channelName}\n` +
            `┃ • *Rol detectado:* \`${detectedRole}\`\n` +
            `┃\n` +
            `┃ El bot o alguno de los subbots activos debe ser *Administrador* o *Propietario* del canal para publicar.\n` +
            `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`,
        );
      }

      const quotedKey: proto.IMessageKey = {
        remoteJid: quotedCtx?.remoteJid || from,
        id: quotedCtx?.stanzaId || msg.key.id || "0",
        participant: quotedCtx?.participant || undefined,
      };

      const rawBuffer = await downloadAudioBuffer(
        sock,
        activeMedia,
        dlKind,
        quotedKey,
      );

      const inputMime = String(activeMedia.mimetype || "audio/ogg");
      const rawSeconds = Number(activeMedia.seconds || 0);
      const alreadyOpus =
        !forceReencode &&
        dlKind !== "video" &&
        isOggOpusBuffer(rawBuffer, inputMime);

      const pttBuffer = alreadyOpus
        ? rawBuffer
        : await CONVERT_AUDIO_TO_OGG(
            rawBuffer,
            rawSeconds > 0
              ? Math.min(DURACION_MAXIMA, rawSeconds)
              : undefined,
          );

      const sendRes = await sendVoiceNoteToChannel(
        admin.sock,
        admin.jid,
        pttBuffer,
        rawSeconds > 0
          ? rawSeconds
          : Math.max(1, Math.round(pttBuffer.length / 6000)),
      );

      if (!sendRes.ok) {
        void react("❌").catch(() => undefined);
        return reply(
          `╭〔 ❌ ${fytBold("NO SE PUDO PUBLICAR EL AUDIO")} 〕⬣\n` +
            `┃ • *Canal:* ${admin.name}\n` +
            `┃ • *Motivo:* \`${sendRes.error || "Error desconocido"}\`\n` +
            `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`,
        );
      }

      void react("✅").catch(() => undefined);
      return reply(
        `╭〔 ✅ ${fytBold("NOTA DE VOZ PUBLICADA")} 〕⬣\n` +
          `┃ • *Canal:* ${admin.name}\n` +
          `┃ • *Formato:* ${alreadyOpus ? "Original OGG/Opus (micrófono)" : "Convertido a OGG/Opus (micrófono)"}\n` +
          `┃ • *Origen:* \`${inputMime}\`\n` +
          `┃ • *Post ID:* \`${sendRes.serverId || "OK"}\`\n` +
          `┃ • *Rol:* ${admin.role}\n` +
          `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`,
      );
    } catch (error: unknown) {
      void react("❌").catch(() => undefined);
      const message = error instanceof Error ? error.message : String(error);
      return reply(
        `╭〔 ❌ ${fytBold("ERROR AL ENVIAR AUDIO")} 〕⬣\n` +
          `┃ \`${message}\`\n` +
          `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`,
      );
    }
  },
};
