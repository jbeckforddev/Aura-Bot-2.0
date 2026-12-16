import { type proto, type WAMessage } from "baileys";
import { LRUCache } from "lru-cache";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CommandContext, ExtendedWASocket } from "../../types/index.d.ts";
import { fytBold } from "../../core/socketText.ts";
import { GROUP_METADATA_CACHE } from "../../handler.ts";
import { getActiveSubBots } from "../../connection/subbotManager.ts";
import { getActivePremBots } from "../../connection/premBotManager.ts";

const LOCAL_CMDS = ["topcount", "topmensajes", "topmsgs"];
const GLOBAL_CMDS = ["topcountglobal", "topglobal", "tcg", "topcountg"];
const ALL_CMDS = [...LOCAL_CMDS, ...GLOBAL_CMDS];
const GLOBAL_CMD_SET = new Set(GLOBAL_CMDS);

const STORAGE_PATH = join(process.cwd(), "data", "topcount_stats.json");
const LID_MAP_PATH = join(process.cwd(), "data", "lid_map.json");
const SAVE_INTERVAL_MS = 20_000;
const FLEET_REFRESH_MS = 10_000;
const LID_MAP_REFRESH_MS = 60_000;
const DEFAULT_LOCAL_LIMIT = 10;
const MAX_LOCAL_LIMIT = 30;
const GLOBAL_TOP_LIMIT = 10;

export type StatMetric = "messages" | "images" | "audios" | "stickers" | "commands";

export interface CounterBucket {
  messages: number;
  images: number;
  audios: number;
  stickers: number;
  commands: number;
}

export interface UserStatRecord extends CounterBucket {
  key: string;
  pnJid?: string;
  lidJid?: string;
  name: string;
  lastSeen: number;
}

export interface GroupStatRecord {
  total: CounterBucket;
  users: Record<string, UserStatRecord>;
  updatedAt: number;
}

export interface TopCountDatabase {
  version: number;
  startedAt: number;
  globalTotal: CounterBucket;
  globalUsers: Record<string, UserStatRecord>;
  groups: Record<string, GroupStatRecord>;
  aliases: Record<string, string>;
}

const gTop = globalThis as unknown as {
  __auraTopDb?: TopCountDatabase;
  __auraTopDirty?: boolean;
  __auraTopSaving?: boolean;
  __auraTopBooted?: boolean;
  __auraTopHooked?: WeakSet<object>;
  __auraTopMsgDedup?: LRUCache<string, true>;
  __auraTopCmdDedup?: LRUCache<string, true>;
  __auraTopSaveTimer?: NodeJS.Timeout;
  __auraTopScanTimer?: NodeJS.Timeout;
  __auraTopFleetDigits?: Set<string>;
  __auraTopFleetUpdatedAt?: number;
  __auraTopLidToPn?: Map<string, string>;
  __auraTopLidLoadedAt?: number;
  __auraTopExitHooked?: boolean;
};

const processedMsgIds = (gTop.__auraTopMsgDedup ??= new LRUCache<string, true>({
  max: 60_000,
  ttl: 5 * 60 * 1000,
}));

const processedCmdIds = (gTop.__auraTopCmdDedup ??= new LRUCache<string, true>({
  max: 30_000,
  ttl: 5 * 60 * 1000,
}));

const hookedSockets = (gTop.__auraTopHooked ??= new WeakSet<object>());

function emptyBucket(): CounterBucket {
  return {
    messages: 0,
    images: 0,
    audios: 0,
    stickers: 0,
    commands: 0,
  };
}

function cleanDigits(val: unknown): string {
  return String(val || "")
    .split("@")[0]
    .split(":")[0]
    .replace(/\D/g, "");
}

