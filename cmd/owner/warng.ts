import { jidNormalizedUser, type proto } from "baileys";
import { LRUCache } from "lru-cache";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CommandContext, ExtendedWASocket } from "../../types/index.d.ts";
import { fytBold } from "../../core/socketText.ts";
import { GROUP_METADATA_CACHE } from "../../handler.ts";
import { getActiveSubBots } from "../../connection/subbotManager.ts";
import { getActivePremBots } from "../../connection/premBotManager.ts";

const COMMAND_NAMES = ["warng", "advertenciaglobal", "warnglobal"];
const STORAGE_PATH = join(process.cwd(), "data", "globalWarns.json");
const MAX_WARNS = 3;
const BAN_NOTICE_COOLDOWN_MS = 60_000;
const DOUBLE_WARN_GUARD_MS = 8_000;
const LID_LOOKUP_TIMEOUT_MS = 1_500;
const GROUP_FETCH_TIMEOUT_MS = 6_000;
const SEND_MSG_TIMEOUT_MS = 9_000;

export interface GlobalWarnEntry {
  reason: string;
  issuedBy: string;
  issuedByName?: string;
  timestamp: number;
}

export interface GlobalWarnRecord {
  canonicalKey: string;
  pnJid?: string;
  lidJid?: string;
  phone?: string;
  count: number;
  banned: boolean;
  history: GlobalWarnEntry[];
  updatedAt: number;
}

interface GlobalWarnDatabase {
  records: Record<string, GlobalWarnRecord>;
  aliases: Record<string, string>;
}

interface ResolvedTarget {
  canonicalKey: string;
  pnJid?: string;
  lidJid?: string;
  phone?: string;
  displayTag: string;
}

interface SharedGroupTarget {
  groupJid: string;
  groupName: string;
  sock: ExtendedWASocket;
  mentionJid: string;
}

const gWarn = globalThis as unknown as {
  __auraGlobalWarnDb?: GlobalWarnDatabase;
  __auraGlobalWarnWriteQueue?: Promise<void>;
  __auraGlobalWarnNoticeCooldown?: LRUCache<string, true>;
  __auraGlobalWarnDoubleGuard?: LRUCache<string, true>;
};

const banNoticeCooldown = (gWarn.__auraGlobalWarnNoticeCooldown ??=
  new LRUCache<string, true>({
    max: 5_000,
    ttl: BAN_NOTICE_COOLDOWN_MS,
  }));

const doubleWarnGuard = (gWarn.__auraGlobalWarnDoubleGuard ??= new LRUCache<
  string,
  true
>({
  max: 1_000,
  ttl: DOUBLE_WARN_GUARD_MS,
}));

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label = "timeout",
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(label)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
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
    const digits = cleanDigits(raw);
    return digits ? `${digits}@lid` : "";
  }
  if (raw.endsWith("@s.whatsapp.net")) {
    const digits = cleanDigits(raw);
    return digits ? `${digits}@s.whatsapp.net` : "";
  }
  return cleanDigits(raw);
}

