import { MessageWindow } from "./core/messageWindow.ts";
import { workerButtonCommand } from "./core/workerButtonCommand.ts";
import { downloads, heavyDownload } from "./core/downloadSlots.ts";
import { cleanJid, findParticipant } from "./core/participantIndex.ts";
import { getReplyPlugins } from "./core/cmdLoader.ts";
import chalk from "chalk";
import { LRUCache } from "lru-cache";
import {
  generateWAMessageFromContent,
  getContentType,
  jidNormalizedUser,
  normalizeMessageContent,
  proto,
} from "baileys";
import { cmdLog } from "./core/logger.ts";
import { monitorDownload, recordMediaReply, rejectedDownload, recordCommandTiming, trackCache, traffic } from "./core/diagnostics.ts";
import { canGrantGlobalCoins } from "./core/globalCoinOwnerPolicy.ts";
import { hasVideoMute, isVideoMessage } from "./core/muteVideo.mjs";
import {
  fytBold,
  NOT_CMD_FOUND,
  ERROR_CMD,
  NOT_BOT_ADMIN,
  NOT_BOT_USER,
  NOT_PRIVATE,
  NOT_OWNER,
  NOT_GROUP,
  NOT_ADMIN,
  NOT_MOD,
  NOT_PREMIUM,
  NOT_HAVE_COINS,
  PLUGINS_OFF,
} from "./core/socketText.ts";
import {
  db,
  lookupUserLanguage,
  lookupGroupLanguage,
  setGroupUpdateListener,
  setBotUpdateListener,
} from "./database/AuraDB.ts";
import { resolveBotType } from "./core/botType.ts";
import { cacheViewOnce } from "./core/viewOnceCache.ts";
import { isPremiumTokenValidForAccount } from "./core/premiumTokens.ts";
import { withLocale } from "./src/langs/index.ts";
import {
  handleGroupStatus,
  handleGroupSpam,
  handleGroupToxic,
  isPrimaryBotForGroup,
  getAdminSocket,
} from "./core/groupModeration.ts";
import {
  checkDownloadCoins,
  chargeDownloadCost,
  cooldownText,
  formatMoney,
  getBotCurrency,
  type DownloadMediaType,
} from "./core/economyConfig.ts";
import { t } from "./src/langs/index.ts";
import {
  getStickerCommand,
  getStickerContextInfo,
  getStickerHash,
} from "./utils/cmdRegisterForStiker.ts";

import type {
  GroupMetadata,
  GroupParticipant,
  WAMessage,
} from "baileys";
import type {
  ExtendedWASocket,
  CommandPlugin,
  ButtonItem,
  OptionSection,
  OptionRow,
  ReplyContent,
  ContactMetadata,
  HandlerConfig,
  HandlerLogger,
  HandlerOptions,
  DatabaseBot,
  DatabaseUser,
  DatabaseGroup,
} from "./types/index.d.ts";

export type { ContactMetadata, HandlerConfig, HandlerLogger, HandlerOptions };

const CLOCK_SKEW_TOLERANCE_SEC = 5;

const SUPREME_OWNER_LID = "5163322441896@lid";

export function isSupremeOwnerIdentity(...identities: unknown[]): boolean {
  return identities.some(
    (identity) =>
      String(identity ?? "").trim().toLowerCase() === SUPREME_OWNER_LID,
  );
}
const socketStartAtSec = new WeakMap<object, number>();
const hookedSessionSockets = new WeakSet<object>();

export function markSessionStarted(
  sock: ExtendedWASocket,
  timestampMs = Date.now(),
): number {
  const tsSec = Math.floor(timestampMs / 1000);
  if (sock && typeof sock === "object") {
    socketStartAtSec.set(sock, tsSec);
  }
  return tsSec;
}

function getOrInitSessionStartSec(sock: ExtendedWASocket): number {
  if (!sock || typeof sock !== "object") {
    return Math.floor(Date.now() / 1000);
  }

  if (!hookedSessionSockets.has(sock)) {
    hookedSessionSockets.add(sock);
    sock.ev?.on?.("connection.update", (update: { connection?: string }) => {
      if (update?.connection === "open") {
        socketStartAtSec.set(sock, Math.floor(Date.now() / 1000));
      }
    });
  }

  const existing = socketStartAtSec.get(sock);
  if (existing !== undefined) return existing;

  const sockAny = sock as unknown as {
    connectedAt?: number;
    startedAt?: number;
    sessionStartedAt?: number;
  };
  const explicitTs =
    sockAny.sessionStartedAt ?? sockAny.connectedAt ?? sockAny.startedAt;
  const startSec =
    typeof explicitTs === "number" && Number.isFinite(explicitTs) && explicitTs > 0
      ? explicitTs > 1e12
        ? Math.floor(explicitTs / 1000)
        : Math.floor(explicitTs)
      : Math.floor(Date.now() / 1000);

  socketStartAtSec.set(sock, startSec);
  return startSec;
}

function extractMessageTimestampSec(ts: unknown): number | null {
  if (ts == null) return null;
  let num: number;
  if (typeof ts === "number") {
    num = ts;
  } else if (typeof ts === "bigint") {
    num = Number(ts);
  } else if (typeof ts === "string") {
    num = Number(ts);
  } else if (typeof ts === "object") {
    const obj = ts as { toNumber?: () => number; low?: number };
    if (typeof obj.toNumber === "function") {
      num = obj.toNumber();
    } else if (typeof obj.low === "number") {
      num = obj.low >>> 0;
    } else {
      return null;
    }
  } else {
    return null;
  }
  if (!Number.isFinite(num) || num <= 0) return null;
  return num > 1e12 ? Math.floor(num / 1000) : Math.floor(num);
}

function isStaleMessage(
  sock: ExtendedWASocket,
  rawMsg: proto.IWebMessageInfo,
): boolean {
  const sessionStartSec = getOrInitSessionStartSec(sock);
  const msgTsSec = extractMessageTimestampSec(rawMsg.messageTimestamp);
  if (msgTsSec === null) return false;
  return msgTsSec < sessionStartSec - CLOCK_SKEW_TOLERANCE_SEC;
}

export const GROUP_METADATA_CACHE = new LRUCache<string, GroupMetadata>({
  max: 5_000,
  ttl: 60 * 60 * 1000,
});

const processedGroupMessages = new MessageWindow(50_000);

const CONTACT_METADATA_CACHE = new LRUCache<string, ContactMetadata>({
  max: 10_000,
  ttl: 10 * 60 * 1000,
});

const configuredLidCache = new LRUCache<string, string>({
  max: 2_000,
  ttl: 30 * 60 * 1000,
});

type UserContact = Pick<
  DatabaseUser,
  "jid" | "lid" | "username" | "pushName" | "phone_number"
>;
const USER_DB_CACHE = new LRUCache<string, UserContact>({
  max: 20_000,
  ttl: 10 * 60 * 1000,
});

const pendingContactUpdates = new Map<string, Record<string, unknown>>();
let flushContactTimer: NodeJS.Timeout | null = null;

function scheduleContactFlush(database: typeof db, delay = 5000) {
  if (flushContactTimer) return;
  flushContactTimer = setTimeout(() => {
    flushContactTimer = null;
    flushPendingContacts(database, 20);
    if (pendingContactUpdates.size) scheduleContactFlush(database, 20);
  }, delay);
  flushContactTimer.unref?.();
}

export function flushPendingContacts(database: typeof db = db, limit = Infinity) {
  if (pendingContactUpdates.size === 0) return;
  for (const [sender, nextContact] of pendingContactUpdates) {
    if (limit-- <= 0) break;
    pendingContactUpdates.delete(sender);
    try {
      database.setUser?.(sender, nextContact);
    } catch {}
  }
}

