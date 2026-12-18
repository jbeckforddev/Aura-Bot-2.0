import DataBase from "better-sqlite3";
import { createWorkerNoticeStore, type WorkerNoticeRoute } from "./workerNotices.ts";
import { readWorkers, type WorkerState } from "../core/workerEconomy.ts";
import { mkdirSync, existsSync, statSync } from "fs";
import { LRUCache } from "lru-cache";
import "../config.ts";
import { logInfo } from "../core/logger.ts";
import { trackCache } from "../core/diagnostics.ts";
import { resolveBotType } from "../core/botType.ts";
import { SUPPORTED_LANGUAGES } from "../src/langs/index.ts";
import { createGroupActivity, GROUP_RANKING_PAGE_SIZE } from "./groupActivity.ts";
import type {
  IDatabase,
  DatabaseUser,
  DatabaseGroup,
  DatabaseBot,
  UserRole,
  UserDbRow,
  GroupDbRow,
  BotDbRow,
  GroupRanking,
} from "../types/index";
import type { BotType } from "../core/botType.ts";

const ECONOMY_LAST_COLUMNS = {
  lastDaily: "LastEconomyDaily",
  lastWeekly: "LastEconomyWeekly",
  lastMonthly: "LastEconomyMonthly",
  lastFortnightly: "LastEconomyFortnightly",
  lastWork: "LastEconomyWork",
  lastPpt: "LastEconomyPpt",
  lastMine: "LastEconomyMine",
  lastHunt: "LastEconomyHunt",
  lastCrime: "LastEconomyCrime",
  lastSlut: "LastEconomySlut",
  lastSteal: "LastEconomySteal",
  lastAdventure: "LastEconomyAdventure",
  lastCf: "LastEconomyCf",
  lastRoulete: "LastEconomyRoulete",
  lastAura: "LastEconomyAura",
  lastRob: "LastEconomyRob",
} as const;

export type {
  DatabaseUser,
  DatabaseGroup,
  DatabaseBot,
  UserRole,
  IDatabase,
  UserDbRow,
  GroupDbRow,
  BotDbRow,
};

const DATA_BASE_DIR = globalThis.DATA_BASE_DIR;
if (!existsSync(DATA_BASE_DIR)) {
  mkdirSync(DATA_BASE_DIR, { recursive: true });
}

const db_instance = new DataBase(`${DATA_BASE_DIR}/Aura.db`);
db_instance.pragma("journal_mode = WAL");
db_instance.pragma("synchronous = NORMAL");
db_instance.pragma("foreign_keys = ON");
db_instance.pragma("wal_autocheckpoint = 1000");
db_instance.pragma("busy_timeout = 15000");
db_instance.pragma("cache_size = -16000");
db_instance.pragma("temp_store = MEMORY");
db_instance.pragma("mmap_size = 67108864");

// In-memory L1 caches for ultra-fast zero-IO reads
const userMemoryCache = new LRUCache<string, DatabaseUser>({
  max: 2000,
  ttl: 10 * 60 * 1000,
});

const groupMemoryCache = new LRUCache<string, DatabaseGroup>({
  max: 1000,
  ttl: 10 * 60 * 1000,
});

const botMemoryCache = new LRUCache<string, DatabaseBot>({
  max: 150,
  ttl: 10 * 60 * 1000,
});

trackCache("db.userMemoryCache", userMemoryCache);
trackCache("db.groupMemoryCache", groupMemoryCache);
trackCache("db.botMemoryCache", botMemoryCache);

export function invalidateUserDbCache(key?: string): void {
  if (key) {
    userMemoryCache.delete(key);
    userMemoryCache.delete(normalizeJid(key));
  } else {
    userMemoryCache.clear();
  }
}

export type GroupUpdateListener = (groupJid: string) => void;
let groupUpdateListener: GroupUpdateListener | null = null;
export function setGroupUpdateListener(listener: GroupUpdateListener | null): void {
  groupUpdateListener = listener;
}

export function invalidateGroupDbCache(key?: string): void {
  if (key) {
    groupMemoryCache.delete(key);
    groupMemoryCache.delete(normalizeJid(key));
    try {
      groupUpdateListener?.(key);
    } catch {}
  } else {
    groupMemoryCache.clear();
  }
}

export type BotUpdateListener = (botJid?: string) => void;
let botUpdateListener: BotUpdateListener | null = null;
export function setBotUpdateListener(listener: BotUpdateListener | null): void {
  botUpdateListener = listener;
}

export function invalidateBotDbCache(key?: string): void {
  if (key) {
    botMemoryCache.delete(key);
    botMemoryCache.delete(normalizeJid(key));
    try {
      botUpdateListener?.(key);
      botUpdateListener?.(normalizeJid(key));
    } catch {}
  } else {
    botMemoryCache.clear();
    try {
      botUpdateListener?.();
    } catch {}
  }
}

db_instance.exec(`
  CREATE TABLE IF NOT EXISTS users (
    jid TEXT PRIMARY KEY,
    lid TEXT,
    username TEXT,
    phone_number TEXT,
    role TEXT DEFAULT 'user',
    is_banned INTEGER DEFAULT 0,
    self INTEGER DEFAULT 0,
    coins INTEGER DEFAULT 100000,
    bank INTEGER DEFAULT 10000,
    marriage_to TEXT DEFAULT NULL,
    name TEXT DEFAULT NULL,
    genre TEXT DEFAULT 'Unknown',
    birth_date TEXT DEFAULT NULL,
    description TEXT DEFAULT 'Sin descripcion',
    aura_points INTEGER DEFAULT 0,
    aura_level INTEGER DEFAULT 1,
    stickerPackAuthor TEXT DEFAULT NULL,
    stickerPackName TEXT DEFAULT NULL,
    cmdsUsedCount INTEGER DEFAULT 0,
    LastEconomyDaily INTEGER DEFAULT 0,
    LastEconomyWeekly INTEGER DEFAULT 0,
    LastEconomyMonthly INTEGER DEFAULT 0,
    LastEconomyFortnightly INTEGER DEFAULT 0,
    LastEconomyWork INTEGER DEFAULT 0,
    LastEconomyPpt INTEGER DEFAULT 0,
    LastEconomyMine INTEGER DEFAULT 0,
    LastEconomyHunt INTEGER DEFAULT 0,
    LastEconomyCrime INTEGER DEFAULT 0,
    LastEconomySlut INTEGER DEFAULT 0,
    LastEconomySteal INTEGER DEFAULT 0,
    LastEconomyAdventure INTEGER DEFAULT 0,
    LastEconomyCf INTEGER DEFAULT 0,
    LastEconomyRoulete INTEGER DEFAULT 0,
    LastEconomyAura INTEGER DEFAULT 0,
    LastEconomyRob INTEGER DEFAULT 0,
    UserLang TEXT DEFAULT NULL,
    CmdSticker TEXT DEFAULT '{}',
    data TEXT DEFAULT '{}'
  );

  CREATE TABLE IF NOT EXISTS groups (
    jid TEXT PRIMARY KEY,
    group_id TEXT,
    group_name TEXT,
    antilink INTEGER DEFAULT 0,
    antiCalls INTEGER DEFAULT 0,
    antiToxic INTEGER DEFAULT 0,
    antiSpam INTEGER DEFAULT 0,
    antiStatus INTEGER DEFAULT 0,
    onlyAdmin INTEGER DEFAULT 0,
    botOnline INTEGER DEFAULT 1,
    prefix TEXT DEFAULT NULL,
    topCmdUsers TEXT DEFAULT '[]',
    topMsgUsers TEXT DEFAULT '[]',
    rankingWeek INTEGER,
    userWarns TEXT DEFAULT '{}',
    Muted_Users TEXT DEFAULT '[]',
    catBlocked TEXT DEFAULT '["nsfw"]',
    GroupLang TEXT DEFAULT NULL,
    data TEXT DEFAULT '{}'
  );

  CREATE TABLE IF NOT EXISTS bots (
    jid TEXT PRIMARY KEY,
    bot_id TEXT,
    bot_name TEXT,
    phone_number TEXT,
    lid TEXT,
    groups TEXT DEFAULT '[]',
    isMain INTEGER DEFAULT 0,
    status TEXT DEFAULT 'offline',
    modPrefix TEXT DEFAULT NULL,
    modSelf INTEGER DEFAULT 0,
    currency TEXT DEFAULT 'AuraCoins',
    currencySymbol TEXT DEFAULT '₡',
    currentBanner TEXT DEFAULT NULL,
    currentAudio TEXT DEFAULT NULL,
    bot_type TEXT DEFAULT 'Principal',
    data TEXT DEFAULT '{}'
  );
`);

for (const column of [
  ["phone_number", "TEXT"],
  ["lid", "TEXT"],
  ["groups", "TEXT DEFAULT '[]'"],
  ["bot_type", "TEXT DEFAULT 'Principal'"],
  ["botOnline", "INTEGER DEFAULT 1"],
] as const) {
  const exists = db_instance
    .prepare("SELECT 1 FROM pragma_table_info('bots') WHERE name = ?")
    .get(column[0]);
  if (!exists)
    db_instance.exec(`ALTER TABLE bots ADD COLUMN ${column[0]} ${column[1]}`);
}

for (const column of [
  ["phone_number", "TEXT"],
  ["lid", "TEXT"],
  ["UserLang", "TEXT DEFAULT NULL"],
  ["name", "TEXT DEFAULT NULL"],
  ["marriage_to", "TEXT DEFAULT NULL"],
  ["genre", "TEXT DEFAULT 'Unknown'"],
  ["birth_date", "TEXT DEFAULT NULL"],
  ["description", "TEXT DEFAULT 'Sin descripcion'"],
  ["aura_points", "INTEGER DEFAULT 0"],
  ["aura_level", "INTEGER DEFAULT 1"],
  ["cmdsUsedCount", "INTEGER DEFAULT 0"],
  ["stickerPackAuthor", "TEXT DEFAULT NULL"],
  ["stickerPackName", "TEXT DEFAULT NULL"],
  ["CmdSticker", "TEXT DEFAULT '{}'"],
] as const) {
  const exists = db_instance
    .prepare("SELECT 1 FROM pragma_table_info('users') WHERE name = ?")
    .get(column[0]);
  if (!exists)
    db_instance.exec(`ALTER TABLE users ADD COLUMN ${column[0]} ${column[1]}`);
}

const groupsMeta = db_instance.prepare("PRAGMA table_info('groups')").all() as Array<{ name: string }>;
const hasMutedUsers = groupsMeta.some(
  (column) => column.name.toLowerCase() === "muted_users",
);
const hasLegacyMedUsers = groupsMeta.some((column) => column.name === "medUsers");
if (!hasMutedUsers && hasLegacyMedUsers) {
  db_instance.exec("ALTER TABLE groups RENAME COLUMN medUsers TO Muted_Users");
}

