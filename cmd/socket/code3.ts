import {
  generateWAMessageFromContent,
  jidNormalizedUser,
  type proto,
  type WAMessage,
} from "baileys";
import { LRUCache } from "lru-cache";
import { randomBytes } from "node:crypto";
import type { CommandContext, ExtendedWASocket } from "../../types/index.d.ts";
import { fytBold } from "../../core/socketText.ts";
import {
  getActiveSubBots,
  requestSubBotLink,
} from "../../connection/subbotManager.ts";
import { db } from "../../database/AuraDB.ts";

const COMMAND_NAMES = ["code3", "serbotform", "subbotform"];
const FORM_IDLE_TIMEOUT_MS = 3 * 60 * 1000;
const PAIRING_TTL_MS = 65 * 1000;
const ENV_FLOW_ID = String(process.env.CODE3_FLOW_ID || "").trim();
const ENV_FLOW_SCREEN = String(
  process.env.CODE3_FLOW_SCREEN || "SUBBOT_FORM",
).trim();

type Code3Step =
  | "awaiting_prefix"
  | "awaiting_phone"
  | "awaiting_name"
  | "awaiting_flow"
  | "requesting_code"
  | "code_ready"
  | "connected"
  | "error"
  | "expired"
  | "cancelled";

interface Code3Session {
  id: string;
  flowToken: string;
  chatJid: string;
  requester: string;
  requesterKeys: Set<string>;
  sock: ExtendedWASocket;
  prefixUsed: string;
  step: Code3Step;
  countryPrefix: string;
  phoneNumber: string;
  fullPhone: string;
  botName: string;
  premiumToken: string;
  pairingCode: string;
  botType: string;
  sessionName: string;
  errorMessage: string;
  createdAt: number;
  updatedAt: number;
  idleTimer?: NodeJS.Timeout;
  finalized: boolean;
}

const gCode3 = globalThis as unknown as {
  __auraCode3Sessions?: Map<string, Code3Session>;
  __auraCode3ByFlowToken?: Map<string, Code3Session>;
  __auraCode3Hooked?: WeakSet<object>;
  __auraCode3Processed?: LRUCache<string, true>;
};

const activeSessions = (gCode3.__auraCode3Sessions ??= new Map<
  string,
  Code3Session
>());
const flowTokenIndex = (gCode3.__auraCode3ByFlowToken ??= new Map<
  string,
  Code3Session
>());
const hookedSockets = (gCode3.__auraCode3Hooked ??= new WeakSet<object>());
const processedMsgIds = (gCode3.__auraCode3Processed ??= new LRUCache<
  string,
  true
>({
  max: 3_000,
  ttl: 5 * 60 * 1000,
}));

function cleanDigits(val: unknown): string {
  return String(val || "")
    .split("@")[0]
    .split(":")[0]
    .replace(/\D/g, "");
}

