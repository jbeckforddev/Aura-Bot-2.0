import { MessageWindow } from "../core/messageWindow.ts";
import { socketCache } from "../core/socketCache.ts";
import makeWASocket, {
  Browsers,
  DisconnectReason,
  jidNormalizedUser,
  makeCacheableSignalKeyStore,
  useSQLiteAuthState,
  type proto,
} from "baileys";
import { Boom } from "@hapi/boom";
import { LRUCache } from "lru-cache";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  GROUP_METADATA_CACHE,
  getGroupMetadata,
  handleMessage,
  isSupremeOwnerIdentity,
  invalidateGroupCache,
  markSessionStarted,
} from "../handler.ts";
import { getPlugins } from "../core/cmdLoader.ts";
import { buildGroupWelcome } from "../core/groupWelcome.ts";
import {
  handleAntilink,
  handleGroupCall,
  isPrimaryBotForGroup,
} from "../core/groupModeration.ts";
import { db } from "../database/AuraDB.ts";
import {
  registerActiveBot,
  unregisterActiveBot,
} from "./activeBotRegistry.ts";
import {
  findStoredSessionNames,
  moveBotSessionDirectory,
  removeBotSessionDirectories,
} from "./sessionStorage.ts";
import {
  claimPremiumToken,
  isPremiumTokenValidForAccount,
} from "../core/premiumTokens.ts";
import { resolveBotType } from "../core/botType.ts";
import { logInfo, operationLogger } from "../core/logger.ts";
import { trackCache, untrackCache } from "../core/diagnostics.ts";
import type {
  ConnectionOptions,
  ExtendedWASocket,
  GroupCallEvent,
  SubBotLinkRequest,
} from "../types/index";

export type LinkRequest = SubBotLinkRequest;

const CPU_THREADS =
  (globalThis as any).__AURA_HW__?.cpuThreads ??
  (typeof os.availableParallelism === "function"
    ? os.availableParallelism()
    : os.cpus().length || 4);

const activeSubBots = new Map<string, ExtendedWASocket>();
const pendingRequests = new Map<string, Promise<string>>();
const connectionsInProgress = new Set<string>();
const reconnectTimers = new Map<string, NodeJS.Timeout>();
const reconnectAttempts = new Map<string, number>();
const managedReconnects = new Map<string, Promise<void>>();
const subBotLogger = operationLogger.child({ component: "sub-bot" });

const recentMessagesCache = new LRUCache<string, proto.IMessage>({
  max: 4_000,
  ttl: 10 * 60 * 1000,
});
trackCache("subs.recentMessagesCache", recentMessagesCache);

const STARTUP_CONCURRENCY = Math.min(6, Math.max(3, Math.floor(CPU_THREADS / 2)));
const STARTUP_STAGGER_MS = 500;
const WORKER_STEP_DELAY_MS = 350;
const PAIRING_CODE_REQUEST_DELAY_MS = 2500;
const MAX_RECONNECT_ATTEMPTS = 6;
const CLOCK_SKEW_TOLERANCE_SEC = 5;
const SESSION_ROOT = globalThis.subBotSession ?? "./sessions/subs";
const PREM_SESSION_ROOT = globalThis.premBotSession ?? "./sessions/prem";

const SHARED_RUNTIME_LOGGER = {
  message: () => {},
  warn: (payload: unknown) => logInfo(String(payload), "warn"),
  error: (payload: unknown) => logInfo(String(payload), "error"),
  cmdExec: () => {},
};

function extractTimestampSec(ts: unknown): number | null {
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

function setActiveSubBot(sessionName: string, socket: ExtendedWASocket): void {
  activeSubBots.set(sessionName, socket);
  registerActiveBot(sessionName, socket);
}

function deleteActiveSubBot(
  sessionName: string,
  expectedSocket?: ExtendedWASocket,
): void {
  const socket = activeSubBots.get(sessionName);
  if (expectedSocket && socket !== expectedSocket) {
    unregisterActiveBot(sessionName, expectedSocket);
    return;
  }
  activeSubBots.delete(sessionName);
  if (socket) unregisterActiveBot(sessionName, socket);
}

const MAX_CONCURRENT_RECONNECTS = Math.min(
  4,
  Math.max(2, Math.floor(CPU_THREADS / 3)),
);
let activeReconnects = 0;
const reconnectQueue: (() => Promise<void>)[] = [];

function processReconnectQueue() {
  while (
    activeReconnects < MAX_CONCURRENT_RECONNECTS &&
    reconnectQueue.length > 0
  ) {
    const task = reconnectQueue.shift();
    if (!task) break;

    activeReconnects++;
    void task().finally(() => {
      const t = setTimeout(() => {
        activeReconnects = Math.max(0, activeReconnects - 1);
        processReconnectQueue();
      }, 700);
      t.unref?.();
    });
  }
}

function enqueueReconnect(task: () => Promise<void>) {
  reconnectQueue.push(task);
  processReconnectQueue();
}

export function runWithReconnectSlot<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    reconnectQueue.push(async () => {
      try {
        resolve(await task());
      } catch (error) {
        reject(error);
      }
    });
    processReconnectQueue();
  });
}