for (const [table, column, definition] of [
  ["groups", "prefix", "TEXT"],
  ["groups", "self", "INTEGER DEFAULT 0"],
  ["groups", "onlyAdmin", "INTEGER DEFAULT 0"],
  ["groups", "topCmdUsers", "TEXT DEFAULT '[]'"],
  ["groups", "topMsgUsers", "TEXT DEFAULT '[]'"],
  ["groups", "rankingWeek", "INTEGER"],
  ["groups", "userWarns", "TEXT DEFAULT '{}'"],
  ["groups", "catBlocked", "TEXT DEFAULT '[\"nsfw\"]'"],
  ["groups", "Muted_Users", "TEXT DEFAULT '[]'"],
  ["groups", "GroupLang", "TEXT DEFAULT NULL"],
  ["groups", "botOnline", "INTEGER DEFAULT 1"],
  ["groups", "data", "TEXT DEFAULT '{}'"],
  ["bots", "modPrefix", "TEXT"],
  ["bots", "modSelf", "INTEGER DEFAULT 0"],
  ["bots", "currency", "TEXT DEFAULT 'AuraCoins'"],
  ["bots", "currencySymbol", "TEXT DEFAULT '₡'"],
  ["bots", "currentBanner", "TEXT DEFAULT NULL"],
  ["bots", "currentAudio", "TEXT DEFAULT NULL"],
  ["bots", "data", "TEXT DEFAULT '{}'"],
  ["users", "data", "TEXT DEFAULT '{}'"],
] as const) {
  const exists = (
    db_instance.prepare(`PRAGMA table_info('${table}')`).all() as Array<{
      name: string;
    }>
  ).some((entry) => entry.name.toLowerCase() === column.toLowerCase());
  if (!exists)
    db_instance.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

const legacyMutedColumns = (
  db_instance.prepare("PRAGMA table_info('groups')").all() as Array<{
    name: string;
  }>
)
  .map((column) => column.name)
  .filter((name) => {
    const normalized = name.toLowerCase().replace(/_/g, "");
    return (
      normalized === "medusers" ||
      (normalized === "mutedusers" && name.toLowerCase() !== "muted_users")
    );
  });
const groupRows = db_instance.prepare("SELECT * FROM groups").all() as Array<
  Record<string, unknown>
>;
const updateMutedUsers = db_instance.prepare(
  "UPDATE groups SET Muted_Users = ? WHERE jid = ?",
);
for (const row of groupRows) {
  const currentMutedUsers = safeJsonArray(row.Muted_Users);
  if (currentMutedUsers.length > 0) continue;

  const groupData = safeJson<Record<string, unknown>>(
    row.data as string | undefined,
  );
  const legacyMutedUsers = [
    ...legacyMutedColumns.map((column) => row[column]),
    groupData.mutedUsers,
    groupData.medUsers,
  ]
    .map(safeJsonArray)
    .find((users) => users.length > 0);
  if (legacyMutedUsers) {
    updateMutedUsers.run(JSON.stringify(legacyMutedUsers), row.jid);
  }
}
for (const column of legacyMutedColumns) {
  db_instance.exec(`ALTER TABLE groups DROP COLUMN "${column}"`);
}

for (const column of Object.values(ECONOMY_LAST_COLUMNS)) {
  const exists = db_instance
    .prepare("SELECT 1 FROM pragma_table_info('users') WHERE name = ?")
    .get(column);
  if (!exists)
    db_instance.exec(`ALTER TABLE users ADD COLUMN ${column} INTEGER DEFAULT 0`);
}

db_instance.exec(`
  CREATE INDEX IF NOT EXISTS idx_users_lid ON users(lid);
  CREATE INDEX IF NOT EXISTS idx_users_phone ON users(phone_number);
  CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
  CREATE INDEX IF NOT EXISTS idx_bots_bot_id ON bots(bot_id);
  CREATE INDEX IF NOT EXISTS idx_bots_lid ON bots(lid);
  CREATE INDEX IF NOT EXISTS idx_bots_status_type ON bots(status, bot_type);
`);

const groupActivity = createGroupActivity(db_instance);
const hierarchy = ["user", "premium", "mod", "coowner", "owner"] as const;

function hasRoleLevel(userRole: string | null | undefined, role: string) {
  const currentIndex = hierarchy.indexOf(
    (userRole ?? "user") as (typeof hierarchy)[number],
  );
  const targetIndex = hierarchy.indexOf(role as (typeof hierarchy)[number]);

  return currentIndex >= 0 && targetIndex >= 0 && currentIndex >= targetIndex;
}

const groupColumns = db_instance
  .prepare("PRAGMA table_info('groups')")
  .all() as Array<{ name: string }>;
const groupSelectColumns = groupColumns
  .filter((column) => !["topmsgusers", "topcmdusers"].includes(column.name.toLowerCase()))
  .map((column) => `"${column.name}"`)
  .join(", ");

const stmts = {
  countUsers: db_instance.prepare<[], { total: number }>(
    "SELECT COUNT(*) AS total FROM users",
  ),
  getUser: db_instance.prepare<[string], UserDbRow>("SELECT rowid AS userRowId, * FROM users WHERE jid = ?"),
  recordCommandUse: db_instance.prepare(`
    UPDATE users SET cmdsUsedCount = COALESCE(cmdsUsedCount, 0) + 1, aura_points = ?, aura_level = ?
    WHERE rowid = ?
  `),
  linkCommandUser: db_instance.prepare(
    "UPDATE users SET jid = COALESCE(jid, ?), lid = COALESCE(?, lid) WHERE rowid = ?",
  ),
  insertUser: db_instance.prepare(
    "INSERT OR IGNORE INTO users (jid, lid, username, phone_number, role, is_banned, coins, bank, UserLang, CmdSticker, data, name, marriage_to, genre, birth_date, description, aura_points, aura_level) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ),
  updateEconomyLastByJid: db_instance.prepare(
    `UPDATE users SET ${Object.values(ECONOMY_LAST_COLUMNS).map((column) => `${column} = ?`).join(", ")} WHERE jid = ?`,
  ),
  updateEconomyLastByLid: db_instance.prepare(
    `UPDATE users SET ${Object.values(ECONOMY_LAST_COLUMNS).map((column) => `${column} = ?`).join(", ")} WHERE lid = ?`,
  ),
  updateUser: db_instance.prepare(
    "UPDATE users SET lid = ?, username = ?, phone_number = ?, role = ?, is_banned = ?, coins = ?, bank = ?, UserLang = ?, CmdSticker = ?, data = ?, name = ?, marriage_to = ?, genre = ?, birth_date = ?, description = ?, aura_points = COALESCE(?, aura_points), aura_level = COALESCE(?, aura_level) WHERE jid = ?",
  ),
  updateUserByLid: db_instance.prepare(
    "UPDATE users SET username = ?, phone_number = ?, role = ?, is_banned = ?, coins = ?, bank = ?, UserLang = ?, CmdSticker = ?, data = ?, name = ?, marriage_to = ?, genre = ?, birth_date = ?, description = ?, aura_points = COALESCE(?, aura_points), aura_level = COALESCE(?, aura_level) WHERE lid = ?",
  ),
  getAllUsers: db_instance.prepare(
    `SELECT jid, lid, username, phone_number, role, is_banned, coins, bank, UserLang, CmdSticker, name, marriage_to, genre, birth_date, description, aura_points, aura_level, cmdsUsedCount, data, ${Object.values(ECONOMY_LAST_COLUMNS).join(", ")} FROM users`,
  ),
  getUserLang: db_instance.prepare(
    "SELECT jid, lid, UserLang, data FROM users WHERE jid = ?",
  ),
  getUserLangByLid: db_instance.prepare(
    "SELECT jid, lid, UserLang, data FROM users WHERE lid = ?",
  ),

  getGroup: db_instance.prepare(
    `SELECT ${groupSelectColumns} FROM groups WHERE jid = ?`,
  ),
  insertGroup: db_instance.prepare(
    "INSERT INTO groups (jid, group_id, group_name, antilink, antiCalls, antiToxic, antiSpam, antiStatus, onlyAdmin, prefix, self, catBlocked, Muted_Users, GroupLang, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ),
  updateGroup: db_instance.prepare(
    "UPDATE groups SET group_id = ?, group_name = ?, antilink = ?, antiCalls = ?, antiToxic = ?, antiSpam = ?, antiStatus = ?, onlyAdmin = ?, prefix = ?, self = ?, catBlocked = ?, Muted_Users = ?, GroupLang = ?, data = ? WHERE jid = ?",
  ),
  getAllGroups: db_instance.prepare(
    "SELECT jid, group_id, group_name, antilink, antiCalls, antiToxic, antiSpam, onlyAdmin, prefix, self, GroupLang, data FROM groups",
  ),
  getGroupLang: db_instance.prepare(
    "SELECT jid, GroupLang, data FROM groups WHERE jid = ?",
  ),

  getBot: db_instance.prepare("SELECT * FROM bots WHERE jid = ?"),
  insertBot: db_instance.prepare(
    "INSERT INTO bots (jid, bot_id, bot_name, phone_number, lid, groups, isMain, bot_type, status, modPrefix, modSelf, currency, currencySymbol, currentBanner, currentAudio, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ),
  updateBot: db_instance.prepare(
    "UPDATE bots SET bot_id = ?, bot_name = ?, phone_number = ?, lid = ?, groups = ?, isMain = ?, bot_type = ?, status = ?, modPrefix = ?, modSelf = ?, currency = ?, currencySymbol = ?, currentBanner = ?, currentAudio = ?, data = ? WHERE jid = ?",
  ),
  getAllBots: db_instance.prepare(
    "SELECT jid, bot_id, bot_name, phone_number, lid, groups, isMain, bot_type, status, modPrefix, modSelf, currency, currencySymbol, currentBanner, currentAudio, data FROM bots",
  ),
  getActiveBots: db_instance.prepare(
    "SELECT jid, bot_id, bot_name, phone_number, lid, groups, isMain, bot_type, status, modPrefix, modSelf, currency, currencySymbol, currentBanner, currentAudio, data FROM bots WHERE status = 'active'",
  ),
  updateBotType: db_instance.prepare(
    "UPDATE bots SET bot_type = ?, data = ? WHERE jid = ?",
  ),
  deleteBot: db_instance.prepare("DELETE FROM bots WHERE jid = ?"),
};

function normalizeJid(input: string) {
  return String(input || "")
    .trim()
    .replace(/@.*$/, "")
    .replace(/:.*/, "");
}

const botTypeCache = new Map<string, BotType>();

export function invalidateBotTypeCache(jid?: string): void {
  if (jid === undefined) {
    botTypeCache.clear();
    return;
  }

  botTypeCache.delete(normalizeJid(jid));
}

function getCachedBotType(
  jid: string,
  input: Record<string, unknown>,
): BotType {
  const key = normalizeJid(jid);
  const cached = botTypeCache.get(key);
  if (cached) return cached;

  const botType = resolveBotTypeLabel(input);
  botTypeCache.set(key, botType);
  return botType;
}

function normalizeLocaleCacheKey(input: string | null | undefined): string | null {
  const raw = String(input ?? "").trim();
  if (!raw) return null;

  const normalized = raw.replace(/:.*/, "").trim().toLowerCase();
  return normalized ? normalized : null;
}

function makeUserLocaleCacheKey(jid: string | null | undefined): string | null {
  const raw = normalizeLocaleCacheKey(jid);
  if (!raw) return null;
  if (raw.includes("@")) return raw;
  if (raw.endsWith("@lid")) return raw;
  return `${raw}@s.whatsapp.net`;
}

function makeGroupLocaleCacheKey(jid: string | null | undefined): string | null {
  const raw = normalizeLocaleCacheKey(jid);
  if (!raw) return null;
  if (raw.includes("@")) return raw;
  return `${raw}@g.us`;
}

function setCachedLocaleValue(
  cache: LRUCache<string, string>,
  input: string | null | undefined,
  value: string | null,
  builder: (jid: string | null | undefined) => string | null,
) {
  const key = builder(input);
  if (!key) return;
  cache.set(key, value ?? "");
}

function getCachedLocaleEntry(
  cache: LRUCache<string, string>,
  input: string | null | undefined,
  builder: (jid: string | null | undefined) => string | null,
): { found: boolean; value: string | null } {
  const key = builder(input);
  if (!key) return { found: false, value: null };

  if (cache.has(key)) return { found: true, value: cache.get(key) || null };

  const normalized = normalizeLocaleCacheKey(input);
  if (!normalized) return { found: false, value: null };

  const candidates = [
    normalized,
    normalized.includes("@") ? normalized : `${normalized}@s.whatsapp.net`,
    normalized.includes("@") && normalized.endsWith("@lid") ? normalized.replace(/@lid$/, "@s.whatsapp.net") : null,
    normalized.includes("@") && normalized.endsWith("@s.whatsapp.net") ? normalized.replace(/@s\.whatsapp\.net$/, "@lid") : null,
  ].filter((candidate): candidate is string => Boolean(candidate));

  for (const candidate of candidates) {
    if (cache.has(candidate)) {
      return { found: true, value: cache.get(candidate) || null };
    }
  }

  return { found: false, value: null };
}

const userLanguageCache = new LRUCache<string, string>({
  max: 3000,
  ttl: 30 * 60 * 1000,
});
const groupLanguageCache = new LRUCache<string, string>({
  max: 1000,
  ttl: 60 * 60 * 1000,
});

trackCache("db.userLanguageCache", userLanguageCache);
trackCache("db.groupLanguageCache", groupLanguageCache);

export function warmLanguageCaches(): { users: number; groups: number } {
  const groupRows = stmts.getAllGroups.all() as Array<Record<string, unknown>>;
  for (const row of groupRows) {
    const jsonData = safeJson<Record<string, unknown>>(row.data as string | undefined);
    const value = normalizeLocale(
      jsonData.groupLang ?? row.GroupLang ?? row.groupLang ?? row.group_lang ?? null,
    );
    const key = makeGroupLocaleCacheKey(String(row.jid ?? row.group_id ?? ""));
    if (key) groupLanguageCache.set(key, value ?? "");
  }

  return {
    users: userLanguageCache.size,
    groups: groupLanguageCache.size,
  };
}

export function getCachedUserLanguage(jid: string | null | undefined): string | null {
  const entry = getCachedLocaleEntry(userLanguageCache, jid, makeUserLocaleCacheKey);
  return entry.found ? entry.value : null;
}

export function getCachedGroupLanguage(jid: string | null | undefined): string | null {
  const entry = getCachedLocaleEntry(groupLanguageCache, jid, makeGroupLocaleCacheKey);
  return entry.found ? entry.value : null;
}

/**
 * Looks up a user's language without creating the user if they don't exist.
 * Priority: in-memory cache → UserLang column → data JSON field.
 * Returns null if the user has no language preference set.
 */
export function lookupUserLanguage(jid: string | null | undefined): string | null {
  const entry = getCachedLocaleEntry(userLanguageCache, jid, makeUserLocaleCacheKey);
  if (entry.found) return entry.value;

  const raw = String(jid ?? "").trim();
  if (!raw) return null;

  // Try jid, then lid
  const normalizedJid = makeUserLocaleCacheKey(raw);
  const row =
    (normalizedJid ? stmts.getUserLang.get(normalizedJid) as Record<string, unknown> | undefined : undefined) ??
    (raw.endsWith("@lid") ? stmts.getUserLangByLid.get(raw) as Record<string, unknown> | undefined : undefined);

  if (!row) {
    setUserLanguageCache(raw, null);
    return null;
  }

  const jsonData = safeJson<Record<string, unknown>>(row.data as string | undefined);
  const lang = normalizeLocale(jsonData.userLang ?? row.UserLang ?? null);
  // Populate cache so next lookup is free
  setUserLanguageCache(String(row.jid ?? row.lid ?? raw), lang);
  return lang;
}

/**
 * Looks up a group's language without creating the group if it doesn't exist.
 * Priority: in-memory cache → GroupLang column → data JSON field.
 * Returns null if the group has no language configured.
 */
export function lookupGroupLanguage(jid: string | null | undefined): string | null {
  const entry = getCachedLocaleEntry(groupLanguageCache, jid, makeGroupLocaleCacheKey);
  if (entry.found) return entry.value;

  const raw = String(jid ?? "").trim();
  if (!raw) return null;

  const row = stmts.getGroupLang.get(raw) as Record<string, unknown> | undefined;
  if (!row) {
    setGroupLanguageCache(raw, null);
    return null;
  }

  const jsonData = safeJson<Record<string, unknown>>(row.data as string | undefined);
  const lang = normalizeLocale(jsonData.groupLang ?? row.GroupLang ?? null);
  setGroupLanguageCache(String(row.jid ?? raw), lang);
  return lang;
}

function normalizeLocale(language: unknown): string | null {
  if (language == null || language === "") return null;
  const normalized = String(language).trim().toLowerCase();
  return (SUPPORTED_LANGUAGES as string[]).includes(normalized) ? normalized : null;
}

function setUserLanguageCache(jid: string | null | undefined, language: unknown): void {
  setCachedLocaleValue(userLanguageCache, jid, normalizeLocale(language), makeUserLocaleCacheKey);
}

function setGroupLanguageCache(jid: string | null | undefined, language: unknown): void {
  setCachedLocaleValue(groupLanguageCache, jid, normalizeLocale(language), makeGroupLocaleCacheKey);
}

function refreshUserLanguageCache(
  jid: string | null | undefined,
  lid: string | null | undefined,
  language: unknown,
  previousJid?: string | null,
  previousLid?: string | null,
): void {
  invalidateUserLanguageCache(jid);
  invalidateUserLanguageCache(lid);
  invalidateUserLanguageCache(previousJid);
  invalidateUserLanguageCache(previousLid);
  setUserLanguageCache(jid, language);
  setUserLanguageCache(lid, language);
}

function refreshGroupLanguageCache(
  jid: string | null | undefined,
  language: unknown,
): void {
  invalidateGroupLanguageCache(jid);
  setGroupLanguageCache(jid, language);
}

function invalidateUserLanguageCache(jid: string | null | undefined): void {
  const key = makeUserLocaleCacheKey(jid);
  if (key) userLanguageCache.delete(key);
}

function invalidateGroupLanguageCache(jid: string | null | undefined): void {
  const key = makeGroupLocaleCacheKey(jid);
  if (key) groupLanguageCache.delete(key);
}

function safeJson<T = Record<string, unknown>>(value: unknown): T {
  if (value == null || value === "") return {} as T;
  if (typeof value !== "string") return value as T;

  try {
    return JSON.parse(value) as T;
  } catch {
    return {} as T;
  }
}

// Migraciones de esquema ejecutadas una sola vez mediante user_version
const currentDbVersion = Number(
  db_instance.pragma("user_version", { simple: true }) ?? 0,
);
if (currentDbVersion < 1) {
  migrateUserProfileColumns();
  db_instance.pragma("user_version = 1");
}
if (currentDbVersion < 2) {
  db_instance.transaction(() => {
    db_instance.exec(`
      UPDATE users SET cmdsUsedCount = CAST(json_extract(data, '$.cmdsUsedCount') AS INTEGER)
      WHERE CASE WHEN json_valid(data) THEN
        CAST(json_extract(data, '$.cmdsUsedCount') AS INTEGER) > COALESCE(cmdsUsedCount, 0)
      END
    `);
    db_instance.pragma("user_version = 2");
  })();
}

function hydrateUserProfile(
  data: Record<string, unknown>,
  row: Record<string, unknown>,
): Record<string, unknown> {
  const hydrated = { ...data };
  const columns = [
    ["name", "name"],
    ["description", "description"],
    ["gender", "genre"],
    ["birthDate", "birth_date"],
    ["marriedTo", "marriage_to"],
  ] as const;

  for (const [key, column] of columns) {
    const value = row[column];
    if (hydrated[key] !== undefined || value == null) continue;
    if (key === "description" && value === "Sin descripcion") continue;
    if (key === "gender" && value === "Unknown") continue;
    hydrated[key] = value;
  }

  const auraPoints = row.aura_points;
  if (auraPoints != null) {
    hydrated.aura = Number(auraPoints);
    hydrated.auraXp = Number(auraPoints);
  }
  if (row.aura_level != null) hydrated.level = Number(row.aura_level);
  if (row.cmdsUsedCount != null) hydrated.cmdsUsedCount = Number(row.cmdsUsedCount);

  return hydrated;
}

function getUserProfileValues(
  user: Record<string, unknown>,
  row?: Record<string, unknown>,
  progress = user,
): unknown[] {
  const value = (key: string, column: string, fallback: unknown) =>
    user[key] !== undefined ? user[key] : (row?.[column] ?? fallback);
  const auraPoints = progress.auraXp ?? progress.aura ?? (row ? null : 0);
  const auraLevel = progress.level ?? (auraPoints !== null ? getAuraLevel(Number(auraPoints)) : null);

  return [
    value("name", "name", null),
    value("marriedTo", "marriage_to", null),
    value("gender", "genre", "Unknown"),
    value("birthDate", "birth_date", null),
    value("description", "description", "Sin descripcion"),
    auraPoints === null ? null : Number(auraPoints),
    auraLevel === null ? null : Number(auraLevel),
  ];
}

export function getAuraLevel(points: number): number {
  const aura = Math.max(0, Number(points) || 0);
  return Math.max(1, Math.ceil(aura / 100));
}

function migrateUserProfileColumns(): void {
  const columns = [
    ["name", "name"],
    ["description", "description"],
    ["gender", "genre"],
    ["birthDate", "birth_date"],
    ["marriedTo", "marriage_to"],
    ["level", "aura_level"],
  ] as const;
  const rows = db_instance
    .prepare(
      "SELECT rowid AS userRowId, jid, data, name, description, genre, birth_date, marriage_to, aura_points, aura_level FROM users",
    )
    .all() as Array<Record<string, unknown>>;
  const statements = new Map<
    string,
    ReturnType<typeof db_instance.prepare<unknown[], unknown>>
  >();

  const migrate = db_instance.transaction(() => {
    for (const row of rows) {
      const data = safeJson<Record<string, unknown>>(row.data as string | undefined);
      const assignments: string[] = [];
      const values: unknown[] = [];

      for (const [key, column] of columns) {
        if (!Object.prototype.hasOwnProperty.call(data, key)) continue;
        const value = data[key];
        if (Object.is(row[column], value)) continue;
        assignments.push(`${column} = ?`);
        values.push(value ?? null);
      }

      const hasAura = Object.prototype.hasOwnProperty.call(data, "aura");
      const hasAuraXp = Object.prototype.hasOwnProperty.call(data, "auraXp");
      if (hasAura || hasAuraXp) {
        const auraPoints = hasAuraXp ? data.auraXp : data.aura;
        if (!Object.is(row.aura_points, auraPoints)) {
          assignments.push("aura_points = ?");
          values.push(auraPoints ?? null);
        }
      }

      if (assignments.length === 0) continue;
      const query = assignments.join(", ");
      let stmt = statements.get(query);
      if (!stmt) {
        stmt = db_instance.prepare<unknown[], unknown>(
          `UPDATE users SET ${query} WHERE rowid = ?`,
        );
        statements.set(query, stmt);
      }
      stmt.run(...[...values, row.userRowId]);
    }
  });

  migrate();
}

function safeJsonArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value !== "string") return [];
  try {
    const parsed = JSON.parse(value || "[]");
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function maxTimestamp(...values: unknown[]): number {
  const timestamps = values.map(Number).filter(Number.isFinite);
  return Math.max(0, ...timestamps);
}

function hydrateEconomyLasts(
  data: Record<string, unknown>,
  row: Record<string, unknown>,
): Record<string, unknown> {
  const economy =
    data.economy && typeof data.economy === "object"
      ? { ...(data.economy as Record<string, unknown>) }
      : {};
  const hydrated = { ...data };

  for (const [key, column] of Object.entries(ECONOMY_LAST_COLUMNS)) {
    const timestamp = maxTimestamp(data[key], economy[key], row[column]);
    hydrated[key] = timestamp;
    economy[key] = timestamp;
  }

  hydrated.economy = economy;
  return hydrated;
}

function hasEconomyUpdates(data: Record<string, unknown>): boolean {
  if (
    data.economy &&
    typeof data.economy === "object" &&
    Object.keys(data.economy as Record<string, unknown>).length > 0
  ) {
    return true;
  }
  for (const key of Object.keys(ECONOMY_LAST_COLUMNS)) {
    if (data[key] !== undefined) return true;
  }
  return false;
}

function persistEconomyLasts(
  jid: string,
  lid: string | null,
  data: Record<string, unknown>,
  existingRow?: UserDbRow,
): void {
  if (!hasEconomyUpdates(data)) return;
  const row = existingRow ?? getUserRow(jid, lid);
  if (!row) return;

  const economy =
    data.economy && typeof data.economy === "object"
      ? (data.economy as Record<string, unknown>)
      : {};
  const values = Object.entries(ECONOMY_LAST_COLUMNS).map(([key, column]) =>
    maxTimestamp(data[key], economy[key], (row as unknown as Record<string, unknown>)[column]),
  );

  if (row.jid === null && row.lid) {
    stmts.updateEconomyLastByLid.run(...values, row.lid);
  } else if (row.jid) {
    stmts.updateEconomyLastByJid.run(...values, row.jid);
  }
}

const userStmtCache = new Map<
  string,
  DataBase.Statement<unknown[], unknown>
>();

function getUserRows(input: string, lid: string | null | undefined, rolesOnly: true): Pick<UserDbRow, "role">[];
function getUserRows(input: string, lid?: string | null): UserDbRow[];
function getUserRows(input: string, lid?: string | null, rolesOnly = false) {
  const rawInput = String(input || "").trim();
  const key = normalizeJid(rawInput);
  const isLid = rawInput.endsWith("@lid");
  const candidates = [...new Set(
    (isLid
      ? [rawInput]
      : [rawInput, key, key ? `${key}@s.whatsapp.net` : ""]
    ).filter(Boolean),
  )];
  const conditions: string[] = [];
  const values: string[] = [];
  const addIdentity = (identity: string) => {
    conditions.push("jid = ?", "lid = ?");
    values.push(identity, identity);
  };
  if (rawInput) addIdentity(rawInput);
  if (lid && (!rolesOnly || !candidates.includes(lid))) addIdentity(lid);
  for (const candidate of candidates.slice(1)) addIdentity(candidate);

  if (conditions.length === 0) return [];

  const queryKey = conditions.join(" OR ");
  // Las comprobaciones de permisos necesitan todos los roles, sin ordenar
  // ni deserializar el resto de columnas del perfil.
  if (rolesOnly) {
    const cacheKey = "roles:" + queryKey;
    let roles = userStmtCache.get(cacheKey);
    if (!roles) {
      roles = db_instance.prepare("SELECT role FROM users WHERE " + queryKey);
      userStmtCache.set(cacheKey, roles);
    }
    return roles.all(...values) as Pick<UserDbRow, "role">[];
  }
  let stmt = userStmtCache.get(queryKey);
  if (!stmt) {
    const orderBy = conditions
      .map((condition, index) => `WHEN ${condition} THEN ${index}`)
      .join(" ");
    stmt = db_instance.prepare(
      `SELECT rowid AS userRowId, * FROM users WHERE ${queryKey} ORDER BY CASE ${orderBy} ELSE ${conditions.length} END, CASE WHEN jid IS NOT NULL THEN 0 ELSE 1 END`,
    );
    userStmtCache.set(queryKey, stmt);
  }

  const params = [...values, ...values];
  return stmt.all(...params) as UserDbRow[];
}

function getUserRow(input: string, lid?: string | null): UserDbRow | undefined {
  return stmts.getUser.get(input.trim()) ?? getUserRows(input, lid)[0];
}

function rankingUsername(user: UserDbRow | undefined): string | undefined {
  const name =
    user?.username || safeJson<{ pushName?: string } | null>(user?.data)?.pushName;
  return typeof name === "string" ? name : undefined;
}

function getUser(input: string, knownLid?: string | null): DatabaseUser {
  const rawInput = String(input || "").trim();
  const key = normalizeJid(rawInput);
  const cached = userMemoryCache.get(rawInput);
  if (cached) {
    return { ...cached, data: { ...cached.data } };
  }
  const row = getUserRow(rawInput, knownLid);

  if (!row) {
    const defaultUser: DatabaseUser = {
      jid: rawInput.endsWith("@lid") ? null : `${key}@s.whatsapp.net`,
      lid: rawInput.endsWith("@lid") ? rawInput : knownLid ?? null,
      username: null,
      phone_number: rawInput.endsWith("@lid") ? null : key,
      role: "user",
      cmdsUsedCount: 0,
      is_banned: 0,
      userLang: null,
      CmdSticker: "{}",
      data: {},
    };

    stmts.insertUser.run(
      defaultUser.jid,
      defaultUser.lid,
      defaultUser.username,
      defaultUser.phone_number,
      defaultUser.role,
      defaultUser.is_banned,
      100000,
      10000,
      defaultUser.userLang ?? null,
      defaultUser.CmdSticker ?? "{}",
      JSON.stringify(defaultUser.data),
      ...getUserProfileValues(defaultUser),
    );

    setUserLanguageCache(defaultUser.jid ?? defaultUser.lid ?? rawInput, defaultUser.userLang ?? null);

    const result = { ...defaultUser, coins: 100000, bank: 10000, bolsillo: 100000, banco: 10000 };
    userMemoryCache.set(rawInput, result);
    if (result.jid) userMemoryCache.set(result.jid, result);
    if (result.lid) userMemoryCache.set(result.lid, result);
    return result;
  }

  const userRow = row as unknown as Record<string, unknown>;
  const jsonData = hydrateUserProfile(
    hydrateEconomyLasts(
      safeJson<Record<string, unknown>>(row.data as string | undefined),
      userRow,
    ),
    userRow,
  );
  const coins = Number(row.coins ?? jsonData.coins ?? jsonData.bolsillo ?? 100000);
  const bank = Number(row.bank ?? jsonData.bank ?? jsonData.banco ?? 10000);
  const userLang = normalizeLocale(jsonData.userLang ?? row.UserLang ?? null);
  setUserLanguageCache(rawInput || row.jid || row.lid, userLang);

  const result: DatabaseUser = {
    ...jsonData,
    jid: (row.jid !== undefined ? row.jid : (jsonData.jid ?? key)) as
      string | null,
    lid: (row.lid ??
      jsonData.lid ??
      (rawInput.endsWith("@lid") ? rawInput : null)) as string | null,
    username: (row.username ?? jsonData.username ?? null) as string | null,
    phone_number: (row.phone_number !== undefined
      ? row.phone_number
      : (jsonData.phone_number ?? key)) as string | null,
    role: (row.role ?? jsonData.role ?? "user") as string,
    cmdsUsedCount: Number(row.cmdsUsedCount ?? jsonData.cmdsUsedCount ?? 0),
    is_banned: Number(row.is_banned ?? jsonData.is_banned ?? 0),
    userLang,
    CmdSticker: String(row.CmdSticker ?? jsonData.CmdSticker ?? "{}"),
    coins,
    bank,
    bolsillo: coins,
    banco: bank,
    data: jsonData,
  };
  userMemoryCache.set(rawInput, result);
  if (result.jid) userMemoryCache.set(result.jid, result);
  if (result.lid) userMemoryCache.set(result.lid, result);
  return result;
}

const incrementCommandUse = db_instance.transaction((jid: string, lid?: string, groupJid?: string) => {
  let user = getUserRow(jid, lid);
  if (!user) {
    getUser(jid, lid);
    user = getUserRow(jid, lid);
  }
  if (user?.userRowId === undefined) throw new Error("No se encontró el usuario del comando.");

  const phoneJid = jid.endsWith("@s.whatsapp.net") ? jid : null;
  if ((!user.jid && phoneJid) || (lid && user.lid !== lid)) {
    stmts.linkCommandUser.run(phoneJid, lid ?? null, user.userRowId);
  }
  const aura = Math.max(0, Number(user.aura_points ?? 0) + 5);
  stmts.recordCommandUse.run(aura, getAuraLevel(aura), user.userRowId);
  if (groupJid) {
    const rankingJid = jid.endsWith("@lid") && user.jid?.includes("@") ? user.jid : jid;
    groupActivity.record(normalizeJid(groupJid), rankingJid, "topCmdUsers", lid ?? jid);
  }
  return user;
});

function getGroup(jid: string): DatabaseGroup {
  const rawInput = String(jid || "").trim();
  const key = normalizeJid(rawInput);
  const cached = groupMemoryCache.get(rawInput) ?? groupMemoryCache.get(key);
  if (cached) {
    return { ...cached, data: { ...cached.data } };
  }
  const row = stmts.getGroup.get(key) as GroupDbRow | undefined;

  if (!row) {
    const defaultGroup: DatabaseGroup = {
      group_id: key,
      group_name: null,
      groupLang: null,
      antilink: 0,
      antiCalls: 0,
      antiToxic: 0,
      antiSpam: 0,
      antiStatus: 0,
      onlyAdmin: 0,
      prefix: null,
      self: 0,
      catBlocked: ["nsfw"],
      privateMode: false,
      adminMode: false,
      primaryBot: null,
      welcome: false,
      goodbye: false,
      welcomeMessage: null,
      goodbyeMessage: null,
      mutedUsers: [],
      data: {},
    };

    stmts.insertGroup.run(
      key,
      defaultGroup.group_id,
      defaultGroup.group_name,
      defaultGroup.antilink,
      defaultGroup.antiCalls,
      defaultGroup.antiToxic,
      defaultGroup.antiSpam,
      defaultGroup.antiStatus,
      defaultGroup.onlyAdmin,
      defaultGroup.prefix,
      defaultGroup.self,
      JSON.stringify(defaultGroup.catBlocked),
      JSON.stringify(defaultGroup.mutedUsers),
      defaultGroup.groupLang ?? null,
      JSON.stringify(defaultGroup.data),
    );

    setGroupLanguageCache(jid, defaultGroup.groupLang ?? null);

    groupMemoryCache.set(rawInput, defaultGroup);
    groupMemoryCache.set(key, defaultGroup);
    return defaultGroup;
  }

  const jsonData = safeJson<Record<string, unknown>>(
    row.data as string | undefined,
  );
  delete jsonData.topMsgUsers;
  delete jsonData.topCmdUsers;
  const storedMutedUsers = safeJsonArray(
      row.Muted_Users ??
      jsonData.mutedUsers ??
      jsonData.medUsers ??
      row.mutedUsers ??
      row.medUsers,
  );
  const groupLang = normalizeLocale(jsonData.groupLang ?? row.GroupLang ?? null);
  setGroupLanguageCache(jid, groupLang);
  const result: DatabaseGroup = {
    ...jsonData,
    group_id: (jsonData.group_id ?? row.group_id ?? key) as string,
    group_name: (jsonData.group_name ?? row.group_name ?? null) as
      string | null,
    groupLang,
    antilink: Number(jsonData.antilink ?? row.antilink ?? 0),
    antiCalls: Number(jsonData.antiCalls ?? row.antiCalls ?? 0),
    antiToxic: Number(jsonData.antiToxic ?? row.antiToxic ?? 0),
    antiSpam: Number(jsonData.antiSpam ?? row.antiSpam ?? 0),
    antiStatus: Number(jsonData.antiStatus ?? row.antiStatus ?? 0),
    onlyAdmin: Number(jsonData.onlyAdmin ?? row.onlyAdmin ?? 0),
    prefix: (jsonData.prefix ?? row.prefix ?? null) as string | null,
    self: Number(jsonData.self ?? row.self ?? 0),
    catBlocked: safeJsonArray(
      jsonData.catBlocked ?? row.catBlocked ?? '["nsfw"]',
    ),
    privateMode: Boolean(row.privateMode ?? jsonData.privateMode ?? false),
    adminMode: Boolean(row.adminMode ?? jsonData.adminMode ?? false),
    primaryBot: (jsonData.primaryBot ?? row.primaryBot ?? null) as
      string | null,
    welcome: Boolean(row.welcome ?? jsonData.welcome ?? false),
    goodbye: Boolean(row.goodbye ?? jsonData.goodbye ?? false),
    welcomeMessage: (jsonData.welcomeMessage ?? row.welcomeMessage ?? null) as
      string | null,
    goodbyeMessage: (jsonData.goodbyeMessage ?? row.goodbyeMessage ?? null) as
      string | null,
    mutedUsers: storedMutedUsers,
    data: jsonData,
  };
  groupMemoryCache.set(rawInput, result);
  groupMemoryCache.set(key, result);
  return result;
}

function resolveBotTypeLabel(input: Record<string, unknown> = {}): BotType {
  const data =
    input.data && typeof input.data === "object"
      ? (input.data as Record<string, unknown>)
      : {};
  const sessionName = String(input.sessionName ?? data.sessionName ?? "");
  const normalizedSessionName = sessionName.trim().toLowerCase();
  const candidates = [
    input.bot_type,
    data.bot_type,
    data.botType,
  ];

  for (const candidate of candidates) {
    if (resolveBotType(candidate) === "Prem-Bot") return "Prem-Bot";
  }

  const isSubBot =
    input.isSubBot === true ||
    normalizedSessionName.startsWith("sub-") ||
    String(input.jid ?? "").toLowerCase().startsWith("sub-");

  if (isSubBot) return "Sub-Bot";

  for (const candidate of candidates) {
    if (resolveBotType(candidate) === "Sub-Bot") return "Sub-Bot";
  }

  if (
    normalizedSessionName.startsWith("prem-") ||
    (sessionName.trim() && Number(input.isMain ?? data.isMain) === 0)
  ) {
    return normalizedSessionName.startsWith("prem-")
      ? "Prem-Bot"
      : "Sub-Bot";
  }

  return "Principal";
}

function mapBotRow(row: Record<string, unknown>): DatabaseBot {
  const jsonData = safeJson<Record<string, unknown>>(
    row.data as string | undefined,
  );
  const botType = getCachedBotType(String(row.jid), {
    ...jsonData,
    ...row,
    isMain: Number(jsonData.isMain ?? row.isMain ?? 0),
    bot_type: row.bot_type,
    data: jsonData,
  });

  return {
    ...jsonData,
    jid: String(row.jid),
    data: jsonData,
    bot_id: (jsonData.bot_id ?? row.bot_id ?? row.jid) as string,
    bot_name: (jsonData.bot_name ?? row.bot_name ?? null) as string | null,
    phone_number: (jsonData.phone_number ?? row.phone_number ?? null) as
      | string
      | null,
    lid: (jsonData.lid ?? row.lid ?? null) as string | null,
    groups: safeJsonArray(jsonData.groups ?? row.groups),
    isMain: Number(jsonData.isMain ?? row.isMain ?? 0),
    bot_type: botType,
    status: (jsonData.status ?? row.status ?? "offline") as string,
    modPrefix: (jsonData.modPrefix ?? row.modPrefix ?? null) as string | null,
    modSelf: Number(jsonData.modSelf ?? row.modSelf ?? 0),
    currency: (jsonData.currency ?? row.currency ?? "AuraCoins") as string,
    currencySymbol: (jsonData.currencySymbol ??
      row.currencySymbol ??
      "₡") as string,
    currentBanner: (jsonData.currentBanner ?? row.currentBanner ?? null) as
      | string
      | null,
    currentAudio: (jsonData.currentAudio ?? row.currentAudio ?? null) as
      | string
      | null,
  };
}

function getBot(jid: string): DatabaseBot {
  const rawInput = String(jid || "").trim();
  const key = normalizeJid(rawInput);
  const cached = botMemoryCache.get(key);
  if (cached) {
    return { ...cached, data: { ...cached.data } };
  }
  const row = stmts.getBot.get(key) as BotDbRow | undefined;

  if (!row) {
    const defaultBot: DatabaseBot = {
      jid: key,
      bot_id: key,
      bot_name: null,
      phone_number: null,
      lid: null,
      groups: [],
      isMain: 0,
      bot_type: "Principal",
      status: "offline",
      modPrefix: null,
      modSelf: 0,
      currency: "AuraCoins",
      currencySymbol: "₡",
      currentBanner: null,
      currentAudio: null,
      data: {},
    };

    stmts.insertBot.run(
      key,
      defaultBot.bot_id,
      defaultBot.bot_name,
      defaultBot.phone_number,
      defaultBot.lid,
      JSON.stringify(defaultBot.groups),
      defaultBot.isMain,
      defaultBot.bot_type,
      defaultBot.status,
      defaultBot.modPrefix,
      defaultBot.modSelf,
      "AuraCoins",
      "₡",
      defaultBot.currentBanner,
      defaultBot.currentAudio,
      JSON.stringify(defaultBot.data),
    );
    botTypeCache.set(key, "Principal");

    botMemoryCache.set(key, defaultBot);
    return defaultBot;
  }

  const jsonData = safeJson<Record<string, unknown>>(
    row.data as string | undefined,
  );
  const normalizedBotType = getCachedBotType(key, {
    ...jsonData,
    ...row,
    isMain: Number(jsonData.isMain ?? row.isMain ?? 0),
    bot_type: row.bot_type,
    data: jsonData,
  });

  const result: DatabaseBot = {
    ...jsonData,
    jid: (row.jid ?? key) as string,
    bot_id: (jsonData.bot_id ?? row.bot_id ?? key) as string,
    bot_name: (jsonData.bot_name ?? row.bot_name ?? null) as string | null,
    phone_number: (jsonData.phone_number ?? row.phone_number ?? null) as
      string | null,
    lid: (jsonData.lid ?? row.lid ?? null) as string | null,
    groups: safeJsonArray(
      jsonData.groups ?? row.groups,
    ),
    isMain: Number(jsonData.isMain ?? row.isMain ?? 0),
    bot_type: normalizedBotType,
    status: (jsonData.status ?? row.status ?? "offline") as string,
    modPrefix: (jsonData.modPrefix ?? row.modPrefix ?? null) as string | null,
    modSelf: Number(jsonData.modSelf ?? row.modSelf ?? 0),
    currency: (jsonData.currency ?? row.currency ?? "AuraCoins") as string,
    currencySymbol: (jsonData.currencySymbol ??
      row.currencySymbol ??
      "₡") as string,
    currentBanner: (jsonData.currentBanner ?? row.currentBanner ?? null) as
      | string
      | null,
    currentAudio: (jsonData.currentAudio ?? row.currentAudio ?? null) as
      | string
      | null,
    data: jsonData,
  };
  botMemoryCache.set(key, result);
  return result;
}

function migrateBotTypes(): void {
  const rows = stmts.getAllBots.all() as Array<Record<string, unknown>>;
  const migrate = db_instance.transaction(() => {
    for (const row of rows) {
      const jsonData = safeJson<Record<string, unknown>>(
        row.data as string | undefined,
      );
      const botType = resolveBotTypeLabel({
        ...jsonData,
        ...row,
        data: jsonData,
        isMain: Number(row.isMain ?? jsonData.isMain ?? 0),
        bot_type: row.bot_type ?? jsonData.bot_type ?? jsonData.botType,
      });

      if (
        row.bot_type !== botType ||
        jsonData.bot_type !== botType
      ) {
        jsonData.bot_type = botType;
        stmts.updateBotType.run(botType, JSON.stringify(jsonData), row.jid);
      }
    }
  });

  invalidateBotTypeCache();
  migrate();
}

const USER_COUNT_TTL = 60_000;
let userCountCache = 0;
let userCountExpiresAt = 0;

// A stable incoming message ID prevents duplicate grants across linked sockets.
export function recordEconomyGrant(operation: string, actor: string, target: string, amount: number): boolean {
  db_instance.exec("CREATE TABLE IF NOT EXISTS EconomyOwnerGrants (operation TEXT PRIMARY KEY, actor TEXT NOT NULL, target TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount > 0), created_at INTEGER NOT NULL)");
  return db_instance.prepare("INSERT OR IGNORE INTO EconomyOwnerGrants(operation, actor, target, amount, created_at) VALUES (?, ?, ?, ?, ?)").run(operation, actor, target, amount, Date.now()).changes === 1;
}

// Worker mutation receipts share the same SQLite transaction as wallet and upgrades.
export function recordWorkerOperation(operation:string,actor:string,action:string):boolean {
  db_instance.exec("CREATE TABLE IF NOT EXISTS EconomyWorkerOperations (operation TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, created_at INTEGER NOT NULL)");
  return db_instance.prepare("INSERT OR IGNORE INTO EconomyWorkerOperations(operation,actor,action,created_at) VALUES (?,?,?,?)").run(operation,actor,action,Date.now()).changes===1;
}

// Serialize new economy mutations on Aura.db and discard stale user snapshots.
let workerNoticeStore:ReturnType<typeof createWorkerNoticeStore>|undefined;
export function getWorkerNoticeStore(){
  return workerNoticeStore??=createWorkerNoticeStore(db_instance,identity=>{
    const row=getUserRow(identity);const owner=row?.jid??row?.lid;if(!row||!owner)return undefined;
    const data=safeJson<Record<string,unknown>>(row.data);
    const economy=data.economy&&typeof data.economy==="object"?data.economy as Record<string,unknown>:{};
    return {owner,state:readWorkers(economy.workerEconomy??data.workerEconomy),identities:[row.jid,row.lid,identity].filter((v):v is string=>Boolean(v)),banned:Boolean(row.is_banned)};
  });
}
export function syncWorkerNotices(identity:string,route:WorkerNoticeRoute,state:WorkerState,now:number,enabled?:boolean){
  let row=getUserRow(identity);
  if(!row&&enabled!==undefined){db.setUser(identity,{});row=getUserRow(identity);}
  const owner=row?.jid??row?.lid;
  if(owner)getWorkerNoticeStore().sync(owner,route,state,now,enabled,[row?.jid,row?.lid].filter((v):v is string=>Boolean(v)));
}
export function refreshWorkerNotices(identity:string,state:WorkerState,now:number){
  const row=getUserRow(identity),owner=row?.jid??row?.lid;
  if(owner)getWorkerNoticeStore().refresh(owner,state,now,[row?.jid,row?.lid].filter((v):v is string=>Boolean(v)));
}
export function withEconomyTransaction<T>(jid: string, action: () => T): T {
  const keys = new Set<string>([jid, normalizeJid(jid)]);
  const clear = () => { for (const key of keys) invalidateUserDbCache(key); };
  try {
    return db_instance.transaction(() => {
      const row = getUserRow(jid);
      if (row?.jid) keys.add(row.jid);
      if (row?.lid) keys.add(row.lid);
      clear();
      return action();
    }).immediate();
  } finally {
    clear();
  }
}

// Consultas de solo lectura: nunca crear cuentas para participantes desconocidos.
type RankIdentity = {
  jid: string | null;
  lid: string | null;
  username: string | null;
  coins: number | null;
  bank: number | null;
  data: string | null;
};
const byIdentity = db_instance.prepare<[string, string], RankIdentity>(
  "SELECT jid,lid,username,coins,bank,data FROM users WHERE jid=? OR lid=? ORDER BY rowid LIMIT 1",
);
const byPhone = db_instance.prepare<[string], RankIdentity>(
  "SELECT jid,lid,username,coins,bank,data FROM users WHERE phone_number=? ORDER BY rowid LIMIT 1",
);

export function findRankingUser(id: string, number: string) {
  const exact = byIdentity.get(id, id);
  const row =
    exact ??
    (number
      ? (byPhone.get(number) ??
        byIdentity.get(number + "@s.whatsapp.net", number + "@lid") ??
        byIdentity.get(number, number))
      : undefined);
  if (!row) return undefined;
  return { ...row, data: safeJson(row.data) ?? {} };
}

const auraFilter = `jid IS NOT NULL AND jid != '' AND jid NOT LIKE '%@lid'
  AND substr(jid,1,instr(replace(jid,':','@') || '@','@')-1) NOT IN (?,?)`;
const auraCount = db_instance.prepare<[string, string], { total: number }>(
  "SELECT count(*) AS total FROM users WHERE " + auraFilter,
);
const auraPage = db_instance.prepare<
  [string, string, number, number],
  {
    username: string | null;
    data: string | null;
    aura: number;
  }
>(`SELECT username,data,aura_points AS aura FROM users WHERE rowid IN (
  SELECT rowid FROM users WHERE ${auraFilter}
  ORDER BY aura_points DESC, rowid LIMIT ? OFFSET ?
) ORDER BY aura_points DESC, rowid`);

export function getAuraPage(
  botNumber: string,
  botId: string,
  page: number,
  size: number,
) {
  const total = auraCount.get(botNumber, botId)?.total ?? 0;
  const offset = (page - 1) * size;
  const rows =
    offset >= total
      ? []
      : auraPage.all(botNumber, botId, size, offset).map((row) => {
          const data = safeJson<{
            username?: string;
            pushName?: string;
            aura?: number;
          } | null>(row.data);
          return {
            username:
              row.username || data?.username || data?.pushName || "Usuario",
            aura: Number(row.aura ?? data?.aura ?? 0),
          };
        });
  return { total, rows };
}

export const db: IDatabase = {
  getUserCount(): number {
    const now = Date.now();
    if (now >= userCountExpiresAt) {
      userCountCache = stmts.countUsers.get()?.total ?? 0;
      userCountExpiresAt = now + USER_COUNT_TTL;
    }
    return userCountCache;
  },
  getUser,
  getGroup,
  getBot,
  invalidateBotDbCache,

  recordCommandUse(jid, lid, groupJid) {
    const user = incrementCommandUse.immediate(
      jid,
      lid?.endsWith("@lid") ? lid : undefined,
      groupJid,
    );
    invalidateUserDbCache(jid);
    if (user.jid) invalidateUserDbCache(user.jid);
    if (user.lid) invalidateUserDbCache(user.lid);
    if (lid) invalidateUserDbCache(lid);
  },

  recordGroupMessage(groupJid, jid, lid) {
    const knownJid = jid.endsWith("@lid") ? getUserRow(jid)?.jid : null;
    groupActivity.record(
      normalizeJid(groupJid),
      knownJid?.includes("@") ? knownJid : jid,
      "topMsgUsers",
      lid ?? jid,
    );
  },

  getGroupWeeklyRanking(groupJid: string, ranking: GroupRanking) {
    return groupActivity.getRanking(normalizeJid(groupJid), ranking);
  },

  getGroupWeeklyRankingPage(groupJid, ranking, page) {
    const result = groupActivity.getRankingPage(normalizeJid(groupJid), ranking, page);
    const entries = result.entries.map((entry) => ({
      ...entry,
      username: rankingUsername(getUserRow(entry.jid)),
    }));
    return { ...result, entries };
  },

  getGroupWeeklyMemberRankingPage(groupJid, participants, order, page) {
    const counts = new Map(
      groupActivity
        .getMessageCounts(normalizeJid(groupJid))
        .map(({ jid, count }) => [jid, count]),
    );
    const entries = participants
      .map(({ id, lid, phoneNumber }) => {
        const user =
          getUserRow(id, lid) ?? (phoneNumber ? getUserRow(phoneNumber) : undefined);
        const aliases = new Set([id, lid, phoneNumber, user?.jid, user?.lid]);
        let count = 0;
        for (const alias of aliases) {
          if (alias) count += counts.get(alias) ?? 0;
        }
        return { jid: id, count, username: rankingUsername(user) };
      })
      .filter(({ count }) => order === "asc" || count > 0)
      .sort((a, b) =>
        (order === "asc" ? a.count - b.count : b.count - a.count) ||
        a.jid.localeCompare(b.jid),
      );
    const totalPages = Math.ceil(entries.length / GROUP_RANKING_PAGE_SIZE);
    if (!Number.isSafeInteger(page) || page < 1 || page > totalPages) {
      return { entries: [], totalPages };
    }
    const offset = (page - 1) * GROUP_RANKING_PAGE_SIZE;
    return {
      entries: entries.slice(offset, offset + GROUP_RANKING_PAGE_SIZE),
      totalPages,
    };
  },

  setUser(
    jid: string,
    dataObject: Partial<DatabaseUser> & Record<string, unknown>,
  ) {
    const key = normalizeJid(jid);
    const currentData = getUser(jid, dataObject.lid);
    const merged = { ...currentData, ...dataObject };
    const isLidOnly = String(jid).endsWith("@lid") && !dataObject?.jid;
    const rawJid = isLidOnly
      ? null
      : String(dataObject?.jid ?? jid ?? key).trim() || key;
    const rawLid =
      String(
        dataObject?.lid ?? currentData?.lid ?? (isLidOnly ? jid : ""),
      ).trim() || null;
    const payload = {
      ...merged.data,
      ...merged,
      jid: rawJid,
      lid: rawLid || merged.lid || null,
    };

    const explicitUserLang = Object.prototype.hasOwnProperty.call(dataObject, "userLang")
      ? dataObject.userLang
      : undefined;
    const nextUserLang = normalizeLocale(
      Object.prototype.hasOwnProperty.call(dataObject, "userLang")
        ? dataObject.userLang
        : (merged.userLang ?? payload.userLang ?? currentData?.userLang ?? null),
    );

    delete payload.data;
    delete payload.aura;
    delete payload.auraXp;
    delete payload.level;
    delete payload.cmdsUsedCount;

    let row = getUserRow(rawJid ?? key, rawLid);
    const coins = Number(
      merged.coins ?? merged.bolsillo ?? row?.coins ?? 100000,
    );
    const bank = Number(
      merged.bank ?? merged.banco ?? row?.bank ?? 10000,
    );

    if (!row) {
      const result = stmts.insertUser.run(
        rawJid,
        rawLid || merged.lid || null,
        merged.username ?? null,
        isLidOnly ? null : (merged.phone_number ?? key),
        merged.role ?? "user",
        Number(Boolean(merged.is_banned ?? 0)),
        coins,
        bank,
        normalizeLocale(
          Object.prototype.hasOwnProperty.call(dataObject, "userLang")
            ? dataObject.userLang
            : (merged.userLang ?? payload.userLang ?? currentData?.userLang ?? null),
        ),
        String(merged.CmdSticker ?? "{}"),
        JSON.stringify(payload),
        ...getUserProfileValues(merged),
      );
      if (result.changes > 0) {
        persistEconomyLasts(rawJid ?? key, rawLid, payload, row);
        refreshUserLanguageCache(
          rawJid ?? key,
          rawLid,
          nextUserLang,
          currentData.jid,
          currentData.lid,
        );
        invalidateUserDbCache(jid);
        invalidateUserDbCache(key);
        if (rawJid) invalidateUserDbCache(rawJid);
        if (rawLid) invalidateUserDbCache(rawLid);
        return;
      }
      row = getUserRow(rawJid ?? key, rawLid);
      if (!row) throw new Error("No se pudo recuperar la fila del usuario.");
    }

    const storedLid = rawLid || row.lid || merged.lid || null;
    const phoneNumber = isLidOnly
      ? null
      : (merged.phone_number ?? row.phone_number ?? key);
    if (row.jid === null && storedLid) {
      stmts.updateUserByLid.run(
        merged.username ?? row.username ?? null,
        phoneNumber,
        merged.role ?? row.role ?? "user",
        Number(Boolean(merged.is_banned ?? row.is_banned ?? 0)),
        coins,
        bank,
        normalizeLocale(merged.userLang ?? row.UserLang ?? payload.userLang ?? null),
        String(merged.CmdSticker ?? row.CmdSticker ?? "{}"),
        JSON.stringify(payload),
        ...getUserProfileValues(
          merged,
          row as unknown as Record<string, unknown>,
          dataObject,
        ),
        storedLid,
      );
    } else {
      stmts.updateUser.run(
        storedLid,
        merged.username ?? row.username ?? null,
        phoneNumber,
        merged.role ?? row.role ?? "user",
        Number(Boolean(merged.is_banned ?? row.is_banned ?? 0)),
        coins,
        bank,
        normalizeLocale(merged.userLang ?? row.UserLang ?? payload.userLang ?? null),
        String(merged.CmdSticker ?? row.CmdSticker ?? "{}"),
        JSON.stringify(payload),
        ...getUserProfileValues(
          merged,
          row as unknown as Record<string, unknown>,
          dataObject,
        ),
        row.jid ?? key,
      );
    }
    persistEconomyLasts(rawJid ?? key, rawLid, payload, row);
    refreshUserLanguageCache(
      rawJid ?? key,
      storedLid,
      nextUserLang,
      currentData.jid,
      currentData.lid,
    );
    invalidateUserDbCache(jid);
    invalidateUserDbCache(key);
    if (rawJid) invalidateUserDbCache(rawJid);
    if (rawLid) invalidateUserDbCache(rawLid);
    if (storedLid) invalidateUserDbCache(storedLid);
  },

  setGroup(
    jid: string,
    dataObject: Partial<DatabaseGroup> & Record<string, unknown>,
  ) {
    const key = normalizeJid(jid);
    const currentData = getGroup(key);
    const merged = { ...currentData, ...dataObject };
    const mutedUsers = Array.isArray(merged.mutedUsers)
      ? merged.mutedUsers
      : Array.isArray((merged.data as Record<string, unknown> | undefined)?.mutedUsers)
        ? ((merged.data as Record<string, unknown>).mutedUsers as string[])
        : Array.isArray((merged.data as Record<string, unknown> | undefined)?.medUsers)
          ? ((merged.data as Record<string, unknown>).medUsers as string[])
          : [];
    const payload = {
      ...merged.data,
      ...merged,
      mutedUsers,
    };

    const explicitGroupLang = Object.prototype.hasOwnProperty.call(dataObject, "groupLang")
      ? dataObject.groupLang
      : undefined;

    delete payload.data;
    delete (payload as Record<string, unknown>).topMsgUsers;
    delete (payload as Record<string, unknown>).topCmdUsers;

    const row = stmts.getGroup.get(key) as Record<string, unknown> | undefined;
    if (row?.rankingWeek === null) groupActivity.getRanking(key, "topMsgUsers");
    const nextGroupLang = normalizeLocale(
      Object.prototype.hasOwnProperty.call(dataObject, "groupLang")
        ? dataObject.groupLang
        : (merged.groupLang ?? row?.GroupLang ?? payload.groupLang ?? null),
    );
    if (!row) {
      stmts.insertGroup.run(
        key,
        merged.group_id ?? key,
        merged.group_name ?? null,
        Number(Boolean(merged.antilink ?? 0)),
        Number(Boolean(merged.antiCalls ?? 0)),
        Number(Boolean(merged.antiToxic ?? 0)),
        Number(Boolean(merged.antiSpam ?? 0)),
        Number(Boolean(merged.antiStatus ?? 0)),
        Number(Boolean(merged.onlyAdmin ?? 0)),
        merged.prefix ?? null,
        Number(Boolean(merged.self ?? 0)),
        JSON.stringify(
          Array.isArray(merged.catBlocked) ? merged.catBlocked : ["nsfw"],
        ),
        JSON.stringify(mutedUsers),
        nextGroupLang,
        JSON.stringify(payload),
      );
      refreshGroupLanguageCache(jid, nextGroupLang);
      invalidateGroupDbCache(jid);
      invalidateGroupDbCache(key);
      return;
    }

    stmts.updateGroup.run(
      merged.group_id ?? key,
      merged.group_name ?? row.group_name ?? null,
      Number(Boolean(merged.antilink ?? row.antilink ?? 0)),
      Number(Boolean(merged.antiCalls ?? row.antiCalls ?? 0)),
      Number(Boolean(merged.antiToxic ?? row.antiToxic ?? 0)),
      Number(Boolean(merged.antiSpam ?? row.antiSpam ?? 0)),
      Number(Boolean(merged.antiStatus ?? row.antiStatus ?? 0)),
      Number(Boolean(merged.onlyAdmin ?? row.onlyAdmin ?? 0)),
      merged.prefix !== undefined ? merged.prefix : (row.prefix ?? null),
      Number(Boolean(merged.self ?? row.self ?? 0)),
      JSON.stringify(
        Array.isArray(merged.catBlocked)
          ? merged.catBlocked
          : safeJsonArray((row.catBlocked as string | undefined) ?? '["nsfw"]'),
      ),
      JSON.stringify(mutedUsers),
      normalizeLocale(
        Object.prototype.hasOwnProperty.call(dataObject, "groupLang")
          ? dataObject.groupLang
          : (merged.groupLang ?? row.GroupLang ?? payload.groupLang ?? null),
      ),
      JSON.stringify(payload),
      key,
    );
    refreshGroupLanguageCache(jid, nextGroupLang);
    invalidateGroupDbCache(jid);
    invalidateGroupDbCache(key);
  },

  setBot(
    jid: string,
    dataObject: Partial<DatabaseBot> & Record<string, unknown>,
  ) {
    const key = normalizeJid(jid);
    const currentData = getBot(key);
    const row = stmts.getBot.get(key) as BotDbRow | undefined;
    const merged = { ...currentData, ...dataObject };
    const currentBanner =
      dataObject.currentBanner ?? currentData.currentBanner ?? row?.currentBanner ?? null;
    const currentAudio =
      dataObject.currentAudio ?? currentData.currentAudio ?? row?.currentAudio ?? null;
    const payload = {
      ...merged.data,
      ...merged,
      currentBanner,
      currentAudio,
    };

    delete payload.data;

    const currency =
      String(merged.currency ?? row?.currency ?? "AuraCoins").trim() ||
      "AuraCoins";
    const currencySymbol =
      String(merged.currencySymbol ?? row?.currencySymbol ?? "₡").trim() || "₡";
    const botTypeData =
      dataObject.bot_type === undefined
        ? merged.data
        : { ...merged.data, bot_type: dataObject.bot_type };
    const botType = resolveBotTypeLabel({
      ...merged,
      isMain: Number(Boolean(merged.isMain ?? row?.isMain ?? 0)),
      bot_type: dataObject.bot_type ?? row?.bot_type,
      data: botTypeData,
    });
    payload.currency = currency;
    payload.currencySymbol = currencySymbol;
    payload.bot_type = botType;
    if (!row) {
      stmts.insertBot.run(
        key,
        merged.bot_id ?? key,
        merged.bot_name ?? null,
        merged.phone_number ?? null,
        merged.lid ?? null,
        JSON.stringify(Array.isArray(merged.groups) ? merged.groups : []),
        Number(Boolean(merged.isMain ?? 0)),
        botType,
        merged.status ?? "offline",
        merged.modPrefix ?? null,
        Number(Boolean(merged.modSelf ?? 0)),
        currency,
        currencySymbol,
        currentBanner,
        currentAudio,
        JSON.stringify(payload),
      );
      invalidateBotTypeCache(key);
      botTypeCache.set(key, botType);
      invalidateBotDbCache(jid);
      invalidateBotDbCache(key);
      return;
    }

    invalidateBotTypeCache(key);
    stmts.updateBot.run(
      merged.bot_id ?? key,
      merged.bot_name ?? row.bot_name ?? null,
      merged.phone_number ?? row.phone_number ?? null,
      merged.lid ?? row.lid ?? null,
      JSON.stringify(
        Array.isArray(merged.groups)
          ? merged.groups
          : safeJsonArray(row.groups),
      ),
      Number(Boolean(merged.isMain ?? row.isMain ?? 0)),
      botType,
      merged.status ?? row.status ?? "offline",
      merged.modPrefix !== undefined
        ? merged.modPrefix
        : (row.modPrefix ?? null),
      Number(Boolean(merged.modSelf ?? row.modSelf ?? 0)),
      currency,
      currencySymbol,
      currentBanner,
      currentAudio,
      JSON.stringify(payload),
      key,
    );
    botTypeCache.set(key, botType);
    invalidateBotDbCache(jid);
    invalidateBotDbCache(key);
  },

  setPushName(jid: string, pushName: string) {
    if (!pushName) return;
    const existing = getUser(jid);
    this.setUser(jid, {
      jid,
      lid: existing?.lid || (jid.endsWith("@lid") ? jid : null),
      username: pushName,
      pushName,
      phone_number: jid.endsWith("@lid") ? null : normalizeJid(jid),
    });
  },

  getPrimary(groupJid: string) {
    const group = getGroup(groupJid);
    return group.primaryBot ?? null;
  },

  setPrimary(groupJid: string, botJid: string) {
    this.setGroup(groupJid, {
      primaryBot: String(botJid || "").trim() || null,
    });
  },

  addBotGroup(botJid: string, groupJid: string) {
    const group = String(groupJid || "").trim();
    if (!group.endsWith("@g.us")) return;

    const bot = getBot(botJid);
    const groups = Array.isArray(bot.groups) ? bot.groups : [];
    if (!groups.includes(group))
      this.setBot(botJid, { groups: [...groups, group] });
  },

  getBotById(botId: string) {
    const normalized = String(botId || "").trim();
    if (!normalized) return null;

    return (
      this.getAllBots().find(
        (bot) =>
          bot.bot_id === normalized ||
          normalizeJid(bot.bot_id) === normalizeJid(normalized) ||
          normalizeJid(bot.jid) === normalizeJid(normalized),
      ) ?? null
    );
  },

  deleteBot(jid: string) {
    const key = normalizeJid(jid);
    stmts.deleteBot.run(key);
    invalidateBotTypeCache(key);
    invalidateBotDbCache(jid);
    invalidateBotDbCache(key);
  },

  getAllUsers(): DatabaseUser[] {
    const rows = stmts.getAllUsers.all() as Array<Record<string, unknown>>;
    return rows.map((row) => {
      const jsonData = hydrateUserProfile(
        hydrateEconomyLasts(
          safeJson<Record<string, unknown>>(row.data as string | undefined),
          row,
        ),
        row,
      );
      const coins = Number(
        row.coins ?? jsonData.coins ?? jsonData.bolsillo ?? 100000,
      );
      const bank = Number(
        row.bank ?? jsonData.bank ?? jsonData.banco ?? 10000,
      );
      return {
        ...jsonData,
        jid: (row.jid ?? jsonData.jid ?? null) as string | null,
        lid: (row.lid ?? jsonData.lid ?? null) as string | null,
        username: (row.username ?? jsonData.username ?? null) as string | null,
        phone_number: (row.phone_number ?? jsonData.phone_number ?? row.jid) as
          string | null,
        role: (row.role ?? jsonData.role ?? "user") as string,
        cmdsUsedCount: Number(row.cmdsUsedCount ?? jsonData.cmdsUsedCount ?? 0),
        is_banned: Number(row.is_banned ?? jsonData.is_banned ?? 0),
        coins,
        bank,
        bolsillo: coins,
        banco: bank,
        data: jsonData,
      };
    });
  },

  getAllBots(): DatabaseBot[] {
    const rows = stmts.getAllBots.all() as Array<Record<string, unknown>>;
    return rows.map((row) => {
      const jsonData = safeJson<Record<string, unknown>>(
        row.data as string | undefined,
      );
      const botType = getCachedBotType(String(row.jid), {
        ...jsonData,
        ...row,
        isMain: Number(jsonData.isMain ?? row.isMain ?? 0),
        bot_type: row.bot_type,
        data: jsonData,
      });

      return {
        ...jsonData,
        jid: String(row.jid),
        data: jsonData,
        bot_id: (jsonData.bot_id ?? row.bot_id ?? row.jid) as string,
        bot_name: (jsonData.bot_name ?? row.bot_name ?? null) as string | null,
        phone_number: (jsonData.phone_number ?? row.phone_number ?? null) as
          string | null,
        lid: (jsonData.lid ?? row.lid ?? null) as string | null,
        groups: safeJsonArray(
          jsonData.groups ?? row.groups,
        ),
        isMain: Number(jsonData.isMain ?? row.isMain ?? 0),
        bot_type: botType,
        status: (jsonData.status ?? row.status ?? "offline") as string,
        modPrefix: (jsonData.modPrefix ?? row.modPrefix ?? null) as
          string | null,
        modSelf: Number(jsonData.modSelf ?? row.modSelf ?? 0),
        currency: (jsonData.currency ?? row.currency ?? "AuraCoins") as string,
        currencySymbol: (jsonData.currencySymbol ??
          row.currencySymbol ??
          "₡") as string,
        currentBanner: (jsonData.currentBanner ?? row.currentBanner ?? null) as
          | string
          | null,
        currentAudio: (jsonData.currentAudio ?? row.currentAudio ?? null) as
          | string
          | null,
      };
    });
  },

  getActiveBots(): DatabaseBot[] {
    const rows = stmts.getActiveBots.all() as Array<Record<string, unknown>>;
    return rows.map(mapBotRow);
  },

  hasRoles(jid: string, roles: string[], lid?: string) {
    // Los rangos declarados en código son la fuente autoritativa y prevalecen
    // sobre cualquier cambio persistido en AuraDB mediante setrole.
    const configuredRoles = Array.isArray(globalThis.DEFAULT_USER_ROLES)
      ? globalThis.DEFAULT_USER_ROLES
      : [];
    const configured = configuredRoles.find((entry) => {
      const configuredJid = String(entry?.jid ?? "").trim();
      const configuredLid = String(entry?.lid ?? "").trim();
      return Boolean(
        (configuredJid && normalizeJid(configuredJid) === normalizeJid(jid)) ||
        (configuredLid && (configuredLid === lid || configuredLid === jid)),
      );
    });
    const user = configured ? undefined : getUserRow(jid, lid);
    const resolvedRole = configured?.role ?? user?.role ?? "user";
    return Object.fromEntries(
      roles.map((role) => [role, hasRoleLevel(resolvedRole, role)]),
    ) as Record<string, boolean>;
  },

  hasRole(jid: string, role: string, lid?: string) {
    const configuredRoles = Array.isArray(globalThis.DEFAULT_USER_ROLES)
      ? globalThis.DEFAULT_USER_ROLES
      : [];
    const configured = configuredRoles.find((entry) => {
      const configuredJid = String(entry?.jid ?? "").trim();
      const configuredLid = String(entry?.lid ?? "").trim();
      return Boolean(
        (configuredJid && normalizeJid(configuredJid) === normalizeJid(jid)) ||
        (configuredLid && (configuredLid === lid || configuredLid === jid)),
      );
    });
    const user = configured ? undefined : getUserRow(jid, lid);
    return hasRoleLevel(configured?.role ?? user?.role ?? "user", role);
  },

  setRole(jid: string, role: string): boolean {
    const target = String(jid ?? "").trim();
    const configuredRoles = Array.isArray(globalThis.DEFAULT_USER_ROLES)
      ? globalThis.DEFAULT_USER_ROLES
      : [];
    const protectedIdentity = configuredRoles.some((entry) => {
      const configuredJid = String(entry?.jid ?? "").trim();
      const configuredLid = String(entry?.lid ?? "").trim();
      return Boolean(
        (configuredJid && normalizeJid(configuredJid) === normalizeJid(target)) ||
        (configuredLid && configuredLid.toLowerCase() === target.toLowerCase()),
      );
    });
    // Los rangos definidos en config.ts no pueden alterarse desde la DB.
    if (protectedIdentity) return false;

    const normalizedRole = hierarchy.includes(role as UserRole) ? role : "user";
    const user = getUserRow(target);
    if (user?.jid) {
      this.setUser(user.jid, { role: normalizedRole, lid: user.lid });
      return true;
    }
    this.setUser(target, { role: normalizedRole });
    return true;
  },

  syncDefaultUserRoles() {
    const configuredRoles = Array.isArray(globalThis.DEFAULT_USER_ROLES)
      ? globalThis.DEFAULT_USER_ROLES
      : [];

    for (const configured of configuredRoles) {
      const role = hierarchy.includes(configured?.role as UserRole)
        ? configured.role
        : "user";
      const configuredJid = String(configured?.jid ?? "").trim();
      const configuredLid = String(configured?.lid ?? "").trim();
      if (!configuredJid && !configuredLid) continue;

      const lookup = configuredJid || configuredLid;
      const current = getUserRow(lookup, configuredLid || null);
      const jid = configuredJid || current?.jid || null;
      const lid = configuredLid || current?.lid || null;
      const canonicalJid =
        jid && !jid.endsWith("@lid")
          ? jid.includes("@")
            ? jid
            : `${jid}@s.whatsapp.net`
          : null;

      if (!current) {
        const phone = canonicalJid ? normalizeJid(canonicalJid) : null;
          stmts.insertUser.run(
          canonicalJid,
          lid,
          null,
          phone,
          role,
          0,
          100000,
          10000,
          null,
          "{}",
          JSON.stringify({ jid: canonicalJid, lid, role }),
          ...getUserProfileValues({}),
        );
        continue;
      }

      const currentData = safeJson<Record<string, unknown>>(
        current.data as string | undefined,
      );
      const changed =
        current.jid !== canonicalJid ||
        current.lid !== lid ||
        current.role !== role ||
        currentData.jid !== canonicalJid ||
        currentData.lid !== lid ||
        currentData.role !== role;

      if (!changed) continue;

      const profileData = hydrateUserProfile(
        currentData,
        current as unknown as Record<string, unknown>,
      );
      const payload = {
        ...profileData,
        jid: canonicalJid,
        lid,
        role,
      };
      const userLangValue = normalizeLocale(
        (current as UserDbRow).UserLang ??
          (payload as Record<string, unknown>).userLang ??
          null,
      );

      if (current.jid === null && lid) {
        stmts.updateUserByLid.run(
          current.username ?? null,
          canonicalJid ? normalizeJid(canonicalJid) : null,
          role,
          Number(current.is_banned ?? 0),
          current.coins ?? 100000,
          current.bank ?? 10000,
          userLangValue,
          String(current.CmdSticker ?? "{}"),
          JSON.stringify(payload),
          ...getUserProfileValues(payload, current as unknown as Record<string, unknown>, {}),
          lid,
        );
      } else if (current.jid) {
        stmts.updateUser.run(
          lid,
          current.username ?? null,
          canonicalJid ? normalizeJid(canonicalJid) : null,
          role,
          Number(current.is_banned ?? 0),
          current.coins ?? 100000,
          current.bank ?? 10000,
          userLangValue,
          String(current.CmdSticker ?? "{}"),
          JSON.stringify(payload),
          ...getUserProfileValues(payload, current as unknown as Record<string, unknown>, {}),
          current.jid,
        );
      }
    }
  },

  isBanned(jid: string) {
    return Number(getUser(jid).is_banned ?? 0) === 1;
  },

  ban(jid: string) {
    this.setUser(jid, { is_banned: 1, banned: true });
  },

  unban(jid: string) {
    this.setUser(jid, { is_banned: 0, banned: false });
  },
};

export function checkpointDb(mode: "PASSIVE" | "TRUNCATE" | "RESTART" = "TRUNCATE") {
  try {
    db_instance.pragma(`wal_checkpoint(${mode})`);
  } catch {
    try {
      db_instance.pragma("wal_checkpoint(PASSIVE)");
    } catch {
      logInfo("Base de Datos Ocupada", "error");
    }
  }
}

export interface DatabaseStats {
  path: string;
  mainBytes: number;
  walBytes: number;
  shmBytes: number;
  pageCount: number;
  pageSize: number;
  journalMode: string;
}

export function getDatabaseStats(): DatabaseStats | null {
  try {
    const mainPath = `${DATA_BASE_DIR}/Aura.db`;
    const sizeOf = (file: string): number => {
      try {
        return statSync(file).size;
      } catch {
        return 0;
      }
    };
    return {
      path: mainPath,
      mainBytes: sizeOf(mainPath),
      walBytes: sizeOf(`${mainPath}-wal`),
      shmBytes: sizeOf(`${mainPath}-shm`),
      pageCount: Number(db_instance.pragma("page_count", { simple: true })) || 0,
      pageSize: Number(db_instance.pragma("page_size", { simple: true })) || 0,
      journalMode: String(
        db_instance.pragma("journal_mode", { simple: true }) || "unknown",
      ),
    };
  } catch {
    return null;
  }
}

migrateBotTypes();
db.syncDefaultUserRoles();
warmLanguageCaches();