function formatWarnDate(ts: number): string {
  try {
    return new Date(ts).toLocaleString("es-CO", {
      timeZone: "America/Bogota",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return new Date(ts).toISOString().slice(0, 16).replace("T", " ");
  }
}

function formatIssuerLabel(entry: GlobalWarnEntry): string {
  const name = String(entry.issuedByName || "").trim();
  if (name) return name;
  const digits = cleanDigits(entry.issuedBy);
  return digits ? `Staff (+${digits})` : "Staff Aura Reed";
}

function formatHistoryLines(history: GlobalWarnEntry[]): string {
  if (!history.length) return "┃   Sin historial registrado.";
  return history
    .map(
      (entry, index) =>
        `┃ ${index + 1}. *${entry.reason}*\n` +
        `┃    ↳ *Por:* ${formatIssuerLabel(entry)} · \`${formatWarnDate(entry.timestamp)}\``,
    )
    .join("\n");
}

function loadWarnDb(): GlobalWarnDatabase {
  if (gWarn.__auraGlobalWarnDb) {
    return gWarn.__auraGlobalWarnDb;
  }
  try {
    if (existsSync(STORAGE_PATH)) {
      const parsed = JSON.parse(
        readFileSync(STORAGE_PATH, "utf8"),
      ) as Partial<GlobalWarnDatabase>;
      const loaded: GlobalWarnDatabase = {
        records:
          parsed.records && typeof parsed.records === "object"
            ? parsed.records
            : {},
        aliases:
          parsed.aliases && typeof parsed.aliases === "object"
            ? parsed.aliases
            : {},
      };
      gWarn.__auraGlobalWarnDb = loaded;
      return loaded;
    }
  } catch {}
  const empty: GlobalWarnDatabase = { records: {}, aliases: {} };
  gWarn.__auraGlobalWarnDb = empty;
  return empty;
}

function saveWarnDb(data: GlobalWarnDatabase): Promise<void> {
  gWarn.__auraGlobalWarnDb = data;
  const prev = gWarn.__auraGlobalWarnWriteQueue || Promise.resolve();
  const next = prev.then(async () => {
    mkdirSync(dirname(STORAGE_PATH), { recursive: true });
    writeFileSync(STORAGE_PATH, JSON.stringify(data, null, 2), "utf8");
  });
  gWarn.__auraGlobalWarnWriteQueue = next.catch(() => undefined);
  return next;
}

function registerAliases(
  data: GlobalWarnDatabase,
  record: GlobalWarnRecord,
): void {
  const keys = [
    record.canonicalKey,
    record.pnJid,
    record.lidJid,
    record.phone,
    record.pnJid ? cleanDigits(record.pnJid) : "",
    record.lidJid ? cleanDigits(record.lidJid) : "",
  ]
    .map((k) => normalizeIdKey(k))
    .filter(Boolean);

  for (const k of keys) {
    data.aliases[k] = record.canonicalKey;
  }
}

function findRecordByAnyId(
  data: GlobalWarnDatabase,
  candidates: Array<string | undefined | null>,
): GlobalWarnRecord | null {
  for (const raw of candidates) {
    if (!raw) continue;
    const norm = normalizeIdKey(raw);
    const digits = cleanDigits(raw);
    for (const key of [norm, digits]) {
      if (!key) continue;
      if (data.records[key]) return data.records[key];
      const canonical = data.aliases[key];
      if (canonical && data.records[canonical]) {
        return data.records[canonical];
      }
    }
  }
  return null;
}

export function getGlobalWarnRecord(
  senderJid?: string | null,
  senderLid?: string | null,
): GlobalWarnRecord | null {
  const data = loadWarnDb();
  return findRecordByAnyId(data, [senderJid, senderLid]);
}

export function isGloballyWarnBanned(
  senderJid?: string | null,
  senderLid?: string | null,
): boolean {
  const rec = getGlobalWarnRecord(senderJid, senderLid);
  return Boolean(rec && (rec.banned || rec.count >= MAX_WARNS));
}

export function shouldSendGlobalBanNotice(
  senderJid?: string | null,
  senderLid?: string | null,
): boolean {
  const key = normalizeIdKey(senderJid || senderLid);
  if (!key) return false;
  if (banNoticeCooldown.has(key)) return false;
  banNoticeCooldown.set(key, true);
  return true;
}

export function buildGlobalBanBlockMessage(
  rec: GlobalWarnRecord,
  prefix = ".",
): string {
  return (
    `╭〔 🚫 ${fytBold("ACCESO GLOBAL RESTRINGIDO")} 〕⬣\n` +
    `┃ Acumulaste *${rec.count}/${MAX_WARNS}* advertencias globales y ya no puedes usar ningún comando de Aura Reed.\n` +
    `┃\n` +
    `┃ 📋 *Historial de sanciones:*\n` +
    `${formatHistoryLines(rec.history)}\n` +
    `┃\n` +
    `┃ 📩 *Apelación:* usa \`${prefix}apelar <tu explicación>\` o comunícate con un *Staff de Aura Reed*.\n` +
    `╰━━〔 ⚡ ${fytBold("AURA REED STAFF")} 〕━━⬣`
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function collectActiveSockets(
  currentSock: ExtendedWASocket,
): ExtendedWASocket[] {
  const gAny = globalThis as Record<string, any>;
  const rawList: any[] = [
    gAny.mainSocket,
    gAny.mainSock,
    gAny.sock,
    gAny.__auraWebPanel?.mainSock,
    currentSock,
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

function resolveStaffName(ctx: CommandContext): string {
  const senderDigits = cleanDigits(ctx.sender);
  const candidates = [
    (ctx as any).pushName,
    ctx.msg?.pushName,
    ctx.db?.getUser?.(ctx.sender)?.pushName,
    ctx.db?.getUser?.(ctx.sender)?.username,
  ];

  for (const c of candidates) {
    const clean = String(c || "").replace(/\s+/g, " ").trim();
    if (clean) return clean;
  }

  return senderDigits ? `Staff (+${senderDigits})` : "Staff Aura Reed";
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

function readCachedGroupsForSocket(
  sock: ExtendedWASocket,
  db: any,
): Array<[string, any]> {
  const out: Array<[string, any]> = [];
  if (!GROUP_METADATA_CACHE) return out;

  try {
    const botJid = sock.user?.id ? jidNormalizedUser(sock.user.id) : "";
    const botRec = botJid ? db?.getBot?.(botJid) : null;
    const knownGroups: string[] = Array.isArray(botRec?.groups)
      ? botRec.groups
      : [];

    if (knownGroups.length > 0) {
      for (const gJid of knownGroups) {
        if (!gJid || !gJid.endsWith("@g.us")) continue;
        const meta = GROUP_METADATA_CACHE.get(gJid);
        if (meta) out.push([gJid, meta]);
      }
      return out;
    }
  } catch {}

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

async function fetchGroupsForSocketFast(
  sock: ExtendedWASocket,
  db: any,
): Promise<Array<[string, any]>> {
  if (!isSocketReady(sock)) return [];

  if (typeof (sock as any).groupFetchAllParticipating === "function") {
    try {
      const all = await withTimeout<Record<string, any>>(
        (sock as any).groupFetchAllParticipating(),
        GROUP_FETCH_TIMEOUT_MS,
        "groupFetchAllParticipating timeout",
      );
      if (all && typeof all === "object") {
        const entries = Object.entries(all).filter(([jid]) =>
          jid.endsWith("@g.us"),
        );
        if (entries.length > 0) return entries;
      }
    } catch {}
  }

  return readCachedGroupsForSocket(sock, db);
}

async function resolveTargetAndAllSharedGroups(
  currentSock: ExtendedWASocket,
  db: any,
  rawTarget: string,
  currentChatJid: string,
  isGroup: boolean,
  scanGroups: boolean,
): Promise<{
  target: ResolvedTarget;
  sharedGroups: SharedGroupTarget[];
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
          const mappedLid = await withTimeout(
            Promise.resolve(
              s.signalRepository.lidMapping.getLIDForPN(pnJid),
            ),
            LID_LOOKUP_TIMEOUT_MS,
          );
          if (mappedLid && !lidJid) {
            const d = cleanDigits(mappedLid);
            if (d) lidJid = `${d}@lid`;
          }
        }
        if (
          lidJid &&
          !pnJid &&
          (s.signalRepository?.lidMapping as any)?.getPNForLID
        ) {
          const mappedPn = await withTimeout(
            Promise.resolve(
              (s.signalRepository?.lidMapping as any).getPNForLID(lidJid),
            ),
            LID_LOOKUP_TIMEOUT_MS,
          );
          if (mappedPn && !pnJid) {
            const d = cleanDigits(mappedPn);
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
    const lookupKey = pnJid || lidJid || "";
    const userRow = lookupKey ? db?.getUser?.(lookupKey) : null;
    if (userRow) {
      if (!pnJid && userRow.phone_number) {
        const d = cleanDigits(userRow.phone_number);
        if (d) {
          pnJid = `${d}@s.whatsapp.net`;
          phone = d;
        }
      }
      if (!lidJid && userRow.lid) {
        const d = cleanDigits(userRow.lid);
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

  const sharedGroupMap = new Map<string, SharedGroupTarget>();

  if (scanGroups) {
    const fetchedSettled = await Promise.allSettled(
      sockets.map(async (s) => ({
        sock: s,
        groups: await fetchGroupsForSocketFast(s, db),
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

    if (isGroup && currentChatJid.endsWith("@g.us")) {
      const hasCurrent = fetchedBySocket.some((entry) =>
        entry.groups.some(([jid]) => jid === currentChatJid),
      );
      if (!hasCurrent) {
        try {
          const curMeta =
            GROUP_METADATA_CACHE?.get?.(currentChatJid) ||
            (await withTimeout(
              currentSock.groupMetadata(currentChatJid),
              4_000,
            ));
          if (curMeta) {
            fetchedBySocket.unshift({
              sock: currentSock,
              groups: [[currentChatJid, curMeta]],
            });
          }
        } catch {}
      }
    }

    const absorbParticipantIdentity = (
      pId: string,
      pLid: string,
      pPhone: string,
    ) => {
      if (!lidJid && (pLid || pId.endsWith("@lid"))) {
        const d = cleanDigits(pLid || pId);
        if (d) {
          lidJid = `${d}@lid`;
          addMatchers(lidJid);
        }
      }
      if (!pnJid && (pPhone || pId.endsWith("@s.whatsapp.net"))) {
        const d = cleanDigits(pPhone || pId);
        if (d) {
          pnJid = `${d}@s.whatsapp.net`;
          phone = d;
          addMatchers(pnJid);
        }
      }
    };

    for (let pass = 0; pass < 2; pass++) {
      const sizeBefore = matchSet.size;
      for (const { groups } of fetchedBySocket) {
        for (const [, meta] of groups) {
          const participants: any[] = Array.isArray(meta?.participants)
            ? meta.participants
            : [];
          for (const p of participants) {
            const res = matchParticipant(p, matchSet);
            if (!res.matched) continue;
            absorbParticipantIdentity(res.pId, res.pLid, res.pPhone);
          }
        }
      }
      if (matchSet.size === sizeBefore) break;
    }

    for (const { sock: s, groups } of fetchedBySocket) {
      for (const [groupJid, meta] of groups) {
        if (!groupJid.endsWith("@g.us") || sharedGroupMap.has(groupJid)) {
          continue;
        }
        const participants: any[] = Array.isArray(meta?.participants)
          ? meta.participants
          : [];
        for (const p of participants) {
          const res = matchParticipant(p, matchSet);
          if (!res.matched) continue;
          const mentionJid =
            res.pId ||
            pnJid ||
            lidJid ||
            (phone ? `${phone}@s.whatsapp.net` : trimmed);
          sharedGroupMap.set(groupJid, {
            groupJid,
            groupName: String(meta?.subject || groupJid),
            sock: s,
            mentionJid,
          });
          break;
        }
      }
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
    sharedGroups: Array.from(sharedGroupMap.values()),
  };
}

function syncUserBanInAuraDb(
  db: any,
  record: GlobalWarnRecord,
  lastReason: string,
): void {
  const keys = [record.pnJid, record.lidJid].filter(Boolean) as string[];
  for (const jid of keys) {
    try {
      const prev = db?.getUser?.(jid);
      db?.setUser?.(jid, {
        ...(prev || {}),
        jid,
        banned: record.banned,
        data: {
          ...(prev?.data || {}),
          globalWarnBanned: record.banned,
          globalWarnCount: record.count,
          globalWarnReason: lastReason,
        },
      });
    } catch {}
  }
}

function buildSingleWarningMessage(params: {
  record: GlobalWarnRecord;
  mentionTag: string;
  prefix: string;
  isPrivate: boolean;
}): string {
  const { record, mentionTag, prefix, isPrivate } = params;
  const isBanned = record.banned || record.count >= MAX_WARNS;
  const latest = record.history[record.history.length - 1];
  const latestReason = latest?.reason || "Uso indebido del bot";
  const latestIssuer = latest ? formatIssuerLabel(latest) : "Staff Aura Reed";

  const headerTitle = isBanned
    ? `BLOQUEO GLOBAL (${record.count}/${MAX_WARNS})`
    : `ADVERTENCIA GLOBAL (${record.count}/${MAX_WARNS})`;

  const introLine = isPrivate
    ? isBanned
      ? `Has alcanzado *${record.count}/${MAX_WARNS}* advertencias globales y quedaste bloqueado de todos los comandos de Aura Reed.`
      : `Fuiste advertido por el Staff de Aura Reed. Ahora llevas *${record.count}/${MAX_WARNS}*.`
    : isBanned
      ? `@${mentionTag} alcanzó *${record.count}/${MAX_WARNS}* advertencias globales y quedó sin acceso a ningún comando del bot.`
      : `@${mentionTag} recibió una advertencia global (*${record.count}/${MAX_WARNS}*).`;

  const sanctionSection =
    record.history.length <= 1
      ? `┃ • *Motivo:* ${latestReason}\n` +
        `┃ • *Sancionado por:* ${latestIssuer}\n` +
        `┃ • *Fecha:* \`${formatWarnDate(latest?.timestamp || record.updatedAt)}\``
      : `┃ • *Motivo actual:* ${latestReason}\n` +
        `┃ • *Sancionado por:* ${latestIssuer}\n` +
        `┃\n` +
        `┃ 📋 *Lista de sanciones acumuladas (${record.count}/${MAX_WARNS}):*\n` +
        `${formatHistoryLines(record.history)}`;

  const footerNotice = isBanned
    ? `┃ 🚫 *Sanción final:* No podrás volver a usar ningún comando del bot.\n` +
      `┃ 📩 *Apelación:* usa \`${prefix}apelar <explicación>\` o comunícate con un *Staff de Aura Reed*.`
    : record.count === MAX_WARNS - 1
      ? `┃ ⚠️ *Último aviso:* Al llegar a *3/3* perderás acceso a todos los comandos del bot.\n` +
        `┃ 📩 *Apelar o dudas:* usa \`${prefix}apelar <explicación>\` o comunícate con un *Staff de Aura Reed*.`
      : `┃ ℹ️ Sanción acumulable (*${record.count}/${MAX_WARNS}*). Al llegar a *3/3* perderás acceso a todos los comandos.\n` +
        `┃ 📩 *¿Crees que fue un error?* Usa \`${prefix}apelar <explicación>\` o comunícate con un *Staff de Aura Reed*.`;

  return (
    `╭〔 ${isBanned ? "🚫" : "⚠️"} ${fytBold(headerTitle)} 〕⬣\n` +
    `┃ ${introLine}\n` +
    `┃\n` +
    `${sanctionSection}\n` +
    `┃\n` +
    `${footerNotice}\n` +
    `╰━━〔 ⚡ ${fytBold("AURA REED STAFF")} 〕━━⬣`
  );
}

async function deliverSingleWarning(params: {
  sock: ExtendedWASocket;
  destJid: string;
  mentionJid?: string;
  messageText: string;
  record: GlobalWarnRecord;
  latestReason: string;
  prefix: string;
}): Promise<boolean> {
  const {
    sock,
    destJid,
    mentionJid,
    messageText,
    record,
    latestReason,
    prefix,
  } = params;

  if (!isSocketReady(sock)) return false;

  const mentions = mentionJid ? [mentionJid] : [];
  const bannerUrl = String(process.env.AURA_BANNER_URL || "").trim();
  const isBanned = record.banned || record.count >= MAX_WARNS;

  const externalAdReply: Record<string, unknown> = {
    title: isBanned
      ? `🚫 BLOQUEO GLOBAL (${record.count}/${MAX_WARNS}) · AURA REED`
      : `⚠️ ADVERTENCIA GLOBAL (${record.count}/${MAX_WARNS}) · AURA REED`,
    body: `${latestReason.slice(0, 70)} · Usa ${prefix}apelar`,
    mediaType: 1,
    renderLargerThumbnail: false,
    showAdAttribution: false,
    sourceUrl: "https://whatsapp.com",
  };

  if (bannerUrl) {
    externalAdReply.thumbnailUrl = bannerUrl;
  }

  try {
    await withTimeout(
      sock.sendMessage(destJid, {
        text: messageText,
        mentions,
        contextInfo: {
          mentionedJid: mentions,
          externalAdReply,
        },
      } as any),
      SEND_MSG_TIMEOUT_MS,
      "send rich timeout",
    );
    return true;
  } catch {
    try {
      await withTimeout(
        sock.sendMessage(destJid, {
          text: messageText,
          mentions,
        }),
        SEND_MSG_TIMEOUT_MS,
        "send plain timeout",
      );
      return true;
    } catch {
      return false;
    }
  }
}

export default {
  name: COMMAND_NAMES,
  command: COMMAND_NAMES,
  alias: COMMAND_NAMES,
  aliases: COMMAND_NAMES,
  category: "owner",
  description:
    "Envía 1 advertencia global por sanción al privado y a todos los grupos en común (bot y subbots) con historial acumulado y bloqueo total en 3/3.",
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
      db,
      isGroup,
      isOwner,
      isCoOwner,
      isMod,
      isBotUser,
    } = ctx;

    const prefix = usedPrefix || ".";

    if (!isOwner && !isCoOwner && !isMod && !isBotUser) {
      void react("⛔").catch(() => undefined);
      return reply(
        `⛔ Solo el *Staff de Aura Reed* (Owner/Co-Owner/Mod) puede emitir advertencias globales.`,
      );
    }

    const rawInput = String(text || args.join(" ") || "").trim();
    const isInfoMode = /(?:^|\s)(?:--info|--check|info|check)(?:\s|$)/i.test(
      rawInput,
    );
    const isResetMode =
      /(?:^|\s)(?:--reset|--unban|--clear|reset|unban)(?:\s|$)/i.test(rawInput);
    const isRemoveOneMode =
      /(?:^|\s)(?:--remove|--restar|-1)(?:\s|$)/i.test(rawInput);

    const cleanedInput = rawInput
      .replace(
        /(?:^|\s)(?:--info|--check|--reset|--unban|--clear|--remove|--restar|-1)(?=\s|$)/gi,
        " ",
      )
      .replace(/^(?:info|check|reset|unban)\s+/i, "")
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
        `╭〔 ⚠️ ${fytBold("ADVERTENCIA GLOBAL (.WARNG)")} 〕⬣\n` +
          `┃ Avisa 1 sola vez por sanción al privado y a todos los grupos donde esté con el bot o subbots (1/3, 2/3 y 3/3 bloqueo total).\n` +
          `┃\n` +
          `┃ • *Sancionar:* \`${prefix}warng +573118353868 uso indebido de comandos\`\n` +
          `┃ • *Con JID / LID / cita:* \`${prefix}warng 123456@lid spam en .report\`\n` +
          `┃ • *Ver historial:* \`${prefix}warng --info +573118353868\`\n` +
          `┃ • *Quitar 1 aviso:* \`${prefix}warng --remove +573118353868\`\n` +
          `┃ • *Limpiar y desbanear:* \`${prefix}warng --reset +573118353868\`\n` +
          `╰━━〔 ⚡ ${fytBold("AURA REED STAFF")} 〕━━⬣`,
      );
    }

    const botOwnDigits = cleanDigits(sock.user?.id);
    if (botOwnDigits && cleanDigits(rawTarget) === botOwnDigits) {
      void react("❌").catch(() => undefined);
      return reply(`❌ No puedes advertir al propio bot.`);
    }

    void react("⏳").catch(() => undefined);

    try {
      const needsGroupScan = !isInfoMode && !isResetMode && !isRemoveOneMode;
      const { target, sharedGroups } = await resolveTargetAndAllSharedGroups(
        sock,
        db,
        rawTarget,
        from,
        Boolean(isGroup),
        needsGroupScan,
      );

      const warnDb = loadWarnDb();
      let record = findRecordByAnyId(warnDb, [
        target.canonicalKey,
        target.pnJid,
        target.lidJid,
        target.phone,
        rawTarget,
      ]);

      if (isInfoMode) {
        if (!record) {
          void react("✅").catch(() => undefined);
          return reply(
            `✅ El usuario \`${target.displayTag}\` está limpio (*0/${MAX_WARNS}*).`,
          );
        }
        void react("✅").catch(() => undefined);
        return reply(
          `╭〔 📋 ${fytBold("HISTORIAL DE ADVERTENCIAS")} 〕⬣\n` +
            `┃ • *Usuario:* \`${target.displayTag}\`\n` +
            `┃ • *Nivel:* \`${record.count}/${MAX_WARNS}\`\n` +
            `┃ • *Estado:* ${record.banned ? "🚫 BLOQUEADO GLOBALMENTE" : "✅ Activo"}\n` +
            `┃\n` +
            `${formatHistoryLines(record.history)}\n` +
            `╰━━〔 ⚡ ${fytBold("AURA REED STAFF")} 〕━━⬣`,
        );
      }

      if (isResetMode) {
        if (!record) {
          void react("⚠️").catch(() => undefined);
          return reply(
            `⚠️ \`${target.displayTag}\` no tenía advertencias registradas.`,
          );
        }
        record.count = 0;
        record.banned = false;
        record.history = [];
        record.updatedAt = Date.now();
        syncUserBanInAuraDb(db, record, "Sanción levantada por Staff");
        delete warnDb.records[record.canonicalKey];
        await saveWarnDb(warnDb);
        void react("✅").catch(() => undefined);
        return reply(
          `✅ Historial borrado y acceso restaurado para \`${target.displayTag}\` (*0/${MAX_WARNS}*).`,
        );
      }

      if (isRemoveOneMode) {
        if (!record || record.count <= 0) {
          void react("⚠️").catch(() => undefined);
          return reply(
            `⚠️ \`${target.displayTag}\` ya está en *0/${MAX_WARNS}*.`,
          );
        }
        record.count = Math.max(0, record.count - 1);
        record.banned = record.count >= MAX_WARNS;
        record.history.pop();
        record.updatedAt = Date.now();
        syncUserBanInAuraDb(db, record, "Advertencia retirada por Staff");
        await saveWarnDb(warnDb);
        void react("✅").catch(() => undefined);
        return reply(
          `✅ Se quitó 1 advertencia a \`${target.displayTag}\`. Nivel actual: *${record.count}/${MAX_WARNS}*.`,
        );
      }

      if (!reason) {
        void react("⚠️").catch(() => undefined);
        return reply(
          `⚠️ Escribe el motivo de la sanción.\nEjemplo: \`${prefix}warng +573118353868 uso indebido de comandos\``,
        );
      }

      if (record && (record.banned || record.count >= MAX_WARNS)) {
        void react("🚫").catch(() => undefined);
        return reply(
          `╭〔 🚫 ${fytBold("USUARIO YA BLOQUEADO")} 〕⬣\n` +
            `┃ \`${target.displayTag}\` ya tiene *${record.count}/${MAX_WARNS}* y no puede usar el bot.\n` +
            `┃ No se reenviaron avisos para evitar spam.\n` +
            `┃\n` +
            `${formatHistoryLines(record.history)}\n` +
            `╰━━〔 ⚡ ${fytBold("AURA REED STAFF")} 〕━━⬣`,
        );
      }

      const guardKey = normalizeIdKey(record?.canonicalKey || target.canonicalKey);
      if (guardKey && doubleWarnGuard.has(guardKey)) {
        void react("⏳").catch(() => undefined);
        return reply(
          `⏳ Acabas de advertir a \`${target.displayTag}\` hace unos segundos. Espera un momento antes de aplicar otra sanción.`,
        );
      }
      if (guardKey) doubleWarnGuard.set(guardKey, true);

      const staffName = resolveStaffName(ctx);

      if (!record) {
        record = {
          canonicalKey: target.canonicalKey,
          pnJid: target.pnJid,
          lidJid: target.lidJid,
          phone: target.phone,
          count: 0,
          banned: false,
          history: [],
          updatedAt: Date.now(),
        };
        warnDb.records[record.canonicalKey] = record;
      }

      if (target.pnJid && !record.pnJid) record.pnJid = target.pnJid;
      if (target.lidJid && !record.lidJid) record.lidJid = target.lidJid;
      if (target.phone && !record.phone) record.phone = target.phone;

      record.count = Math.min(MAX_WARNS, record.count + 1);
      record.banned = record.count >= MAX_WARNS;
      record.history.push({
        reason,
        issuedBy: cleanDigits(sender) || String(sender || "staff"),
        issuedByName: staffName,
        timestamp: Date.now(),
      });
      record.updatedAt = Date.now();

      registerAliases(warnDb, record);
      syncUserBanInAuraDb(db, record, reason);
      await saveWarnDb(warnDb);

      let progressMsg: any = null;
      try {
        progressMsg = await reply(
          `╭〔 ⏳ ${fytBold("ENVIANDO ADVERTENCIA GLOBAL")} 〕⬣\n` +
            `┃ • *Usuario:* \`${target.displayTag}\`\n` +
            `┃ • *Nivel guardado:* \`${record.count}/${MAX_WARNS}\`\n` +
            `┃ • *Destinos:* privado + \`${sharedGroups.length}\` grupo(s) en común...\n` +
            `╰━━〔 ⚡ ${fytBold("AURA REED STAFF")} 〕━━⬣`,
        );
      } catch {}

      const dmDestination =
        record.pnJid ||
        (record.phone ? `${record.phone}@s.whatsapp.net` : undefined) ||
        record.lidJid;

      const dmTask = (async () => {
        if (!dmDestination) return false;
        const dmText = buildSingleWarningMessage({
          record,
          mentionTag: target.displayTag,
          prefix,
          isPrivate: true,
        });
        return deliverSingleWarning({
          sock,
          destJid: dmDestination,
          mentionJid: dmDestination,
          messageText: dmText,
          record,
          latestReason: reason,
          prefix,
        });
      })();

      const groupsBySocket = new Map<ExtendedWASocket, SharedGroupTarget[]>();
      for (const grp of sharedGroups) {
        const list = groupsBySocket.get(grp.sock) || [];
        list.push(grp);
        groupsBySocket.set(grp.sock, list);
      }

      let notifiedGroups = 0;
      let failedGroups = 0;

      const groupWorkers = Array.from(groupsBySocket.entries()).map(
        async ([targetSock, list]) => {
          for (let i = 0; i < list.length; i++) {
            const grp = list[i];
            const mentionTag = cleanDigits(grp.mentionJid) || target.displayTag;
            const grpText = buildSingleWarningMessage({
              record,
              mentionTag,
              prefix,
              isPrivate: false,
            });
            const ok = await deliverSingleWarning({
              sock: targetSock,
              destJid: grp.groupJid,
              mentionJid: grp.mentionJid,
              messageText: grpText,
              record,
              latestReason: reason,
              prefix,
            });
            if (ok) notifiedGroups++;
            else failedGroups++;

            if (i < list.length - 1) {
              await sleep(1800 + Math.floor(Math.random() * 800));
            }
          }
        },
      );

      const [dmSent] = await Promise.all([
        dmTask,
        Promise.allSettled(groupWorkers),
      ]);

      void react(record.banned ? "🚫" : "⚠️").catch(() => undefined);

      const finalCard =
        `╭〔 ${record.banned ? "🚫" : "⚠️"} ${fytBold("ADVERTENCIA GLOBAL APLICADA")} 〕⬣\n` +
        `┃ • *Usuario:* \`${target.displayTag}\`\n` +
        `┃ • *Nivel:* \`${record.count}/${MAX_WARNS}\` ${record.banned ? "(BLOQUEADO GLOBALMENTE)" : ""}\n` +
        `┃ • *Aplicada por:* ${staffName}\n` +
        `┃ • *Privado (DM):* ${dmSent ? "✅ 1 aviso enviado" : "⚠️ No disponible"}\n` +
        `┃ • *Grupos en común:* \`${notifiedGroups}/${sharedGroups.length}\`${failedGroups ? ` (${failedGroups} fallidos)` : ""}\n` +
        `┃\n` +
        `┃ 📋 *Sanciones acumuladas:*\n` +
        `${formatHistoryLines(record.history)}\n` +
        `╰━━〔 ⚡ ${fytBold("AURA REED STAFF")} 〕━━⬣`;

      if (progressMsg?.key && typeof sock.sendMessage === "function") {
        try {
          await withTimeout(
            sock.sendMessage(from, { text: finalCard, edit: progressMsg.key }),
            SEND_MSG_TIMEOUT_MS,
          );
          return;
        } catch {}
      }

      return reply(finalCard);
    } catch (error: unknown) {
      void react("❌").catch(() => undefined);
      const errMsg = error instanceof Error ? error.message : String(error);
      return reply(`❌ Error aplicando advertencia global: \`${errMsg}\``);
    }
  },
};