function createBoundedCacheStore(max: number, ttl: number) {
  const cache = socketCache<any>(max, ttl);
  return {
    get size(): number {
      return cache.size;
    },
    get: <T>(key: string): T | undefined => cache.get(key) as T | undefined,
    set: <T>(key: string, value: T): void => {
      cache.set(key, value);
    },
    del: (key: string): void => {
      cache.delete(key);
    },
    flushAll: (): void => {
      cache.clear();
    },
  };
}

function clearReconnectTimer(sessionName: string) {
  const timer = reconnectTimers.get(sessionName);
  if (!timer) return;
  clearTimeout(timer);
  reconnectTimers.delete(sessionName);
}

async function safelyDestroySocket(
  sock?: ExtendedWASocket | null,
  reason?: Error,
) {
  if (!sock) return;
  (sock as any).isClosed = true;
  (sock as any).isClosing = true;

  try {
    if (sock.ev && typeof sock.ev.removeAllListeners === "function") {
      (sock.ev as any).removeAllListeners();
    }
  } catch {}

  if (sock.ws) {
    try {
      (sock.ws as any).removeAllListeners?.();
      if ((sock.ws as any).readyState !== 3) {
        await new Promise<void>((resolve) => {
          const timeout = setTimeout(resolve, 1500);
          timeout.unref?.();
          sock.ws?.once("close", () => {
            clearTimeout(timeout);
            resolve();
          });
          try {
            sock.ws?.close();
          } catch {
            clearTimeout(timeout);
            resolve();
          }
        });
      }
    } catch {}
  }

  try {
    await sock.end?.(reason);
  } catch {}

  try {
    await (sock as any).closeAuth?.();
  } catch {}
}

export async function unlinkSubBot(
  sessionName: string,
  targetSocket?: ExtendedWASocket,
  reason: string = "desvinculado",
) {
  clearReconnectTimer(sessionName);
  reconnectAttempts.delete(sessionName);
  connectionsInProgress.delete(sessionName);

  const socket = targetSocket || activeSubBots.get(sessionName);
  deleteActiveSubBot(sessionName, socket);
  const botJid = socket?.user?.id ? jidNormalizedUser(socket.user.id) : "";

  if (socket) {
    await safelyDestroySocket(socket);
  }

  try {
    if (botJid) db.deleteBot(botJid);
    db.deleteBot(sessionName);
  } catch (err) {
    logInfo(
      `Error eliminando subbot ${sessionName} de la base de datos: ${String(err)}`,
      "error",
    );
  }

  try {
    await removeBotSessionDirectories(sessionName, {
      prem: PREM_SESSION_ROOT,
      sub: SESSION_ROOT,
    });
  } catch (error) {
    logInfo(
      `No se pudieron eliminar las credenciales de ${sessionName}: ${String(error)}`,
      "error",
    );
  }

  logInfo(
    `Subbot ${sessionName} desvinculado y purgado completamente. Motivo: ${reason}.`,
    "warn",
  );
}

async function cleanSubBot(sessionName: string, targetSocket?: ExtendedWASocket) {
  clearReconnectTimer(sessionName);
  connectionsInProgress.delete(sessionName);

  const current = activeSubBots.get(sessionName);
  if (targetSocket && current && current !== targetSocket) {
    unregisterActiveBot(sessionName, targetSocket);
    await safelyDestroySocket(targetSocket);
    return;
  }
  deleteActiveSubBot(sessionName, targetSocket ?? current);
  if (current) {
    await safelyDestroySocket(current);
  }
}

function scheduleReconnect(sessionName: string, options: ConnectionOptions) {
  clearReconnectTimer(sessionName);
  const attempts = (reconnectAttempts.get(sessionName) ?? 0) + 1;
  reconnectAttempts.set(sessionName, attempts);

  const jitter = Math.floor(Math.random() * 2500) + 1000;
  let delayMs: number;

  if (attempts <= MAX_RECONNECT_ATTEMPTS) {
    delayMs = Math.min(2500 * Math.pow(1.4, attempts - 1), 22000) + jitter;
    logInfo(
      `Reconexión ${attempts}/${MAX_RECONNECT_ATTEMPTS} para ${sessionName} en ${Math.round(delayMs / 1000)}s...`,
      "warn",
    );
  } else {
    delayMs = 3 * 60 * 1000 + jitter;
    logInfo(
      `${sessionName} superó ${MAX_RECONNECT_ATTEMPTS} intentos rápidos. Reintentando en segundo plano en ${Math.round(delayMs / 60000)} min...`,
      "warn",
    );
  }

  const timer = setTimeout(() => {
    reconnectTimers.delete(sessionName);
    enqueueReconnect(async () => {
      try {
        await connectSubBot(sessionName, options);
      } catch (error) {
        logInfo(
          `Falló la reconexión de ${sessionName}: ${String(error)}`,
          "error",
        );
        scheduleReconnect(sessionName, options);
      }
    });
  }, delayMs);
  timer.unref?.();
  reconnectTimers.set(sessionName, timer);
}

