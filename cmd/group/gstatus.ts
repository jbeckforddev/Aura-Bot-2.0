import type { proto, AnyMessageContent, WAMessage } from "baileys";
import {
  areJidsSameUser,
  downloadMediaMessage,
  normalizeMessageContent,
} from "baileys";
import { setDefaultResultOrder } from "node:dns";
import { createHash } from "node:crypto";
import { LRUCache } from "lru-cache";
import type { CommandContext } from "../../types/commands.d.ts";
import { fytBold } from "../../core/socketText.ts";
import { t } from "../../src/langs/index.ts";
import { CONVERT_AUDIO_TO_OGG } from "../../utils/converter.ts";

const DEFAULT_STATUS_BACKGROUND = "#ff0000";

const COLOR_PALETTE: Record<string, string> = {
  rojo: "#F44336",
  red: "#F44336",
  azul: "#2196F3",
  blue: "#2196F3",
  azuloscuro: "#0D47A1",
  darkblue: "#0D47A1",
  celeste: "#03A9F4",
  sky: "#03A9F4",
  cian: "#00BCD4",
  cyan: "#00BCD4",
  turquesa: "#009688",
  teal: "#009688",
  verde: "#25D366",
  green: "#25D366",
  verdeoscuro: "#1B5E20",
  darkgreen: "#1B5E20",
  lima: "#8BC34A",
  lime: "#8BC34A",
  menta: "#26A69A",
  mint: "#26A69A",
  morado: "#9C27B0",
  purple: "#9C27B0",
  violeta: "#673AB7",
  violet: "#673AB7",
  lila: "#AB47BC",
  lavanda: "#7E57C2",
  indigo: "#3F51B5",
  rosa: "#E91E63",
  pink: "#E91E63",
  fucsia: "#D81B60",
  magenta: "#C2185B",
  coral: "#FF7043",
  naranja: "#FF5722",
  orange: "#FF5722",
  amarillo: "#FFC107",
  yellow: "#FFC107",
  dorado: "#FFB300",
  gold: "#FFB300",
  vino: "#880E4F",
  wine: "#880E4F",
  cafe: "#795548",
  marron: "#795548",
  brown: "#795548",
  gris: "#607D8B",
  gray: "#607D8B",
  plata: "#9E9E9E",
  silver: "#9E9E9E",
  negro: "#212121",
  black: "#212121",
  blanco: "#FFFFFF",
  white: "#FFFFFF",
  neon: "#00E676",
};

const RANDOM_COLORS = [
  "#F44336",
  "#E91E63",
  "#9C27B0",
  "#673AB7",
  "#3F51B5",
  "#2196F3",
  "#00BCD4",
  "#009688",
  "#25D366",
  "#FF9800",
  "#FF5722",
  "#795548",
  "#607D8B",
  "#212121",
];

const GROUP_STATUS_MEDIA = [
  "imageMessage",
  "videoMessage",
  "ptvMessage",
  "audioMessage",
  "documentMessage",
  "stickerMessage",
] as const;

