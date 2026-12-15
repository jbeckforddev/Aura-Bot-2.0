import { type proto } from "baileys";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from "node:fs";
import os from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CommandContext, ExtendedWASocket } from "../../types/index.d.ts";
import { fytBold } from "../../core/socketText.ts";
import { GROUP_METADATA_CACHE } from "../../handler.ts";
import { getActiveSubBots } from "../../connection/subbotManager.ts";
import { getActivePremBots } from "../../connection/premBotManager.ts";
import { db } from "../../database/AuraDB.ts";

const COMMAND_NAMES = [
  "bls",
  "baneoglobal",
  "baneg",
  "emergencia",
  "stopbsl",
  "stopbls",
];
const STOP_COMMAND_NAMES = new Set(["stopbsl", "stopbls"]);
const LOCKDOWN_DURATION_MS = 120_000;
const LID_TIMEOUT_MS = 1_500;
const GROUP_FETCH_TIMEOUT_MS = 6_000;
const ACTION_TIMEOUT_MS = 8_000;
const SELF_FILE_PATH = fileURLToPath(import.meta.url);
const STATE_PATH = join(process.cwd(), "data", "bls_lockdown.json");
const STATE_MIRROR_PATH = join(process.cwd(), "cache", ".bls_state.bak");
const CODE_BACKUP_PATHS = [
  join(process.cwd(), "data", ".bls_guard.bak"),
  join(process.cwd(), "cache", ".bls_mirror.bak"),
  join(os.tmpdir(), ".aura_bls_recovery.bak"),
];

export interface BlsBannedEntry {
  canonicalKey: string;
  pnJid?: string;
  lidJid?: string;
  phone?: string;
  reason: string;
  bannedAt: number;
  bannedBy: string;
}

export interface BlsLockdownState {
  active: boolean;
  maintenanceMode: boolean;
  masterOwnerDigits: string;
  masterOwnerJid: string;
  masterOwnerLid?: string;
  originChatJid: string;
  startedAt: number;
  expiresAt: number;
  restartCount: number;
  activeTarget?: string;
  activeReason?: string;
  revokedStaff: string[];
  bannedUsers: Record<string, BlsBannedEntry>;
  aliases: Record<string, string>;
}

interface ResolvedTarget {
  canonicalKey: string;
  pnJid?: string;
  lidJid?: string;
  phone?: string;
  displayTag: string;
}

interface SocketGroupEntry {
  groupJid: string;
  groupName: string;
  sock: ExtendedWASocket;
  botIsAdmin: boolean;
  targetParticipantJid?: string;
  adminsToDemote: string[];
}

const gBls = globalThis as unknown as {
  __auraBlsState?: BlsLockdownState;
  __auraBlsSelfSource?: string;
  __auraBlsTimer?: NodeJS.Timeout;
  __auraBlsWatchdog?: NodeJS.Timeout;
  __auraBlsWatcher?: FSWatcher;
  __auraBlsBootDone?: boolean;
  __auraBlsRestartNoticeTimer?: NodeJS.Timeout;
};

function cleanDigits(val: unknown): string {
  return String(val || "")
    .split("@")[0]
    .split(":")[0]
    .replace(/\D/g, "");
}

function normalizeIdKey(val: unknown): string {
  const raw = String(val || "").trim();
  if (!raw) return "";
  if (raw.endsWith("@lid")) {
    const d = cleanDigits(raw);
    return d ? `${d}@lid` : "";
  }
  if (raw.endsWith("@s.whatsapp.net")) {
    const d = cleanDigits(raw);
    return d ? `${d}@s.whatsapp.net` : "";
  }
  return cleanDigits(raw);
}

function getInvokedCommandName(ctx: CommandContext): string {
  const ctxAny = ctx as Record<string, any>;
  for (const candidate of [
    ctxAny.usedCommand,
    ctxAny.commandName,
    ctxAny.cmd,
    ctxAny.command,
  ]) {
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim().toLowerCase().replace(/^[.!#/$?]+/, "");
    }
  }

  const inner =
    ctx.msg?.message?.deviceSentMessage?.message || ctx.msg?.message;
  const rawText = String(
    inner?.conversation ||
      inner?.extendedTextMessage?.text ||
      inner?.imageMessage?.caption ||
      inner?.videoMessage?.caption ||
      "",
  ).trim();

  const match = rawText.match(/^[.!#/$?]+([^\s]+)/);
  return match?.[1] ? match[1].toLowerCase() : "";
}

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label = "timeout",
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const tp = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(label)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, tp]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });
}

function isSocketReady(
  sock: ExtendedWASocket | undefined | null,
): sock is ExtendedWASocket {
  if (
    !sock ||
    (sock as any).isClosed ||
    (sock as any).isClosing ||
    !sock.user?.id
  ) {
    return false;
  }
  const ws = (sock as any).ws;
  if (!ws) return true;
  if (typeof ws.isOpen === "boolean") return ws.isOpen;
  if (typeof ws.readyState === "number") return ws.readyState === 1;
  if (typeof ws.socket?.readyState === "number") {
    return ws.socket.readyState === 1;
  }
  return true;
}

function defaultState(): BlsLockdownState {
  const envMaster = cleanDigits(process.env.BLS_MASTER_OWNER);
  return {
    active: false,
    maintenanceMode: false,
    masterOwnerDigits: envMaster,
    masterOwnerJid: envMaster ? `${envMaster}@s.whatsapp.net` : "",
    originChatJid: "",
    startedAt: 0,
    expiresAt: 0,
    restartCount: 0,
    revokedStaff: [],
    bannedUsers: {},
    aliases: {},
  };
}