async function connectSubBot(
  sessionName: string,
  options: ConnectionOptions = {},
): Promise<ExtendedWASocket | null | undefined> {
  if (connectionsInProgress.has(sessionName)) {
    logInfo(
      `Ya hay una conexión en curso para ${sessionName}; se reutiliza la instancia activa.`,
      "warn",
    );
    return activeSubBots.get(sessionName);
  }
  connectionsInProgress.add(sessionName);

  const existingSocket = activeSubBots.get(sessionName);
  if (existingSocket) {
    deleteActiveSubBot(sessionName, existingSocket);
    await safelyDestroySocket(existingSocket);
  }

  let authState: Awaited<ReturnType<typeof useSQLiteAuthState>>;
  let sessionDir: string;
  try {
    sessionDir = await moveBotSessionDirectory(sessionName, "Sub-Bot", {
      prem: PREM_SESSION_ROOT,
      sub: SESSION_ROOT,
    });
    await mkdir(sessionDir, { recursive: true });
    authState = await useSQLiteAuthState(sessionDir);
  } catch (error) {
    connectionsInProgress.delete(sessionName);
    logInfo(
      `No se pudo abrir la sesión ${sessionName}: ${String(error)}`,
      "error",
    );
    throw error;
  }

  logInfo(
    `${options.allowPairing === false ? "Restaurando" : "Iniciando"} sesión ${sessionName} en ${sessionDir}.`,
    "info",
  );

  const { state, saveCreds, close: closeAuthState } = authState;
  const isRegistered = Boolean(state.creds?.registered || state.creds?.me);
  logInfo(
    `Sesión ${sessionName}: ${isRegistered ? "credenciales encontradas" : "requiere vinculación"}.`,
    isRegistered ? "success" : "pairing",
  );

  if (!isRegistered && options.allowPairing === false) {
    logInfo(
      `No hay credenciales válidas para restaurar ${sessionName}; se detiene la conexión automática.`,
      "warn",
    );
    try {
      closeAuthState?.();
    } catch {}
    await rm(sessionDir, { recursive: true, force: true }).catch(() => undefined);
    connectionsInProgress.delete(sessionName);
    return null;
  }

  const signalKeyCache = createBoundedCacheStore(6_000, 15 * 60 * 1000);
  const msgRetryCounterCache = createBoundedCacheStore(1_500, 5 * 60 * 1000);
  const userDevicesCache = createBoundedCacheStore(5_000, 15 * 60 * 1000);

  const trackedSubbotCaches: Array<{ name: string; cache: { readonly size: number } }> = [];
  const trackSubbotCache = (name: string, cache: { readonly size: number }) => {
    trackCache(name, cache);
    trackedSubbotCaches.push({ name, cache });
  };
  const untrackSubbotCaches = () => {
    for (const entry of trackedSubbotCaches) {
      untrackCache(entry.name, entry.cache);
    }
    trackedSubbotCaches.length = 0;
  };
  trackSubbotCache("subs.signalKeyCache", signalKeyCache);
  trackSubbotCache("subs.msgRetryCounterCache", msgRetryCounterCache);
  trackSubbotCache("subs.userDevicesCache", userDevicesCache);

  let socket: ExtendedWASocket;
  try {
    socket = makeWASocket({
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, subBotLogger, signalKeyCache),
      },
      msgRetryCounterCache,
      userDevicesCache,
      getMessage: async (key) => {
        if (!key?.id || !key.remoteJid) return undefined;
        return recentMessagesCache.get(`${sessionName}:${key.remoteJid}:${key.id}`);
      },
      printQRInTerminal: false,
      browser: Browsers.ubuntu("Chrome"),
      logger: subBotLogger,
      connectTimeoutMs: 60000,
      defaultQueryTimeoutMs: 60000,
      keepAliveIntervalMs: 25000,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      disableLinkPreviews: true,
      markOnlineOnConnect: true,
      generateHighQualityLinkPreview: false,
      retryRequestDelayMs: 250,
      maxMsgRetryCount: 3,
      cachedGroupMetadata: async (jid) => GROUP_METADATA_CACHE.get(jid),
    }) as ExtendedWASocket;
  } catch (error) {
    connectionsInProgress.delete(sessionName);
    try {
      closeAuthState?.();
    } catch {}
    untrackSubbotCaches();
    throw error;
  }

  logInfo(`Socket creado para ${sessionName}.`, "info");
  socket.isSubBot = true;
  socket.botType = "Sub-Bot";
  socket.subBotId = sessionName;
  socket.sessionName = sessionName;

  let sessionReadyAtSec = markSessionStarted(socket);

  socket.ws?.on("CB:status", async (node: any) => {
    try {
      if (typeof (socket as any).sendMessageAck === "function") {
        await (socket as any).sendMessageAck(node);
      } else if (typeof (socket as any).sendNode === "function") {
        await (socket as any).sendNode({
          tag: "ack",
          attrs: {
            id: node?.attrs?.id,
            to: node?.attrs?.from,
            class: node?.tag || "status",
            ...(node?.attrs?.participant ? { participant: node.attrs.participant } : {}),
            ...(node?.attrs?.type ? { type: node.attrs.type } : {}),
          },
        });
      }
    } catch {}
  });

  let saveTimer: NodeJS.Timeout | null = null;
  let credentialsDirty = false;
  let authStateClosing = false;
  let authStateClosePromise: Promise<void> | null = null;
  let credentialsWriteQueue: Promise<void> = Promise.resolve();

  const persistCredentials = (force = false) => {
    if (!credentialsDirty) return credentialsWriteQueue;
    if (authStateClosing && !force) return credentialsWriteQueue;
    credentialsDirty = false;
    credentialsWriteQueue = credentialsWriteQueue
      .catch(() => {})
      .then(async () => {
        try {
          await saveCreds();
        } catch (error) {
          credentialsDirty = true;
          logInfo(`Error guardando credenciales de ${sessionName}: ${String(error)}`, "error");
        }
      });
    return credentialsWriteQueue;
  };

  const closeAuth = () => {
    if (authStateClosePromise) return authStateClosePromise;
    authStateClosing = true;
    authStateClosePromise = (async () => {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      try {
        await persistCredentials(true);
      } catch (error) {
        logInfo(`Error guardando credenciales antes de cerrar ${sessionName}: ${String(error)}`, "warn");
      }
      try {
        signalKeyCache.flushAll();
        msgRetryCounterCache.flushAll();
        userDevicesCache.flushAll();
      } catch {}
      try {
        untrackSubbotCaches();
      } catch {}
      try {
        closeAuthState?.();
      } catch (error) {
        logInfo(`Error cerrando auth de ${sessionName}: ${String(error)}`, "warn");
      }
    })();
    return authStateClosePromise;
  };
  (socket as any).closeAuth = closeAuth;

  socket.ev.on("creds.update", () => {
    if (authStateClosing) return;
    credentialsDirty = true;
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void persistCredentials();
    }, 800);
    saveTimer.unref?.();
  });

  setActiveSubBot(sessionName, socket);

  let connected = isRegistered;
  let pairingExpired = false;
  let pairingCodeRequested = false;
  let connectionClosed = false;
  let pairingTimer: NodeJS.Timeout | undefined;
  const knownGroupJids = socketCache<true>(2_000, 60 * 60 * 1000);
  const seenSocketMessages = new MessageWindow(4_000);

  trackSubbotCache("subs.knownGroupJids", knownGroupJids);
  trackSubbotCache("subs.seenSocketMessages", seenSocketMessages);

  const handleMessageOptions = {
    db,
    config: { prefix: globalThis.DEFAULT_PREFIXES ?? ["."] },
    getPlugins,
    checkAntilink: ({
      sock: messageSock,
      msg: antilinkMessage,
      body,
      isAdmin,
      isOwner,
      isBotAdmin,
    }: {
      sock: ExtendedWASocket;
      msg: any;
      body: string;
      isAdmin: boolean;
      isOwner: boolean;
      isBotAdmin: boolean;
    }) =>
      handleAntilink(
        messageSock,
        antilinkMessage,
        body,
        isAdmin,
        isOwner,
        isBotAdmin,
                  db,
      ),
    logger: SHARED_RUNTIME_LOGGER,
  };

  try {
    const existingBot = db.getBot(sessionName);
    if (Array.isArray(existingBot?.groups)) {
      for (const g of existingBot.groups) {
        if (g) knownGroupJids.set(g, true);
      }
    }
  } catch {}

  if (!isRegistered) {
    pairingTimer = setTimeout(() => {
      if (connected) return;
      pairingExpired = true;
      logInfo(
        `Venció el tiempo de vinculación de ${sessionName}.`,
        "warn",
      );
      void (async () => {
        await unlinkSubBot(sessionName, socket, "tiempo de vinculación agotado");
        await options.onPairingExpired?.();
      })();
    }, options.pairingTimeoutMs ?? 60000);
    pairingTimer.unref?.();
  }

  socket.ev.on("connection.update", async (update) => {
    if (update.qr && (options.pairingMethod ?? "qr") === "qr") {
      logInfo(
        `QR generado para ${sessionName}; entregándolo al solicitante.`,
        "pairing",
      );
      await options.onQr?.(update.qr);
    }

    if (
      update.qr &&
      !isRegistered &&
      options.pairingMethod === "code" &&
      options.pairingPhone &&
      !pairingCodeRequested
    ) {
      pairingCodeRequested = true;
      try {
        logInfo(
          `Esperando ${PAIRING_CODE_REQUEST_DELAY_MS} ms antes de solicitar el código de ${sessionName}.`,
          "info",
        );
        await sleep(PAIRING_CODE_REQUEST_DELAY_MS);
        if (pairingExpired || connectionClosed || connected) return;
        logInfo(
          `Solicitando código de vinculación para ${sessionName}.`,
          "pairing",
        );
        const rawCode = await socket.requestPairingCode(
          options.pairingPhone.replace(/\D/g, ""),
        );
        logInfo(
          `Código generado para ${sessionName}; entregándolo al solicitante.`,
          "success",
        );
        await options.onPairingCode?.(
          rawCode.match(/.{1,4}/g)?.join("-") || rawCode,
        );
      } catch (error) {
        pairingCodeRequested = false;
        logInfo(
          `Error solicitando el código para ${sessionName}: ${String(error)}`,
          "error",
        );
        await options.onPairingError?.(
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    }

    if (update.connection === "open") {
      connected = true;
      sessionReadyAtSec = markSessionStarted(socket);
      connectionsInProgress.delete(sessionName);
      if (pairingTimer) clearTimeout(pairingTimer);
      reconnectAttempts.delete(sessionName);
      const botJid = jidNormalizedUser(socket.user?.id || "");
      const previousBot = db.getBot(botJid);
      let botId = String(
        (socket.user as unknown as Record<string, unknown> | undefined)?.lid || "",
      ).trim();
      if (!botId) {
        try {
          botId = String(
            (await socket.signalRepository?.lidMapping?.getLIDForPN(botJid)) || "",
          ).trim();
        } catch {}
      }
      const botLid = botId.replace(/@lid$/, "") || null;
      const phoneNumber = botJid.split("@")[0].split(":")[0].replace(/\D/g, "");
      const premiumToken = String(
        options.premiumToken ?? previousBot?.data?.premiumToken ?? "",
      )
        .trim()
        .toLowerCase();
      if (premiumToken && options.requesterJid) {
        claimPremiumToken(premiumToken, options.requesterJid, botJid);
      }
      const botType =
        premiumToken && isPremiumTokenValidForAccount(premiumToken, botJid)
          ? "Prem-Bot"
          : "Sub-Bot";
      socket.botType = botType;
      const hasCustomName = Boolean(
        previousBot?.data?.customBotName && previousBot?.bot_name,
      );
      const botName = hasCustomName
        ? previousBot.bot_name
        : String(
            previousBot?.bot_name ||
              (socket.user as unknown as Record<string, unknown> | undefined)?.name ||
              (socket.user as unknown as Record<string, unknown> | undefined)?.notify ||
              "",
          ).trim() || null;

      socket.subBotId = botLid ? `${botLid}@lid` : botJid;
      db.setBot(botJid, {
        bot_id: socket.subBotId,
        bot_name: botName,
        phone_number: phoneNumber,
        lid: botLid,
        groups: Array.isArray(previousBot?.groups) ? previousBot.groups : [],
        isMain: 0,
        bot_type: botType,
        status: "active",
        sessionName,
        currentBanner: previousBot?.currentBanner ?? null,
        currentAudio: previousBot?.currentAudio ?? null,
        data: {
          ...(previousBot?.data || {}),
          sessionName,
          ...(premiumToken ? { premiumToken } : {}),
        },
      });
      db.setUser(botJid, {
        jid: botJid,
        lid: botLid ? `${botLid}@lid` : null,
        username: botName,
        pushName: botName,
        phone_number: phoneNumber,
      });
      if (sessionName !== botJid) db.deleteBot(sessionName);
      setActiveSubBot(sessionName, socket);
      db.invalidateBotDbCache?.(botJid);
      db.invalidateBotDbCache?.(sessionName);
      logInfo(
        `Usuario ${botName ?? "sin nombre"} (${botJid}) vinculado con éxito como ${botType}. Sesión: ${sessionName}.`,
        "success",
      );
      await options.onConnected?.(botType);
      return;
    }

    if (update.connection !== "close") return;
    connectionClosed = true;
    connectionsInProgress.delete(sessionName);
    knownGroupJids.clear();
    seenSocketMessages.clear();
    if (pairingTimer) clearTimeout(pairingTimer);

    const error = update.lastDisconnect?.error;
    const statusCode =
      new Boom(error).output?.statusCode ||
      (error as { statusCode?: number } | undefined)?.statusCode ||
      0;
    logInfo(
      `${sessionName} se desconectó. Código: ${statusCode || "N/A"}. Motivo: ${error?.message || "desconocido"}.`,
      statusCode ? "warn" : "info",
    );
    const botJid = socket.user?.id ? jidNormalizedUser(socket.user.id) : "";
    if (botJid && connected) {
      db.setBot(botJid, { status: "offline" });
      db.invalidateBotDbCache?.(botJid);
    }

    if (socket.manualLogout) {
      logInfo(`Cierre manual completado para ${sessionName}.`, "info");
      await unlinkSubBot(sessionName, socket, "cierre manual por comando");
      await options.onDisconnected?.();
      return;
    }
    if (pairingExpired) return;

    if (statusCode === DisconnectReason.loggedOut) {
      await unlinkSubBot(
        sessionName,
        socket,
        `sesión cerrada por WhatsApp (Código: 401)`,
      );
      await options.onDisconnected?.();
      await options.onSessionClosed?.("loggedOut");
      return;
    }

    if (!isRegistered && !connected) {
      const invalidPairing = [
        DisconnectReason.forbidden,
        DisconnectReason.multideviceMismatch,
      ].includes(statusCode as never);

      if (invalidPairing) {
        await unlinkSubBot(
          sessionName,
          socket,
          `vinculación rechazada por WhatsApp (Código: ${statusCode || "N/A"})`,
        );
        await options.onDisconnected?.();
        await options.onPairingError?.(
          new Error(`WhatsApp rechazó la vinculación (código ${statusCode || "desconocido"}).`),
        );
        return;
      }

      deleteActiveSubBot(sessionName, socket);
      await safelyDestroySocket(socket);
      await options.onDisconnected?.();
      logInfo(
        `Conexión de ${sessionName} interrumpida durante vinculación (${statusCode}); se reintentará automáticamente.`,
        "warn",
      );
      scheduleReconnect(sessionName, options);
      return;
    }

    if (statusCode === DisconnectReason.connectionReplaced) {
      logInfo(
        `Sesión ${sessionName} fue reemplazada por otra instancia o cliente externo (Código 440). Se suspende la reconexión automática para evitar conflicto en bucle.`,
        "warn",
      );
      deleteActiveSubBot(sessionName, socket);
      clearReconnectTimer(sessionName);
      reconnectAttempts.delete(sessionName);
      await safelyDestroySocket(socket);
      await options.onDisconnected?.();
      return;
    }

    deleteActiveSubBot(sessionName, socket);
    await safelyDestroySocket(socket);
    await options.onDisconnected?.();
    scheduleReconnect(sessionName, options);
  });

  socket.ev.on("messages.upsert", ({ messages, type }) => {
    if (type !== "notify" || !Array.isArray(messages) || messages.length === 0) return;
    if ((socket as any).isClosed) return;
    if (socket.user?.id) reconnectAttempts.delete(sessionName);

    const minTimestampSec = sessionReadyAtSec - CLOCK_SKEW_TOLERANCE_SEC;

    for (const message of messages) {
      if (!message?.message) continue;
      const msgTsSec = extractTimestampSec(message.messageTimestamp);
      if (msgTsSec !== null && msgTsSec < minTimestampSec) continue;
      const msgId = message.key?.id;
      if (msgId) {
        const dedupKey = `${message.key?.remoteJid || ""}:${msgId}`;
        if (seenSocketMessages.has(dedupKey)) continue;
        seenSocketMessages.add(dedupKey);
        recentMessagesCache.set(`${sessionName}:${dedupKey}`, message.message);
      }

      void (async () => {
        if ((socket as any).isClosed) return;
        try {
          const groupJid = message.key?.remoteJid;
          if (groupJid?.endsWith("@g.us") && !knownGroupJids.has(groupJid)) {
            if (socket.user?.id) db.addBotGroup(socket.user.id, groupJid);
            knownGroupJids.set(groupJid, true);
          }
          await handleMessage(
            socket,
            message,
            "SUB",
            socket.user?.id || null,
            [],
            handleMessageOptions,
          );
        } catch (error) {
          logInfo(`Error procesando mensaje de ${sessionName}: ${String(error)}`, "error");
        }
      })();
    }
  });

  socket.ev.on("call", (calls: unknown[]) => {
    if (!Array.isArray(calls)) return;
    for (const call of calls) {
      void handleGroupCall(socket, call as GroupCallEvent, db).catch(() => undefined);
    }
  });

  socket.ev.on("groups.update", (updates) => {
    for (const update of updates) {
      if (update.id) invalidateGroupCache(update.id);
    }
  });

  socket.ev.on("group-participants.update", async ({ id, participants, action, author }) => {
    if (!id) return;
    invalidateGroupCache(id);

    // Reponer automáticamente al Owner principal si alguien lo degrada.
    if (
      action === "demote" &&
      Array.isArray(participants) &&
      isPrimaryBotForGroup(socket, id, db)
    ) {
      for (const participant of participants) {
        const participantId = typeof participant === "string"
          ? participant
          : participant?.id;
        if (!participantId) continue;
        let isPrimaryOwner = isSupremeOwnerIdentity(
          participantId,
          typeof participant === "object" ? (participant as any)?.lid : undefined,
        );
        if (!isPrimaryOwner && participantId.endsWith("@s.whatsapp.net")) {
          try {
            const resolvedLid = await socket.signalRepository?.lidMapping?.getLIDForPN(participantId);
            isPrimaryOwner = isSupremeOwnerIdentity(resolvedLid);
          } catch {}
        }
        if (!isPrimaryOwner) continue;
        try {
          await socket.groupParticipantsUpdate(id, [participantId], "promote");
        } catch (error) {
          logInfo(
            `No se pudo restaurar el admin del Owner principal en ${id}: ${error instanceof Error ? error.message : String(error)}`,
            "warn",
          );
        }
      }
    }
    if (
      Array.isArray(participants) &&
      (action === "promote" || action === "demote") &&
      isPrimaryBotForGroup(socket, id, db) &&
      db.getGroup(id).alerts
    ) {
      const targets = participants
        .map((participant: string | { id?: string }) =>
          typeof participant === "string" ? participant : participant?.id,
        )
        .filter((jid): jid is string => Boolean(jid));
      if (targets.length) {
        const promoted = action === "promote";
        const actor = typeof author === "string" && author.trim() ? author.trim() : "";
        const actorLine = actor
          ? `┃ Responsable: @${actor.split("@")[0]}\n`
          : "┃ Responsable: No identificado por WhatsApp\n";
        const mentions = actor ? [...targets, actor] : targets;
        await socket.sendMessage(id, {
          text: `╭〔 🔔 AURA REED 〕⬣\n┃ ${promoted ? "⬆️ 𝐀𝐃𝐌𝐈𝐍𝐈𝐒𝐓𝐑𝐀𝐃𝐎𝐑 𝐏𝐑𝐎𝐌𝐎𝐕𝐈𝐃𝐎" : "⬇️ 𝐀𝐃𝐌𝐈𝐍𝐈𝐒𝐓𝐑𝐀𝐃𝐎𝐑 𝐃𝐄𝐆𝐑𝐀𝐃𝐀𝐃𝐎"}\n${actorLine}┃ Usuario(s): ${targets.map((jid) => "@" + jid.split("@")[0]).join(", ")}\n╰〔 SYSTEM 〕⬣`,
          mentions: [...new Set(mentions)],
        });
      }
    }

    if (
      !Array.isArray(participants) ||
      (action !== "add" && action !== "remove") ||
      !isPrimaryBotForGroup(socket, id, db)
    ) {
      return;
    }

    void (async () => {
      try {
        const group = db.getGroup(id);
        const setting = action === "add" ? "welcome" : "goodbye";
        if (!group[setting]) return;
        const metadata = await getGroupMetadata(id, socket);
        const participantJids = participants
          .map((participant: string | { id?: string }) =>
            typeof participant === "string" ? participant : participant?.id,
          )
          .filter((participant): participant is string => Boolean(participant));
        const result = buildGroupWelcome({
          action,
          group: { ...group, group_name: group.group_name || id },
          metadata,
          participants: participantJids,
        });
        if (result) await socket.sendMessage(id, result);
      } catch (error) {
        logInfo(`Error de participantes en ${id}: ${String(error)}`, "error");
      }
    })();
  });

  try {
    await options.onSocketCreated?.(socket);
  } finally {
    connectionsInProgress.delete(sessionName);
  }

  return socket;
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });

