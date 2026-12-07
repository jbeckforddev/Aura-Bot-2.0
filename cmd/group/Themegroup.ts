import type { WAMessage, proto as ProtoType } from "baileys";
import {
  areJidsSameUser,
  downloadMediaMessage,
  downloadContentFromMessage,
  generateWAMessageFromContent,
  normalizeMessageContent,
  proto,
} from "baileys";
import type { CommandContext } from "../../types/commands.d.ts";
import { fytBold } from "../../core/socketText.ts";
import { lookup } from "node:dns/promises";
import { get } from "node:https";
import { isIP } from "node:net";

let solidColorPatched = false;

function patchSolidColorProto() {
  if (solidColorPatched) return;
  const p = proto as any;
  const ctor = p?.Message?.ChatSolidColorWallpaper;
  if (!ctor || typeof ctor.encode !== "function") return;

  const origEncode = ctor.encode.bind(ctor);

  ctor.fromObject = (d: Record<string, any>) => {
    if (!d || typeof d !== "object") return {};
    return {
      backgroundLightArgb: d.backgroundLightArgb,
      backgroundDarkArgb: d.backgroundDarkArgb,
      isDoodleEnabled: d.isDoodleEnabled,
      doodleLightArgb: d.doodleLightArgb,
      doodleDarkArgb: d.doodleDarkArgb,
    };
  };

  ctor.create = (d: Record<string, any>) => ctor.fromObject(d);

  ctor.encode = (m: Record<string, any>, w?: any) => {
    const writer = w || origEncode({});
    if (m.backgroundLightArgb != null) {
      writer.uint32(13).fixed32(m.backgroundLightArgb >>> 0);
    }
    if (m.backgroundDarkArgb != null) {
      writer.uint32(21).fixed32(m.backgroundDarkArgb >>> 0);
    }
    if (m.isDoodleEnabled != null) {
      writer.uint32(24).bool(Boolean(m.isDoodleEnabled));
    }
    if (m.doodleLightArgb != null) {
      writer.uint32(37).fixed32(m.doodleLightArgb >>> 0);
    }
    if (m.doodleDarkArgb != null) {
      writer.uint32(45).fixed32(m.doodleDarkArgb >>> 0);
    }
    return writer;
  };

  solidColorPatched = true;
}

patchSolidColorProto();

const COLORES: Record<string, string> = {
  rojo: "#F44336",
  red: "#F44336",
  azul: "#2196F3",
  blue: "#2196F3",
  azuloscuro: "#0D47A1",
  celeste: "#03A9F4",
  cian: "#00BCD4",
  cyan: "#00BCD4",
  turquesa: "#009688",
  verde: "#25D366",
  green: "#25D366",
  verdeoscuro: "#1B5E20",
  morado: "#9C27B0",
  purpura: "#9C27B0",
  purple: "#9C27B0",
  violeta: "#673AB7",
  indigo: "#3F51B5",
  rosa: "#E91E63",
  pink: "#E91E63",
  naranja: "#FF5722",
  orange: "#FF5722",
  amarillo: "#FFC107",
  yellow: "#FFC107",
  dorado: "#FFB300",
  vino: "#880E4F",
  cafe: "#795548",
  gris: "#607D8B",
  negro: "#121212",
  black: "#121212",
  blanco: "#FFFFFF",
  white: "#FFFFFF",
};

const RANDOM_HEX = Object.values(COLORES);

// Bubble scheme IDs are distinct from custom wallpaper RGB values.
const BUBBLE_SCHEMES: Record<string, string> = {
  azul: "Royal-Blue", blue: "Royal-Blue", royalblue: "Royal-Blue",
  "royal-blue": "Royal-Blue", azuloscuro: "Dark-Cerulean",
  celeste: "Sky-Blue", cian: "Merino-Teal", cyan: "Merino-Teal", turquesa: "Merino-Teal",
  rojo: "Red", red: "Red", crimson: "Red",
  verde: "WhatsApp-Green", green: "WhatsApp-Green", verdeoscuro: "Charcoal-Green",
  emerald: "Emerald", esmeralda: "Emerald",
  morado: "Tyrian-Purple", purpura: "Tyrian-Purple", purple: "Tyrian-Purple",
  violeta: "Tyrian-Purple", violet: "Tyrian-Purple", indigo: "Pearl-Indigo",
  rosa: "Pink", pink: "Pink", rose: "Pink",
  naranja: "Sunset-Orange", orange: "Sunset-Orange", sunset: "Sunset-Orange",
  amarillo: "Warm-Yellow", yellow: "Warm-Yellow", dorado: "Warm-Yellow",
  vino: "Persian-Plum", cafe: "Brown", gris: "Dune-Mono",
  negro: "Default-Mono", black: "Default-Mono", graphite: "Default-Mono",
  blanco: "Cream", white: "Cream",
};
const SCHEME_IDS = [
  "Default", "WhatsApp-Green", "Pearl-Indigo", "Tyrian-Purple", "Sunset-Orange",
  "Merino-Teal", "Royal-Blue", "Dark-Cerulean", "Charcoal-Green", "Persian-Plum",
  "Dune-Mono", "Default-Blue", "Default-Mono", "Sky-Blue", "Brown", "Cream",
  "Emerald", "Lemon", "Lime", "Pink", "Red", "Sunrise-Orange", "Warm-Yellow",
];