const GROUP_DB_CACHE = new LRUCache<string, DatabaseGroup>({
  max: 5_000,
  ttl: 10 * 60 * 1000,
});

const BOT_DB_CACHE = new LRUCache<string, DatabaseBot>({
  max: 1_000,
  ttl: 10 * 60 * 1000,
});

const commandCooldowns = new LRUCache<string, number>({
  max: 20_000,
  ttl: 5 * 60 * 1000,
});

const GROUP_PREFIX_COMMANDS = new Set([
  "setprefix",
  "prefix",
  "delprefix",
  "deleteprefix",
  "antispam",
  "antispammsg",
]);

const GROUP_META_MUTATING_COMMANDS = new Set([
  "promote",
  "demote",
  "kick",
  "ban",
  "remove",
  "add",
  "addforce",
  "forceadd",
  "reingresar",
  "meter",
  "group",
  "grupo",
  "open",
  "close",
  "abrir",
  "cerrar",
  "setsubject",
  "setdesc",
  "revoke",
  "gban",
  "raidban",
  "forceban",
  "antiraid",
  "setprimary",
  "delprimary",
  "bot",
  "self",
  "mute",
  "unmute",
  "banchat",
  "unbanchat",
  "desbanearchat",
  "unmutechat",
  "disable",
  "enable",
]);

const BOT_CONFIG_COMMANDS = new Set([
  "modprefix",
  "setmodprefix",
  "delmodprefix",
  "deletemodprefix",
  "setbotname",
  "setname",
  "botname",
  "setbanner",
  "setmenuimage",
  "setmenubanner",
  "setaudio",
  "setcurrency",
]);

function stripDeviceSuffixFromJid(jid?: string | null): string | null {
  if (!jid || typeof jid !== "string") return null;

  const trimmed = jid.trim();
  if (!trimmed) return null;

  const [localPart] = trimmed.split("@");
  if (!localPart) return null;

  const cleanLocalPart = localPart.split(":")[0];
  if (!cleanLocalPart) return null;

  return cleanLocalPart;
}

function createNativeFlowNode() {
  return {
    tag: "biz",
    attrs: {},
    content: [
      {
        tag: "interactive",
        attrs: { type: "native_flow", v: "1" },
        content: [
          {
            tag: "native_flow",
            attrs: { v: "9", name: "mixed" },
          },
        ],
      },
    ],
  };
}

function getPhoneNumberFromJid(jid?: string | null): string | null {
  const localPart = stripDeviceSuffixFromJid(jid);
  if (!localPart || !/^\d+$/.test(localPart)) return null;

  return `+${localPart}`;
}

function normalizeContactMetadata(
  input?: Partial<ContactMetadata> | Record<string, unknown> | null,
): ContactMetadata {
  const data = input as Record<string, unknown> | undefined;
  const jid = (input?.jid ?? data?.id ?? null) as string | null;
  const lid = (input?.lid ?? null) as string | null;
  const user = (input?.user ?? data?.username ?? data?.notify ?? null) as
    | string
    | null;

  const resolvedJid = jid ? jidNormalizedUser(jid) : null;
  const resolvedLid = lid ? jidNormalizedUser(lid) : null;

  const candidatePhoneNumber =
    (typeof input?.phoneNumber === "string" ? input.phoneNumber : null) ??
    getPhoneNumberFromJid(resolvedJid ?? null);

  return {
    user,
    jid: resolvedJid,
    lid: resolvedLid,
    phoneNumber:
      candidatePhoneNumber && candidatePhoneNumber !== "+undefined"
        ? candidatePhoneNumber
        : null,
  };
}

export function buildUserMetadataMap(
  users: Array<Partial<ContactMetadata> | Record<string, unknown>> = [],
): Map<string, ContactMetadata> {
  const map = new Map<string, ContactMetadata>();

  for (const user of users) {
    const meta = normalizeContactMetadata(user);

    if (meta.jid) map.set(meta.jid, meta);
    if (meta.lid) map.set(meta.lid, meta);
  }

  return map;
}

export function resolveUserMetadata(
  input?: Partial<ContactMetadata> | Record<string, unknown> | null,
): ContactMetadata | null {
  if (!input) return null;

  const data = input as Record<string, unknown>;
  const key = (input.jid ?? input.lid ?? data.id ?? null) as string | null;
  if (!key) return normalizeContactMetadata(input);

  const cached = CONTACT_METADATA_CACHE.get(key);
  if (cached) return cached;

  const resolved = normalizeContactMetadata(input);
  CONTACT_METADATA_CACHE.set(key, resolved);
  return resolved;
}

export async function getGroupMetadata(
  jid: string,
  sock: ExtendedWASocket,
): Promise<GroupMetadata | null> {
  const normalizedJid = jidNormalizedUser(jid);
  const cached = GROUP_METADATA_CACHE.get(normalizedJid);
  if (cached) return cached;

  const inFlight = groupMetaInFlight.get(normalizedJid);
  if (inFlight) return inFlight;

  const promise = (async () => {
    let timeoutId: NodeJS.Timeout | undefined;
    try {
      const metaPromise = sock.groupMetadata(normalizedJid);
      const timeoutPromise = new Promise<null>((resolve) => {
        timeoutId = setTimeout(() => resolve(null), 2500);
        timeoutId.unref?.();
      });
      const metadata = await Promise.race([metaPromise, timeoutPromise]);
      if (metadata) {
        GROUP_METADATA_CACHE.set(normalizedJid, metadata);
      }
      return metadata ?? null;
    } catch (error) {
      console.error(
        chalk.red(
          `Error al obtener metadata del grupo ${normalizedJid}: ${String(error)}`,
        ),
      );
      return null;
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      groupMetaInFlight.delete(normalizedJid);
    }
  })();

  groupMetaInFlight.set(normalizedJid, promise);
  return promise;
}

export function invalidateGroupCache(groupJid: string) {
  const normalized = jidNormalizedUser(groupJid);
  GROUP_METADATA_CACHE.delete(groupJid);
  GROUP_METADATA_CACHE.delete(normalized);
  GROUP_DB_CACHE.delete(groupJid);
  GROUP_DB_CACHE.delete(normalized);
  groupMetaInFlight.delete(groupJid);
  groupMetaInFlight.delete(normalized);
}

export function invalidateHandlerBotCache(botJid?: string): void {
  if (botJid) {
    BOT_DB_CACHE.delete(`bot:${botJid}`);
    BOT_DB_CACHE.delete(`bot:${cleanJid(botJid)}`);
  } else {
    BOT_DB_CACHE.clear();
  }
}

try {
  setGroupUpdateListener(invalidateGroupCache);
  setBotUpdateListener(invalidateHandlerBotCache);
} catch {}

const lidToPnCache = new LRUCache<string, string>({
  max: 50_000,
  ttl: 60 * 60 * 1000,
});
const groupMetaInFlight = new Map<string, Promise<GroupMetadata | null>>();

function registerDiagnosticCaches(): void {
  downloads.enabled = true;
  trackCache("handler.GROUP_METADATA_CACHE", GROUP_METADATA_CACHE);
  trackCache("handler.processedGroupMessages", processedGroupMessages);
  trackCache("handler.CONTACT_METADATA_CACHE", CONTACT_METADATA_CACHE);
  trackCache("handler.configuredLidCache", configuredLidCache);
  trackCache("handler.USER_DB_CACHE", USER_DB_CACHE);
  trackCache("handler.GROUP_DB_CACHE", GROUP_DB_CACHE);
  trackCache("handler.BOT_DB_CACHE", BOT_DB_CACHE);
  trackCache("handler.commandCooldowns", commandCooldowns);
  trackCache("handler.lidToPnCache", lidToPnCache);
  trackCache("handler.groupMetaInFlight", groupMetaInFlight);
  trackCache("handler.pendingContactUpdates", pendingContactUpdates);
}
registerDiagnosticCaches();