function normalizePhone(value: unknown): string {
  const raw = String(value || "")
    .split("@")[0]
    .split(":")[0]
    .replace(/\D/g, "");
  return raw.length >= 7 && raw.length <= 15 ? raw : "";
}

function sessionNameFor(requester: string, fallbackPhone?: string): string {
  const cleanId =
    normalizePhone(fallbackPhone) ||
    normalizePhone(requester) ||
    String(requester || "")
      .split("@")[0]
      .split(":")[0]
      .replace(/[^a-zA-Z0-9_-]/g, "");
  return `sub-${cleanId || "bot"}`;
}

export function getActiveSubBots(): ExtendedWASocket[] {
  const list: ExtendedWASocket[] = [];
  for (const socket of activeSubBots.values()) {
    if (!socket || !socket.user?.id || (socket as any).isClosed) {
      continue;
    }
    list.push(socket);
  }
  return list;
}

export function forgetActiveSubBot(sessionName: string) {
  void unlinkSubBot(sessionName, undefined, "olvidado manualmente");
}

export async function suspendSubBot(sessionName: string): Promise<void> {
  clearReconnectTimer(sessionName);
  reconnectAttempts.delete(sessionName);
  await cleanSubBot(sessionName);
}

export async function requestSubBotLink(request: LinkRequest): Promise<string> {
  const manualPhone = normalizePhone(request.phoneNumber);
  const storedPhone = normalizePhone(db.getUser(request.requester)?.phone_number);
  const jidPhone = String(request.requester || "").endsWith("@s.whatsapp.net")
    ? normalizePhone(request.requester)
    : "";
  const pairingPhone = manualPhone || storedPhone || jidPhone;

  if (request.method === "code" && !pairingPhone) {
    throw new Error("No se pudo obtener un número de teléfono válido para la vinculación.");
  }

  const sessionName = sessionNameFor(request.requester, pairingPhone);
  logInfo(
    `Solicitud ${request.method} recibida. Sesión: ${sessionName}.`,
    "pairing",
  );

  const existingPending = pendingRequests.get(sessionName);
  if (existingPending) {
    if (request.botType === "Prem-Bot") {
      throw new Error(
        `Ya existe una vinculación pendiente para ${sessionName}; espera a que termine antes de usar el token.`,
      );
    }
    logInfo(
      `Ya hay una vinculación pendiente para ${sessionName}; se espera esa solicitud.`,
      "warn",
    );
    return existingPending;
  }

  const task = (async () => {
    if (activeSubBots.has(sessionName)) {
      await cleanSubBot(sessionName);
    }

    let managedSocket: ExtendedWASocket | undefined;

    const options: ConnectionOptions = {
      pairingMethod: request.method,
      allowPairing: true,
      pairingPhone,
      botType: request.botType ?? "Sub-Bot",
      premiumToken: request.premiumToken,
      requesterJid: request.requester,
      onSocketCreated: (socket) => {
        managedSocket = socket;
        setActiveSubBot(sessionName, socket);
      },
      pairingTimeoutMs: 60_000,
      onQr: request.onQr,
      onPairingCode: request.onPairingCode,
      onConnected: request.onConnected,
      onPairingError: async (error) => {
        await unlinkSubBot(sessionName, managedSocket, "error de vinculación");
        await request.onPairingError?.(error);
      },
      onPairingExpired: async () => {
        await unlinkSubBot(sessionName, managedSocket, "tiempo de vinculación agotado");
        await request.onPairingExpired?.();
      },
      onSessionClosed: async (reason) => {
        await request.onSessionClosed?.(reason);
      },
    };

    const connection = await connectSubBot(sessionName, options);
    if (connection) {
      managedSocket = connection;
      setActiveSubBot(sessionName, connection);
    }

    return sessionName;
  })();

  pendingRequests.set(sessionName, task);

  try {
    return await task;
  } catch (error) {
    logInfo(
      `No se pudo iniciar la sesión ${sessionName}: ${String(error)}`,
      "error",
    );
    throw error;
  } finally {
    pendingRequests.delete(sessionName);
  }
}