function resolveColorToken(rawColor: string): string | null {
  const clean = rawColor.trim().toLowerCase();
  if (!clean) return null;

  if (clean === "random" || clean === "aleatorio" || clean === "azar") {
    return RANDOM_COLORS[Math.floor(Math.random() * RANDOM_COLORS.length)];
  }

  if (COLOR_PALETTE[clean]) {
    return COLOR_PALETTE[clean];
  }

  const normalizedNoAccents = clean
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  if (COLOR_PALETTE[normalizedNoAccents]) {
    return COLOR_PALETTE[normalizedNoAccents];
  }

  if (/^#?(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(clean)) {
    const hex = clean.replace(/^#/, "");
    const expanded =
      hex.length === 3
        ? [...hex].map((d) => `${d}${d}`).join("")
        : hex;
    return `#${expanded.toUpperCase()}`;
  }

  return null;
}

function parseStatusInput(
  input: string,
  hasTargetContext: boolean,
): { backgroundColor: string; text: string; hasExplicitColor: boolean } {
  let working = input.trim();
  let explicitColor: string | null = null;

  const flagMatch = working.match(/^(?:-c|--color)\s+(\S+)(?:\s+([\s\S]*))?$/i);
  if (flagMatch) {
    const resolved = resolveColorToken(flagMatch[1]);
    if (!resolved) {
      throw new Error(
        `Color inválido "${flagMatch[1]}". Usa un nombre (rojo, azul, morado, verde, random) o código hexadecimal (#123456).`,
      );
    }
    explicitColor = resolved;
    working = (flagMatch[2] || "").trim();
    return {
      backgroundColor: explicitColor,
      text: working,
      hasExplicitColor: true,
    };
  }

  const separatorIndex = working.indexOf("|");
  if (separatorIndex !== -1) {
    const colorCandidate = working.slice(0, separatorIndex).trim();
    const textPart = working.slice(separatorIndex + 1).trim();

    if (colorCandidate) {
      const resolved = resolveColorToken(colorCandidate);
      if (!resolved) {
        throw new Error(
          `Color inválido "${colorCandidate}". Usa un nombre (rojo, azul, morado, verde, random) o código hexadecimal (#123456).`,
        );
      }
      explicitColor = resolved;
    }

    return {
      backgroundColor: explicitColor || DEFAULT_STATUS_BACKGROUND,
      text: textPart,
      hasExplicitColor: Boolean(explicitColor),
    };
  }

  if (working && !/\s/.test(working)) {
    const singleTokenColor = resolveColorToken(working);
    if (singleTokenColor && (hasTargetContext || working.startsWith("#"))) {
      return {
        backgroundColor: singleTokenColor,
        text: "",
        hasExplicitColor: true,
      };
    }
  }

  return {
    backgroundColor: DEFAULT_STATUS_BACKGROUND,
    text: working,
    hasExplicitColor: false,
  };
}

function replaceMediaCaption(message: proto.IMessage, caption: string) {
  const copy = { ...message };
  if (copy.imageMessage) {
    copy.imageMessage = { ...copy.imageMessage, caption };
  } else if (copy.videoMessage) {
    copy.videoMessage = { ...copy.videoMessage, caption };
  } else if (copy.ptvMessage) {
    copy.ptvMessage = { ...copy.ptvMessage, caption };
  } else if (copy.documentMessage) {
    copy.documentMessage = { ...copy.documentMessage, caption };
  }
  return copy;
}

function extractContextInfo(message: proto.IMessage | null | undefined) {
  if (!message) return undefined;
  return (
    message.extendedTextMessage?.contextInfo ||
    message.imageMessage?.contextInfo ||
    message.videoMessage?.contextInfo ||
    message.ptvMessage?.contextInfo ||
    message.documentMessage?.contextInfo ||
    message.audioMessage?.contextInfo ||
    message.stickerMessage?.contextInfo ||
    undefined
  );
}

function isParticipantSelf(
  participant: string | null | undefined,
  sock: CommandContext["sock"],
): boolean {
  if (!participant) return false;
  const botId = sock.user?.id;
  const botLid = (sock.user as { lid?: string } | undefined)?.lid;
  return Boolean(
    (botId && areJidsSameUser(participant, botId)) ||
      (botLid && areJidsSameUser(participant, botLid)),
  );
}

async function downloadAudioForStatus(
  message: WAMessage,
  sock: CommandContext["sock"],
): Promise<Buffer> {
  setDefaultResultOrder("ipv4first");

  return downloadMediaMessage(
    message,
    "buffer",
    {},
    {
      logger: console as unknown as Parameters<
        typeof downloadMediaMessage
      >[3]["logger"],
      reuploadRequest: sock.updateMediaMessage as (
        mediaMessage: WAMessage,
      ) => Promise<WAMessage>,
    },
  );
}


/** Channels carry normal newsletter publications, never groupStatus wrappers. */
const CHANNEL_STATUS_ALIASES = new Set(["swgc", "gstatus", "statusgrupo"]);
const channelStatusSeen = new LRUCache<string, true>({ max: 5000, ttl: 10 * 60 * 1000 });
const CHANNEL_MEDIA_LIMIT = 64 * 1024 * 1024;

function channelCommand(body: string, prefixes: readonly string[]) {
  const prefix = [...new Set(prefixes.filter(Boolean))]
    .sort((a, b) => b.length - a.length)
    .find((p) => body.startsWith(p));
  if (!prefix) return null;
  const rest = body.slice(prefix.length).trimStart();
  const name = rest.split(/\s+/)[0]?.toLowerCase();
  if (!CHANNEL_STATUS_ALIASES.has(name)) return null;
  return { name, text: rest.slice(name.length).trim() };
}

function channelBody(message: proto.IMessage | null | undefined): string {
  return message?.conversation || message?.extendedTextMessage?.text ||
    message?.imageMessage?.caption || message?.videoMessage?.caption ||
    message?.documentMessage?.caption || message?.ptvMessage?.caption || "";
}

function channelCaption(text: string): string {
  // A newsletter has no native status background. Consume explicit color
  // syntax, but preserve ordinary text containing a vertical bar.
  if (/^(?:-c|--color)\s/i.test(text) ||
      (text.includes("|") && resolveColorToken(text.split("|")[0]))) {
    return parseStatusInput(text, false).text;
  }
  return text;
}

async function downloadChannelMedia(
  source: WAMessage,
  media: { mediaKey?: Uint8Array | null; url?: string | null; directPath?: string | null; fileSha256?: Uint8Array | string | null },
): Promise<Buffer> {
  // Newsletter uploads are raw media and do not always include a media key.
  if (media.mediaKey?.length) {
    const stream = await downloadMediaMessage(source, "stream", {});
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for await (const chunk of stream) {
        const data = Buffer.from(chunk);
        total += data.length;
        if (total > CHANNEL_MEDIA_LIMIT) throw new Error("Medio superior a 64 MiB.");
        chunks.push(data);
      }
    } finally {
      stream.destroy();
    }
    if (!total) throw new Error("Medio vacío.");
    return Buffer.concat(chunks);
  }
  const url = media.directPath?.startsWith("/") && !media.directPath.startsWith("//")
    ? new URL(media.directPath, "https://mmg.whatsapp.net")
    : media.url ? new URL(media.url) : null;
  if (!url || url.protocol !== "https:" || url.username || url.password ||
      url.port || !(url.hostname === "whatsapp.net" || url.hostname.endsWith(".whatsapp.net"))) {
    throw new Error("URL de medio del canal no válida.");
  }
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
    headers: { Origin: "https://web.whatsapp.com" },
  });
  if (!response.ok || !response.body) throw new Error("No se pudo descargar el medio del canal.");
  if (Number(response.headers.get("content-length")) > CHANNEL_MEDIA_LIMIT) {
    await response.body.cancel();
    throw new Error("Medio superior a 64 MiB.");
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > CHANNEL_MEDIA_LIMIT) throw new Error("Medio superior a 64 MiB.");
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const data = Buffer.concat(chunks);
  if (!data.length) throw new Error("Medio vacío.");
  if (media.fileSha256?.length &&
      !createHash("sha256").update(data).digest().equals((typeof media.fileSha256 === "string" ? Buffer.from(media.fileSha256, "base64") : Buffer.from(media.fileSha256)))) {
    throw new Error("El hash del medio del canal no coincide.");
  }
  return data;
}