async function resolveLid(
  lidJid: string,
  groupMeta: GroupMetadata | null,
  sock: ExtendedWASocket,
) {
  if (!lidJid || !lidJid.endsWith("@lid")) return lidJid;

  const cached = lidToPnCache.get(lidJid);
  if (cached) return cached;

  const match = groupMeta?.participants?.find(
    (p: GroupParticipant) => cleanJid(p.id || "") === lidJid,
  );
  if (match?.phoneNumber) {
    const pn = cleanJid(match.phoneNumber);
    lidToPnCache.set(lidJid, pn);
    return pn;
  }

  try {
    const resolved =
      await sock.signalRepository?.lidMapping?.getPNForLID(lidJid);
    if (resolved) {
      const pn = cleanJid(resolved);
      lidToPnCache.set(lidJid, pn);
      return pn;
    }
  } catch {}

  return lidJid;
}

async function matchesConfiguredNumber(
  numberList: Array<string | number | null | undefined>,
  senderNum: string,
  rawLid: string,
  sock: ExtendedWASocket,
) {
  if (!Array.isArray(numberList) || numberList.length === 0) return false;

  if (
    numberList.some(
      (num) =>
        cleanJid(String(num ?? "")) === senderNum ||
        String(num ?? "") === senderNum,
    )
  ) {
    return true;
  }

  if (rawLid && rawLid.endsWith("@lid")) {
    const unresolved: string[] = [];
    for (const num of numberList) {
      const normalizedNum = String(num ?? "").trim();
      if (!normalizedNum) continue;

      const cached = configuredLidCache.get(normalizedNum);
      if (cached !== undefined) {
        if (cached && cached === rawLid) return true;
      } else {
        unresolved.push(normalizedNum);
      }
    }

    if (unresolved.length > 0) {
      const results = await Promise.all(
        unresolved.map(async (normalizedNum) => {
          let lid = "";
          try {
            const resolved =
              await sock.signalRepository?.lidMapping?.getLIDForPN(
                `${normalizedNum}@s.whatsapp.net`,
              );
            lid = resolved ? cleanJid(resolved) : "";
          } catch {
            lid = "";
          }
          configuredLidCache.set(normalizedNum, lid);
          return lid;
        }),
      );
      if (results.some((lid) => lid && lid === rawLid)) return true;
    }
  }

  return false;
}