export async function reconnectSubBot(
  sessionName: string,
  botType: "Prem-Bot" | "Sub-Bot",
  premiumToken?: string,
): Promise<void> {
  const pending = managedReconnects.get(sessionName);
  if (pending) return pending;

  const task = (async () => {
    const socket = activeSubBots.get(sessionName);
    if (socket) await cleanSubBot(sessionName, socket);
    const options: ConnectionOptions = {
      allowPairing: false,
      botType,
      premiumToken,
      onSocketCreated: (nextSocket) => {
        setActiveSubBot(sessionName, nextSocket);
      },
    };
    try {
      const connection = await connectSubBot(sessionName, options);
      if (connection) setActiveSubBot(sessionName, connection);
    } catch (error) {
      if (socket?.user?.id) {
        db.setBot(socket.user.id, { status: "offline" });
      }
      scheduleReconnect(sessionName, options);
      throw error;
    }
  })();

  managedReconnects.set(sessionName, task);
  try {
    await task;
  } finally {
    managedReconnects.delete(sessionName);
  }
}

export async function startSavedSubBots() {
  const bots = db.getAllBots();
  const sessionsToStart: Array<{
    sessionName: string;
    botType: "Prem-Bot" | "Sub-Bot";
    premiumToken?: string;
  }> = [];
  const seenSessions = new Set<string>();

  for (const bot of bots) {
    const rawJid = String(bot.jid || "");
    if (rawJid.startsWith("sub-")) {
      try {
        db.deleteBot(rawJid);
      } catch {}
      continue;
    }

    if (bot.isMain) continue;

    let parsedData: Record<string, unknown> | undefined;
    if (typeof bot.data === "string") {
      try {
        parsedData = JSON.parse(bot.data);
      } catch {}
    } else if (bot.data && typeof bot.data === "object") {
      parsedData = bot.data as Record<string, unknown>;
    }

    const sessionName = String(
      parsedData?.sessionName || (bot.phone_number ? `sub-${bot.phone_number}` : ""),
    ).trim();
    const premiumToken = String(parsedData?.premiumToken ?? "").trim().toLowerCase();
    if (premiumToken) continue;
    const isPremium = Boolean(
      premiumToken &&
        isPremiumTokenValidForAccount(premiumToken, bot.jid),
    );
    if (resolveBotType(bot.bot_type) !== (isPremium ? "Prem-Bot" : "Sub-Bot")) {
      db.setBot(bot.jid, { bot_type: isPremium ? "Prem-Bot" : "Sub-Bot" });
    }

    if (
      !sessionName ||
      seenSessions.has(sessionName) ||
      activeSubBots.has(sessionName) ||
      pendingRequests.has(sessionName)
    ) {
      continue;
    }

    const sessionDir = await moveBotSessionDirectory(sessionName, "Sub-Bot", {
      prem: PREM_SESSION_ROOT,
      sub: SESSION_ROOT,
    });
    const dbFile = path.join(sessionDir, "session.db");
    if (!existsSync(dbFile)) {
      logInfo(
        `Subbot ${sessionName} (${rawJid}) sin sesión en disco. Depurando registro huérfano...`,
        "info",
      );
      try {
        db.deleteBot(rawJid);
        db.deleteBot(sessionName);
      } catch {}
      continue;
    }

    seenSessions.add(sessionName);
    sessionsToStart.push({
      sessionName,
      botType: isPremium ? "Prem-Bot" : "Sub-Bot",
      ...(premiumToken ? { premiumToken } : {}),
    });
  }

  const storedSessions = await findStoredSessionNames(SESSION_ROOT, "sub");
  for (const sessionName of storedSessions) {
    if (
      seenSessions.has(sessionName) ||
      activeSubBots.has(sessionName) ||
      pendingRequests.has(sessionName)
    ) {
      continue;
    }
    seenSessions.add(sessionName);
    sessionsToStart.push({ sessionName, botType: "Sub-Bot" });
    logInfo(
      `Sesión ${sessionName} recuperada desde disco sin registro en la base de datos.`,
      "info",
    );
  }

  logInfo(`Iniciando ${sessionsToStart.length} sub-bot(s) guardado(s).`, "info");
  if (sessionsToStart.length === 0) {
    logInfo("No hay sesiones de subbots guardadas para restaurar.", "info");
    return;
  }

  let currentIndex = 0;

  const worker = async (workerIdx: number) => {
    if (workerIdx > 0) {
      await sleep(workerIdx * STARTUP_STAGGER_MS);
    }

    while (true) {
      const idx = currentIndex++;
      if (idx >= sessionsToStart.length) break;

      const session = sessionsToStart[idx];
      const { sessionName } = session;
      if (activeSubBots.has(sessionName) || pendingRequests.has(sessionName)) {
        continue;
      }

      let managedSocket: ExtendedWASocket | undefined;
      const restoreOptions: ConnectionOptions = {
        allowPairing: false,
        botType: session.botType,
        premiumToken: session.premiumToken,
        onSocketCreated: (socket) => {
          managedSocket = socket;
          setActiveSubBot(sessionName, socket);
        },
      };

      try {
        logInfo(
          `Restaurando ${sessionName} (${idx + 1}/${sessionsToStart.length}).`,
          "info",
        );
        const connection = await connectSubBot(sessionName, restoreOptions);

        if (connection) {
          managedSocket = connection;
          setActiveSubBot(sessionName, connection);
          logInfo(`Socket de ${sessionName} iniciado.`, "success");
        }
      } catch (error) {
        logInfo(
          `No se pudo restaurar ${sessionName}: ${String(error)}`,
          "error",
        );
        await cleanSubBot(sessionName, managedSocket);
        scheduleReconnect(sessionName, restoreOptions);
      }

      if (currentIndex < sessionsToStart.length) {
        await sleep(WORKER_STEP_DELAY_MS);
      }
    }
  };

  const workerCount = Math.min(STARTUP_CONCURRENCY, sessionsToStart.length);
  await Promise.allSettled(
    Array.from({ length: workerCount }, (_, i) => worker(i)),
  );
}