async function publishChannelStatus(
  sock: CommandContext["sock"],
  msg: proto.IWebMessageInfo,
  jid: string,
  input: string,
  prefixes: readonly string[],
) {
  const current = normalizeMessageContent(msg.message);
  const directType = GROUP_STATUS_MEDIA.find((type) => current?.[type]);
  const quotedCtx = extractContextInfo(current);
  const quoted = normalizeMessageContent(quotedCtx?.quotedMessage);
  const selected = directType ? current : quoted;
  const type = directType || GROUP_STATUS_MEDIA.find((key) => selected?.[key]);
  const explicitText = channelCaption(input);
  const text = explicitText || (!directType && selected ? channelBody(selected) : "");
  // Do not publish commands that could trigger a recursive newsletter echo.
  if (channelCommand(text, prefixes)) throw new Error("No se permite republicar otro comando gstatus.");
  let content: AnyMessageContent;
  if (type && selected) {
    const media = selected[type]!;
    if (!directType && !quotedCtx?.stanzaId) throw new Error("Medio citado sin identificador.");
    const source = {
      ...(directType ? msg : { key: {
        remoteJid: quotedCtx?.remoteJid || jid,
        id: quotedCtx?.stanzaId,
        participant: quotedCtx?.participant,
        fromMe: isParticipantSelf(quotedCtx?.participant, sock),
      } }),
      message: type === "ptvMessage" ? { videoMessage: selected.ptvMessage } : selected,
    } as WAMessage;
    const data = await downloadChannelMedia(source, media);
    const mime = media.mimetype || undefined;
    if (type === "imageMessage") content = { image: data, caption: text };
    else if (type === "videoMessage" || type === "ptvMessage") content = { video: data, caption: text, mimetype: mime || "video/mp4" };
    else if (type === "audioMessage" || (type === "documentMessage" && mime?.startsWith("audio/"))) {
      content = { audio: await CONVERT_AUDIO_TO_OGG(data), mimetype: "audio/ogg; codecs=opus", ptt: false };
    } else if (type === "stickerMessage") content = { sticker: data };
    else content = { document: data, mimetype: mime || "application/octet-stream", fileName: selected.documentMessage?.fileName || "archivo", caption: text };
  } else {
    if (!text) throw new Error("Escribe un texto o adjunta una imagen, video o medio.");
    content = { text };
  }
  // The SDK uses raw newsletter uploads and plaintext relay for @newsletter.
  // No groupStatus, no forwarding of encrypted group-media references.
  const sent = await sock.sendMessage(jid, content);
  if (!sent) throw new Error("Baileys no devolvió la publicación.");
  return sent;
}