async function handleMessageInternal(
  sock: ExtendedWASocket,
  rawMsg: proto.IWebMessageInfo,
  groupMessageKey: string | null,
  botLabel = "MAIN",
  mainBotNum: string | null = null,
  activeBotsLive: ExtendedWASocket[] = [],
  runtimeOptions: HandlerOptions = {},
) {
  const receivedAt = performance.now();

  try {
    const config = {
      prefix: globalThis.DEFAULT_PREFIXES ?? ["."],
      ownerNumber: [],
      coOwners: [],
      ...runtimeOptions.config,
    };

    const logger = {
      message: () => {},
      warn: () => {},
      error: () => {},
      cmdExec: () => {},
      ...runtimeOptions.logger,
    };

    const runtimeDb = runtimeOptions.db ?? db;

    const plugins =
      runtimeOptions.plugins ?? runtimeOptions.getPlugins?.() ?? new Map();
    const prefixes = Array.isArray(config.prefix)
      ? config.prefix
      : [config.prefix];

    const key = rawMsg.key;
    const from = key?.remoteJid;
    if (!key || !from) return;
    const msg = rawMsg as WAMessage;
    if (msg.message?.groupStatusMentionMessage || msg.message?.groupStatusMessageV2) {
      if (await handleGroupStatus(sock, msg, runtimeDb)) return;
      if (isProcessedGroupMessage(groupMessageKey)) return;
    }
    if (from === "status@broadcast") return;

    const isGroup = from.endsWith("@g.us");
    let groupData = isGroup ? GROUP_DB_CACHE.get(from) : null;
    if (isGroup && !groupData) {
      groupData = runtimeDb.getGroup(from);
      if (groupData) GROUP_DB_CACHE.set(from, groupData);
    }
    if (groupMessageKey && !groupData?.primaryBot) {
      processedGroupMessages.add(groupMessageKey);
    }
    const participantRaw = isGroup
      ? msg.key?.participant || msg.participant || ""
      : "";
    const senderAddress = isGroup ? participantRaw : from;
    const senderAlt = isGroup ? msg.key.participantAlt : msg.key.remoteJidAlt;
    const senderJid =
      senderAddress.endsWith("@lid") && senderAlt?.endsWith("@s.whatsapp.net")
        ? senderAlt
        : senderAddress;
    const senderLidJid = senderAddress.endsWith("@lid")
      ? senderAddress
      : senderAlt?.endsWith("@lid")
        ? senderAlt
        : "";

    let sender = cleanJid(senderJid);
    const senderLid = cleanJid(senderLidJid);
    const botJid = cleanJid(String(sock.user?.id || ""));
    let botRecord = BOT_DB_CACHE.get(`bot:${botJid}`);
    if (!botRecord) {
      botRecord = (runtimeDb.getBot?.(botJid) ?? {}) as DatabaseBot;
      BOT_DB_CACHE.set(`bot:${botJid}`, botRecord);
    }
    if (
      botRecord.status !== "active" &&
      sock.user?.id &&
      !(sock as any).isClosed
    ) {
      const freshRecord = runtimeDb.getBot?.(botJid);
      if (freshRecord) {
        botRecord = freshRecord as DatabaseBot;
        BOT_DB_CACHE.set(`bot:${botJid}`, botRecord);
      }
      if (botRecord.status !== "active") {
        botRecord.status = "active";
      }
    }
    const isPrimaryGroupBot = isGroup
      ? isPrimaryBotForGroup(
          sock,
          from,
          runtimeDb,
          groupData?.primaryBot ?? null,
          botRecord.bot_id ?? null,
        )
      : true;
    const modPrefix = String(botRecord.modPrefix ?? "").trim();

    let body =
      workerButtonCommand(msg.message) ||
      msg.message?.conversation ||
      msg.message?.extendedTextMessage?.text ||
      msg.message?.imageMessage?.caption ||
      msg.message?.videoMessage?.caption ||
      msg.message?.buttonsResponseMessage?.selectedButtonId ||
      msg.message?.listResponseMessage?.singleSelectReply?.selectedRowId ||
      (() => {
        const response =
          msg.message?.interactiveResponseMessage?.nativeFlowResponseMessage;
        if (!response?.paramsJson) return "";
        try {
          const params = JSON.parse(response.paramsJson);
          return params.id || params.row_id || params.selected_id || "";
        } catch {
          return "";
        }
      })() ||
      msg.message?.templateButtonReplyMessage?.selectedId ||
      "";

    const msgType = msg.message
      ? (Object.keys(msg.message)[0] ?? "unknown")
      : "unknown";

    const msgTypeLabel =
      msgType === "conversation"
        ? "Texto"
        : msgType === "extendedTextMessage"
          ? "Texto"
          : msgType === "imageMessage"
            ? "🖼️ Imagen"
            : msgType === "videoMessage"
              ? "🎥 Video"
              : msgType === "audioMessage"
                ? "🎵 Audio"
                : msgType === "stickerMessage"
                  ? "🎴 Sticker"
                  : msgType === "audioStickerMessage"
                    ? "🎴🔉 Sticker Con Audio"
                    : msgType === "documentMessage"
                      ? "📄 Documento"
                      : msgType === "ptvMessage"
                        ? "📹 Nota de video"
                        : msgType === "reactionMessage"
                          ? "🔥 Reacción"
                          : msgType === "contactMessage"
                            ? "👤 Contacto"
                            : msgType === "locationMessage"
                              ? "📍 Ubicación"
                              : msgType === "liveLocationMessage"
                                ? "📍 Ubicación en vivo"
                                : msgType === "pollCreationMessage"
                                  ? "📊 Encuesta"
                                  : msgType === "pollUpdateMessage"
                                    ? "📊 Actualización de encuesta"
                                    : msgType === "groupInviteMessage"
                                      ? "👥 Invitación a grupo"
                                      : msgType === "statusMentionMessage"
                                        ? "Mension De Estado"
                                        : "Otro";

    const groupPrefix = groupData?.prefix;
    const hasGroupPrefix = Boolean(groupPrefix);
    const useFactoryPrefixes = groupPrefix === "";
    const factoryPrefixes = [
      ...new Set(prefixes.filter((prefix) => !!prefix)),
    ].sort((left, right) => right.length - left.length);
    const activePrefixes = groupPrefix
      ? [groupPrefix]
      : useFactoryPrefixes
        ? factoryPrefixes
        : modPrefix
          ? [modPrefix]
          : factoryPrefixes;
    const stickerHash = getStickerHash(msg.message);
    let stickerSender = sender;
    if (stickerHash && sender.endsWith("@lid")) {
      const stickerGroupMeta = isGroup
        ? GROUP_METADATA_CACHE.get(from) ?? (await getGroupMetadata(from, sock))
        : null;
      stickerSender = await resolveLid(sender, stickerGroupMeta, sock);
    }
    const stickerCommand = !msg.key?.fromMe
      ? getStickerCommand(runtimeDb, stickerSender, stickerHash) ??
        (stickerSender !== sender
          ? getStickerCommand(runtimeDb, sender, stickerHash)
          : null)
      : null;
    if (stickerCommand) {
      body = `${activePrefixes[0] ?? prefixes[0] ?? "."}${stickerCommand}`;
    }
    const usedPrefix =
      activePrefixes.find((p: string) => body.startsWith(p)) ?? null;
    const isCmd = !!usedPrefix;
    const isModPrefixCommand = Boolean(
      !hasGroupPrefix &&
        !useFactoryPrefixes &&
        modPrefix &&
        usedPrefix === modPrefix,
    );

    if (msg.key?.fromMe && !isCmd) return;

    const afterPrefix = isCmd ? body.slice(usedPrefix.length).trimStart() : "";
    const cmdName = isCmd ? afterPrefix.split(/\s+/)[0].toLowerCase() : "";
    const rawText = isCmd
      ? afterPrefix.slice(cmdName.length).replace(/^\s/, "")
      : "";
    const args = isCmd
      ? afterPrefix.slice(cmdName.length).trim().split(/\s+/).filter(Boolean)
      : [];
    const text = args.join(" ");

    if (
      isGroup &&
      cmdName !== "delprimary" &&
      cmdName !== "setprimary" &&
      groupData?.primaryBot &&
      !isPrimaryGroupBot
    ) {
      return;
    }

    if (groupMessageKey && groupData?.primaryBot) {
      if (processedGroupMessages.has(groupMessageKey)) return;
      processedGroupMessages.add(groupMessageKey);
    }

    let groupName = "";
    let groupMeta: GroupMetadata | null = null;

    if (isGroup) {
      if (GROUP_METADATA_CACHE.has(from)) {
        groupMeta = GROUP_METADATA_CACHE.get(from) ?? null;
      } else {
        groupMeta = await getGroupMetadata(from, sock);
      }
      groupName = groupMeta?.subject || groupData?.group_name || from;

      const storedGroup = groupData;
      if (groupName && storedGroup && storedGroup.group_name !== groupName) {
        storedGroup.group_name = groupName;
        runtimeDb.setGroup(from, { group_name: groupName });
        GROUP_DB_CACHE.set(from, storedGroup);
      }

      const primaryBot = groupData?.primaryBot;
      if (primaryBot && cmdName !== "delprimary" && cmdName !== "setprimary") {
        if (!isPrimaryGroupBot && isCmd) return;
        if (
          botRecord.status &&
          botRecord.status !== "active" &&
          (sock as any).isClosed
        ) {
          return;
        }
      }
    }

    const rawSenderLid = sender.endsWith("@lid") ? sender : senderLid || "";

    if (sender.endsWith("@lid")) {
      sender = await resolveLid(sender, groupMeta, sock);
    }

    if (isGroup && isPrimaryGroupBot && !key.fromMe && sender && msg.message) {
      const contentType =
        getContentType(normalizeMessageContent(msg.message)) ??
        getContentType(msg.message);
      if (
        contentType &&
        contentType !== "protocolMessage" &&
        contentType !== "reactionMessage" &&
        contentType !== "pollUpdateMessage" &&
        !msg.message.editedMessage
      ) {
        try {
          const dbStart = performance.now();
          runtimeDb.recordGroupMessage(from, sender, senderLid || undefined);
          traffic.rankingWrites++;
          traffic.rankingMs += performance.now() - dbStart;
        } catch (error) {
          logger.warn?.(
            `No se pudo contar el mensaje del grupo: ${String(error)}`,
          );
        }
      }
    }

    const senderNum = sender.split("@")[0];

    if (msg.pushName) {
      const cached = USER_DB_CACHE.get(sender);
      const current = cached ?? runtimeDb.getUser?.(sender, senderLid || undefined);
      const hasResolvedPhone = !sender.endsWith("@lid");
      const phone = hasResolvedPhone ? senderNum : null;
      const lid = senderLid || rawSenderLid || current?.lid || null;
      const changed =
        current?.username !== msg.pushName ||
        current?.pushName !== msg.pushName ||
        current?.phone_number !== phone ||
        current?.lid !== lid;

      // No retener el perfil completo ni recrear el contacto en cada mensaje.
      if (!cached || changed) {
        const nextContact = {
          jid: hasResolvedPhone ? sender : null,
          lid,
          username: msg.pushName,
          pushName: msg.pushName,
          phone_number: phone,
        };
        USER_DB_CACHE.set(sender, nextContact);
        if (changed) {
          pendingContactUpdates.set(sender, nextContact);
          scheduleContactFlush(runtimeDb);
        }
      }
    }

    const botUserJid = cleanJid(sock.user?.id || "");
    const storedBot: Partial<DatabaseBot> = botRecord;
    const botIdentities = [
      botUserJid,
      sock.subBotId,
      storedBot.bot_id,
      storedBot.lid ? `${storedBot.lid}@lid` : null,
    ]
      .filter(Boolean)
      .map((identity) => cleanJid(String(identity)));
    const botUserNum = botUserJid.split("@")[0];

    const isBotUser =
      Boolean(msg.key?.fromMe && isCmd) ||
      (!!mainBotNum && senderNum === cleanJid(mainBotNum).split("@")[0]) ||
      senderNum === botUserNum ||
      sender === botJid ||
      botIdentities.includes(sender) ||
      botIdentities.includes(senderLid);

    const [configuredOwner, configuredCoOwner] = await Promise.all([
      matchesConfiguredNumber(
        config.ownerNumber ?? [],
        senderNum,
        rawSenderLid,
        sock,
      ),
      matchesConfiguredNumber(
        config.coOwners ?? [],
        senderNum,
        rawSenderLid,
        sock,
      ),
    ]);

    // Esta identidad suprema se valida antes e independientemente de AuraDB.
    const isSupremeOwner = isSupremeOwnerIdentity(rawSenderLid, senderLid, sender);
    let senderRoles: Record<string, boolean> = {
      owner: false,
      coowner: false,
      mod: false,
      premium: false,
    };
    try {
      senderRoles = runtimeDb.hasRoles(
        sender,
        ["owner", "coowner", "mod", "premium"],
        senderLid || undefined,
      );
    } catch (error) {
      logger.warn?.(`No se pudieron consultar los rangos de ${sender}: ${String(error)}`);
    }
    const isOwner = isSupremeOwner || configuredOwner || senderRoles.owner;
    const isCoOwner = configuredCoOwner || senderRoles.coowner;
    const isMod = isOwner || isCoOwner || senderRoles.mod;
    const isPremium = isMod || senderRoles.premium;

    const storedBotType = resolveBotType(storedBot?.bot_type, sock.isSubBot);
    const premiumToken = String(
      storedBot?.data?.premiumToken || (sock as any).premiumToken || "",
    );
    const botLidCleanForToken = String(
      (sock.user as any)?.lid || storedBot?.lid || "",
    )
      .trim()
      .replace(/@lid$/, "");
    const tokenIdentities = [
      botJid,
      sock.user?.id ? cleanJid(sock.user.id) : "",
      storedBot?.phone_number,
      botLidCleanForToken ? `${botLidCleanForToken}@lid` : "",
      sock.sessionName
        ? cleanJid(sock.sessionName).replace(/^(?:prem|sub)-/i, "")
        : "",
    ].filter(Boolean) as string[];
    const hasValidPremiumToken =
      storedBotType === "Prem-Bot" &&
      Boolean(premiumToken) &&
      isPremiumTokenValidForAccount(premiumToken, tokenIdentities);
    const botType =
      sock.botType ??
      (storedBotType === "Prem-Bot" && !hasValidPremiumToken
        ? sock.isSubBot
          ? "Sub-Bot"
          : "Principal"
        : storedBotType);
    const isSubBotInstance = botType === "Sub-Bot";
    const isPremBotInstance = botType === "Prem-Bot";
    const isMainBotInstance = !isSubBotInstance && !isPremBotInstance;

    if (isModPrefixCommand && !isMod && !isBotUser) return;

    let isAdmin = false;
    let isBotAdmin = false;
    let senderParticipant: GroupParticipant | undefined;

    if (isGroup && groupMeta?.participants) {
      const botJidClean = cleanJid(botJid);
      let botLidClean = (sock as any)._cachedBotLid || "";
      if (!botLidClean) {
        try {
          const resolvedBotLid =
            await sock.signalRepository?.lidMapping?.getLIDForPN(botJidClean);
          if (resolvedBotLid) {
            botLidClean = cleanJid(resolvedBotLid);
            (sock as any)._cachedBotLid = botLidClean;
          }
        } catch {}
      }

      const senderJidClean = cleanJid(sender);

      const botParticipant = findParticipant(groupMeta.participants, botJidClean, botLidClean);
      senderParticipant = findParticipant(groupMeta.participants, senderJidClean, senderLid);

      isAdmin =
        senderParticipant?.admin === "admin" ||
        senderParticipant?.admin === "superadmin";
      isBotAdmin =
        botParticipant?.admin === "admin" ||
        botParticipant?.admin === "superadmin";
    }

    // Una interacción del Owner principal basta para solicitar su promoción.
    // Solo puede ejecutarse cuando el bot ya es administrador del grupo.
    if (isGroup && isPrimaryGroupBot && isSupremeOwner && isBotAdmin && !isAdmin) {
      try {
        const ownerParticipantJid = senderParticipant?.id || sender;
        await sock.groupParticipantsUpdate(from, [ownerParticipantJid], "promote");
        isAdmin = true;
      } catch (error) {
        logger.warn?.(
          `No se pudo promover al Owner principal en ${from}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    if (isGroup) {
      // Independent video-only moderation. Do not bypass this for video captions containing commands.
      if (
        isPrimaryGroupBot && !msg.key?.fromMe &&
        !isBotUser && !isAdmin && !isMod && msg.key?.id &&
        isVideoMessage(msg.message) &&
        hasVideoMute(groupData?.videoMutedUsers ?? groupData?.data?.videoMutedUsers, [
          msg.key?.participant, msg.key?.participantAlt, msg.participant, sender, senderLid, rawSenderLid,
        ])
      ) {
        try {
          const actionSocket = isBotAdmin ? sock : await getAdminSocket(sock, from);
          if (actionSocket) {
            await actionSocket.sendMessage(from, { delete: msg.key });
            return;
          }
          logger.warn?.("No hay un socket administrador disponible para eliminar el video silenciado.");
        } catch (error) {
          logger.warn?.("Error al eliminar video de usuario silenciado: " + String(error));
        }
      }
      if (
        isPrimaryGroupBot &&
        groupData?.antilink &&
        body &&
        !isAdmin &&
        !isMod &&
        !isCmd &&
        !msg.key?.fromMe
      ) {
        const checkFn = runtimeOptions.checkAntilink;
        if (checkFn) {
          const handled = await checkFn({
            sock,
            msg,
            from,
            sender,
            body,
            isAdmin,
            isOwner,
            isBotAdmin,
            botLabel,
          });
          if (handled) return;
        }
      }

      if (
        isPrimaryGroupBot &&
        (await handleGroupSpam(
          sock,
          msg,
          runtimeDb,
          isAdmin || isMod || isBotUser,
          isBotAdmin,
        ))
      ) {
        return;
      }

      const modSelfEnabled = Number(botRecord.modSelf ?? 0) === 1;
      const groupSelfDisabled =
        groupData?.data?.selfConfigured === true && groupData.self === 0;
      if (modSelfEnabled && !groupSelfDisabled && !isBotUser && !isMod) {
        return;
      }

      const isUnbanCommand = [
        "unbanchat",
        "desbanearchat",
        "unmutechat",
      ].includes(cmdName);
      if (groupData?.chatBanned && !isUnbanCommand) return;
      if (groupData?.botOn === 0 && cmdName !== "bot") return;

      if (groupData?.self && !isBotUser && !isMod) return;

      if (groupData?.privateMode && !isOwner && !isCoOwner) {
        return;
      }

      if (groupData?.adminMode && !isAdmin && !isMod) {
        return;
      }

      if (groupData?.onlyAdmin && isCmd && !isAdmin && !isMod && !isBotUser) {
        return;
      }

      if (!isCmd && body) {
        runtimeOptions.handleChatXp?.(sender);
      }

      if (
        isPrimaryGroupBot &&
        !isCmd &&
        !isBotUser &&
        !isMod &&
        !isAdmin
      ) {
        const mutedUsers = groupData?.mutedUsers;

        if (Array.isArray(mutedUsers) && mutedUsers.length > 0) {
          const senderVariants = new Set<string>();
          for (const candidate of [
            msg.key?.participant,
            msg.participant,
            sender,
            senderLid,
            senderNum,
            sender.split("@")[0],
            senderLid.split("@")[0],
          ]) {
            const normalized = cleanJid(String(candidate || ""));
            if (normalized) {
              senderVariants.add(normalized);
              senderVariants.add(normalized.split("@")[0]);
            }
          }

          const isMuted = mutedUsers.some((mutedJid: string) => {
            const raw = String(mutedJid || "");
            if (!raw) return false;
            const norm = cleanJid(raw);
            return (
              senderVariants.has(raw) ||
              senderVariants.has(norm) ||
              senderVariants.has(norm.split("@")[0]) ||
              senderVariants.has(raw.split("@")[0]) ||
              senderVariants.has(raw.split(":")[0])
            );
          });

          if (isMuted) {
            try {
              const messageKey = msg.key;
              if (messageKey && messageKey.id) {
                await sock.sendMessage(from, { delete: messageKey });
              }
              return;
            } catch (deleteError) {
              logger.warn?.(
                `Error al eliminar mensaje de usuario silenciado: ${String(deleteError)}`,
              );
            }
          }
        }
      }
    }

    const logPayload = {
      from,
      sender,
      isGroup,
      groupName,
      body,
      isCmd,
      cmdName,
      botLabel,
      msgTypeLabel,
    };

    if (isCmd) {
      cmdLog({
        numeroReal: senderNum,
        rango: isOwner
          ? "OWNER"
          : isCoOwner
            ? "CO-OWNER"
            : isMod
              ? "MOD"
              : isAdmin
                ? "ADMIN"
                : "USUARIO",
        botType,
        cmdName,
        prefix: usedPrefix,
        isGroup,
        text: body,
        jidRemitente: sender,
        pushName: msg.pushName,
        groupMetadata: groupMeta ? { subject: groupName || undefined } : null,
        sock: { isSubBot: Boolean(sock?.isSubBot), subBotId: sock?.subBotId },
        receivedAt,
      });
    }

    logger.message?.(logPayload);

    const resolvePlugins = runtimeOptions.getPlugins ?? (() => plugins);
    const pluginMap = resolvePlugins();

    if (!isCmd) {
      const replyContext = {
        sock,
        msg,
        from,
        body,
        sender,
        botJid,
        db: runtimeDb,
        usedPrefix: prefixes[0] ?? ".",
        reply: async (content: ReplyContent) => {
          const msg2send =
            typeof content === "string" ? { text: content } : content;
          return sock.sendMessage(from, msg2send, {
            quoted: msg as unknown as WAMessage,
          });
        },
        react: async (emoji: string) =>
          sock.sendMessage(from, { react: { text: emoji, key: msg.key } }),
      };

      for (const candidate of getReplyPlugins(pluginMap)) {
        if (!candidate.handleReply) continue;
        const handled = await candidate.handleReply(replyContext);
        if (handled) return;
      }

      if (
        isGroup &&
        (await handleGroupToxic(
          sock,
          msg,
          body,
          runtimeDb,
          isAdmin,
          isBotAdmin,
        ))
      ) {
        return;
      }
      return;
    }

    const plugin = pluginMap.get(cmdName);

    if (!plugin) {
      return await sock.sendMessage(
        from,
        { text: `${NOT_CMD_FOUND({ cmdName, prefix: usedPrefix ?? "." })}` },
        { quoted: msg as unknown as WAMessage },
      );
    }

    const stickerContextInfo = stickerCommand
      ? getStickerContextInfo(msg.message)
      : undefined;
    const commandMsg =
      stickerContextInfo && msg.message
        ? {
            ...msg,
            message: {
              ...msg.message,
              extendedTextMessage: {
                ...msg.message.extendedTextMessage,
                text: body,
                contextInfo: stickerContextInfo,
              },
            },
          }
        : msg;

    const ctx = {
      sock,
      db: runtimeDb,
      msg: commandMsg,
      receivedAt,
      from,
      sender,
      senderLid,
      rawSenderLid,
      senderNum,
      botJid,
      botLabel,
      mainBotNum,
      activeBotsLive,
      isGroup,
      groupName,
      groupMeta,
      body,
      isCmd,
      cmdName,
      args,
      text,
      rawText,
      usedPrefix,
      prefix: usedPrefix ?? prefixes[0] ?? ".",
      modPrefix,
      isOwner,
      canGrantGlobalCoins: cmdName === "resetcoins" && canGrantGlobalCoins(senderRoles.owner),
      isCoOwner,
      isMod,
      isPremium,
      isAdmin,
      isBotAdmin,
      isBotUser,
      resolveLid: (lidJid: string) => resolveLid(lidJid, groupMeta, sock),
      clearGroupCache: () => GROUP_METADATA_CACHE.delete(from),
      clearGROUP_METADATA_CACHE: () => GROUP_METADATA_CACHE.delete(from),
      reply: async (content: ReplyContent) => {
        const sendable =
          typeof content === "string" ? { text: content } : { ...content };
        if (typeof sendable.text === "string") {
          const extra = (sendable as { mentions?: string[] }).mentions || [];
          (sendable as { mentions?: string[] }).mentions = [
            ...new Set([sender, ...extra]),
          ];
        }
        try {
          const sent = await sock.sendMessage(from, sendable, {
            quoted: msg as unknown as WAMessage,
          });
          recordMediaReply(sent?.message);
          return sent;
        } catch (e1: unknown) {
          logger.warn?.(
            `[${botLabel}] reply con quoted falló (${e1 instanceof Error ? e1.message : String(e1)}), reintentando sin quoted...`,
          );
          try {
            const sent = await sock.sendMessage(from, sendable);
            recordMediaReply(sent?.message);
            return sent;
          } catch (e2: unknown) {
            logger.error?.(
              `[${botLabel}] reply sin quoted también falló: ${e2 instanceof Error ? e2.message : String(e2)} | from: ${from}`,
            );
          }
        }
      },
      react: async (emoji: string) => {
        try {
          return await sock.sendMessage(from, {
            react: { text: emoji, key: msg.key },
          });
        } catch (e: unknown) {
          logger.warn?.(
            `[${botLabel}] react falló: ${e instanceof Error ? e.message : String(e)} | from: ${from}`,
          );
        }
      },
      copy: async (
        text: string,
        copyCode: string,
        buttonText = "📋 Copiar",
        footer?: string,
      ) => {
        try {
          const copyMessage = generateWAMessageFromContent(
            from,
            {
              interactiveMessage: proto.Message.InteractiveMessage.create({
                body: proto.Message.InteractiveMessage.Body.create({ text }),
                footer: proto.Message.InteractiveMessage.Footer.create({
                  text: footer || "",
                }),
                nativeFlowMessage:
                  proto.Message.InteractiveMessage.NativeFlowMessage.create({
                    messageParamsJson: JSON.stringify({}),
                    buttons: [
                      {
                        name: "cta_copy",
                        buttonParamsJson: JSON.stringify({
                          id: "copy_code",
                          display_text: buttonText,
                          copy_code: copyCode,
                        }),
                      },
                    ],
                    messageVersion: 2,
                  }),
              }),
            } as proto.IMessage,
            {
              userJid: sock.user?.id || from,
              quoted: msg as unknown as WAMessage,
            },
          );
          if (!copyMessage.message) {
            throw new Error("No se generó el mensaje de copia.");
          }
          return await sock.relayMessage(from, copyMessage.message, {
            messageId: copyMessage.key.id || undefined,
            additionalNodes: [createNativeFlowNode()],
          });
        } catch (e: unknown) {
          logger.warn?.(
            `[${botLabel}] copy falló: ${e instanceof Error ? e.message : String(e) || e} | from: ${from}`,
          );
          return await sock.sendMessage(
            from,
            {
              text: `${text}\n\n${t("interactionCopyCode", { code: copyCode })}`,
              footer: footer || "",
            },
            { quoted: msg as unknown as WAMessage },
          );
        }
      },
      buttons: async (text: string, buttons: ButtonItem[], footer?: string) => {
        try {
          return await sock.sendMessage(from, {
            text,
            footer: footer || "",
            buttons,
            headerType: 1,
          } as Parameters<typeof sock.sendMessage>[1]);
        } catch (e: unknown) {
          logger.warn?.(
            `[${botLabel}] buttons falló: ${e instanceof Error ? e.message : String(e)} | from: ${from}`,
          );
        }
      },
      options: async (
        text: string,
        sections: OptionSection[],
        footer?: string,
        buttonText = "Ver opciones",
        title = "",
      ) => {
        try {
          const interactive = generateWAMessageFromContent(
            from,
            {
              interactiveMessage: proto.Message.InteractiveMessage.create({
                header: proto.Message.InteractiveMessage.Header.create({
                  title,
                  hasMediaAttachment: false,
                }),
                body: proto.Message.InteractiveMessage.Body.create({ text }),
                footer: proto.Message.InteractiveMessage.Footer.create({
                  text: footer || "",
                }),
                nativeFlowMessage:
                  proto.Message.InteractiveMessage.NativeFlowMessage.create({
                    messageParamsJson: JSON.stringify({}),
                    buttons: [
                      {
                        name: "single_select",
                        buttonParamsJson: JSON.stringify({
                          title: buttonText,
                          sections: sections.map((section: OptionSection) => ({
                            title: String(section.title || ""),
                            rows: (Array.isArray(section.rows)
                              ? section.rows
                              : []
                            ).map((row: OptionRow) => ({
                              id: String(row.rowId || ""),
                              title: String(row.title || ""),
                              description: String(row.description || ""),
                            })),
                          })),
                        }),
                      },
                    ],
                    messageVersion: 2,
                  }),
              }),
            } as proto.IMessage,
            {
              userJid: sock.user?.id || from,
              quoted: msg as unknown as WAMessage,
            },
          );
          if (!interactive.message) {
            throw new Error("No se generó el mensaje interactivo.");
          }
          return await sock.relayMessage(from, interactive.message, {
            messageId: interactive.key.id || undefined,
            additionalNodes: [createNativeFlowNode()],
          });
        } catch (e: unknown) {
          console.error(`[${botLabel}] options falló:`, e);
          return sock.sendMessage(
            from,
            { text: t("interactionOptionsError") },
            { quoted: msg as unknown as WAMessage },
          );
        }
      },
      getPlugins: resolvePlugins,
      getPluginCategories: () => [
        ...new Set(
          [...pluginMap.values()]
            .map((item: CommandPlugin) => String(item?.category ?? "").trim())
            .filter(Boolean),
        ),
      ],
    };

    // Enforce group command restrictions before counters, cooldowns or execution.
    // Read via the active database so a just-updated policy is not hidden by
    // the handler's separate group metadata cache.
    if (isGroup) {
      const latestGroup = runtimeDb.getGroup(from);
      const restricted = latestGroup?.restrictedCommands ?? latestGroup?.data?.restrictedCommands;
      const commandNames = [cmdName, ...(Array.isArray(plugin.name) ? plugin.name : [plugin.name])]
        .map((name) => String(name).trim().toLowerCase());
      const isRestrictionManager = commandNames.includes("restrictcmd");
      if (
        !isRestrictionManager &&
        Array.isArray(restricted) &&
        restricted.some((name) =>
          typeof name === "string" &&
          commandNames.includes(name.trim().replace(/^\./, "").toLowerCase())
        )
      ) {
        return ctx.reply({
          text: t("cmd_value0_value1_value2_el_comand_c9c0f549", {
            value0: "🔒",
            value1: fytBold(t("cmd_aura_reed_95dcfb15")),
            value2: fytBold("COMANDO BLOQUEADO"),
            value3: cmdName,
            value4: "restringido en este grupo",
            value5: fytBold(t("cmd_system_29d43743")),
          }),
        });
      }
    }

    const disabledCategories = groupData?.catBlocked ?? [];
    const pluginCategory = String(plugin.category ?? "")
      .trim()
      .toLowerCase();
    const isCatalogManager = ["disable", "enable"].includes(cmdName);
    if (
      pluginCategory &&
      !isCatalogManager &&
      Array.isArray(disabledCategories) &&
      disabledCategories.some(
        (category: string) => String(category).toLowerCase() === pluginCategory,
      )
    ) {
      return ctx.reply({
        text: PLUGINS_OFF({ pluginCategory, prefix: usedPrefix ?? "." }),
      });
    }

    if (plugin.ownerOnly && !isOwner) return ctx.reply({ text: NOT_OWNER() });
    if (plugin.modOnly && !isMod) return ctx.reply({ text: NOT_MOD() });
    if (plugin.botAdmin && isGroup && !isBotAdmin)
      return ctx.reply({ text: NOT_BOT_ADMIN() });
    if (plugin.adminOnly && isGroup && !isAdmin && !isMod)
      return ctx.reply({ text: NOT_ADMIN() });
    const canUsePremiumCommands =
      isMainBotInstance ||
      isPremBotInstance ||
      isOwner ||
      isMod ||
      isPremium;
    if (plugin.premiumOnly && !canUsePremiumCommands)
      return ctx.reply({ text: NOT_PREMIUM() });
    if (plugin.groupOnly && !isGroup) return ctx.reply({ text: NOT_GROUP() });
    if (plugin.privateOnly && isGroup)
      return ctx.reply({ text: NOT_PRIVATE() });
    if (plugin.botUserOnly && !isBotUser)
      return ctx.reply({ text: NOT_BOT_USER() });

    const isDownloadCmd =
      pluginCategory === "download" ||
      ["pin", "pinterest"].includes(cmdName.toLowerCase());

    if (isDownloadCmd) {
      let mediaType: DownloadMediaType = "document";
      const name = cmdName.toLowerCase();

      if (["pin", "pinterest"].includes(name)) {
        mediaType = "image";
      } else if (
        [
          "docplay",
          "docvideo",
          "doctta",
          "docsoundcloud",
          "docspotify",
          "apk",
          "mediafire",
        ].includes(name)
      ) {
        mediaType = "document";
      } else if (["play", "spotify", "soundcloud", "ttaudio"].includes(name)) {
        mediaType = "audio";
      } else if (
        [
          "play2",
          "video",
          "tiktok",
          "tiktok2",
          "facebook",
          "instagram",
          "x",
        ].includes(name)
      ) {
        mediaType = "video";
      }

      const coinCheck = checkDownloadCoins(sender, mediaType);
      (ctx as Record<string, unknown>)._downloadMediaType = mediaType;
      if (!coinCheck.allowed) {
        const currency = getBotCurrency(ctx.botJid);
        const labels: Record<DownloadMediaType, string> = {
          audio: "Audios",
          video: "Videos",
          image: "Imágenes",
          document: "Documentos",
        };
        const requiredAmount = formatMoney(coinCheck.minCost, currency);
        const userBalance = formatMoney(coinCheck.currentBalance, currency);
        const typeMedia = labels[mediaType];
        const minAmount = formatMoney(coinCheck.minCost, currency);
        const currencyName = currency.name;

        return ctx.reply({
          text: NOT_HAVE_COINS({
            typeMedia,
            requiredAmount,
            userBalance,
            minAmount,
            currencyName,
          }),
        });
      }
    }

    const cooldown = Number(plugin.cooldown);
    // RW manages its own durable free cooldown and optional worker pass.
    const workerAwareRw=plugin.category==="gacha"&&(Array.isArray(plugin.name)?plugin.name[0]:plugin.name)==="rw";
    const workerAwareClaim=plugin.category==="gacha"&&(Array.isArray(plugin.name)?plugin.name[0]:plugin.name)==="claim";
    let runWorkerPass:(()=>Promise<boolean>)|undefined;
    if(workerAwareRw){
      try{
        const {prepareAutomaticRw,runAutomaticWorkerDraw}=await import("./cmd/economy/worker.ts");
        const decision=prepareAutomaticRw(ctx);
        if(decision.kind==="duplicate")return;
        if(decision.kind==="wait")return ctx.reply({
          text:t("cmd_espera_value0_para_volver_a_ju_6c3501cc",{value0:cooldownText(decision.remaining)})
        });
        if(decision.kind==="pass"&&"token" in decision){
          const {token,tickets}=decision;
          runWorkerPass=()=>runAutomaticWorkerDraw(ctx,token,tickets);
        }
      }catch(error){
        logger.warn?.("No se pudo preparar el sorteo Gacha: "+String(error));
        return ctx.reply({text:"No se pudo verificar el sorteo Gacha. Intenta nuevamente."});
      }
    }
    if (Number.isFinite(cooldown) && cooldown > 0 && !workerAwareRw && !workerAwareClaim) {
      const commandName = Array.isArray(plugin.name)
        ? plugin.name[0]
        : plugin.name;
      const cooldownKey = `${from}:${sender}:${String(commandName).toLowerCase()}`;
      const now = Date.now();
      const lastUsedAt = commandCooldowns.get(cooldownKey) ?? 0;
      const remaining = cooldown - (now - lastUsedAt);

      if (remaining > 0) {
        return ctx.reply({
          text: t("cmd_espera_value0_para_volver_a_ju_6c3501cc", {
            value0: cooldownText(remaining),
          }),
        });
      }

      commandCooldowns.set(cooldownKey, now);
    }

    const releaseDownload = isDownloadCmd ? await downloads.acquire(heavyDownload(plugin.name)) : null;
    if (isDownloadCmd && !releaseDownload) {
      rejectedDownload();
      return ctx.reply({ text: "Hay varias descargas en curso. Intenta de nuevo en unos segundos." });
    }
    if (releaseDownload && (sock as any).isClosed) {
      releaseDownload();
      return;
    }
    const statsSender = key.fromMe ? botJid : sender;
    if (statsSender) {
      try {
        const dbStart = performance.now();
        runtimeDb.recordCommandUse(
          statsSender,
          key.fromMe ? undefined : senderLid || undefined,
          isGroup ? from : undefined,
        );
        traffic.rankingWrites++;
        traffic.rankingMs += performance.now() - dbStart;
      } catch (error) {
        logger.warn?.(
          `No se pudo registrar el uso del comando: ${String(error)}`,
        );
      }
    }

    const start = Date.now();
    try {
      if (isDownloadCmd) {
        try {
          await monitorDownload(cmdName, () => plugin.run(ctx));
        } finally {
          releaseDownload?.();
        }
      } else if(runWorkerPass){if(!await runWorkerPass())return;}
      else if(workerAwareRw||workerAwareClaim){if(await plugin.run(ctx)===false)return;}
      else await plugin.run(ctx);
      const downloadState = ctx as Record<string, unknown>;
      if (
        isDownloadCmd &&
        downloadState._downloadSuccess &&
        !downloadState.downloadCharged
      ) {
        chargeDownloadCost(
          sender,
          (downloadState._downloadMediaType as DownloadMediaType) || "document",
          Number(downloadState._downloadSize) || undefined,
        );
        downloadState.downloadCharged = true;
      }
      recordCommandTiming(cmdName, performance.now() - receivedAt, Date.now() - start);
      logger.cmdExec?.({
        cmdName,
        sender: senderNum,
        success: true,
        ms: Date.now() - start,
        botLabel,
      });
      if (isGroup) runtimeOptions.handleCommandXp?.(sender);
    } catch (e: unknown) {
      recordCommandTiming(cmdName, performance.now() - receivedAt, Date.now() - start);
      logger.cmdExec?.({
        cmdName,
        sender: senderNum,
        success: false,
        ms: Date.now() - start,
        botLabel,
      });
      logger.error?.(
        `Comando ${cmdName}: ${e instanceof Error ? e.message : String(e)}`,
      );
      await ctx.react("❌");

      if (
        (e instanceof Error ? e.message : "")
          .toLowerCase()
          .includes("forbidden")
      ) {
        await ctx.reply({ text: NOT_BOT_ADMIN() });
      } else {
        const errorDetails =
          e instanceof Error ? e.stack || e.message : String(e);
        await ctx.reply({ text: ERROR_CMD({ cmdName, errorDetails }) });
      }
    } finally {
      if (
        isGroup &&
        (GROUP_PREFIX_COMMANDS.has(cmdName) ||
          GROUP_META_MUTATING_COMMANDS.has(cmdName))
      ) {
        invalidateGroupCache(from);
      }
      if (BOT_CONFIG_COMMANDS.has(cmdName)) {
        BOT_DB_CACHE.delete(`bot:${botJid}`);
        BOT_DB_CACHE.delete(`bot:${cleanJid(botJid)}`);
      }
    }
  } catch (e: unknown) {
    loggerError(
      runtimeOptions.logger,
      `handleMessage: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

function isProcessedGroupMessage(key: string | null) {
  if (!key || !processedGroupMessages.has(key)) return false;
  traffic.duplicates++;
  return true;
}

export async function handleMessage(
  sock: ExtendedWASocket,
  rawMsg: proto.IWebMessageInfo,
  botLabel = "MAIN",
  mainBotNum: string | null = null,
  activeBotsLive: ExtendedWASocket[] = [],
  runtimeOptions: HandlerOptions = {},
) {
  traffic.received++;
  if (isStaleMessage(sock, rawMsg)) return;
  const content = rawMsg.message;
  if (content && !content.conversation && !content.extendedTextMessage) {
    cacheViewOnce(sock, rawMsg as WAMessage).catch(() => {});
  }

  const from = rawMsg.key?.remoteJid;
  const groupMessageKey =
    from?.endsWith("@g.us") && !rawMsg.key?.fromMe && rawMsg.key?.id
      ? `${from}:${rawMsg.key.id}`
      : null;
  // Cada socket procesa sus estados antes de comprobar duplicados.
  if (!content?.groupStatusMentionMessage && !content?.groupStatusMessageV2 &&
      isProcessedGroupMessage(groupMessageKey)) return;

  let language = "es";

  if (from && from !== "status@broadcast") {
    const isGroup = from.endsWith("@g.us");
    const senderJid = isGroup
      ? rawMsg.key?.participant || rawMsg.participant || ""
      : from;
    const key = (rawMsg as WAMessage).key;
    const senderAlt = isGroup ? key?.participantAlt : key?.remoteJidAlt;
    const primarySender =
      senderJid.endsWith("@lid") && senderAlt?.endsWith("@s.whatsapp.net")
        ? senderAlt
        : senderJid;
    const alternateSender = primarySender === senderJid ? senderAlt : senderJid;

    const userLanguage =
      (primarySender && lookupUserLanguage(cleanJid(primarySender))) ||
      (alternateSender
        ? lookupUserLanguage(cleanJid(alternateSender))
        : undefined);
    const groupLanguage = isGroup ? lookupGroupLanguage(from) : undefined;

    if (isGroup) {
      language = userLanguage ?? groupLanguage ?? "es";
    } else {
      language = userLanguage ?? "es";
    }
  }

  return withLocale(language, () =>
    handleMessageInternal(
      sock,
      rawMsg,
      groupMessageKey,
      botLabel,
      mainBotNum,
      activeBotsLive,
      runtimeOptions,
    ),
  );
}

function loggerError(log: HandlerLogger | undefined, message: string) {
  log?.error?.(message);
  if (!log?.error) {
    console.error(message);
  }
}