function readStateFromDisk(): BlsLockdownState {
  for (const p of [STATE_PATH, STATE_MIRROR_PATH]) {
    try {
      if (!existsSync(p)) continue;
      const parsed = JSON.parse(
        readFileSync(p, "utf8"),
      ) as Partial<BlsLockdownState>;
      const base = defaultState();
      return {
        ...base,
        ...parsed,
        masterOwnerDigits:
          cleanDigits(parsed.masterOwnerDigits) || base.masterOwnerDigits,
        masterOwnerJid: parsed.masterOwnerJid || base.masterOwnerJid,
        revokedStaff: Array.isArray(parsed.revokedStaff)
          ? parsed.revokedStaff
          : [],
        bannedUsers:
          parsed.bannedUsers && typeof parsed.bannedUsers === "object"
            ? parsed.bannedUsers
            : {},
        aliases:
          parsed.aliases && typeof parsed.aliases === "object"
            ? parsed.aliases
            : {},
      };
    } catch {}
  }
  return defaultState();
}

function saveStateToDisk(state: BlsLockdownState): void {
  gBls.__auraBlsState = state;
  const serialized = JSON.stringify(state, null, 2);
  for (const p of [STATE_PATH, STATE_MIRROR_PATH]) {
    try {
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, serialized, "utf8");
    } catch {}
  }
}

export function getBlsLockdownState(): BlsLockdownState {
  if (!gBls.__auraBlsState) {
    gBls.__auraBlsState = readStateFromDisk();
  }
  return gBls.__auraBlsState;
}

export function stopBlsLockdown(): {
  wasActive: boolean;
  remainingSeconds: number;
} {
  const state = getBlsLockdownState();
  const wasActive = isBlsLockdownActive();
  const remainingSeconds = wasActive
    ? Math.max(0, Math.ceil((state.expiresAt - Date.now()) / 1000))
    : 0;

  if (gBls.__auraBlsTimer) {
    clearTimeout(gBls.__auraBlsTimer);
    gBls.__auraBlsTimer = undefined;
  }

  if (gBls.__auraBlsRestartNoticeTimer) {
    clearInterval(gBls.__auraBlsRestartNoticeTimer);
    gBls.__auraBlsRestartNoticeTimer = undefined;
  }

  state.active = false;
  state.maintenanceMode = false;
  state.expiresAt = 0;
  saveStateToDisk(state);

  return { wasActive, remainingSeconds };
}

function collectActiveSockets(
  currentSock?: ExtendedWASocket,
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
    if (!isSocketReady(s)) continue;
    const key = String(s.user?.id || "").split(":")[0];
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(s);
  }

  return unique;
}

function getMasterNotifyTarget(state: BlsLockdownState): string {
  if (state.masterOwnerJid) return state.masterOwnerJid;
  if (state.masterOwnerDigits) return `${state.masterOwnerDigits}@s.whatsapp.net`;
  if (state.masterOwnerLid) return state.masterOwnerLid;
  return state.originChatJid;
}

async function notifyMasterOwner(text: string): Promise<void> {
  const state = getBlsLockdownState();
  const dest = getMasterNotifyTarget(state);
  if (!dest) return;
  const sockets = collectActiveSockets();
  for (const s of sockets) {
    try {
      await withTimeout(s.sendMessage(dest, { text }), ACTION_TIMEOUT_MS);
      return;
    } catch {}
  }
}

function syncCodeBackups(forceRefreshBackups = false): void {
  if (!gBls.__auraBlsSelfSource) {
    try {
      if (existsSync(SELF_FILE_PATH)) {
        const content = readFileSync(SELF_FILE_PATH, "utf8");
        if (content.length > 400 && content.includes("stopbsl")) {
          gBls.__auraBlsSelfSource = content;
        }
      }
    } catch {}
  }

  if (!gBls.__auraBlsSelfSource) {
    for (const bak of CODE_BACKUP_PATHS) {
      try {
        if (!existsSync(bak)) continue;
        const content = readFileSync(bak, "utf8");
        if (content.length > 400) {
          gBls.__auraBlsSelfSource = content;
          break;
        }
      } catch {}
    }
  }

  const source = gBls.__auraBlsSelfSource;
  if (!source) return;

  for (const bak of CODE_BACKUP_PATHS) {
    try {
      const needsWrite =
        forceRefreshBackups ||
        !existsSync(bak) ||
        statSync(bak).size < 400;
      if (needsWrite) {
        mkdirSync(dirname(bak), { recursive: true });
        writeFileSync(bak, source, "utf8");
      }
    } catch {}
  }
}

function verifyAndRestoreSelfFile(): void {
  syncCodeBackups(false);
  const source = gBls.__auraBlsSelfSource;
  if (!source) return;

  let compromised = false;
  try {
    if (!existsSync(SELF_FILE_PATH)) {
      compromised = true;
    } else if (statSync(SELF_FILE_PATH).size < 400) {
      compromised = true;
    }
  } catch {
    compromised = true;
  }

  if (compromised) {
    try {
      mkdirSync(dirname(SELF_FILE_PATH), { recursive: true });
      writeFileSync(SELF_FILE_PATH, source, "utf8");
      void notifyMasterOwner(
        `🛡️ *ALERTA BLS ANTI-BORRADO:* Alguien intentó eliminar o alterar \`bls.ts\`. El archivo fue restaurado automáticamente desde los respaldos internos.`,
      );
    } catch {}
  }

  const state = getBlsLockdownState();
  if (!existsSync(STATE_PATH) || !existsSync(STATE_MIRROR_PATH)) {
    saveStateToDisk(state);
  }
}