/** Restricted channel-only dispatch; no channel JID is ever treated as a user. */
export async function handleChannelStatus(
  sock: CommandContext["sock"],
  msg: proto.IWebMessageInfo,
  prefixes: readonly string[],
  enabled: (name: string) => boolean = () => true,
): Promise<void> {
  const jid = msg.key?.remoteJid;
  if (!jid?.endsWith("@newsletter") || !msg.key?.id) return;
  const timestamp = Number(msg.messageTimestamp || 0);
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(timestamp) || timestamp < now - 120 || timestamp > now + 30) return;
  const body = channelBody(normalizeMessageContent(msg.message));
  const command = channelCommand(body, prefixes);
  if (!command || !enabled(command.name)) return;
  const key = `${jid}:${msg.key.id}`;
  const serverId = (msg.key as { server_id?: string | number }).server_id;
  const serverKey = serverId ? `${jid}:${serverId}` : key;
  if (channelStatusSeen.has(key) || channelStatusSeen.has(serverKey)) return;
  try {
    // Newsletter author IDs can be absent. Only channel admins can post,
    // and this socket must itself have ADMIN/OWNER membership.
    const meta = await sock.newsletterMetadata("jid", jid) as unknown as {
      viewer_metadata?: { role?: string };
      thread_metadata?: { viewer_metadata?: { role?: string } };
      role?: string;
    } | null;
    const role = String(meta?.viewer_metadata?.role ||
      meta?.thread_metadata?.viewer_metadata?.role || meta?.role || "").toUpperCase();
    if (role !== "ADMIN" && role !== "OWNER") return;
    // Claim after the permission check so a follower socket cannot block an admin.
    if (channelStatusSeen.has(key) || channelStatusSeen.has(serverKey)) return;
    channelStatusSeen.set(key, true);
    channelStatusSeen.set(serverKey, true);
    await publishChannelStatus(sock, msg, jid, command.text, prefixes);
    // No public success message; SDK return alone is not a server ACK.
  } catch (error) {
    console.error("[gstatus:channel]", jid, error);
  }
}