function sanitizeName(val: unknown): string {
  return String(val || "")
    .replace(/[\u0000-\u001F\u007F<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 32);
}

function sanitizeToken(val: unknown): string {
  return String(val || "")
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .trim()
    .slice(0, 64);
}

function normalizeLocalPhone(prefix: string, rawPhone: string): string {
  const p = cleanDigits(prefix);
  let n = cleanDigits(rawPhone);
  if (p && n.startsWith(p) && n.length - p.length >= 7) {
    n = n.slice(p.length);
  }
  return n;
}

function unwrapIncomingMessage(
  raw: proto.IMessage | null | undefined,
): proto.IMessage {
  if (!raw) return {};
  let current: proto.IMessage = raw;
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

function extractPlainText(raw: proto.IMessage | null | undefined): string {
  const u = unwrapIncomingMessage(raw);
  return String(
    u.conversation ||
      u.extendedTextMessage?.text ||
      u.buttonsResponseMessage?.selectedDisplayText ||
      u.listResponseMessage?.title ||
      raw?.conversation ||
      raw?.extendedTextMessage?.text ||
      "",
  ).trim();
}

function extractNativeFlowJson(
  raw: proto.IMessage | null | undefined,
): Record<string, any> | null {
  const u = unwrapIncomingMessage(raw);
  const nfm =
    u.interactiveResponseMessage?.nativeFlowResponseMessage ||
    raw?.interactiveResponseMessage?.nativeFlowResponseMessage;
  if (!nfm?.paramsJson) return null;
  try {
    const parsed = JSON.parse(String(nfm.paramsJson));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function buildRequesterKeys(
  candidates: Array<string | undefined | null>,
): Set<string> {
  const keys = new Set<string>();
  for (const item of candidates) {
    const raw = String(item || "").trim().toLowerCase();
    if (!raw) continue;
    keys.add(raw);
    const digits = cleanDigits(raw);
    if (digits) keys.add(digits);
  }
  return keys;
}

function cleanupSession(session: Code3Session): void {
  if (session.idleTimer) {
    clearTimeout(session.idleTimer);
    session.idleTimer = undefined;
  }
  if (activeSessions.get(session.id) === session) {
    activeSessions.delete(session.id);
  }
  if (flowTokenIndex.get(session.flowToken) === session) {
    flowTokenIndex.delete(session.flowToken);
  }
}

function refreshIdleTimer(session: Code3Session): void {
  if (session.idleTimer) clearTimeout(session.idleTimer);
  session.idleTimer = setTimeout(() => {
    if (session.finalized) return;
    if (
      session.step === "awaiting_prefix" ||
      session.step === "awaiting_phone" ||
      session.step === "awaiting_name" ||
      session.step === "awaiting_flow"
    ) {
      session.step = "cancelled";
      void notifyFinalResult(
        session,
        "El formulario se cerró por inactividad sin completarse.",
      );
    }
  }, FORM_IDLE_TIMEOUT_MS);
  session.idleTimer.unref?.();
}

function applyCustomSubBotName(session: Code3Session): void {
  if (!session.botName) return;
  try {
    const active = getActiveSubBots();
    const matched = active.find(
      (s) =>
        s.sessionName === session.sessionName ||
        (session.fullPhone && cleanDigits(s.user?.id) === session.fullPhone),
    );
    const botJid = matched?.user?.id
      ? jidNormalizedUser(matched.user.id)
      : session.fullPhone
        ? `${session.fullPhone}@s.whatsapp.net`
        : "";
    if (!botJid) return;
    const prev = db.getBot(botJid);
    if (!prev) return;
    db.setBot(botJid, {
      ...prev,
      bot_name: session.botName,
      data: {
        ...(prev.data || {}),
        customBotName: true,
      },
    });
    db.invalidateBotDbCache?.(botJid);
  } catch {}
}

async function notifyFinalResult(
  session: Code3Session,
  extraNote?: string,
): Promise<void> {
  if (session.finalized) return;
  session.finalized = true;
  cleanupSession(session);

  if ((session.sock as any)?.isClosed) return;

  const tag = cleanDigits(session.requester);
  const mentions = session.requester ? [session.requester] : [];
  const labelNum = session.fullPhone
    ? `+${session.countryPrefix} ${session.phoneNumber}`
    : "No ingresado";
  const labelName = session.botName || "Sin definir";

  let text = "";

  if (session.step === "connected") {
    text =
      `╭〔 ✅ ${fytBold("FORMULARIO COMPLETADO · VINCULADO")} 〕⬣\n` +
      `┃ @${tag} fuiste vinculado con éxito como *${session.botType || "Sub-Bot"}*.\n` +
      `┃\n` +
      `┃ • *Estado:* ✅ Vinculado con éxito\n` +
      `┃ • *Nombre:* ${labelName}\n` +
      `┃ • *Número:* \`${labelNum}\`\n` +
      `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`;
  } else if (session.step === "expired") {
    text =
      `╭〔 ⏰ ${fytBold("FORMULARIO CERRADO · NO VINCULADO")} 〕⬣\n` +
      `┃ @${tag} el código venció antes de confirmar la vinculación.\n` +
      `┃\n` +
      `┃ • *Estado:* ❌ No vinculado\n` +
      `┃ • *Número:* \`${labelNum}\`\n` +
      `┃ • Vuelve a intentarlo con \`${session.prefixUsed}code3\`.\n` +
      `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`;
  } else if (session.step === "error") {
    text =
      `╭〔 ❌ ${fytBold("FORMULARIO CERRADO · NO VINCULADO")} 〕⬣\n` +
      `┃ @${tag} no se pudo completar la vinculación.\n` +
      `┃\n` +
      `┃ • *Estado:* ❌ No vinculado\n` +
      `┃ • *Motivo:* ${session.errorMessage || extraNote || "Error inesperado"}\n` +
      `┃ • Intenta de nuevo con \`${session.prefixUsed}code3\`.\n` +
      `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`;
  } else {
    text =
      `╭〔 ℹ️ ${fytBold("FORMULARIO CERRADO · NO VINCULADO")} 〕⬣\n` +
      `┃ @${tag} ${extraNote || "cerraste el formulario antes de completar la vinculación."}\n` +
      `┃\n` +
      `┃ • *Estado:* ❌ No vinculado\n` +
      `┃ • Cuando quieras reintentar usa \`${session.prefixUsed}code3\`.\n` +
      `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`;
  }

  try {
    await session.sock.sendMessage(session.chatJid, {
      text,
      mentions,
    });
  } catch {}
}

async function launchPairingFromSession(session: Code3Session): Promise<void> {
  if (session.idleTimer) {
    clearTimeout(session.idleTimer);
    session.idleTimer = undefined;
  }

  session.step = "requesting_code";
  session.updatedAt = Date.now();

  const tag = cleanDigits(session.requester);
  const mentions = session.requester ? [session.requester] : [];

  try {
    await session.sock.sendMessage(session.chatJid, {
      text:
        `╭〔 ⏳ ${fytBold("GENERANDO CÓDIGO SUB-BOT")} 〕⬣\n` +
        `┃ @${tag} datos recibidos correctamente.\n` +
        `┃ • *Número:* \`+${session.countryPrefix} ${session.phoneNumber}\`\n` +
        `┃ • *Nombre:* ${session.botName}\n` +
        `┃ • Solicitando código a WhatsApp...\n` +
        `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`,
      mentions,
    });
  } catch {}

  const expirationGuard = setTimeout(() => {
    if (session.finalized || session.step === "connected") return;
    session.step = "expired";
    void notifyFinalResult(session);
  }, PAIRING_TTL_MS + 15_000);
  expirationGuard.unref?.();

  void requestSubBotLink({
    method: "code",
    requester: session.requester,
    phoneNumber: session.fullPhone,
    botType: session.premiumToken ? "Prem-Bot" : "Sub-Bot",
    premiumToken: session.premiumToken || undefined,
    onPairingCode: async (code: string) => {
      session.pairingCode = code;
      session.step = "code_ready";
      session.updatedAt = Date.now();
      try {
        await session.sock.sendMessage(session.chatJid, {
          text:
            `╭〔 🔑 ${fytBold("CÓDIGO LISTO (60 SEGUNDOS)")} 〕⬣\n` +
            `┃ @${tag} abre *Dispositivos vinculados → Vincular con número* y pega el código de abajo:\n` +
            `┃\n` +
            `┃ • *Número:* \`+${session.countryPrefix} ${session.phoneNumber}\`\n` +
            `┃ • *Nombre:* ${session.botName}\n` +
            `┃ • Al terminar te avisaré aquí si fuiste vinculado con éxito.\n` +
            `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`,
          mentions,
        });
        await session.sock.sendMessage(session.chatJid, { text: code });
      } catch {}
    },
    onConnected: async (botType?: string) => {
      clearTimeout(expirationGuard);
      session.botType = String(botType || "Sub-Bot");
      session.step = "connected";
      session.updatedAt = Date.now();
      applyCustomSubBotName(session);
      await notifyFinalResult(session);
    },
    onPairingError: async (err: Error) => {
      clearTimeout(expirationGuard);
      if (session.step === "connected") return;
      session.step = "error";
      session.errorMessage = err?.message || "WhatsApp rechazó el código.";
      session.updatedAt = Date.now();
      await notifyFinalResult(session);
    },
    onPairingExpired: async () => {
      clearTimeout(expirationGuard);
      if (session.step === "connected") return;
      session.step = "expired";
      session.updatedAt = Date.now();
      await notifyFinalResult(session);
    },
  })
    .then((sessionName) => {
      session.sessionName = sessionName;
    })
    .catch(async (err) => {
      clearTimeout(expirationGuard);
      if (session.step === "connected") return;
      session.step = "error";
      session.errorMessage = err instanceof Error ? err.message : String(err);
      session.updatedAt = Date.now();
      await notifyFinalResult(session);
    });
}

function findMatchingSession(
  chatJid: string,
  senderCandidates: Array<string | undefined | null>,
  flowToken?: string,
): Code3Session | null {
  if (flowToken) {
    const byToken = flowTokenIndex.get(flowToken);
    if (byToken && !byToken.finalized) return byToken;
  }

  const incomingKeys = buildRequesterKeys(senderCandidates);
  for (const sess of activeSessions.values()) {
    if (sess.finalized || sess.chatJid !== chatJid) continue;
    for (const key of incomingKeys) {
      if (sess.requesterKeys.has(key)) {
        return sess;
      }
    }
  }
  return null;
}

async function handleIncomingFormMessage(
  sock: ExtendedWASocket,
  m: WAMessage,
): Promise<void> {
  const chatJid = m?.key?.remoteJid;
  const msgId = m?.key?.id;
  if (!chatJid || !m?.message || m.key.fromMe) return;

  if (msgId) {
    const dedupKey = `${chatJid}:${msgId}`;
    if (processedMsgIds.has(dedupKey)) return;
    processedMsgIds.set(dedupKey, true);
  }

  const senderCandidates = [
    m.key.participant,
    (m.key as any).participantAlt,
    chatJid.endsWith("@g.us") ? undefined : chatJid,
  ];

  const flowPayload = extractNativeFlowJson(m.message);
  if (flowPayload) {
    const token = String(flowPayload.flow_token || "").trim();
    const session = findMatchingSession(chatJid, senderCandidates, token);
    if (!session || session.step !== "awaiting_flow") return;

    const rawPrefix =
      flowPayload.country_prefix ??
      flowPayload.prefix ??
      flowPayload.prefijo ??
      "";
    const rawPhone =
      flowPayload.phone_number ??
      flowPayload.phone ??
      flowPayload.numero ??
      "";
    const rawName =
      flowPayload.bot_name ??
      flowPayload.name ??
      flowPayload.nombre ??
      "";

    const countryPrefix = cleanDigits(rawPrefix);
    const phoneNumber = normalizeLocalPhone(countryPrefix, String(rawPhone));
    const fullPhone = `${countryPrefix}${phoneNumber}`;
    const botName = sanitizeName(rawName) || "Aura Sub-Bot";

    if (!countryPrefix || fullPhone.length < 7 || fullPhone.length > 15) {
      session.step = "error";
      session.errorMessage =
        "El formulario Flow devolvió un prefijo o número inválido.";
      await notifyFinalResult(session);
      return;
    }

    session.countryPrefix = countryPrefix;
    session.phoneNumber = phoneNumber;
    session.fullPhone = fullPhone;
    session.botName = botName;
    await launchPairingFromSession(session);
    return;
  }

  const session = findMatchingSession(chatJid, senderCandidates);
  if (!session) return;
  if (
    session.step !== "awaiting_prefix" &&
    session.step !== "awaiting_phone" &&
    session.step !== "awaiting_name"
  ) {
    return;
  }

  const incoming = extractPlainText(m.message);
  if (!incoming) return;

  const lower = incoming.toLowerCase().trim();
  if (
    /^(?:[.!/#?])?(?:cancelar|cerrar|salir|cancel|exit|close)$/.test(lower)
  ) {
    session.step = "cancelled";
    await notifyFinalResult(session, "cerraste el formulario manualmente.");
    return;
  }

  if (/^[.!#/$?][\w-]+/.test(incoming)) {
    return;
  }

  const tag = cleanDigits(session.requester);
  const mentions = session.requester ? [session.requester] : [];

  if (session.step === "awaiting_prefix") {
    const combinedMatch = incoming.match(/^\+?(\d{1,4})[\s-]+(\d[\d\s-]{5,14})$/);
    if (combinedMatch) {
      const p = cleanDigits(combinedMatch[1]);
      const n = normalizeLocalPhone(p, combinedMatch[2]);
      const full = `${p}${n}`;
      if (p.length >= 1 && p.length <= 4 && full.length >= 7 && full.length <= 15) {
        session.countryPrefix = p;
        session.phoneNumber = n;
        session.fullPhone = full;
        session.step = "awaiting_name";
        session.updatedAt = Date.now();
        refreshIdleTimer(session);

        await sock.sendMessage(
          chatJid,
          {
            text:
              `╭〔 📝 ${fytBold("PASO 3/3 · NOMBRE DEL SUB-BOT")} 〕⬣\n` +
              `┃ @${tag} número registrado: \`+${p} ${n}\`\n` +
              `┃\n` +
              `┃ Ahora escribe el *nombre* para tu Sub-Bot *(ej: Aura Mini)*.\n` +
              `┃ • Escribe \`cerrar\` para cancelar el formulario.\n` +
              `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`,
            mentions,
          },
          { quoted: m },
        );
        return;
      }
    }

    const digits = cleanDigits(incoming);
    if (digits.length < 1 || digits.length > 4) {
      await sock.sendMessage(
        chatJid,
        {
          text: `⚠️ @${tag} ingresa solo el *prefijo de país* (1 a 4 dígitos, ej: \`57\`, \`52\`, \`51\`) o escribe \`cerrar\`.`,
          mentions,
        },
        { quoted: m },
      );
      return;
    }

    session.countryPrefix = digits;
    session.step = "awaiting_phone";
    session.updatedAt = Date.now();
    refreshIdleTimer(session);

    await sock.sendMessage(
      chatJid,
      {
        text:
          `╭〔 📱 ${fytBold("PASO 2/3 · NÚMERO DE TELÉFONO")} 〕⬣\n` +
          `┃ @${tag} prefijo guardado: \`+${digits}\`\n` +
          `┃\n` +
          `┃ Ahora escribe tu *número de WhatsApp* sin el prefijo *(ej: 3118353868)*.\n` +
          `┃ • Escribe \`cerrar\` para cancelar el formulario.\n` +
          `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`,
        mentions,
      },
      { quoted: m },
    );
    return;
  }

  if (session.step === "awaiting_phone") {
    const localNum = normalizeLocalPhone(session.countryPrefix, incoming);
    const full = `${session.countryPrefix}${localNum}`;
    if (localNum.length < 6 || full.length < 7 || full.length > 15) {
      await sock.sendMessage(
        chatJid,
        {
          text: `⚠️ @${tag} número inválido. Escríbelo sin espacios ni prefijo *(ej: 3118353868)* o escribe \`cerrar\`.`,
          mentions,
        },
        { quoted: m },
      );
      return;
    }

    session.phoneNumber = localNum;
    session.fullPhone = full;
    session.step = "awaiting_name";
    session.updatedAt = Date.now();
    refreshIdleTimer(session);

    await sock.sendMessage(
      chatJid,
      {
        text:
          `╭〔 📝 ${fytBold("PASO 3/3 · NOMBRE DEL SUB-BOT")} 〕⬣\n` +
          `┃ @${tag} número confirmado: \`+${session.countryPrefix} ${localNum}\`\n` +
          `┃\n` +
          `┃ Por último, escribe el *nombre* para tu Sub-Bot *(ej: Aura Mini)*.\n` +
          `┃ • Escribe \`cerrar\` para cancelar el formulario.\n` +
          `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`,
        mentions,
      },
      { quoted: m },
    );
    return;
  }

  if (session.step === "awaiting_name") {
    const cleanName = sanitizeName(incoming);
    if (!cleanName) {
      await sock.sendMessage(
        chatJid,
        {
          text: `⚠️ @${tag} escribe un nombre válido (máximo 32 caracteres) o escribe \`cerrar\`.`,
          mentions,
        },
        { quoted: m },
      );
      return;
    }

    session.botName = cleanName;
    await launchPairingFromSession(session);
  }
}

function attachCode3Listener(sock: ExtendedWASocket): void {
  if (!sock || typeof sock !== "object" || hookedSockets.has(sock)) return;
  hookedSockets.add(sock);

  sock.ev?.on?.(
    "messages.upsert",
    ({ messages, type }: { messages?: WAMessage[]; type?: string }) => {
      if (!Array.isArray(messages)) return;
      if (type && type !== "notify") return;
      for (const m of messages) {
        void handleIncomingFormMessage(sock, m).catch(() => undefined);
      }
    },
  );
}

async function sendMetaFlowCard(
  session: Code3Session,
  flowId: string,
): Promise<void> {
  const buttonParams = {
    flow_message_version: "3",
    flow_token: session.flowToken,
    flow_id: flowId,
    flow_cta: "Llenar formulario",
    flow_action: "navigate",
    flow_action_payload: {
      screen: ENV_FLOW_SCREEN,
      data: {
        requester: cleanDigits(session.requester),
      },
    },
    mode: "published",
  };

  const payload = {
    viewOnceMessage: {
      message: {
        interactiveMessage: {
          header: {
            title: "⚡ AURA REED · SUB-BOT",
            hasMediaAttachment: false,
          },
          body: {
            text: "Hola bro, llena el formulario nativo con tu prefijo de país, número y nombre para darte el código de Sub-Bot.",
          },
          footer: {
            text: "Aura Reed System",
          },
          nativeFlowMessage: {
            buttons: [
              {
                name: "galaxy_message",
                buttonParamsJson: JSON.stringify(buttonParams),
              },
            ],
          },
        },
      },
    },
  };

  const waMsg = generateWAMessageFromContent(session.chatJid, payload as any, {
    userJid: session.sock.user?.id || session.chatJid,
  });

  if (!waMsg.message || !waMsg.key.id) {
    throw new Error("No se pudo construir el paquete Flow.");
  }

  await session.sock.relayMessage(session.chatJid, waMsg.message, {
    messageId: waMsg.key.id,
    additionalNodes: [
      {
        tag: "biz",
        attrs: {},
        content: [
          {
            tag: "interactive",
            attrs: { type: "native_flow", v: "1" },
            content: [
              {
                tag: "native_flow",
                attrs: { name: "galaxy_message", v: "9" },
              },
            ],
          },
        ],
      },
    ],
  } as any);
}

export default {
  name: COMMAND_NAMES,
  command: COMMAND_NAMES,
  alias: COMMAND_NAMES,
  aliases: COMMAND_NAMES,
  category: "subbot",
  description:
    "Formulario nativo dentro de WhatsApp (sin navegador) para solicitar código de Sub-Bot, con soporte experimental --flow para WABA.",
  cooldown: 5,

  async run(ctx: CommandContext) {
    const { sock, from, msg, sender, text, args = [], usedPrefix, reply, react } =
      ctx;
    const prefix = usedPrefix || ".";

    attachCode3Listener(sock);

    const rawInput = String(text || args.join(" ") || "").trim();
    const flowFlagMatch = rawInput.match(/(?:^|\s)--flow(?:=(\d+))?(?:\s|$)/i);
    const wantsMetaFlow = Boolean(flowFlagMatch);
    const explicitFlowId = String(flowFlagMatch?.[1] || ENV_FLOW_ID || "").trim();

    const cleanedPrem = sanitizeToken(
      rawInput
        .replace(/(?:^|\s)--flow(?:=\d+)?(?=\s|$)/gi, " ")
        .trim()
        .split(/\s+/)[0] || "",
    );

    const requesterKeys = buildRequesterKeys([
      sender,
      msg?.key?.participant,
      (msg?.key as any)?.participantAlt,
      (ctx as any).senderLid,
    ]);

    const existing = findMatchingSession(from, Array.from(requesterKeys));
    if (existing) {
      cleanupSession(existing);
    }

    const sessionId = randomBytes(12).toString("hex");
    const flowToken = `aura_c3_${randomBytes(10).toString("hex")}`;

    const session: Code3Session = {
      id: sessionId,
      flowToken,
      chatJid: from,
      requester: sender,
      requesterKeys,
      sock,
      prefixUsed: prefix,
      step: wantsMetaFlow ? "awaiting_flow" : "awaiting_prefix",
      countryPrefix: "",
      phoneNumber: "",
      fullPhone: "",
      botName: "",
      premiumToken: cleanedPrem,
      pairingCode: "",
      botType: cleanedPrem ? "Prem-Bot" : "Sub-Bot",
      sessionName: "",
      errorMessage: "",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      finalized: false,
    };

    if (wantsMetaFlow) {
      if (!explicitFlowId) {
        void react("⚠️").catch(() => undefined);
        return reply(
          `╭〔 ⚠️ ${fytBold("FLOW NATIVO REQUIERE FLOW_ID DE META")} 〕⬣\n` +
            `┃ Los formularios emergentes de empresa (\`galaxy_message\`) exigen un \`flow_id\` real publicado en WhatsApp Business API.\n` +
            `┃\n` +
            `┃ • Si ya tienes uno, usa \`${prefix}code3 --flow=TU_FLOW_ID\` o defínelo en \`CODE3_FLOW_ID\`.\n` +
            `┃ • Para usarlo ahora mismo sin navegador y sin riesgo de baneo, ejecuta solo \`${prefix}code3\`.\n` +
            `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`,
        );
      }

      activeSessions.set(session.id, session);
      flowTokenIndex.set(session.flowToken, session);
      refreshIdleTimer(session);

      try {
        await sendMetaFlowCard(session, explicitFlowId);
        void react("📋").catch(() => undefined);
        return;
      } catch (err) {
        cleanupSession(session);
        void react("❌").catch(() => undefined);
        const msgErr = err instanceof Error ? err.message : String(err);
        return reply(
          `❌ WhatsApp rechazó el envío del Flow (\`${msgErr}\`). Usa \`${prefix}code3\` en modo nativo de chat o \`${prefix}code2\` en portal web.`,
        );
      }
    }

    activeSessions.set(session.id, session);
    flowTokenIndex.set(session.flowToken, session);
    refreshIdleTimer(session);

    const tag = cleanDigits(sender);
    void react("📋").catch(() => undefined);

    return reply({
      text:
        `╭〔 📋 ${fytBold("FORMULARIO NATIVO SUB-BOT (PASO 1/3)")} 〕⬣\n` +
        `┃ Hola bro @${tag}, llena estos 3 datos rápidos y te daremos tu código para ser *Sub-Bot*.\n` +
        `┃\n` +
        `┃ 1️⃣ Escribe tu *prefijo de país* *(ej: \`57\`, \`52\`, \`51\`, \`54\`)*.\n` +
        `┃ 💡 *Atajo:* también puedes enviar prefijo y número juntos *(ej: \`57 3118353868\`)*.\n` +
        `┃ ❌ Escribe \`cerrar\` en cualquier momento para cancelar.\n` +
        `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`,
      mentions: sender ? [sender] : [],
    });
  },
};