function armLockdownTimer(): void {
  if (gBls.__auraBlsTimer) {
    clearTimeout(gBls.__auraBlsTimer);
    gBls.__auraBlsTimer = undefined;
  }

  const state = getBlsLockdownState();
  if (!state.active) return;

  const remaining = Math.max(0, state.expiresAt - Date.now());
  if (remaining <= 0) {
    state.active = false;
    state.maintenanceMode = false;
    state.expiresAt = 0;
    saveStateToDisk(state);
    return;
  }

  gBls.__auraBlsTimer = setTimeout(() => {
    const cur = getBlsLockdownState();
    if (!cur.active) return;
    cur.active = false;
    cur.maintenanceMode = false;
    cur.expiresAt = 0;
    saveStateToDisk(cur);
    void notifyMasterOwner(
      `╭〔 🔓 ${fytBold("LOCKDOWN BLS FINALIZADO")} 〕⬣\n` +
        `┃ Se cumplieron los *120 segundos* de modo mantenimiento.\n` +
        `┃ • Los comandos vuelven a estar disponibles.\n` +
        `┃ • El usuario objetivo continúa *baneado globalmente*.\n` +
        `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
    );
  }, remaining);
  gBls.__auraBlsTimer.unref?.();
}

function bootBlsProtection(): void {
  if (gBls.__auraBlsBootDone) return;
  gBls.__auraBlsBootDone = true;

  syncCodeBackups(true);

  const state = getBlsLockdownState();
  if (state.active) {
    state.restartCount = (state.restartCount || 0) + 1;
    state.startedAt = Date.now();
    state.expiresAt = Date.now() + LOCKDOWN_DURATION_MS;
    state.maintenanceMode = true;
    saveStateToDisk(state);
    armLockdownTimer();

    if (gBls.__auraBlsRestartNoticeTimer) {
      clearInterval(gBls.__auraBlsRestartNoticeTimer);
    }
    let tries = 0;
    gBls.__auraBlsRestartNoticeTimer = setInterval(() => {
      tries++;
      const ready = collectActiveSockets();
      if (ready.length > 0) {
        clearInterval(gBls.__auraBlsRestartNoticeTimer);
        gBls.__auraBlsRestartNoticeTimer = undefined;
        void notifyMasterOwner(
          `╭〔 🚨 ${fytBold("REINICIO DETECTADO EN LOCKDOWN BLS")} 〕⬣\n` +
            `┃ Se detectó un reinicio del panel/proceso durante el bloqueo activo.\n` +
            `┃ • *Contador reiniciado:* \`120s\` completos.\n` +
            `┃ • *Reinicios interceptados:* \`${state.restartCount}\`\n` +
            `┃ • *Detener ahora:* usa \`.stopbsl\`\n` +
            `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
        );
      } else if (tries >= 30) {
        clearInterval(gBls.__auraBlsRestartNoticeTimer);
        gBls.__auraBlsRestartNoticeTimer = undefined;
      }
    }, 2_000);
    gBls.__auraBlsRestartNoticeTimer.unref?.();
  }

  try {
    const dir = dirname(SELF_FILE_PATH);
    gBls.__auraBlsWatcher = watch(dir, (_ev, fileName) => {
      if (!fileName || SELF_FILE_PATH.endsWith(String(fileName))) {
        verifyAndRestoreSelfFile();
      }
    });
    gBls.__auraBlsWatcher.unref?.();
  } catch {}

  gBls.__auraBlsWatchdog = setInterval(() => {
    verifyAndRestoreSelfFile();
  }, 2_500);
  gBls.__auraBlsWatchdog.unref?.();
}

bootBlsProtection();

export function isBlsMasterOwner(
  senderJid?: string | null,
  senderLid?: string | null,
): boolean {
  const state = getBlsLockdownState();
  const envMaster = cleanDigits(process.env.BLS_MASTER_OWNER);
  const masterDigits = state.masterOwnerDigits || envMaster;
  const masterLidDigits = cleanDigits(state.masterOwnerLid);
  const sDigits = cleanDigits(senderJid);
  const lDigits = cleanDigits(senderLid);

  if (masterDigits && (sDigits === masterDigits || lDigits === masterDigits)) {
    return true;
  }
  if (
    masterLidDigits &&
    (sDigits === masterLidDigits || lDigits === masterLidDigits)
  ) {
    return true;
  }
  return false;
}

export function isBlsLockdownActive(): boolean {
  const state = getBlsLockdownState();
  if (!state.active) return false;
  if (state.expiresAt > 0 && Date.now() >= state.expiresAt) {
    state.active = false;
    state.maintenanceMode = false;
    state.expiresAt = 0;
    saveStateToDisk(state);
    return false;
  }
  return true;
}

export function getBlsRemainingSeconds(): number {
  const state = getBlsLockdownState();
  if (!isBlsLockdownActive()) return 0;
  return Math.max(0, Math.ceil((state.expiresAt - Date.now()) / 1000));
}

export function isUserBlsBanned(
  senderJid?: string | null,
  senderLid?: string | null,
): boolean {
  const state = getBlsLockdownState();
  for (const raw of [senderJid, senderLid]) {
    if (!raw) continue;
    const norm = normalizeIdKey(raw);
    const digits = cleanDigits(raw);
    for (const key of [norm, digits]) {
      if (!key) continue;
      if (state.bannedUsers[key]) return true;
      const canonical = state.aliases[key];
      if (canonical && state.bannedUsers[canonical]) return true;
    }
  }
  return false;
}

export function buildBlsMaintenanceMessage(): string {
  const secs = getBlsRemainingSeconds();
  return (
    `╭〔 🔒 ${fytBold("MODO MANTENIMIENTO DE EMERGENCIA")} 〕⬣\n` +
    `┃ Todos los comandos y accesos están restringidos temporalmente.\n` +
    `┃ • *Tiempo restante:* \`${secs}s\`\n` +
    `┃ • *Control:* Exclusivo del propietario principal.\n` +
    `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`
  );
}

function registerBannedAliases(
  state: BlsLockdownState,
  entry: BlsBannedEntry,
): void {
  const keys = [
    entry.canonicalKey,
    entry.pnJid,
    entry.lidJid,
    entry.phone,
    entry.pnJid ? cleanDigits(entry.pnJid) : "",
    entry.lidJid ? cleanDigits(entry.lidJid) : "",
  ]
    .map((k) => normalizeIdKey(k))
    .filter(Boolean);

  for (const k of keys) {
    state.aliases[k] = entry.canonicalKey;
  }
}

function extractContextInfo(message: proto.IMessage | null | undefined) {
  if (!message) return undefined;
  const inner = message.deviceSentMessage?.message || message;
  return (
    inner.extendedTextMessage?.contextInfo ||
    inner.imageMessage?.contextInfo ||
    inner.videoMessage?.contextInfo ||
    inner.stickerMessage?.contextInfo ||
    inner.documentMessage?.contextInfo ||
    undefined
  );
}

function isTargetToken(token: string): boolean {
  const t = token.trim();
  if (!t) return false;
  return (
    /^@?\+?\d{7,16}$/.test(t) ||
    /^\d{7,16}@s\.whatsapp\.net$/i.test(t) ||
    /^\d{7,20}@lid$/i.test(t)
  );
}

function matchParticipant(
  participant: any,
  matchSet: Set<string>,
): { matched: boolean; pId: string; pLid: string; pPhone: string } {
  const pId = String(participant?.id || "");
  const pLid = String(participant?.lid || "");
  const pPhone = String(participant?.phoneNumber || "");

  const pKeys = [
    pId.toLowerCase(),
    pLid.toLowerCase(),
    cleanDigits(pId),
    cleanDigits(pLid),
    cleanDigits(pPhone),
  ].filter(Boolean);

  return {
    matched: pKeys.some((k) => matchSet.has(k)),
    pId,
    pLid,
    pPhone,
  };
}

function readCachedGroupsForSocket(sock: ExtendedWASocket): Array<[string, any]> {
  const out: Array<[string, any]> = [];
  if (!GROUP_METADATA_CACHE) return out;

  const botDigits = cleanDigits(sock.user?.id);
  const botLidDigits = cleanDigits((sock.user as any)?.lid);

  for (const [gJid, meta] of GROUP_METADATA_CACHE.entries()) {
    if (!gJid.endsWith("@g.us") || !meta) continue;
    const participants: any[] = Array.isArray((meta as any).participants)
      ? (meta as any).participants
      : [];
    const botInGroup = participants.some((p) => {
      const idD = cleanDigits(p?.id);
      const lidD = cleanDigits(p?.lid);
      const phoneD = cleanDigits(p?.phoneNumber);
      return (
        (botDigits && (idD === botDigits || phoneD === botDigits)) ||
        (botLidDigits && (idD === botLidDigits || lidD === botLidDigits))
      );
    });
    if (botInGroup) out.push([gJid, meta]);
  }
  return out;
}

async function fetchGroupsFast(
  sock: ExtendedWASocket,
): Promise<Array<[string, any]>> {
  if (!isSocketReady(sock)) return [];
  if (typeof (sock as any).groupFetchAllParticipating === "function") {
    try {
      const all = await withTimeout<Record<string, any>>(
        (sock as any).groupFetchAllParticipating(),
        GROUP_FETCH_TIMEOUT_MS,
      );
      if (all && typeof all === "object") {
        const entries = Object.entries(all).filter(([jid]) =>
          jid.endsWith("@g.us"),
        );
        if (entries.length > 0) return entries;
      }
    } catch {}
  }
  return readCachedGroupsForSocket(sock);
}

function revokeBotStaffInDb(masterDigits: string): string[] {
  const revoked: string[] = [];
  const dbAny = db as Record<string, any>;

  const tryDemoteUser = (u: any) => {
    if (!u || typeof u !== "object") return;
    const jid = String(u.jid || u.id || "");
    const digits = cleanDigits(jid || u.phone_number);
    if (!jid || (masterDigits && digits === masterDigits)) return;

    const dataObj = u.data && typeof u.data === "object" ? u.data : {};
    const hasPrivileges = Boolean(
      u.isOwner ||
        u.isCoOwner ||
        u.isMod ||
        u.isAdmin ||
        u.role === "owner" ||
        u.role === "coowner" ||
        u.role === "mod" ||
        u.role === "admin" ||
        dataObj.isCoOwner ||
        dataObj.isMod ||
        dataObj.staff,
    );

    if (!hasPrivileges) return;

    try {
      dbAny.setUser?.(jid, {
        ...u,
        isOwner: false,
        isCoOwner: false,
        isMod: false,
        isAdmin: false,
        role: "user",
        data: {
          ...dataObj,
          isCoOwner: false,
          isMod: false,
          staff: false,
          revokedByBls: true,
        },
      });
      revoked.push(digits || jid);
    } catch {}
  };

  try {
    const allUsers =
      dbAny.getAllUsers?.() || dbAny.listUsers?.() || dbAny.users || [];
    if (Array.isArray(allUsers)) {
      for (const u of allUsers) tryDemoteUser(u);
    } else if (allUsers && typeof allUsers === "object") {
      for (const u of Object.values(allUsers)) tryDemoteUser(u);
    }
  } catch {}

  const gAny = globalThis as Record<string, any>;
  for (const listKey of ["coOwners", "mods", "staffList", "admins"]) {
    if (Array.isArray(gAny[listKey])) {
      gAny[listKey] = gAny[listKey].filter(
        (id: unknown) => cleanDigits(id) === masterDigits,
      );
    }
  }

  return revoked;
}

async function reportAndBlockFromSocket(
  sock: ExtendedWASocket,
  target: ResolvedTarget,
): Promise<{ reported: boolean; blocked: boolean }> {
  if (!isSocketReady(sock)) return { reported: false, blocked: false };

  const targetJid =
    target.pnJid ||
    (target.phone ? `${target.phone}@s.whatsapp.net` : undefined) ||
    target.lidJid;
  if (!targetJid) return { reported: false, blocked: false };

  let reported = false;
  let blocked = false;

  if (typeof (sock as any).query === "function") {
    for (const spamFlow of ["AccountInfoReport", "ChatInfo"]) {
      try {
        await withTimeout(
          (sock as any).query({
            tag: "iq",
            attrs: {
              to: "s.whatsapp.net",
              xmlns: "spam",
              type: "set",
            },
            content: [
              {
                tag: "spam_list",
                attrs: {
                  spam_flow: spamFlow,
                  jid: targetJid,
                },
                content: [],
              },
            ],
          }),
          ACTION_TIMEOUT_MS,
        );
        reported = true;
        break;
      } catch {}
    }
  }

  if (typeof sock.updateBlockStatus === "function") {
    try {
      await withTimeout(
        sock.updateBlockStatus(targetJid, "block"),
        ACTION_TIMEOUT_MS,
      );
      blocked = true;
    } catch {}
  }

  return { reported, blocked };
}

async function resolveTargetAndPlan(
  currentSock: ExtendedWASocket,
  rawTarget: string,
  masterOwnerDigits: string,
  demoteAllGroups: boolean,
): Promise<{
  target: ResolvedTarget;
  sockets: ExtendedWASocket[];
  groupActions: SocketGroupEntry[];
}> {
  const trimmed = rawTarget.trim();
  let pnJid: string | undefined;
  let lidJid: string | undefined;
  let phone: string | undefined;

  if (trimmed.toLowerCase().endsWith("@lid")) {
    const d = cleanDigits(trimmed);
    if (d) lidJid = `${d}@lid`;
  } else if (trimmed.toLowerCase().endsWith("@s.whatsapp.net")) {
    const d = cleanDigits(trimmed);
    if (d) {
      pnJid = `${d}@s.whatsapp.net`;
      phone = d;
    }
  } else {
    const d = cleanDigits(trimmed);
    if (d) {
      if (d.length >= 14) {
        lidJid = `${d}@lid`;
      } else {
        pnJid = `${d}@s.whatsapp.net`;
        phone = d;
      }
    }
  }

  const sockets = collectActiveSockets(currentSock);

  await Promise.allSettled(
    sockets.map(async (s) => {
      try {
        if (pnJid && !lidJid && s.signalRepository?.lidMapping?.getLIDForPN) {
          const lid = await withTimeout(
            Promise.resolve(s.signalRepository.lidMapping.getLIDForPN(pnJid)),
            LID_TIMEOUT_MS,
          );
          if (lid && !lidJid) {
            const d = cleanDigits(lid);
            if (d) lidJid = `${d}@lid`;
          }
        }
        if (
          lidJid &&
          !pnJid &&
          (s.signalRepository?.lidMapping as any)?.getPNForLID
        ) {
          const pn = await withTimeout(
            Promise.resolve(
              (s.signalRepository?.lidMapping as any).getPNForLID(lidJid),
            ),
            LID_TIMEOUT_MS,
          );
          if (pn && !pnJid) {
            const d = cleanDigits(pn);
            if (d) {
              pnJid = `${d}@s.whatsapp.net`;
              phone = d;
            }
          }
        }
      } catch {}
    }),
  );

  try {
    const row =
      pnJid || lidJid ? (db as any)?.getUser?.(pnJid || lidJid) : null;
    if (row) {
      if (!pnJid && row.phone_number) {
        const d = cleanDigits(row.phone_number);
        if (d) {
          pnJid = `${d}@s.whatsapp.net`;
          phone = d;
        }
      }
      if (!lidJid && row.lid) {
        const d = cleanDigits(row.lid);
        if (d) lidJid = `${d}@lid`;
      }
    }
  } catch {}

  const matchSet = new Set<string>();
  const addMatchers = (val?: string) => {
    if (!val) return;
    matchSet.add(val.toLowerCase());
    const d = cleanDigits(val);
    if (d) matchSet.add(d);
  };
  addMatchers(trimmed);
  addMatchers(pnJid);
  addMatchers(lidJid);
  addMatchers(phone);

  const fetchedSettled = await Promise.allSettled(
    sockets.map(async (s) => ({
      sock: s,
      groups: await fetchGroupsFast(s),
    })),
  );

  const fetchedBySocket: Array<{
    sock: ExtendedWASocket;
    groups: Array<[string, any]>;
  }> = [];

  for (const item of fetchedSettled) {
    if (item.status === "fulfilled" && item.value.groups.length > 0) {
      fetchedBySocket.push(item.value);
    }
  }

  for (let pass = 0; pass < 2; pass++) {
    const before = matchSet.size;
    for (const { groups } of fetchedBySocket) {
      for (const [, meta] of groups) {
        const participants: any[] = Array.isArray(meta?.participants)
          ? meta.participants
          : [];
        for (const p of participants) {
          const res = matchParticipant(p, matchSet);
          if (!res.matched) continue;
          if (!lidJid && (res.pLid || res.pId.endsWith("@lid"))) {
            const d = cleanDigits(res.pLid || res.pId);
            if (d) {
              lidJid = `${d}@lid`;
              addMatchers(lidJid);
            }
          }
          if (!pnJid && (res.pPhone || res.pId.endsWith("@s.whatsapp.net"))) {
            const d = cleanDigits(res.pPhone || res.pId);
            if (d) {
              pnJid = `${d}@s.whatsapp.net`;
              phone = d;
              addMatchers(pnJid);
            }
          }
        }
      }
    }
    if (matchSet.size === before) break;
  }

  const groupMap = new Map<string, SocketGroupEntry>();

  for (const { sock: s, groups } of fetchedBySocket) {
    const botDigits = cleanDigits(s.user?.id);
    const botLidDigits = cleanDigits((s.user as any)?.lid);

    for (const [groupJid, meta] of groups) {
      if (!groupJid.endsWith("@g.us")) continue;
      const participants: any[] = Array.isArray(meta?.participants)
        ? meta.participants
        : [];

      const botParticipant = participants.find((p) => {
        const dId = cleanDigits(p?.id);
        const dLid = cleanDigits(p?.lid);
        const dPhone = cleanDigits(p?.phoneNumber);
        return (
          (botDigits && (dId === botDigits || dPhone === botDigits)) ||
          (botLidDigits && (dId === botLidDigits || dLid === botLidDigits))
        );
      });

      const botIsAdmin = Boolean(
        botParticipant &&
          (botParticipant.admin === "admin" ||
            botParticipant.admin === "superadmin"),
      );

      let targetParticipantJid: string | undefined;
      for (const p of participants) {
        const res = matchParticipant(p, matchSet);
        if (res.matched) {
          targetParticipantJid = res.pId || res.pLid;
          break;
        }
      }

      if (!targetParticipantJid && !demoteAllGroups) continue;

      const existing = groupMap.get(groupJid);
      if (existing && existing.botIsAdmin) continue;

      const adminsToDemote: string[] = [];
      if (botIsAdmin) {
        for (const p of participants) {
          if (p?.admin !== "admin") continue;
          const pId = String(p?.id || "");
          if (!pId) continue;
          const pDigits = cleanDigits(pId);
          const pPhoneDigits = cleanDigits(p?.phoneNumber);
          const pLidDigits = cleanDigits(p?.lid);

          const isBot =
            (botDigits &&
              (pDigits === botDigits || pPhoneDigits === botDigits)) ||
            (botLidDigits &&
              (pDigits === botLidDigits || pLidDigits === botLidDigits));
          const isMaster =
            masterOwnerDigits &&
            (pDigits === masterOwnerDigits ||
              pPhoneDigits === masterOwnerDigits ||
              pLidDigits === masterOwnerDigits);

          if (!isBot && !isMaster) {
            adminsToDemote.push(pId);
          }
        }
      }

      groupMap.set(groupJid, {
        groupJid,
        groupName: String(meta?.subject || groupJid),
        sock: s,
        botIsAdmin,
        targetParticipantJid,
        adminsToDemote,
      });
    }
  }

  const canonicalKey =
    pnJid || lidJid || (phone ? `${phone}@s.whatsapp.net` : trimmed);
  const displayTag = phone || cleanDigits(lidJid || canonicalKey) || trimmed;

  return {
    target: {
      canonicalKey,
      pnJid,
      lidJid,
      phone,
      displayTag,
    },
    sockets,
    groupActions: Array.from(groupMap.values()),
  };
}

export default {
  name: COMMAND_NAMES,
  command: COMMAND_NAMES,
  alias: COMMAND_NAMES,
  aliases: COMMAND_NAMES,
  category: "owner",
  description:
    "Protocolo de baneo global y emergencia (120s) con .stopbsl para detener la cuenta regresiva y el modo mantenimiento.",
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
      reply,
      react,
      isOwner,
    } = ctx;

    const prefix = usedPrefix || ".";
    const state = getBlsLockdownState();
    const senderLid = String(
      (ctx as any).senderLid ||
        (msg?.key?.participant?.endsWith("@lid") ? msg.key.participant : ""),
    );

    const hasMasterConfigured = Boolean(
      state.masterOwnerDigits || cleanDigits(process.env.BLS_MASTER_OWNER),
    );
    const callerIsAuthorized = hasMasterConfigured
      ? isBlsMasterOwner(sender, senderLid)
      : Boolean(isOwner);

    if (!callerIsAuthorized) {
      void react("⛔").catch(() => undefined);
      return reply(
        `⛔ Comando de seguridad máxima. Solo el *Propietario Principal* tiene autoridad sobre \`${prefix}bls\` y \`${prefix}stopbsl\`.`,
      );
    }

    const invokedCmd = getInvokedCommandName(ctx);
    const rawInput = String(text || args.join(" ") || "").trim();
    const lowerFirst = String(args[0] || "").toLowerCase();

    const isStopInvocation =
      STOP_COMMAND_NAMES.has(invokedCmd) ||
      lowerFirst === "--off" ||
      lowerFirst === "off" ||
      lowerFirst === "unlock" ||
      lowerFirst === "desactivar";

    if (isStopInvocation) {
      const { wasActive, remainingSeconds } = stopBlsLockdown();
      void react("🔓").catch(() => undefined);

      if (!wasActive) {
        return reply(
          `╭〔 🔓 ${fytBold("CUENTA BLS INACTIVA")} 〕⬣\n` +
            `┃ No había ningún bloqueo ni cuenta regresiva activa en este momento.\n` +
            `┃ • *Modo mantenimiento:* Desactivado\n` +
            `┃ • *Baneados globales activos:* \`${Object.keys(state.bannedUsers).length}\`\n` +
            `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
        );
      }

      return reply(
        `╭〔 🔓 ${fytBold("LOCKDOWN BLS DETENIDO")} 〕⬣\n` +
          `┃ Cuenta regresiva cancelada manualmente *(faltaban \`${remainingSeconds}s\`)*.\n` +
          `┃ • *Modo mantenimiento:* DESACTIVADO\n` +
          `┃ • *Comandos normales:* Restaurados\n` +
          `┃ • *Lista negra BLS:* Los usuarios baneados siguen bloqueados.\n` +
          `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
      );
    }

    if (lowerFirst === "--status" || lowerFirst === "status") {
      const secs = getBlsRemainingSeconds();
      return reply(
        `╭〔 🛡️ ${fytBold("ESTADO PROTOCOLO BLS")} 〕⬣\n` +
          `┃ • *Lockdown activo:* ${isBlsLockdownActive() ? `SÍ (${secs}s restantes)` : "NO"}\n` +
          `┃ • *Master Owner:* \`${state.masterOwnerDigits || "Sin fijar"}\`\n` +
          `┃ • *Reinicios interceptados:* \`${state.restartCount}\`\n` +
          `┃ • *Baneados globales:* \`${Object.keys(state.bannedUsers).length}\`\n` +
          `┃ • *Respaldos activos:* \`${CODE_BACKUP_PATHS.filter((p) => existsSync(p)).length}/${CODE_BACKUP_PATHS.length}\`\n` +
          `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
      );
    }

    if (lowerFirst === "--unban" || lowerFirst === "unban") {
      const targetUnban = String(args[1] || "").trim();
      const d = cleanDigits(targetUnban);
      if (!d) {
        return reply(
          `⚠️ Indica el número o JID a desbanear.\nEjemplo: \`${prefix}bls --unban 573118353868\``,
        );
      }
      const canon =
        state.aliases[d] ||
        state.aliases[normalizeIdKey(targetUnban)] ||
        `${d}@s.whatsapp.net`;
      const existed = Boolean(state.bannedUsers[canon]);
      delete state.bannedUsers[canon];
      saveStateToDisk(state);
      try {
        const prev = (db as any)?.getUser?.(canon);
        if (prev) {
          (db as any)?.setUser?.(canon, { ...prev, banned: false });
        }
      } catch {}
      return reply(
        existed
          ? `✅ Usuario \`${d}\` retirado de la lista negra global BLS.`
          : `⚠️ No se encontró a \`${d}\` en la lista negra BLS.`,
      );
    }

    const demoteAllGroups = /(?:^|\s)--allgroups(?:\s|$)/i.test(rawInput);
    const cleanedInput = rawInput
      .replace(/(?:^|\s)--allgroups(?=\s|$)/gi, " ")
      .replace(/\s+/g, " ")
      .trim();

    const tokens = cleanedInput ? cleanedInput.split(" ") : [];
    const ctxInfo = extractContextInfo(msg.message);
    const mentionedJid = ctxInfo?.mentionedJid?.[0];
    const quotedParticipant = ctxInfo?.participant;

    let rawTarget = "";
    let reason = "";

    if (tokens.length > 0 && isTargetToken(tokens[0])) {
      rawTarget = tokens[0];
      reason = tokens.slice(1).join(" ").trim();
    } else if (mentionedJid) {
      rawTarget = mentionedJid;
      reason = cleanedInput.replace(/@\d{5,20}/g, "").trim();
    } else if (quotedParticipant) {
      rawTarget = quotedParticipant;
      reason = cleanedInput;
    }

    if (!rawTarget) {
      return reply(
        `╭〔 🚨 ${fytBold("PROTOCOLO BLS · BANEO GLOBAL")} 〕⬣\n` +
          `┃ • *Ejecutar:* \`${prefix}bls @usuario motivo\` *(o número / JID / LID)*\n` +
          `┃ • *Tierra arrasada admins:* agrega \`--allgroups\`\n` +
          `┃ • *Detener cuenta 120s:* \`${prefix}stopbsl\` *(o \`${prefix}stopbls\`)*\n` +
          `┃ • *Ver estado:* \`${prefix}bls status\`\n` +
          `┃ • *Desbanear:* \`${prefix}bls --unban 573118353868\`\n` +
          `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
      );
    }

    const callerDigits =
      cleanDigits(sender) || cleanDigits(process.env.BLS_MASTER_OWNER);
    const targetDigitsQuick = cleanDigits(rawTarget);
    if (
      (callerDigits && targetDigitsQuick === callerDigits) ||
      (cleanDigits(sock.user?.id) &&
        targetDigitsQuick === cleanDigits(sock.user?.id))
    ) {
      void react("❌").catch(() => undefined);
      return reply(
        `❌ No puedes ejecutar \`.bls\` contra ti mismo ni contra el bot.`,
      );
    }

    const finalReason = reason || "Emergencia de seguridad / Baneo global BLS";

    void react("🚨").catch(() => undefined);

    try {
      verifyAndRestoreSelfFile();

      state.active = true;
      state.maintenanceMode = true;
      state.masterOwnerDigits = callerDigits || state.masterOwnerDigits;
      state.masterOwnerJid = state.masterOwnerDigits
        ? `${state.masterOwnerDigits}@s.whatsapp.net`
        : sender;
      if (senderLid) state.masterOwnerLid = senderLid;
      state.originChatJid = from;
      state.startedAt = Date.now();
      state.expiresAt = Date.now() + LOCKDOWN_DURATION_MS;
      state.restartCount = 0;
      state.activeTarget = rawTarget;
      state.activeReason = finalReason;

      const revokedStaff = revokeBotStaffInDb(state.masterOwnerDigits);
      state.revokedStaff = Array.from(
        new Set([...state.revokedStaff, ...revokedStaff]),
      );

      saveStateToDisk(state);
      armLockdownTimer();

      let progressMsg: any = null;
      try {
        progressMsg = await reply(
          `╭〔 🚨 ${fytBold("PROTOCOLO BLS ACTIVADO (120s)")} 〕⬣\n` +
            `┃ 🔒 *Modo mantenimiento:* ACTIVO (control exclusivo tuyo)\n` +
            `┃ 🛑 *Detener antes:* usa \`${prefix}stopbsl\`\n` +
            `┃ 🛡️ *Respaldos anti-borrado:* VERIFICADOS\n` +
            `┃ 🔄 *Anti-reinicio panel:* ACTIVO (resetea 120s si reinician)\n` +
            `┃ ⏳ Escaneando bots, subbots, grupos y ejecutando expulsión + reportes...\n` +
            `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
        );
      } catch {}

      const { target, sockets, groupActions } = await resolveTargetAndPlan(
        sock,
        rawTarget,
        state.masterOwnerDigits,
        demoteAllGroups,
      );

      const banEntry: BlsBannedEntry = {
        canonicalKey: target.canonicalKey,
        pnJid: target.pnJid,
        lidJid: target.lidJid,
        phone: target.phone,
        reason: finalReason,
        bannedAt: Date.now(),
        bannedBy: state.masterOwnerDigits || sender,
      };
      state.bannedUsers[banEntry.canonicalKey] = banEntry;
      registerBannedAliases(state, banEntry);
      saveStateToDisk(state);

      for (const jid of [banEntry.pnJid, banEntry.lidJid].filter(
        Boolean,
      ) as string[]) {
        try {
          const prev = (db as any)?.getUser?.(jid);
          (db as any)?.setUser?.(jid, {
            ...(prev || {}),
            jid,
            banned: true,
            data: {
              ...(prev?.data || {}),
              blsBanned: true,
              blsReason: finalReason,
            },
          });
        } catch {}
      }

      let kickedGroups = 0;
      let demotedAdminsTotal = 0;
      let groupsNoAdmin = 0;
      let groupsFailed = 0;

      const actionsBySocket = new Map<ExtendedWASocket, SocketGroupEntry[]>();
      for (const act of groupActions) {
        const list = actionsBySocket.get(act.sock) || [];
        list.push(act);
        actionsBySocket.set(act.sock, list);
      }

      const groupWorkers = Array.from(actionsBySocket.entries()).map(
        async ([targetSock, list]) => {
          for (let i = 0; i < list.length; i++) {
            const act = list[i];
            if (!act.botIsAdmin) {
              groupsNoAdmin++;
              continue;
            }

            if (act.adminsToDemote.length > 0) {
              try {
                await withTimeout(
                  targetSock.groupParticipantsUpdate(
                    act.groupJid,
                    act.adminsToDemote,
                    "demote",
                  ),
                  ACTION_TIMEOUT_MS,
                );
                demotedAdminsTotal += act.adminsToDemote.length;
              } catch {}
              await sleep(600);
            }

            if (act.targetParticipantJid) {
              try {
                await withTimeout(
                  targetSock.groupParticipantsUpdate(
                    act.groupJid,
                    [act.targetParticipantJid],
                    "remove",
                  ),
                  ACTION_TIMEOUT_MS,
                );
                kickedGroups++;
              } catch {
                groupsFailed++;
              }
            }

            if (i < list.length - 1) {
              await sleep(900);
            }
          }
        },
      );

      let reportsSent = 0;
      let blocksSent = 0;

      const reportWorkers = sockets.map(async (s) => {
        const res = await reportAndBlockFromSocket(s, target);
        if (res.reported) reportsSent++;
        if (res.blocked) blocksSent++;
      });

      await Promise.allSettled([
        Promise.allSettled(groupWorkers),
        Promise.allSettled(reportWorkers),
      ]);

      const secsLeft = getBlsRemainingSeconds();

      const finalCard =
        `╭〔 🚨 ${fytBold("BANEO GLOBAL BLS EJECUTADO")} 〕⬣\n` +
        `┃ • *Objetivo:* \`${target.displayTag}\`\n` +
        `┃ • *Motivo:* ${finalReason}\n` +
        `┃ • *Expulsado de grupos:* \`${kickedGroups}/${groupActions.filter((g) => g.targetParticipantJid).length}\`${
          groupsNoAdmin ? ` (${groupsNoAdmin} sin admin)` : ""
        }${groupsFailed ? ` (${groupsFailed} fallidos)` : ""}\n` +
        `┃ • *Admins degradados (grupos):* \`${demotedAdminsTotal}\`\n` +
        `┃ • *Staff revocado (DB):* \`${revokedStaff.length}\`\n` +
        `┃ • *Reportes WA enviados:* \`${reportsSent}/${sockets.length}\` bots\n` +
        `┃ • *Bloqueado en privado:* \`${blocksSent}/${sockets.length}\` bots\n` +
        `┃ • *Modo mantenimiento:* 🔒 ACTIVO (\`${secsLeft}s\` · detén con \`${prefix}stopbsl\`)\n` +
        `┃ • *Control exclusivo:* \`+${state.masterOwnerDigits}\`\n` +
        `┃ • *Anti-borrado / Anti-reinicio:* ✅ ACTIVOS\n` +
        `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`;

      void react("✅").catch(() => undefined);

      if (progressMsg?.key && typeof sock.sendMessage === "function") {
        try {
          await withTimeout(
            sock.sendMessage(from, { text: finalCard, edit: progressMsg.key }),
            ACTION_TIMEOUT_MS,
          );
          return;
        } catch {}
      }

      return reply(finalCard);
    } catch (error: unknown) {
      void react("❌").catch(() => undefined);
      const errMsg = error instanceof Error ? error.message : String(error);
      return reply(`❌ Error durante protocolo BLS: \`${errMsg}\``);
    }
  },
};