function sanitizeDisplayName(val: unknown): string {
  return String(val || "")
    .replace(/[\r\n\t*`_~]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 28);
}

function formatNumber(n: number): string {
  try {
    return Math.max(0, Math.floor(n)).toLocaleString("es-CO");
  } catch {
    return String(Math.max(0, Math.floor(n)));
  }
}

function formatPct(part: number, total: number): string {
  if (!total || total <= 0) return "0.0%";
  const pct = (part / total) * 100;
  return `${pct >= 100 ? "100" : pct.toFixed(1)}%`;
}

function medalForRank(index: number): string {
  if (index === 0) return "🥇";
  if (index === 1) return "🥈";
  if (index === 2) return "🥉";
  return `${index + 1}.`;
}

function defaultDb(): TopCountDatabase {
  return {
    version: 1,
    startedAt: Date.now(),
    globalTotal: emptyBucket(),
    globalUsers: {},
    groups: {},
    aliases: {},
  };
}

function loadDb(): TopCountDatabase {
  if (gTop.__auraTopDb) return gTop.__auraTopDb;
  try {
    if (existsSync(STORAGE_PATH)) {
      const parsed = JSON.parse(
        readFileSync(STORAGE_PATH, "utf8"),
      ) as Partial<TopCountDatabase>;
      const loaded: TopCountDatabase = {
        version: Number(parsed.version || 1),
        startedAt: Number(parsed.startedAt || Date.now()),
        globalTotal: { ...emptyBucket(), ...(parsed.globalTotal || {}) },
        globalUsers:
          parsed.globalUsers && typeof parsed.globalUsers === "object"
            ? parsed.globalUsers
            : {},
        groups:
          parsed.groups && typeof parsed.groups === "object"
            ? parsed.groups
            : {},
        aliases:
          parsed.aliases && typeof parsed.aliases === "object"
            ? parsed.aliases
            : {},
      };
      gTop.__auraTopDb = loaded;
      return loaded;
    }
  } catch {}
  const fresh = defaultDb();
  gTop.__auraTopDb = fresh;
  return fresh;
}

async function flushDbAsync(): Promise<void> {
  if (!gTop.__auraTopDirty || gTop.__auraTopSaving || !gTop.__auraTopDb) return;
  gTop.__auraTopSaving = true;
  gTop.__auraTopDirty = false;
  try {
    const dir = dirname(STORAGE_PATH);
    await mkdir(dir, { recursive: true });
    const tmp = `${STORAGE_PATH}.tmp`;
    await writeFile(tmp, JSON.stringify(gTop.__auraTopDb), "utf8");
    await rename(tmp, STORAGE_PATH);
  } catch {
    gTop.__auraTopDirty = true;
  } finally {
    gTop.__auraTopSaving = false;
  }
}

function flushDbSync(): void {
  if (!gTop.__auraTopDirty || !gTop.__auraTopDb) return;
  try {
    mkdirSync(dirname(STORAGE_PATH), { recursive: true });
    writeFileSync(STORAGE_PATH, JSON.stringify(gTop.__auraTopDb), "utf8");
    gTop.__auraTopDirty = false;
  } catch {}
}

function refreshLidMapIfNeeded(): Map<string, string> {
  const now = Date.now();
  if (
    gTop.__auraTopLidToPn &&
    now - (gTop.__auraTopLidLoadedAt || 0) < LID_MAP_REFRESH_MS
  ) {
    return gTop.__auraTopLidToPn;
  }
  const map = (gTop.__auraTopLidToPn ??= new Map<string, string>());
  gTop.__auraTopLidLoadedAt = now;
  try {
    if (existsSync(LID_MAP_PATH)) {
      const parsed = JSON.parse(readFileSync(LID_MAP_PATH, "utf8")) as Record<
        string,
        { pn?: string } | string
      >;
      if (parsed && typeof parsed === "object") {
        for (const [lidKey, entry] of Object.entries(parsed)) {
          const l = cleanDigits(lidKey);
          const p = cleanDigits(typeof entry === "string" ? entry : entry?.pn);
          if (l && p) map.set(l, p);
        }
      }
    }
  } catch {}
  return map;
}

function collectAllSockets(currentSock?: ExtendedWASocket): ExtendedWASocket[] {
  const ga = globalThis as Record<string, any>;
  const list: any[] = [
    currentSock,
    ga.mainSocket,
    ga.mainSock,
    ga.sock,
    ga.__auraWebPanel?.mainSock,
  ];
  try {
    list.push(...(getActivePremBots?.() || []));
  } catch {}
  try {
    list.push(...(getActiveSubBots?.() || []));
  } catch {}

  const out: ExtendedWASocket[] = [];
  const seen = new Set<object>();
  for (const item of list) {
    const s = (item?.sock ?? item) as ExtendedWASocket | undefined;
    if (!s || typeof s !== "object" || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function getFleetOwnDigits(): Set<string> {
  const now = Date.now();
  if (
    gTop.__auraTopFleetDigits &&
    now - (gTop.__auraTopFleetUpdatedAt || 0) < FLEET_REFRESH_MS
  ) {
    return gTop.__auraTopFleetDigits;
  }
  const set = new Set<string>();
  for (const s of collectAllSockets()) {
    const dId = cleanDigits(s?.user?.id);
    const dLid = cleanDigits((s?.user as any)?.lid);
    if (dId) set.add(dId);
    if (dLid) set.add(dLid);
  }
  gTop.__auraTopFleetDigits = set;
  gTop.__auraTopFleetUpdatedAt = now;
  return set;
}

function lookupPnInGroupCache(groupJid: string, lidDigits: string): string {
  if (!lidDigits || !GROUP_METADATA_CACHE) return "";
  try {
    const meta = GROUP_METADATA_CACHE.get(groupJid) as any;
    const participants: any[] = Array.isArray(meta?.participants)
      ? meta.participants
      : [];
    for (const p of participants) {
      const pLid = cleanDigits(
        p?.lid || (String(p?.id || "").endsWith("@lid") ? p?.id : ""),
      );
      if (pLid !== lidDigits) continue;
      const pPn = cleanDigits(
        p?.phoneNumber ||
          p?.phone_number ||
          p?.pn ||
          (String(p?.id || "").endsWith("@s.whatsapp.net") ? p?.id : ""),
      );
      if (pPn && pPn.length >= 8 && pPn.length <= 15) return pPn;
    }
  } catch {}
  return "";
}

function mergeBuckets(target: CounterBucket, source: CounterBucket): void {
  target.messages += source.messages || 0;
  target.images += source.images || 0;
  target.audios += source.audios || 0;
  target.stickers += source.stickers || 0;
  target.commands += source.commands || 0;
}

function mergeUserKey(
  store: TopCountDatabase,
  oldKey: string,
  newKey: string,
): void {
  if (!oldKey || !newKey || oldKey === newKey) return;

  const oldGlobal = store.globalUsers[oldKey];
  if (oldGlobal) {
    const existing = store.globalUsers[newKey];
    if (existing) {
      mergeBuckets(existing, oldGlobal);
      if (!existing.pnJid && oldGlobal.pnJid) existing.pnJid = oldGlobal.pnJid;
      if (!existing.lidJid && oldGlobal.lidJid) existing.lidJid = oldGlobal.lidJid;
      if (!existing.name && oldGlobal.name) existing.name = oldGlobal.name;
      existing.lastSeen = Math.max(existing.lastSeen || 0, oldGlobal.lastSeen || 0);
    } else {
      store.globalUsers[newKey] = { ...oldGlobal, key: newKey };
    }
    delete store.globalUsers[oldKey];
  }

  for (const grp of Object.values(store.groups)) {
    const oldLocal = grp.users[oldKey];
    if (!oldLocal) continue;
    const existing = grp.users[newKey];
    if (existing) {
      mergeBuckets(existing, oldLocal);
      if (!existing.pnJid && oldLocal.pnJid) existing.pnJid = oldLocal.pnJid;
      if (!existing.lidJid && oldLocal.lidJid) existing.lidJid = oldLocal.lidJid;
      if (!existing.name && oldLocal.name) existing.name = oldLocal.name;
      existing.lastSeen = Math.max(existing.lastSeen || 0, oldLocal.lastSeen || 0);
    } else {
      grp.users[newKey] = { ...oldLocal, key: newKey };
    }
    delete grp.users[oldKey];
  }

  for (const [aliasKey, mapped] of Object.entries(store.aliases)) {
    if (mapped === oldKey) {
      store.aliases[aliasKey] = newKey;
    }
  }
  store.aliases[oldKey] = newKey;
  gTop.__auraTopDirty = true;
}

function resolveCanonicalUser(
  store: TopCountDatabase,
  groupJid: string,
  candidates: Array<string | undefined | null>,
): { key: string; pnJid?: string; lidJid?: string } | null {
  let pnDigits = "";
  let lidDigits = "";

  for (const raw of candidates) {
    const val = String(raw || "").trim();
    if (!val) continue;
    const d = cleanDigits(val);
    if (!d) continue;
    if (val.endsWith("@s.whatsapp.net") || val.endsWith("@c.us")) {
      if (!pnDigits) pnDigits = d;
    } else if (val.endsWith("@lid") || val.endsWith("@hosted.lid")) {
      if (!lidDigits) lidDigits = d;
    } else if (d.length >= 14) {
      if (!lidDigits) lidDigits = d;
    } else if (d.length >= 8 && d.length <= 15) {
      if (!pnDigits) pnDigits = d;
    }
  }

  if (!pnDigits && lidDigits) {
    const lidMap = refreshLidMapIfNeeded();
    const mappedPn =
      lidMap.get(lidDigits) || lookupPnInGroupCache(groupJid, lidDigits);
    if (mappedPn) pnDigits = mappedPn;
  }

  if (!pnDigits && !lidDigits) return null;

  const pnKey = pnDigits ? `${pnDigits}@s.whatsapp.net` : "";
  const lidKey = lidDigits ? `${lidDigits}@lid` : "";

  if (pnKey && lidKey) {
    const oldMapped = store.aliases[lidKey];
    if (oldMapped && oldMapped !== pnKey) {
      mergeUserKey(store, oldMapped, pnKey);
    } else if (store.globalUsers[lidKey]) {
      mergeUserKey(store, lidKey, pnKey);
    }
    store.aliases[lidKey] = pnKey;
    store.aliases[pnKey] = pnKey;
    return { key: pnKey, pnJid: pnKey, lidJid: lidKey };
  }

  if (pnKey) {
    store.aliases[pnKey] = pnKey;
    return { key: pnKey, pnJid: pnKey };
  }

  const mapped = store.aliases[lidKey];
  if (mapped) {
    return {
      key: mapped,
      pnJid: mapped.endsWith("@s.whatsapp.net") ? mapped : undefined,
      lidJid: lidKey,
    };
  }

  store.aliases[lidKey] = lidKey;
  return { key: lidKey, lidJid: lidKey };
}

function unwrapMessage(raw: proto.IMessage | null | undefined): proto.IMessage {
  if (!raw) return {};
  let current: proto.IMessage = raw;
  for (let i = 0; i < 6 && current; i++) {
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
  return current || {};
}

function isIgnorableSystemMessage(u: proto.IMessage): boolean {
  const keys = Object.keys(u).filter(
    (k) =>
      k !== "messageContextInfo" &&
      k !== "senderKeyDistributionMessage" &&
      (u as any)[k] != null,
  );
  if (keys.length === 0) return true;
  const nonContentOnly = new Set([
    "protocolMessage",
    "reactionMessage",
    "encReactionMessage",
    "pollUpdateMessage",
    "keepInChatMessage",
    "pinInChatMessage",
    "fastRatchetKeySenderKeyDistributionMessage",
  ]);
  return keys.every((k) => nonContentOnly.has(k));
}

function extractMessageText(u: proto.IMessage): string {
  return String(
    u.conversation ||
      u.extendedTextMessage?.text ||
      u.imageMessage?.caption ||
      u.videoMessage?.caption ||
      u.documentMessage?.caption ||
      u.buttonsResponseMessage?.selectedDisplayText ||
      u.listResponseMessage?.title ||
      "",
  ).trim();
}

function looksLikeCommand(text: string): boolean {
  if (!text || text.length < 2) return false;
  if (text.startsWith("..") || text.startsWith("//")) return false;
  return /^[./!#$?][a-zA-Z0-9ñÑáéíóúÁÉÍÓÚ_-]{1,24}(?:\s|$)/.test(text);
}

function ensureUserRecord(
  map: Record<string, UserStatRecord>,
  identity: { key: string; pnJid?: string; lidJid?: string },
  pushName: string,
  now: number,
): UserStatRecord {
  let rec = map[identity.key];
  if (!rec) {
    rec = {
      key: identity.key,
      pnJid: identity.pnJid,
      lidJid: identity.lidJid,
      name: pushName,
      lastSeen: now,
      ...emptyBucket(),
    };
    map[identity.key] = rec;
  } else {
    if (identity.pnJid && !rec.pnJid) rec.pnJid = identity.pnJid;
    if (identity.lidJid && !rec.lidJid) rec.lidJid = identity.lidJid;
    if (pushName) rec.name = pushName;
    rec.lastSeen = now;
  }
  return rec;
}

function ensureGroupRecord(
  store: TopCountDatabase,
  groupJid: string,
  now: number,
): GroupStatRecord {
  let grp = store.groups[groupJid];
  if (!grp) {
    grp = {
      total: emptyBucket(),
      users: {},
      updatedAt: now,
    };
    store.groups[groupJid] = grp;
  } else {
    grp.updatedAt = now;
  }
  return grp;
}

function ingestGroupMessage(m: WAMessage): void {
  const chatJid = m?.key?.remoteJid;
  if (!chatJid || !chatJid.endsWith("@g.us")) return;
  if (!m.message || m.key.fromMe) return;

  const msgId = String(m.key.id || "");
  if (msgId) {
    const dedupKey = `${chatJid}:${msgId}`;
    if (processedMsgIds.has(dedupKey)) return;
    processedMsgIds.set(dedupKey, true);
  }

  const u = unwrapMessage(m.message);
  if (isIgnorableSystemMessage(u)) return;

  const keyAny = m.key as Record<string, any>;
  const senderCandidates = [
    keyAny.participant,
    keyAny.participantAlt,
    keyAny.participantPn,
    keyAny.senderPn,
    keyAny.senderLid,
  ];

  const fleetDigits = getFleetOwnDigits();
  for (const c of senderCandidates) {
    const d = cleanDigits(c);
    if (d && fleetDigits.has(d)) return;
  }

  const store = loadDb();
  const identity = resolveCanonicalUser(store, chatJid, senderCandidates);
  if (!identity) return;

  const now = Date.now();
  const pushName = sanitizeDisplayName(m.pushName);
  const text = extractMessageText(u);

  const isImage = Boolean(u.imageMessage);
  const isAudio = Boolean(u.audioMessage);
  const isSticker = Boolean(u.stickerMessage);

  let isCmd = false;
  if (looksLikeCommand(text)) {
    const cmdDedupKey = msgId ? `${chatJid}:${msgId}` : "";
    if (!cmdDedupKey || !processedCmdIds.has(cmdDedupKey)) {
      if (cmdDedupKey) processedCmdIds.set(cmdDedupKey, true);
      isCmd = true;
    }
  }

  const grp = ensureGroupRecord(store, chatJid, now);
  const globalUser = ensureUserRecord(store.globalUsers, identity, pushName, now);
  const groupUser = ensureUserRecord(grp.users, identity, pushName, now);

  store.globalTotal.messages += 1;
  grp.total.messages += 1;
  globalUser.messages += 1;
  groupUser.messages += 1;

  if (isImage) {
    store.globalTotal.images += 1;
    grp.total.images += 1;
    globalUser.images += 1;
    groupUser.images += 1;
  }
  if (isAudio) {
    store.globalTotal.audios += 1;
    grp.total.audios += 1;
    globalUser.audios += 1;
    groupUser.audios += 1;
  }
  if (isSticker) {
    store.globalTotal.stickers += 1;
    grp.total.stickers += 1;
    globalUser.stickers += 1;
    groupUser.stickers += 1;
  }
  if (isCmd) {
    store.globalTotal.commands += 1;
    grp.total.commands += 1;
    globalUser.commands += 1;
    groupUser.commands += 1;
  }

  gTop.__auraTopDirty = true;
}

export function recordTopCommand(ctx: CommandContext): void {
  const chatJid = String(ctx.from || "");
  if (!chatJid.endsWith("@g.us")) return;
  const msgId = String(ctx.msg?.key?.id || "");
  if (msgId) {
    const dedupKey = `${chatJid}:${msgId}`;
    if (processedCmdIds.has(dedupKey)) return;
    processedCmdIds.set(dedupKey, true);
  }

  const keyAny = (ctx.msg?.key || {}) as Record<string, any>;
  const senderCandidates = [
    ctx.sender,
    (ctx as any).senderLid,
    keyAny.participant,
    keyAny.participantAlt,
    keyAny.participantPn,
    keyAny.senderPn,
  ];

  const fleetDigits = getFleetOwnDigits();
  for (const c of senderCandidates) {
    const d = cleanDigits(c);
    if (d && fleetDigits.has(d)) return;
  }

  const store = loadDb();
  const identity = resolveCanonicalUser(store, chatJid, senderCandidates);
  if (!identity) return;

  const now = Date.now();
  const pushName = sanitizeDisplayName(
    (ctx as any).pushName || ctx.msg?.pushName,
  );
  const grp = ensureGroupRecord(store, chatJid, now);
  const globalUser = ensureUserRecord(store.globalUsers, identity, pushName, now);
  const groupUser = ensureUserRecord(grp.users, identity, pushName, now);

  store.globalTotal.commands += 1;
  grp.total.commands += 1;
  globalUser.commands += 1;
  groupUser.commands += 1;
  gTop.__auraTopDirty = true;
}

function installSocketListener(sock: ExtendedWASocket): void {
  if (!sock?.ev?.on || hookedSockets.has(sock)) return;
  hookedSockets.add(sock);

  sock.ev.on(
    "messages.upsert",
    ({ messages, type }: { messages?: WAMessage[]; type?: string }) => {
      if (!Array.isArray(messages)) return;
      if (type && type !== "notify") return;
      for (const m of messages) {
        try {
          ingestGroupMessage(m);
        } catch {}
      }
    },
  );
}

export function attachTopCountHarvesters(currentSock?: ExtendedWASocket): void {
  for (const s of collectAllSockets(currentSock)) {
    installSocketListener(s);
  }
}

function bootTopCountSubsystem(): void {
  if (gTop.__auraTopBooted) return;
  gTop.__auraTopBooted = true;

  loadDb();
  refreshLidMapIfNeeded();
  attachTopCountHarvesters();

  if (!gTop.__auraTopScanTimer) {
    gTop.__auraTopScanTimer = setInterval(() => {
      try {
        attachTopCountHarvesters();
      } catch {}
    }, 5_000);
    gTop.__auraTopScanTimer.unref?.();
  }

  if (!gTop.__auraTopSaveTimer) {
    gTop.__auraTopSaveTimer = setInterval(() => {
      void flushDbAsync();
    }, SAVE_INTERVAL_MS);
    gTop.__auraTopSaveTimer.unref?.();
  }

  if (!gTop.__auraTopExitHooked) {
    gTop.__auraTopExitHooked = true;
    process.once("beforeExit", flushDbSync);
    process.once("SIGINT", flushDbSync);
    process.once("SIGTERM", flushDbSync);
  }
}

bootTopCountSubsystem();

function getInvokedCommandName(ctx: CommandContext): string {
  const ctxAny = ctx as Record<string, any>;
  for (const candidate of [
    ctxAny.usedCommand,
    ctxAny.commandName,
    ctxAny.cmd,
    ctxAny.command,
  ]) {
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim().toLowerCase().replace(/^[./!#$?]+/, "");
    }
  }

  const u = unwrapMessage(ctx.msg?.message);
  const rawText = extractMessageText(u);
  const match = rawText.match(/^[./!#$?]+([^\s]+)/);
  return match?.[1] ? match[1].toLowerCase() : "";
}

function formatUserLabelForGlobal(rec: UserStatRecord): string {
  const d = cleanDigits(rec.pnJid || rec.key);
  const shortId = d.length > 6 ? `…${d.slice(-4)}` : d;
  if (rec.name) {
    return `${rec.name}${shortId ? ` (\`${shortId}\`)` : ""}`;
  }
  return d ? `+${d}` : rec.key;
}

function resolveGroupMentionJid(
  rec: UserStatRecord,
  participants: any[],
): string {
  const targetDigits = new Set(
    [rec.pnJid, rec.lidJid, rec.key].map(cleanDigits).filter(Boolean),
  );
  for (const p of participants) {
    const pDigits = [p?.id, p?.lid, p?.phoneNumber, p?.phone_number, p?.pn]
      .map(cleanDigits)
      .filter(Boolean);
    if (pDigits.some((d) => targetDigits.has(d)) && p?.id) {
      return String(p.id);
    }
  }
  return rec.pnJid || rec.lidJid || rec.key;
}

function buildGlobalSection(
  title: string,
  emoji: string,
  users: UserStatRecord[],
  metric: StatMetric,
  total: number,
): string {
  const ranked = users
    .filter((u) => (u[metric] || 0) > 0)
    .sort((a, b) => (b[metric] || 0) - (a[metric] || 0))
    .slice(0, GLOBAL_TOP_LIMIT);

  const lines: string[] = [
    `╭─〔 ${emoji} *${title}* · Total: \`${formatNumber(total)}\` 〕`,
  ];

  if (ranked.length === 0) {
    lines.push(`┃ _Sin actividad registrada aún._`);
  } else {
    for (let i = 0; i < ranked.length; i++) {
      const u = ranked[i];
      const count = u[metric] || 0;
      const pct = formatPct(count, total);
      lines.push(
        `┃ ${medalForRank(i)} *${formatUserLabelForGlobal(u)}* — \`${formatNumber(count)}\` (${pct})`,
      );
    }
  }

  lines.push(`╰─────────────────────`);
  return lines.join("\n");
}

export default {
  name: ALL_CMDS,
  command: ALL_CMDS,
  alias: ALL_CMDS,
  aliases: ALL_CMDS,
  category: "utils",
  description:
    "Muestra el ranking de mensajes del grupo (/topcount) y el ranking global de mensajes, imágenes, audios, stickers y comandos (.topcountglobal).",
  cooldown: 4,

  async run(ctx: CommandContext) {
    const {
      sock,
      from,
      args = [],
      usedPrefix,
      reply,
      react,
      groupMeta,
      isOwner,
      isCoOwner,
      isMod,
    } = ctx;

    attachTopCountHarvesters(sock);

    const prefix = usedPrefix || ".";
    const invoked = getInvokedCommandName(ctx);
    const isGlobal = GLOBAL_CMD_SET.has(invoked);
    const store = loadDb();

    if (isGlobal) {
      const allUsers = Object.values(store.globalUsers);
      const groupCount = Object.keys(store.groups).length;
      const fleetCount = collectAllSockets(sock).length;
      const filterArg = String(args[0] || "").toLowerCase().trim();

      if (allUsers.length === 0 && store.globalTotal.messages === 0) {
        await react("ℹ️").catch(() => undefined);
        return reply(
          `╭〔 🌐 ${fytBold("TOP COUNT GLOBAL")} 〕⬣\n` +
            `┃ Todavía no hay actividad acumulada en la base global.\n` +
            `┃ • *Flota escuchando:* \`${fleetCount}\` bots conectados\n` +
            `┃ • El conteo ya está activo en tiempo real y deduplicado.\n` +
            `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`,
        );
      }

      const categories: Array<{
        keys: string[];
        title: string;
        emoji: string;
        metric: StatMetric;
      }> = [
        {
          keys: ["msg", "msgs", "mensajes", "messages", "texto"],
          title: "TOP 10 MENSAJES",
          emoji: "💬",
          metric: "messages",
        },
        {
          keys: ["img", "imgs", "imagen", "imagenes", "images", "foto", "fotos"],
          title: "TOP 10 IMÁGENES",
          emoji: "🖼️",
          metric: "images",
        },
        {
          keys: ["audio", "audios", "voz", "ptt"],
          title: "TOP 10 AUDIOS",
          emoji: "🎙️",
          metric: "audios",
        },
        {
          keys: ["sticker", "stickers", "stk", "st"],
          title: "TOP 10 STICKERS",
          emoji: "🧩",
          metric: "stickers",
        },
        {
          keys: ["cmd", "cmds", "comando", "comandos", "commands"],
          title: "TOP 10 COMANDOS EJECUTADOS",
          emoji: "⚡",
          metric: "commands",
        },
      ];

      const selected = filterArg
        ? categories.filter((c) => c.keys.includes(filterArg))
        : categories;
      const sectionsToRender = selected.length > 0 ? selected : categories;

      const blocks = sectionsToRender.map((sec) =>
        buildGlobalSection(
          sec.title,
          sec.emoji,
          allUsers,
          sec.metric,
          store.globalTotal[sec.metric] || 0,
        ),
      );

      await react("🏆").catch(() => undefined);

      const header =
        `╭〔 🌐 ${fytBold("TOP COUNT GLOBAL · AURA REED")} 〕⬣\n` +
        `┃ • *Grupos rastreados:* \`${formatNumber(groupCount)}\`\n` +
        `┃ • *Miembros únicos:* \`${formatNumber(allUsers.length)}\`\n` +
        `┃ • *Bots monitoreando:* \`${formatNumber(fleetCount)}\`\n` +
        `┃ • *Total mensajes:* \`${formatNumber(store.globalTotal.messages)}\`\n` +
        `╰━━〔 📊 ${fytBold("RANKING GLOBAL")} 〕━━⬣`;

      return reply(`${header}\n\n${blocks.join("\n\n")}`);
    }

    if (!from.endsWith("@g.us")) {
      await react("ℹ️").catch(() => undefined);
      return reply(
        `ℹ️ \`${prefix}topcount\` muestra el ranking del grupo actual. Para ver el ranking de toda la red usa \`${prefix}topcountglobal\`.`,
      );
    }

    const firstArg = String(args[0] || "").toLowerCase().trim();
    if (firstArg === "reset" || firstArg === "--reset") {
      if (!isOwner && !isCoOwner && !isMod) {
        await react("⛔").catch(() => undefined);
        return reply(`⛔ Solo el Staff puede reiniciar el contador de este grupo.`);
      }
      delete store.groups[from];
      gTop.__auraTopDirty = true;
      await flushDbAsync();
      await react("✅").catch(() => undefined);
      return reply(`✅ Contador de mensajes de este grupo reiniciado a *0*.`);
    }

    const parsedLimit = Number(firstArg);
    const limit =
      Number.isInteger(parsedLimit) && parsedLimit >= 3
        ? Math.min(MAX_LOCAL_LIMIT, parsedLimit)
        : DEFAULT_LOCAL_LIMIT;

    const grp = store.groups[from];
    if (!grp || grp.total.messages <= 0) {
      await react("ℹ️").catch(() => undefined);
      return reply(
        `╭〔 📊 ${fytBold("TOP COUNT DEL GRUPO")} 〕⬣\n` +
          `┃ Aún no hay mensajes registrados en este grupo.\n` +
          `┃ • El conteo ya está corriendo; vuelve a probar en unos minutos.\n` +
          `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`,
      );
    }

    const participants: any[] = Array.isArray((groupMeta as any)?.participants)
      ? (groupMeta as any).participants
      : Array.isArray((GROUP_METADATA_CACHE?.get?.(from) as any)?.participants)
        ? ((GROUP_METADATA_CACHE.get(from) as any).participants as any[])
        : [];

    const ranked = Object.values(grp.users)
      .filter((u) => u.messages > 0)
      .sort((a, b) => b.messages - a.messages)
      .slice(0, limit);

    const mentions: string[] = [];
    const lines: string[] = [];

    for (let i = 0; i < ranked.length; i++) {
      const u = ranked[i];
      const mentionJid = resolveGroupMentionJid(u, participants);
      const tag = cleanDigits(mentionJid) || cleanDigits(u.key);
      if (mentionJid) mentions.push(mentionJid);
      const pct = formatPct(u.messages, grp.total.messages);
      const label = tag ? `@${tag}` : formatUserLabelForGlobal(u);
      lines.push(
        `┃ ${medalForRank(i)} ${label} — \`${formatNumber(u.messages)}\` msgs (*${pct}*)`,
      );
    }

    const activeMembers = Object.values(grp.users).filter((u) => u.messages > 0).length;
    await react("📊").catch(() => undefined);

    const card =
      `╭〔 📊 ${fytBold(`TOP ${ranked.length} MIEMBROS DEL GRUPO`)} 〕⬣\n` +
      `┃ • *Mensajes totales:* \`${formatNumber(grp.total.messages)}\`\n` +
      `┃ • *Miembros activos:* \`${formatNumber(activeMembers)}\`\n` +
      `┃ • 🖼️ \`${formatNumber(grp.total.images)}\` · 🎙️ \`${formatNumber(grp.total.audios)}\` · 🧩 \`${formatNumber(grp.total.stickers)}\` · ⚡ \`${formatNumber(grp.total.commands)}\`\n` +
      `┃\n` +
      `${lines.join("\n")}\n` +
      `┃\n` +
      `┃ 🌐 Ranking de toda la red: \`${prefix}topcountglobal\`\n` +
      `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`;

    return reply({
      text: card,
      mentions,
    });
  },
};