export default {
  name: ["swgc", "gstatus", "statusgrupo"],
  description: "Publica un estado de grupo o una actualización en el canal actual.",
  category: "group",
  adminOnly: false,
  groupOnly: true,
  async run(ctx: CommandContext) {
    const { sock, from, msg, args } = ctx;
    const remoteJid = from;

    await sock.sendMessage(remoteJid, {
      react: { text: "⏳", key: msg.key },
    });

    const joinSeparator = t("cmd_text_b858cb28") || " ";
    const inputContent = args.join(joinSeparator).trim();

    try {
      const currentMessage = normalizeMessageContent(msg.message);
      const directMediaType = GROUP_STATUS_MEDIA.find(
        (type) => currentMessage?.[type],
      );

      const quotedCtx = extractContextInfo(currentMessage);
      const quotedMsg = normalizeMessageContent(quotedCtx?.quotedMessage);
      const quotedMediaType = GROUP_STATUS_MEDIA.find(
        (type) => quotedMsg?.[type],
      );

      const hasTargetContext = Boolean(quotedMsg || directMediaType);
      const {
        backgroundColor,
        text: parsedText,
      } = parseStatusInput(inputContent, hasTargetContext);

      if (directMediaType && currentMessage) {
        const directAudio =
          currentMessage.audioMessage ||
          (currentMessage.documentMessage?.mimetype?.startsWith("audio/")
            ? currentMessage.documentMessage
            : undefined);

        if (directAudio) {
          const audioBuffer = await downloadAudioForStatus(msg, sock);
          const playableAudio = await CONVERT_AUDIO_TO_OGG(audioBuffer);
          await sock.sendMessage(
            remoteJid,
            {
              audio: playableAudio,
              mimetype: "audio/ogg; codecs=opus",
              ptt: false,
              groupStatus: true,
            } as any,
            { backgroundColor },
          );
        } else {
          const messageToForward: WAMessage = {
            ...msg,
            message: replaceMediaCaption(currentMessage, parsedText),
          };
          const forwardContent = {
            forward: messageToForward,
            groupStatus: true,
          } as Extract<AnyMessageContent, { forward: WAMessage }> & {
            groupStatus: true,
          };
          await sock.sendMessage(remoteJid, forwardContent, {
            backgroundColor,
          });
        }
      } else if (quotedMsg) {
        if (quotedMediaType) {
          if (!quotedCtx?.stanzaId) {
            throw new Error("No se pudo identificar el medio citado.");
          }

          const quotedMessage = {
            key: {
              remoteJid: quotedCtx.remoteJid || remoteJid,
              id: quotedCtx.stanzaId,
              participant: quotedCtx.participant || undefined,
              fromMe: isParticipantSelf(quotedCtx.participant, sock),
            },
            message: quotedMsg,
          } as unknown as WAMessage;

          const quotedAudio =
            quotedMsg.audioMessage ||
            (quotedMsg.documentMessage?.mimetype?.startsWith("audio/")
              ? quotedMsg.documentMessage
              : undefined);

          if (quotedAudio) {
            const audioBuffer = await downloadAudioForStatus(
              quotedMessage,
              sock,
            );
            const playableAudio = await CONVERT_AUDIO_TO_OGG(audioBuffer);
            await sock.sendMessage(
              remoteJid,
              {
                audio: playableAudio,
                mimetype: "audio/ogg; codecs=opus",
                ptt: false,
                groupStatus: true,
              } as any,
              { backgroundColor },
            );
          } else {
            const messageToForward: WAMessage = {
              ...quotedMessage,
              message: parsedText
                ? replaceMediaCaption(quotedMsg, parsedText)
                : quotedMsg,
            };
            const forwardContent = {
              forward: messageToForward,
              groupStatus: true,
            } as Extract<AnyMessageContent, { forward: WAMessage }> & {
              groupStatus: true,
            };
            await sock.sendMessage(remoteJid, forwardContent, {
              backgroundColor,
            });
          }

          if (parsedText && (quotedAudio || quotedMsg.stickerMessage)) {
            await sock.sendMessage(
              remoteJid,
              { text: parsedText, groupStatus: true } as any,
              { backgroundColor },
            );
          }
        } else {
          const quotedText = (
            quotedMsg.conversation ||
            quotedMsg.extendedTextMessage?.text ||
            ""
          ).trim();

          const statusText = parsedText || quotedText;

          if (!statusText) {
            await sock.sendMessage(remoteJid, {
              react: { text: "❌", key: msg.key },
            });
            return await ctx.reply({
              text: t("cmd_value0_value1_el_mensaje_citad_e8b4deba", {
                value0: fytBold(t("cmd_aura_reed_95dcfb15")),
                value1: fytBold(t("cmd_error_de_estado_bb05d222")),
                value2: fytBold(t("cmd_system_alert_780bb6b6")),
              }),
            });
          }

          await sock.sendMessage(
            remoteJid,
            { text: statusText, groupStatus: true } as any,
            { backgroundColor },
          );
        }
      } else {
        if (!parsedText) {
          await sock.sendMessage(remoteJid, {
            react: { text: "❌", key: msg.key },
          });
          return await ctx.reply({
            text: t("cmd_value0_value1_ingresa_un_texto_2ac2de6e", {
              value0: fytBold(t("cmd_aura_reed_95dcfb15")),
              value1: fytBold(t("cmd_error_de_estado_bb05d222")),
              value2: fytBold(t("cmd_system_alert_780bb6b6")),
            }),
          });
        }

        await sock.sendMessage(
          remoteJid,
          { text: parsedText, groupStatus: true } as any,
          { backgroundColor },
        );
      }

      await sock.sendMessage(remoteJid, {
        react: { text: "✅", key: msg.key },
      });

      return await ctx.reply({
        text: t("cmd_value0_value1_el_estado_se_ha__e8493537", {
          value0: fytBold(t("cmd_aura_reed_95dcfb15")),
          value1: fytBold(t("cmd_estado_publicado_38971c44")),
          value2: fytBold(t("cmd_system_info_1a78a0cb")),
        }),
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("[gstatus]", error);
      await sock.sendMessage(remoteJid, {
        react: { text: "❌", key: msg.key },
      });

      return await ctx.reply({
        text: t("cmd_value0_value1_value2_value3_81a9f89e", {
          value0: fytBold(t("cmd_aura_reed_95dcfb15")),
          value1: fytBold(t("cmd_error_de_sistema_5c013aab")),
          value2: message,
          value3: fytBold(t("cmd_system_alert_780bb6b6")),
        }),
      });
    }
  },
};