function schemeKey(raw: string): string {
  return raw.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function findBubbleScheme(raw: string): string | undefined {
  const [base, ...variants] = raw.trim().split("@");
  const key = schemeKey(base);
  const mapped = BUBBLE_SCHEMES[key] || SCHEME_IDS.find(id => id.toLowerCase() === key);
  if (!mapped) return undefined;
  if (!variants.length) return mapped;
  const suffix = variants.map(v => {
    const k = v.toLowerCase();
    return k === "minimal" ? "Minimal" : k === "tonal" ? "Tonal" : "";
  });
  if (suffix.some(v => !v) || suffix.length > 2) return undefined;
  return [mapped, ...suffix].join("@");
}

function resolveRgbHex(token: string): string | null {
  const clean = token
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  if (!clean) return null;
  if (clean === "random" || clean === "aleatorio") {
    return RANDOM_HEX[Math.floor(Math.random() * RANDOM_HEX.length)];
  }
  if (COLORES[clean]) return COLORES[clean];

  const m = clean.match(/^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
  if (!m) return null;
  let hex = m[1].toUpperCase();
  if (hex.length === 3) {
    hex = [...hex].map((c) => `${c}${c}`).join("");
  } else if (hex.length === 8) {
    hex = hex.slice(2);
  }
  return `#${hex}`;
}

function rgbHexToArgbUint32(rgbHex: string, alpha = 255): number {
  const clean = rgbHex.replace(/^#/, "");
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return (((alpha & 0xff) << 24) | ((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff)) >>> 0;
}

function shiftArgbUint32(rgbHex: string, factor: number, alpha = 255): number {
  const clean = rgbHex.replace(/^#/, "");
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const r = clamp(parseInt(clean.slice(0, 2), 16) * factor);
  const g = clamp(parseInt(clean.slice(2, 4), 16) * factor);
  const b = clamp(parseInt(clean.slice(4, 6), 16) * factor);
  return (((alpha & 0xff) << 24) | ((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff)) >>> 0;
}

function normalizeColorScheme(raw: string): string {
  const scheme = findBubbleScheme(raw);
  if (!scheme) throw new Error("Tema de burbujas no reconocido.");
  return scheme;
}

function extractContextInfo(message: ProtoType.IMessage | null | undefined) {
  if (!message) return undefined;
  return (
    message.extendedTextMessage?.contextInfo ||
    message.imageMessage?.contextInfo ||
    message.documentMessage?.contextInfo ||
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

function extractTargetImage(
  msg: WAMessage,
  remoteJid: string,
  sock: CommandContext["sock"],
): WAMessage | null {
  const current = normalizeMessageContent(msg.message);
  if (current?.imageMessage) {
    return { ...msg, message: { imageMessage: current.imageMessage } };
  }

  const ctx = extractContextInfo(current);
  const quoted = normalizeMessageContent(ctx?.quotedMessage);
  if (!quoted?.imageMessage || !ctx?.stanzaId) return null;
  if (ctx.remoteJid && ctx.remoteJid !== remoteJid) {
    throw new Error("Responde a una imagen del mismo grupo.");
  }
  if (quoted.imageMessage.viewOnce) {
    throw new Error("Usa una imagen normal, no de visualización única.");
  }

  const participant = ctx.participant || undefined;
  return {
    key: {
      remoteJid,
      id: ctx.stanzaId,
      participant,
      fromMe: isParticipantSelf(participant, sock),
    },
    message: { imageMessage: quoted.imageMessage },
  } as WAMessage;
}

function sameBytes(a: Uint8Array | null | undefined, b: Uint8Array | null | undefined): boolean {
  return Boolean(a?.length && b?.length && Buffer.from(a).equals(Buffer.from(b)));
}

async function downloadTargetWallpaper(target: WAMessage, sock: CommandContext["sock"]): Promise<Buffer> {
  const quoted = target.message?.imageMessage;
  if (!quoted) throw new Error("No se encontró la imagen.");
  const lookup = (sock as CommandContext["sock"] & {
    getCachedMessage?: (key: WAMessage["key"]) => Promise<ProtoType.IMessage | undefined>;
  }).getCachedMessage;

  let original = quoted;
  if (typeof lookup === "function") {
    const cached = normalizeMessageContent(await lookup(target.key))?.imageMessage;
    // Existing stores are keyed by message ID. Only trust the original
    // when its cryptographic media identity matches the quoted payload.
    if (cached && !cached.viewOnce && (
      sameBytes(quoted.mediaKey, cached.mediaKey) ||
      sameBytes(quoted.fileSha256, cached.fileSha256) ||
      sameBytes(quoted.fileEncSha256, cached.fileEncSha256)
    )) {
      original = { ...quoted, ...cached };
    }
  }
  if (!original.mediaKey?.length) {
    throw new Error("La cita no incluye la clave de la foto original. Reenvía la imagen al grupo y vuelve a intentarlo.");
  }

  const normalized: WAMessage = {
    ...target,
    message: { imageMessage: { ...original, url: original.url ?? null } },
  };

  // downloadMediaMessage checks for a URL property even for directPath-only
  // quotes. Direct download also handles these without altering the sender.
  let stream;
  try {
    stream = await downloadContentFromMessage(original, "image", {
      options: { signal: AbortSignal.timeout(20_000) },
    });
  } catch {
    stream = await downloadMediaMessage(
      normalized, "stream", { options: { signal: AbortSignal.timeout(20_000) } },
      { logger: sock.logger, reuploadRequest: m => sock.updateMediaMessage(m) },
    );
  }
  try {
    return await collectWallpaper(stream);
  } finally {
    stream.destroy();
  }
}

const MAX_WALLPAPER_BYTES = 8 * 1024 * 1024;

function isPublicIpv4(address: string): boolean {
  if (isIP(address) !== 4) return false;
  const [a, b, c] = address.split(".").map(Number);
  return !(
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

async function collectWallpaper(stream: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size > MAX_WALLPAPER_BYTES) throw new Error("La imagen supera los 8 MB.");
    chunks.push(Buffer.from(chunk));
  }
  const image = Buffer.concat(chunks, size);
  const jpeg = image.length >= 3 && image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff;
  const png = image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const webp = image.toString("ascii", 0, 4) === "RIFF" && image.toString("ascii", 8, 12) === "WEBP";
  if (!jpeg && !png && !webp) throw new Error("Usa una imagen JPG, PNG o WebP válida.");
  return image;
}

// Resolve once and connect to the verified IP, keeping the original TLS
// hostname. Revalidate every redirect to avoid private-network requests.
async function downloadWallpaperUrl(raw: string, signal = AbortSignal.timeout(20_000), redirects = 0): Promise<Buffer> {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password ||
      (url.port && url.port !== "443") || isIP(url.hostname) ||
      !url.hostname.includes(".")) {
    throw new Error("Usa una URL HTTPS pública y directa a una imagen.");
  }
  if (redirects > 3) throw new Error("Demasiadas redirecciones.");
  signal.throwIfAborted();
  const { address } = await lookup(url.hostname, { family: 4 });
  if (!isPublicIpv4(address)) throw new Error("La URL no apunta a una dirección pública.");
  signal.throwIfAborted();
  const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
    get({
      protocol: "https:",
      hostname: address,
      servername: url.hostname,
      port: 443,
      path: url.pathname + url.search,
      headers: { Host: url.host, Accept: "image/*" },
      agent: false,
      signal,
    }, resolve).once("error", reject);
  });
  try {
    const status = response.statusCode ?? 0;
    if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
      response.destroy();
      return await downloadWallpaperUrl(new URL(response.headers.location, url).href, signal, redirects + 1);
    }
    if (status !== 200) throw new Error(`No se pudo descargar la imagen (HTTP ${status}).`);
    if (Number(response.headers["content-length"]) > MAX_WALLPAPER_BYTES) {
      throw new Error("La imagen supera los 8 MB.");
    }
    return await collectWallpaper(response);
  } finally {
    response.destroy();
  }
}

function resolveWallpaperColor(raw: string): string | undefined {
  if (!raw.trim()) return undefined;
  return normalizeColorScheme(raw);
}

async function relayChatTheme(
  sock: CommandContext["sock"],
  jid: string,
  chatThemeSetting: Record<string, any>,
) {
  patchSolidColorProto();
  const p = proto as any;
  const typeEnum = p?.Message?.ProtocolMessage?.Type?.CHAT_THEME_SETTING ?? 34;

  const protocolMessage: Record<string, any> = {
    type: typeEnum,
    chatThemeSetting: {
      settingTimestampMs: Date.now(),
      ...chatThemeSetting,
    },
  };

  const waMessage = generateWAMessageFromContent(
    jid,
    {
      protocolMessage,
    } as any,
    {
      userJid: sock.user?.id || jid,
    },
  );

  await sock.relayMessage(jid, waMessage.message!, {
    messageId: waMessage.key.id!,
    additionalAttributes: { type: "media" },
  });
}

export default {
  name: ["fondo", "tema", "wallpaper", "chattheme", "setfondo"],
  get command() {
    return this.name;
  },
  get alias() {
    return this.name;
  },
  get aliases() {
    return this.name;
  },
  description: "Cambia el fondo de pantalla y tema del chat sincronizado para todos.",
  category: "group",
  adminOnly: false,
  botAdmin: true,
  groupOnly: true,

  async run(ctx: CommandContext) {
    const { sock, from, msg, args = [], usedPrefix } = ctx;
    const prefix = usedPrefix || ".";
    const sub = (args[0] || "").toLowerCase();

    try {
      await sock.sendMessage(from, {
        react: { text: "⏳", key: msg.key },
      });

      const targetImage = extractTargetImage(msg, from, sock);

      const raw = args.join(" ").trim();
      const urlInput = /^https?:\/\//i.test(raw);
      const controls = ["tema", "theme", "animado", "live", "reset", "clear", "quitar", "default", "predeterminado"];

      if (urlInput || (targetImage && !controls.includes(sub))) {
        let url: string | undefined;
        let colorArgs: string[];
        if (urlInput) {
          const parts = raw.split("|");
          if (parts.length > 2) throw new Error(`Usa ${prefix}tema URL|color.`);
          url = parts[0].trim();
          colorArgs = (parts[1] || "").trim().split(/\s+/).filter(Boolean);
        } else {
          colorArgs = raw.replace(/^\|\s*/, "").split(/\s+/).filter(Boolean);
        }

        const dimArg = colorArgs.find((a) => /^(?:0(?:\.\d+)?|1(?:\.0+)?|\.\d+)$/.test(a));
        const dimLevel = dimArg ? Number(dimArg) : 0;
        const themeIdx = colorArgs.findIndex((a) => a === "-t" || a === "--tema");
        if (themeIdx !== -1 && !colorArgs[themeIdx + 1]) throw new Error("Indica un tema de color.");
        const color = themeIdx !== -1
          ? colorArgs[themeIdx + 1]
          : colorArgs.filter((a) => a !== dimArg).join(" ");
        const colorSchemeId = resolveWallpaperColor(color);

        if (typeof sock.setChatWallpaper !== "function") {
          throw new Error("Actualiza Baileys a la versión con soporte de wallpapers.");
        }

        let image: Buffer;
        if (url) {
          image = await downloadWallpaperUrl(url);
        } else {
          image = await downloadTargetWallpaper(targetImage!, sock);
        }

        // The fork encrypts with Chat Wallpaper keys, uploads to the
        // wallpaper endpoint, and sends customImage and color in one message.
        const options = { dimLevel, ...(colorSchemeId ? { colorSchemeId } : {}) };
        await sock.setChatWallpaper(from, image, options);

        await sock.sendMessage(from, { react: { text: "✅", key: msg.key } });
        return await ctx.reply({
          text: colorSchemeId
            ? `✅ ${fytBold("Fondo y tema enviados")} para el grupo.`
            : `✅ ${fytBold("Fondo personalizado enviado")} para el grupo.`,
        });
      }

      if (!args.length) {
        await sock.sendMessage(from, {
          react: { text: "❓", key: msg.key },
        });
        return await ctx.reply({
          text:
            `╭〔 🎨 ${fytBold("Fondo y Tema de Grupo")} 〕⬣\n` +
            `• *Foto propia:* Envía o responde a una foto con \`${prefix}tema\` o \`${prefix}tema púrpura\`\n` +
            `• *Imagen URL:* \`${prefix}tema URL\` o \`${prefix}tema URL|púrpura\`\n` +
            `• *Color sólido:* \`${prefix}fondo rojo\` o \`${prefix}fondo #1A1A2E -nodoodle\`\n` +
            `• *Burbujas:* \`${prefix}tema tema púrpura\` o \`${prefix}tema Royal-Blue@Tonal\`\n` +
            `• *Predeterminado:* \`${prefix}fondo default\`\n` +
            `• *Quitar fondo:* \`${prefix}fondo reset\`\n` +
            `╰━━━━━━━━━━━━⬣`,
        });
      }

      if (sub === "reset" || sub === "clear" || sub === "quitar") {
        await relayChatTheme(sock, from, { clearTheme: true });
        await sock.sendMessage(from, { react: { text: "✅", key: msg.key } });
        return await ctx.reply({ text: `✅ Tema y fondo restablecidos.` });
      }

      if (sub === "default" || sub === "predeterminado") {
        const isDoodleEnabled = !args.some((a) =>
          ["-nodoodle", "--nodoodle", "sindoodle"].includes(a.toLowerCase()),
        );
        await relayChatTheme(sock, from, {
          defaultWallpaper: { isDoodleEnabled },
        });
        await sock.sendMessage(from, { react: { text: "✅", key: msg.key } });
        return await ctx.reply({ text: `✅ Fondo predeterminado aplicado.` });
      }

      if (sub === "tema" || sub === "theme") {
        const rawTheme = args.slice(1).join(" ").trim();
        if (!rawTheme) {
          throw new Error(`Indica el tema. Ejemplo: ${prefix}fondo tema Royal-Blue`);
        }
        const colorSchemeId = normalizeColorScheme(rawTheme);
        await relayChatTheme(sock, from, { colorSchemeId });
        await sock.sendMessage(from, { react: { text: "✅", key: msg.key } });
        return await ctx.reply({ text: `✅ Tema aplicado: \`${colorSchemeId}\`` });
      }

      // Direct scheme IDs work for bubble-only changes, without replacing a wallpaper.
      const directScheme = findBubbleScheme(raw);
      if (directScheme && (raw.includes("@") || !resolveRgbHex(raw))) {
        await sock.setChatTheme(from, directScheme);
        await sock.sendMessage(from, { react: { text: "✅", key: msg.key } });
        return await ctx.reply({ text: `✅ Tema enviado: \`${directScheme}\`.` });
      }

      const rgbLight = resolveRgbHex(args[0] || "");
      if (!rgbLight) {
        throw new Error(`Color no reconocido: "${args[0]}".`);
      }

      const isDoodleEnabled = !args.some((a) =>
        ["-nodoodle", "--nodoodle", "sindoodle"].includes(a.toLowerCase()),
      );

      const darkFlagIdx = args.findIndex((a) => a === "-dark" || a === "--dark");
      const rgbDark =
        darkFlagIdx !== -1 && args[darkFlagIdx + 1]
          ? resolveRgbHex(args[darkFlagIdx + 1])
          : null;

      const backgroundLightArgb = rgbHexToArgbUint32(rgbLight, 255);
      const backgroundDarkArgb = rgbDark
        ? rgbHexToArgbUint32(rgbDark, 255)
        : shiftArgbUint32(rgbLight, 0.35, 255);
      const doodleLightArgb = shiftArgbUint32(rgbLight, 0.82, 255);
      const doodleDarkArgb = rgbDark
        ? shiftArgbUint32(rgbDark, 1.35, 255)
        : shiftArgbUint32(rgbLight, 0.55, 255);

      const themeIdx = args.findIndex((a) => a === "-t" || a === "--tema");
      const colorSchemeId =
        themeIdx !== -1 && args[themeIdx + 1]
          ? normalizeColorScheme(args[themeIdx + 1])
          : findBubbleScheme(args[0] || "");

      const chatThemeSetting: Record<string, any> = {
        solidColor: {
          backgroundLightArgb,
          backgroundDarkArgb,
          isDoodleEnabled,
          doodleLightArgb,
          doodleDarkArgb,
        },
      };

      if (colorSchemeId) {
        chatThemeSetting.colorSchemeId = colorSchemeId;
      }

      await relayChatTheme(sock, from, chatThemeSetting);

      await sock.sendMessage(from, { react: { text: "✅", key: msg.key } });
      return await ctx.reply({
        text: `✅ Fondo sólido \`${rgbLight}\` aplicado (fixed32 ARGB).`,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      await sock.sendMessage(from, { react: { text: "❌", key: msg.key } });
      return await ctx.reply({
        text: `⚠️ Error:\n\`\`\`${message}\`\`\``,
      });
    }
  },
};
