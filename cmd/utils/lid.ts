import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CommandContext } from "../../types/index.d.ts";
import { fytBold } from "../../core/socketText.ts";
import { t } from "../../src/langs/index.ts";
import { GROUP_METADATA_CACHE } from "../../handler.ts";
import { getActiveSubBots } from "../../connection/subbotManager.ts";
import { getActivePremBots } from "../../connection/premBotManager.ts";

interface CountryInfo {
  code: string;
  name: string;
  flag: string;
  tz: string;
}

const COUNTRY_PREFIXES: CountryInfo[] = [
  { code: "1809", name: "República Dominicana", flag: "🇩🇴", tz: "America/Santo_Domingo" },
  { code: "1829", name: "República Dominicana", flag: "🇩🇴", tz: "America/Santo_Domingo" },
  { code: "1849", name: "República Dominicana", flag: "🇩🇴", tz: "America/Santo_Domingo" },
  { code: "1787", name: "Puerto Rico", flag: "🇵🇷", tz: "America/Puerto_Rico" },
  { code: "1939", name: "Puerto Rico", flag: "🇵🇷", tz: "America/Puerto_Rico" },
  { code: "501", name: "Belice", flag: "🇧🇿", tz: "America/Belize" },
  { code: "502", name: "Guatemala", flag: "🇬🇹", tz: "America/Guatemala" },
  { code: "503", name: "El Salvador", flag: "🇸🇻", tz: "America/El_Salvador" },
  { code: "504", name: "Honduras", flag: "🇭🇳", tz: "America/Tegucigalpa" },
  { code: "505", name: "Nicaragua", flag: "🇳🇮", tz: "America/Managua" },
  { code: "506", name: "Costa Rica", flag: "🇨🇷", tz: "America/Costa_Rica" },
  { code: "507", name: "Panamá", flag: "🇵🇦", tz: "America/Panama" },
  { code: "509", name: "Haití", flag: "🇭🇹", tz: "America/Port-au-Prince" },
  { code: "51", name: "Perú", flag: "🇵🇪", tz: "America/Lima" },
  { code: "591", name: "Bolivia", flag: "🇧🇴", tz: "America/La_Paz" },
  { code: "593", name: "Ecuador", flag: "🇪🇨", tz: "America/Guayaquil" },
  { code: "595", name: "Paraguay", flag: "🇵🇾", tz: "America/Asuncion" },
  { code: "598", name: "Uruguay", flag: "🇺🇾", tz: "America/Montevideo" },
  { code: "52", name: "México", flag: "🇲🇽", tz: "America/Mexico_City" },
  { code: "53", name: "Cuba", flag: "🇨🇺", tz: "America/Havana" },
  { code: "54", name: "Argentina", flag: "🇦🇷", tz: "America/Argentina/Buenos_Aires" },
  { code: "55", name: "Brasil", flag: "🇧🇷", tz: "America/Sao_Paulo" },
  { code: "56", name: "Chile", flag: "🇨🇱", tz: "America/Santiago" },
  { code: "57", name: "Colombia", flag: "🇨🇴", tz: "America/Bogota" },
  { code: "58", name: "Venezuela", flag: "🇻🇪", tz: "America/Caracas" },
  { code: "34", name: "España", flag: "🇪🇸", tz: "Europe/Madrid" },
  { code: "39", name: "Italia", flag: "🇮🇹", tz: "Europe/Rome" },
  { code: "33", name: "Francia", flag: "🇫🇷", tz: "Europe/Paris" },
  { code: "49", name: "Alemania", flag: "🇩🇪", tz: "Europe/Berlin" },
  { code: "44", name: "Reino Unido", flag: "🇬🇧", tz: "Europe/London" },
  { code: "351", name: "Portugal", flag: "🇵🇹", tz: "Europe/Lisbon" },
  { code: "1", name: "Estados Unidos / Canadá", flag: "🇺🇸", tz: "America/New_York" },
];

function detectCountry(phoneNumber: string): { info: CountryInfo | null; localNumber: string; localTime: string } {
  const clean = phoneNumber.replace(/\D/g, "");
  for (const item of COUNTRY_PREFIXES) {
    if (clean.startsWith(item.code)) {
      let localTime = "Desconocida";
      try {
        localTime = new Intl.DateTimeFormat("es-CO", {
          timeZone: item.tz,
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: true,
        }).format(new Date());
      } catch {}
      return { info: item, localNumber: clean.slice(item.code.length), localTime };
    }
  }
  return { info: null, localNumber: clean, localTime: "Desconocida" };
}

function formatInternationalPhone(phone: string, code?: string): string {
  if (!code) return `+${phone}`;
  const rest = phone.slice(code.length);
  if (rest.length === 10) return `+${code} ${rest.slice(0, 3)} ${rest.slice(3, 6)} ${rest.slice(6)}`;
  if (rest.length === 8) return `+${code} ${rest.slice(0, 4)} ${rest.slice(4)}`;
  if (rest.length === 9) return `+${code} ${rest.slice(0, 3)} ${rest.slice(3, 6)} ${rest.slice(6)}`;
  return `+${code} ${rest}`;
}

type Kind = "pn" | "lid" | "hosted" | "hosted.lid" | "group" | "newsletter" | "unknown";

const digits = (v?: string | null): string => String(v ?? "").split("@")[0].split(":")[0].replace(/\D/g, "");
const isNumeric = (v: string): boolean => /^\d+$/.test(v);

function splitJid(raw?: string | null): { user: string; server: string; kind: Kind } {
  const value = String(raw ?? "").trim();
  if (!value.includes("@")) return { user: value.replace(/\s/g, ""), server: "", kind: "unknown" };
  const [left, server] = value.split("@");
  const user = left.split(":")[0];
  let kind: Kind = "unknown";
  if (server === "s.whatsapp.net" || server === "c.us") kind = "pn";
  else if (server === "lid") kind = "lid";
  else if (server === "hosted") kind = "hosted";
  else if (server === "hosted.lid") kind = "hosted.lid";
  else if (server === "g.us") kind = "group";
  else if (server === "newsletter") kind = "newsletter";
  return { user, server, kind };
}

const pnJid = (pn: string): string => `${digits(pn)}@s.whatsapp.net`;
const lidJid = (lid: string): string => `${digits(lid)}@lid`;
const plausiblePn = (v: string): boolean => {
  const d = digits(v);
  return d.length >= 8 && d.length <= 15;
};
const plausibleLid = (v: string): boolean => {
  const d = digits(v);
  return d.length >= 13 && d.length <= 18;
};

interface Pair {
  pn: string;
  lid: string;
  via: string;
  at: number;
}

interface Watcher {
  keys: Set<string>;
  cb: (hit: { pn: string; lid?: string; via: string }) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

interface MatchedGroupHit {
  groupJid: string;
  sock: any;
  botIsAdmin: boolean;
  targetIsAdmin: boolean;
  participantJid: string;
}

const PERSIST_PATH = join(process.cwd(), "data", "lid_map.json");
const MAX_PAIRS = 40_000;

const gLid = globalThis as unknown as {
  __auraLidPairs?: Pair[];
  __auraLidByPn?: Map<string, string>;
  __auraLidByLid?: Map<string, string>;
  __auraLidWatchers?: Watcher[];
  __auraLidHooked?: WeakSet<object>;
  __auraLidBooted?: boolean;
  __auraLidSaveTimer?: ReturnType<typeof setTimeout> | null;
  __auraLidScanInterval?: ReturnType<typeof setInterval>;
};

const PAIRS: Pair[] = (gLid.__auraLidPairs ??= []);
const BY_PN: Map<string, string> = (gLid.__auraLidByPn ??= new Map());
const BY_LID: Map<string, string> = (gLid.__auraLidByLid ??= new Map());
const WATCHERS: Watcher[] = (gLid.__auraLidWatchers ??= []);
const HOOKED: WeakSet<object> = (gLid.__auraLidHooked ??= new WeakSet());

function schedulePersist(): void {
  if (gLid.__auraLidSaveTimer) return;
  gLid.__auraLidSaveTimer = setTimeout(() => {
    gLid.__auraLidSaveTimer = null;
    try {
      mkdirSync(dirname(PERSIST_PATH), { recursive: true });
      const dump: Record<string, { pn: string; via: string; at: number }> = {};
      for (const pair of PAIRS) {
        dump[pair.lid] = { pn: pair.pn, via: pair.via, at: pair.at };
      }
      writeFileSync(PERSIST_PATH, JSON.stringify(dump), "utf8");
    } catch {}
  }, 2000);
  gLid.__auraLidSaveTimer.unref?.();
}

function loadPersistentMap(): void {
  try {
    if (!existsSync(PERSIST_PATH)) return;
    const raw = JSON.parse(readFileSync(PERSIST_PATH, "utf8")) as Record<
      string,
      { pn?: string; via?: string; at?: number } | string
    >;
    if (!raw || typeof raw !== "object") return;
    for (const [lidKey, entry] of Object.entries(raw)) {
      const p = typeof entry === "string" ? digits(entry) : digits(entry?.pn);
      const l = digits(lidKey);
      if (!plausiblePn(p) || !plausibleLid(l)) continue;
      if (BY_LID.get(l) === p) continue;
      BY_LID.set(l, p);
      BY_PN.set(p, l);
      PAIRS.push({
        pn: p,
        lid: l,
        via: typeof entry === "string" ? "mapa persistente" : String(entry?.via || "mapa persistente"),
        at: typeof entry === "string" ? Date.now() : Number(entry?.at || Date.now()),
      });
    }
  } catch {}
}

function remember(pn?: string | null, lid?: string | null, via = "desconocido"): void {
  const p = digits(pn);
  const l = digits(lid);
  if (!plausiblePn(p) || !plausibleLid(l) || p === l) return;
  if (BY_LID.get(l) === p && BY_PN.get(p) === l) return;
  BY_LID.set(l, p);
  BY_PN.set(p, l);
  PAIRS.push({ pn: p, lid: l, via, at: Date.now() });
  if (PAIRS.length > MAX_PAIRS) {
    const old = PAIRS.shift();
    if (old) {
      if (BY_LID.get(old.lid) === old.pn) BY_LID.delete(old.lid);
      if (BY_PN.get(old.pn) === old.lid) BY_PN.delete(old.pn);
    }
  }
  schedulePersist();
}

const pnFor = (lid: string): string | null => BY_LID.get(digits(lid)) ?? null;
const lidFor = (pn: string): string | null => BY_PN.get(digits(pn)) ?? null;

function isSocketAlive(sock: any): boolean {
  if (!sock || typeof sock !== "object" || sock.isClosed || sock.isClosing || !sock.user?.id) {
    return false;
  }
  const ws = sock.ws;
  if (!ws) return true;
  if (typeof ws.isOpen === "boolean") return ws.isOpen;
  if (typeof ws.readyState === "number") return ws.readyState === 1;
  if (typeof ws.socket?.readyState === "number") return ws.socket.readyState === 1;
  return true;
}

function collectAllSockets(currentSock?: any): any[] {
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

  const out: any[] = [];
  const seen = new Set<object>();
  for (const item of list) {
    const s = item?.sock ?? item;
    if (!s || typeof s !== "object" || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

async function runPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R | null>,
  stopOnFirst = false,
): Promise<R[]> {
  const results: R[] = [];
  let cursor = 0;
  let stopped = false;

  const runner = async () => {
    while (!stopped) {
      const idx = cursor++;
      if (idx >= items.length) break;
      try {
        const res = await worker(items[idx]);
        if (res !== null && res !== undefined) {
          results.push(res);
          if (stopOnFirst) {
            stopped = true;
            break;
          }
        }
      } catch {}
    }
  };

  const count = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: count }, () => runner()));
  return results;
}

const AUTH_CANDIDATES = [
  "session", "sessions", "auth", "auth_info", "auth_info_baileys", "baileys_auth_info",
  "data/session", "db/session", "storage/session", "store/session", "whatsapp/session", "sessao",
  "subbots", "prembots", "data/subbots", "data/prembots", "sessions/subbots", "sessions/prembots",
];

let lastAuthLoadAt = 0;

function loadAuthPairs(forceRefresh = false): number {
  const now = Date.now();
  if (!forceRefresh && now - lastAuthLoadAt < 20_000) return 0;
  lastAuthLoadAt = now;

  const dirs = new Set<string>();
  const env = process.env.SESSION_DIR || process.env.AUTH_DIR || process.env.AUTH_FOLDER;
  if (env && existsSync(env)) dirs.add(env);

  for (const candidate of AUTH_CANDIDATES) {
    try {
      if (!existsSync(candidate)) continue;
      dirs.add(candidate);
      for (const sub of readdirSync(candidate, { withFileTypes: true })) {
        if (sub.isDirectory()) dirs.add(join(candidate, sub.name));
      }
    } catch {}
  }

  try {
    for (const entry of readdirSync(process.cwd(), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      try {
        if (existsSync(join(entry.name, "creds.json"))) dirs.add(entry.name);
      } catch {}
    }
  } catch {}

  let count = 0;
  for (const dir of dirs) {
    let files: string[] = [];
    try {
      files = readdirSync(dir);
    } catch {
      continue;
    }
    for (const file of files) {
      if (!file.startsWith("lid-mapping-") || !file.endsWith(".json")) continue;
      const raw = file.slice("lid-mapping-".length, -".json".length);
      let value = "";
      try {
        value = JSON.parse(readFileSync(join(dir, file), "utf8"));
      } catch {
        continue;
      }
      if (typeof value !== "string") continue;
      const before = PAIRS.length;
      if (raw.endsWith("_reverse")) {
        remember(value, raw.slice(0, -"_reverse".length), "archivo lid-mapping reverse");
      } else {
        remember(raw, value, "archivo lid-mapping");
      }
      if (PAIRS.length > before) count++;
    }
  }
  return count;
}

function armWatcher(keys: string[], cb: Watcher["cb"]): Watcher {
  const watcher: Watcher = { keys: new Set(keys.map(digits).filter(Boolean)), cb, timer: null };
  WATCHERS.push(watcher);
  watcher.timer = setTimeout(() => {
    const i = WATCHERS.indexOf(watcher);
    if (i >= 0) WATCHERS.splice(i, 1);
  }, 300_000);
  watcher.timer.unref?.();
  return watcher;
}

function fireWatchers(pn?: string | null, lid?: string | null, via = ""): void {
  const p = digits(pn);
  const l = digits(lid);
  if (!plausiblePn(p)) return;
  for (const watcher of [...WATCHERS]) {
    const match = (p && watcher.keys.has(p)) || (l && watcher.keys.has(l));
    if (!match) continue;
    if (watcher.timer) clearTimeout(watcher.timer);
    const i = WATCHERS.indexOf(watcher);
    if (i >= 0) WATCHERS.splice(i, 1);
    try {
      watcher.cb({ pn: p, lid: l || undefined, via });
    } catch {}
  }
}

function harvestMetadata(md: any): void {
  if (!md) return;
  const gjid = String(md.id || md.jid || "");
  for (const p of Array.isArray(md.participants) ? md.participants : []) {
    if (!p) continue;
    const raw = [p.id, p.jid, p.lid, p.phoneNumber, p.phone_number, p.pn, p.participant]
      .filter(Boolean)
      .map(String);
    const lids: string[] = [];
    const pns: string[] = [];
    for (const value of raw) {
      const k = splitJid(value);
      if (k.kind === "lid" || k.kind === "hosted.lid") lids.push(digits(value));
      else if (k.kind === "pn" || k.kind === "hosted") pns.push(digits(value));
    }
    for (const l of lids) {
      for (const pn of pns) {
        if (!plausibleLid(l) || !plausiblePn(pn)) continue;
        const src = gjid ? `metadatos del grupo ${gjid.split("@")[0]}` : "metadatos de grupo";
        remember(pn, l, src);
        fireWatchers(pn, l, src);
      }
    }
  }
}

function harvestContacts(list: any): void {
  const arr: any[] = Array.isArray(list) ? list : Object.values(list || {});
  for (const c of arr) {
    if (!c) continue;
    const k = splitJid(String(c.id || c.jid || ""));
    const other = digits(c.phoneNumber || c.phone_number || c.pn || c.lid);
    if (!other) continue;
    if ((k.kind === "lid" || k.kind === "hosted.lid") && plausiblePn(other)) {
      remember(other, k.user, "libreta de contactos");
      fireWatchers(other, k.user, "libreta de contactos");
    } else if ((k.kind === "pn" || k.kind === "hosted") && plausibleLid(other)) {
      remember(k.user, other, "libreta de contactos");
      fireWatchers(k.user, other, "libreta de contactos");
    }
  }
}

function harvestKey(key: any): void {
  if (!key) return;
  const remote = splitJid(String(key.remoteJid || ""));
  const remoteAlt = splitJid(String(key.remoteJidAlt || ""));
  if ((remote.kind === "lid" || remote.kind === "hosted.lid") && (remoteAlt.kind === "pn" || remoteAlt.kind === "hosted") && plausiblePn(remoteAlt.user)) {
    remember(remoteAlt.user, remote.user, "remoteJidAlt");
    fireWatchers(remoteAlt.user, remote.user, "remoteJidAlt");
  }
  if ((remote.kind === "pn" || remote.kind === "hosted") && (remoteAlt.kind === "lid" || remoteAlt.kind === "hosted.lid") && plausibleLid(remoteAlt.user)) {
    remember(remote.user, remoteAlt.user, "remoteJidAlt");
    fireWatchers(remote.user, remoteAlt.user, "remoteJidAlt");
  }
  const part = splitJid(String(key.participant || ""));
  const partAlt = splitJid(String(key.participantAlt || key.participantPn || ""));
  if ((part.kind === "lid" || part.kind === "hosted.lid") && (partAlt.kind === "pn" || partAlt.kind === "hosted") && plausiblePn(partAlt.user)) {
    remember(partAlt.user, part.user, "participantAlt");
    fireWatchers(partAlt.user, part.user, "participantAlt");
  }
  if ((part.kind === "pn" || part.kind === "hosted") && (partAlt.kind === "lid" || partAlt.kind === "hosted.lid") && plausibleLid(partAlt.user)) {
    remember(part.user, partAlt.user, "participantAlt");
    fireWatchers(part.user, partAlt.user, "participantAlt");
  }
  const senderPn = digits(key.senderPn || key.participantPn);
  const senderLid = digits(key.senderLid || (part.kind === "lid" ? part.user : remote.kind === "lid" ? remote.user : ""));
  if (plausiblePn(senderPn) && plausibleLid(senderLid)) {
    remember(senderPn, senderLid, "senderPn/senderLid");
    fireWatchers(senderPn, senderLid, "senderPn/senderLid");
  }
}

function installHooks(sock: any): void {
  if (!sock?.ev?.on || HOOKED.has(sock)) return;
  HOOKED.add(sock);
  const on = (ev: string, fn: (data: any) => void): void => {
    try {
      sock.ev.on(ev, fn);
    } catch {}
  };

  on("lid-mapping.update", (m: any) => {
    const items = Array.isArray(m) ? m : [m];
    for (const item of items) {
      const lid = digits(item?.lid);
      const pn = digits(item?.pn);
      if (plausibleLid(lid) && plausiblePn(pn)) {
        remember(pn, lid, "evento lid-mapping.update");
        fireWatchers(pn, lid, "evento lid-mapping.update");
      }
    }
  });

  on("contacts.upsert", harvestContacts);
  on("contacts.update", harvestContacts);
  on("groups.upsert", (list: any) => {
    for (const md of Array.isArray(list) ? list : [list]) harvestMetadata(md);
  });
  on("groups.update", (list: any) => {
    for (const md of Array.isArray(list) ? list : [list]) harvestMetadata(md);
  });
  on("group-participants.update", (u: any) => {
    const gjid = String(u?.id || u?.groupJid || "");
    if (!gjid.endsWith("@g.us")) return;
    try {
      const cached = GROUP_METADATA_CACHE?.get?.(gjid);
      if (cached) harvestMetadata(cached);
    } catch {}
  });
  on("messaging-history.set", (h: any) => {
    harvestContacts(h?.contacts);
    for (const chat of h?.chats || []) harvestContacts([{ id: chat?.id, phoneNumber: chat?.phoneNumber, lid: chat?.lid }]);
    for (const m of h?.messages || []) harvestKey(m?.key);
  });
  on("messages.upsert", (u: any) => {
    for (const m of u?.messages || []) harvestKey(m?.key);
  });
  on("message-receipt.update", (list: any) => {
    for (const r of Array.isArray(list) ? list : [list]) {
      const lid = digits(r?.userJid || r?.key?.remoteJid);
      const pn = digits(r?.senderPn || r?.key?.remoteJidAlt);
      if (plausibleLid(lid) && plausiblePn(pn)) {
        remember(pn, lid, "acuse de recibo");
        fireWatchers(pn, lid, "acuse de recibo");
      }
    }
  });
  on("presence.update", (p: any) => {
    const id = splitJid(String(p?.id || ""));
    for (const entry of Object.keys(p?.presences || {})) {
      const other = splitJid(entry);
      if (id.kind === "lid" && other.kind === "pn" && plausiblePn(other.user)) {
        remember(other.user, id.user, "presencia");
        fireWatchers(other.user, id.user, "presencia");
      }
    }
  });
  on("call", (list: any) => {
    for (const c of Array.isArray(list) ? list : [list]) {
      harvestKey({ participant: c?.from, participantAlt: c?.fromAlt || c?.callerPn });
    }
  });
}

export function attachLidHarvesters(currentSock?: any): void {
  for (const s of collectAllSockets(currentSock)) {
    installHooks(s);
  }
}

function bootLidSubsystem(): void {
  if (gLid.__auraLidBooted) return;
  gLid.__auraLidBooted = true;
  loadPersistentMap();
  loadAuthPairs(true);
  attachLidHarvesters();
  if (!gLid.__auraLidScanInterval) {
    gLid.__auraLidScanInterval = setInterval(() => {
      try {
        attachLidHarvesters();
      } catch {}
    }, 5_000);
    gLid.__auraLidScanInterval.unref?.();
  }
}

bootLidSubsystem();

function extractPnFromUnknownObject(obj: any, depth = 0): string | null {
  if (!obj || depth > 7) return null;
  if (typeof obj === "string") {
    const k = splitJid(obj);
    if ((k.kind === "pn" || k.kind === "hosted") && plausiblePn(k.user)) return k.user;
    return null;
  }
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const hit = extractPnFromUnknownObject(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof obj === "object") {
    for (const field of ["phone_number", "phoneNumber", "pn", "senderPn", "participantPn", "jid", "wid"]) {
      const val = obj[field];
      if (typeof val === "string") {
        const k = splitJid(val);
        if ((k.kind === "pn" || k.kind === "hosted") && plausiblePn(k.user)) return k.user;
        if (field === "phone_number" || field === "phoneNumber" || field === "pn") {
          const d = digits(val);
          if (plausiblePn(d) && d.length <= 14) return d;
        }
      }
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === "object") {
        const hit = extractPnFromUnknownObject(val, depth + 1);
        if (hit) return hit;
      }
    }
  }
  return null;
}

function collectGroupPresence(
  md: any,
  sock: any,
  wantedLid: string,
  wantedUser: string,
  matchedOut: Map<string, MatchedGroupHit>,
): { pn: string; lid?: string | null; via: string } | null {
  if (!md) return null;
  const gjid = String(md.id || md.jid || "");
  const participants: any[] = Array.isArray(md.participants) ? md.participants : [];
  if (!participants.length) return null;

  harvestMetadata(md);

  if (wantedLid) {
    const cached = pnFor(wantedLid);
    if (cached) {
      return { pn: cached, lid: wantedLid, via: `grupo ${gjid.split("@")[0]}` };
    }
  }

  const botDigits = digits(sock?.user?.id);
  const botLidDigits = digits(sock?.user?.lid);
  let botIsAdmin = false;

  for (const p of participants) {
    const idD = digits(p?.id);
    const lidD = digits(p?.lid);
    const phoneD = digits(p?.phoneNumber || p?.phone_number);
    const isBot =
      (botDigits && (idD === botDigits || phoneD === botDigits)) ||
      (botLidDigits && (idD === botLidDigits || lidD === botLidDigits));
    if (isBot && (p?.admin === "admin" || p?.admin === "superadmin")) {
      botIsAdmin = true;
      break;
    }
  }

  for (const p of participants) {
    const pId = String(p?.id || "");
    const pLid = digits(p?.lid || (splitJid(pId).kind === "lid" ? pId : ""));
    const pUser = String(p?.username || "").toLowerCase();
    const hitLid = Boolean(wantedLid && pLid === wantedLid);
    const hitUser = Boolean(wantedUser && pUser === wantedUser);
    if (!hitLid && !hitUser) continue;

    const directPn = digits(p?.phoneNumber || p?.phone_number || p?.pn);
    if (plausiblePn(directPn)) {
      return {
        pn: directPn,
        lid: plausibleLid(pLid) ? pLid : wantedLid || null,
        via: `grupo ${gjid.split("@")[0]}`,
      };
    }

    if (gjid.endsWith("@g.us")) {
      const prev = matchedOut.get(gjid);
      if (!prev || (!prev.botIsAdmin && botIsAdmin)) {
        matchedOut.set(gjid, {
          groupJid: gjid,
          sock,
          botIsAdmin,
          targetIsAdmin: p?.admin === "admin" || p?.admin === "superadmin",
          participantJid: pId || (pLid ? lidJid(pLid) : ""),
        });
      }
    }
  }

  return null;
}

async function runNativeBaileysUsync(
  sock: any,
  lid: string | null,
  pn: string | null,
): Promise<{ pn?: string | null; lid?: string | null; via: string } | null> {
  if (typeof sock?.executeUSyncQuery !== "function") return null;
  let mod: any = null;
  try {
    mod = await import("baileys");
  } catch {
    return null;
  }
  const USyncQueryCtor = mod?.USyncQuery || mod?.default?.USyncQuery;
  const USyncUserCtor = mod?.USyncUser || mod?.default?.USyncUser;
  if (typeof USyncQueryCtor !== "function" || typeof USyncUserCtor !== "function") {
    return null;
  }

  const query = new USyncQueryCtor();
  if (typeof query.withContext === "function") query.withContext("interactive");
  if (typeof query.withMode === "function") query.withMode("query");
  if (typeof query.withLIDProtocol === "function") query.withLIDProtocol();
  if (typeof query.withContactProtocol === "function") query.withContactProtocol();
  if (typeof query.withDeviceProtocol === "function") query.withDeviceProtocol();
  if (typeof query.withBusinessProtocol === "function") query.withBusinessProtocol();

  const user = new USyncUserCtor();
  if (lid && typeof user.withId === "function") {
    user.withId(lidJid(lid));
  } else if (pn) {
    if (typeof user.withPhone === "function") user.withPhone(`+${pn}`);
    else if (typeof user.withId === "function") user.withId(pnJid(pn));
  } else {
    return null;
  }

  query.withUser(user);
  const result = await sock.executeUSyncQuery(query);
  const list = Array.isArray(result?.list) ? result.list : [];

  for (const item of list) {
    const foundPn = extractPnFromUnknownObject(item);
    const itemLid = digits(item?.lid || (splitJid(String(item?.id || "")).kind === "lid" ? item?.id : ""));
    if (lid && foundPn) {
      return { pn: foundPn, lid, via: "Baileys executeUSyncQuery" };
    }
    if (pn && plausibleLid(itemLid)) {
      return { pn, lid: itemLid, via: "Baileys executeUSyncQuery" };
    }
  }

  return null;
}

type EngStatus = "pending" | "run" | "ok" | "err" | "miss" | "skip";

interface EngineRow {
  n: number;
  label: string;
  status: EngStatus;
  note?: string;
}

const ICONS: Record<EngStatus, string> = {
  pending: "•",
  run: "⏳",
  ok: "✅",
  err: "⚠️",
  miss: "➖",
  skip: "⏭️",
};

export default {
  name: ["lid", "resolver", "realnum", "whois", "doxlid"],
  category: "utils",
  description: "Resuelve LID↔PN en toda tu flota de bots, AuraDB, cachés, USync nativo y w:gp2 (opción nuclear).",
  groupOnly: false,
  async run(ctx: CommandContext) {
    const { reply, react, db, msg, args, groupMeta, sock, from } = ctx;
    const identityContext = ctx as CommandContext & {
      senderLid?: string;
      rawSenderLid?: string;
    };
    const senderJid = String(ctx.sender ?? "").trim();
    const senderLid = String(
      identityContext.senderLid ??
      identityContext.rawSenderLid ??
      (senderJid.endsWith("@lid") ? senderJid : "")
    ).trim();
    const identityContext = ctx as CommandContext & {
      senderLid?: string;
      rawSenderLid?: string;
    };
    const senderJid = String(ctx.sender ?? "").trim();
    const senderLid = String(
      identityContext.senderLid ??
      identityContext.rawSenderLid ??
      (senderJid.endsWith("@lid") ? senderJid : "")
    ).trim();
    const dbAny: any = db;
    const sockAny: any = sock;
    const startedAt = Date.now();

    attachLidHarvesters(sockAny);
    const allSockets = collectAllSockets(sockAny);
    const liveSockets = allSockets.filter(isSocketAlive);

    const contextInfo: any =
      msg.message?.extendedTextMessage?.contextInfo ||
      msg.message?.imageMessage?.contextInfo ||
      msg.message?.videoMessage?.contextInfo ||
      msg.message?.documentMessage?.contextInfo ||
      msg.message?.audioMessage?.contextInfo ||
      msg.message?.stickerMessage?.contextInfo;

    const flags = (args || []).filter((a) => String(a).startsWith("-")).map((f) => String(f).toLowerCase());
    const force = flags.some((f) => ["--forcar", "-f", "--force", "--forzar"].includes(f));
    const nuclear = flags.some((f) => ["--nuclear", "-n"].includes(f)) || force;
    const useSandbox = flags.some((f) => ["--sandbox"].includes(f));
    const diag = flags.some((f) => ["--diag", "-d"].includes(f));
    const withBio = flags.some((f) => ["--bio", "-b"].includes(f));

    let rawInput = "";
    let origin = "argumento";
    const textArgs = (args || []).filter((a) => !String(a).startsWith("-"));

    if (contextInfo?.mentionedJid?.length) {
      rawInput = String(contextInfo.mentionedJid[0]);
      origin = "mención";
    } else if (contextInfo?.participant) {
      rawInput = String(contextInfo.participant);
      origin = "respuesta citada";
    } else if (textArgs.length) {
      rawInput = String(textArgs[0]);
      origin = "argumento";
    }

    if (!rawInput && senderLid) {
      rawInput = senderLid;
      origin = "tu cuenta";
    } else if (!rawInput && senderJid) {
      rawInput = senderJid;
      origin = "tu cuenta";
    }

    if (!rawInput && senderLid) {
      rawInput = senderLid;
      origin = "tu cuenta";
    } else if (!rawInput && senderJid) {
      rawInput = senderJid;
      origin = "tu cuenta";
    }

    if (!rawInput) {
      let needTarget = "Menciona, responde o pasa un LID / número / @usuario.";
      try {
        const key = t("lidNeedTarget");
        if (key && key !== "lidNeedTarget") needTarget = key;
      } catch {}
      await react("ℹ️").catch(() => undefined);
      return reply(
        `🔎 *${fytBold("USO")}*\n\n${needTarget}\n\n` +
          `• \`lid 136765381812392@lid\`\n` +
          `• \`lid --forcar 136765381812392@lid\` *(flota completa + w:gp2 nuclear + escucha 5 min)*\n` +
          `• \`lid --sandbox 136765381812392@lid\` *(requiere LID_SANDBOX_GROUP en .env)*`,
      );
    }

    await react("🔎").catch(() => undefined);

    const input = splitJid(rawInput);
    const cleanUsername =
      input.kind === "unknown" && !isNumeric(input.user.replace(/^@/, ""))
        ? input.user.replace(/^@/, "")
        : "";
    const inputId = digits(input.user);
    const inputIsLid =
      input.kind === "lid" ||
      input.kind === "hosted.lid" ||
      (input.kind === "unknown" && inputId.length >= 14 && !detectCountry(inputId).info);
    const inputIsPn =
      input.kind === "pn" ||
      input.kind === "hosted" ||
      (input.kind === "unknown" && plausiblePn(inputId) && !inputIsLid);

    let lid: string | null = inputIsLid && plausibleLid(inputId) ? inputId : null;
    let pn: string | null = inputIsPn && plausiblePn(inputId) ? inputId : null;
    let via = "entrada directa";
    const matchedGroups = new Map<string, MatchedGroupHit>();

    const rows: EngineRow[] = [];
    let progressKey: any = null;
    let progressOff = false;
    let lastFlush = 0;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;

    const header = `🔎 *${fytBold("RESOLVIENDO LID")}*\n📥 \`${rawInput}\`${cleanUsername ? `\n👤 \`@${cleanUsername}\`` : ""}`;

    const render = (): string => {
      const body = rows
        .map((r) => `${r.n}. ${ICONS[r.status]} ${r.label}${r.note ? ` — _${r.note}_` : ""}`)
        .join("\n");
      return `${header}\n\n${body || "_iniciando…_"}\n\n⏱️ ${((Date.now() - startedAt) / 1000).toFixed(1)}s`;
    };

    const stopPendingFlush = (): void => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
    };

    const flush = (immediate = false): void => {
      if (progressOff || !progressKey) return;
      const now = Date.now();
      if (!immediate && now - lastFlush < 1300) {
        if (!flushTimer) {
          flushTimer = setTimeout(() => {
            flushTimer = null;
            flush(true);
          }, 1300);
          flushTimer.unref?.();
        }
        return;
      }
      stopPendingFlush();
      lastFlush = now;
      try {
        void sockAny.sendMessage(from, { text: render(), edit: progressKey }).catch(() => undefined);
      } catch {
        progressOff = true;
      }
    };

    try {
      const sent = await sockAny.sendMessage(from, { text: `${header}\n\n_iniciando…_` }, { quoted: msg as any });
      progressKey = sent?.key ?? null;
    } catch {
      progressOff = true;
    }

    const addRow = (label: string): EngineRow => {
      const row: EngineRow = { n: rows.length + 1, label, status: "pending" };
      rows.push(row);
      return row;
    };

    const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      return Promise.race([
        p,
        new Promise<T>((_, rej) => {
          timer = setTimeout(() => rej(new Error(`timeout ${ms}ms`)), ms);
          timer.unref?.();
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });
    };

    const tryEngine = async (
      label: string,
      fn: () => Promise<{ pn?: string | null; lid?: string | null; via: string } | null>,
      ms = 12_000,
    ): Promise<void> => {
      const row = addRow(label);
      if (pn && lid) {
        row.status = "skip";
        flush();
        return;
      }
      row.status = "run";
      flush(true);
      try {
        const hit = await withTimeout(fn(), ms);
        if (!hit) {
          row.status = "miss";
        } else {
          const hitPn = digits(hit.pn);
          const hitLid = digits(hit.lid);
          let got = false;
          if (!pn && plausiblePn(hitPn)) {
            pn = hitPn;
            via = hit.via;
            got = true;
          }
          if (!lid && plausibleLid(hitLid)) {
            lid = hitLid;
            got = true;
          }
          if (pn && lid) remember(pn, lid, hit.via);
          row.status = got ? "ok" : "miss";
          if (got) row.note = hit.via;
        }
      } catch (err) {
        row.status = "err";
        row.note = ((err as Error)?.message || "fallo").slice(0, 46);
      }
      flush();
    };

    await tryEngine("contexto del mensaje", async () => {
      // Solo se acepta el alternativo del participante citado y únicamente
      // cuando el objetivo proviene de una respuesta. Nunca usar msg.key:
      // esos alternativos pertenecen al emisor del comando.
      if (origin !== "respuesta citada" || !contextInfo?.participant) return null;
      const quoted = splitJid(String(contextInfo.participant));
      if (digits(quoted.user) !== inputId) return null;
      const candidate = String(contextInfo.participantAlt ?? "");
      if (!candidate) return null;
      const alternate = splitJid(candidate);
      if (inputIsLid && (alternate.kind === "pn" || alternate.kind === "hosted") && plausiblePn(alternate.user)) {
        return { pn: alternate.user, lid: inputId, via: "contextInfo participantAlt citado" };
      }
      if (inputIsPn && (alternate.kind === "lid" || alternate.kind === "hosted.lid") && plausibleLid(alternate.user)) {
        return { pn: inputId, lid: alternate.user, via: "contextInfo participantAlt citado" };
      }
      return null;
    }, 3_000);

    await tryEngine("mapa persistente y discos lid-mapping", async () => {
      loadAuthPairs(force);
      if (lid) {
        const found = pnFor(lid);
        if (found) return { pn: found, lid, via: "mapa persistente / disco" };
      }
      if (pn) {
        const found = lidFor(pn);
        if (found) return { pn, lid: found, via: "mapa persistente / disco" };
      }
      return null;
    }, 6_000);

    await tryEngine("AuraDB (directo + barrido de registros)", async () => {
      if (!dbAny) return null;
      const direct =
        typeof dbAny.getUser === "function"
          ? (pn && dbAny.getUser(pnJid(pn))) ||
            (lid && dbAny.getUser(lidJid(lid))) ||
            dbAny.getUser(rawInput)
          : null;

      const inspectUserRecord = (rec: any): { pn?: string | null; lid?: string | null; via: string } | null => {
        if (!rec || typeof rec !== "object") return null;
        const rLid = digits(rec.lid || rec.lidJid || rec.data?.lid || (String(rec.jid || "").endsWith("@lid") ? rec.jid : ""));
        const rPn = digits(
          rec.phone_number ||
            rec.phoneNumber ||
            rec.number ||
            rec.pn ||
            rec.data?.phoneNumber ||
            (String(rec.jid || "").endsWith("@s.whatsapp.net") ? rec.jid : ""),
        );
        if (lid && rLid === lid && plausiblePn(rPn)) {
          return { pn: rPn, lid, via: "AuraDB" };
        }
        if (pn && rPn === pn && plausibleLid(rLid)) {
          return { pn, lid: rLid, via: "AuraDB" };
        }
        return null;
      };

      const directHit = inspectUserRecord(direct);
      if (directHit) return directHit;

      const allRaw = dbAny.getAllUsers?.() || dbAny.listUsers?.() || dbAny.users || null;
      const list = Array.isArray(allRaw)
        ? allRaw
        : allRaw && typeof allRaw === "object"
          ? Object.values(allRaw)
          : [];

      for (const rec of list) {
        const hit = inspectUserRecord(rec);
        if (hit) return hit;
      }
      return null;
    }, 5_000);

    await tryEngine(`authState + Signal + fork (${allSockets.length} bots)`, async () => {
      const hits = await runPool(
        allSockets,
        24,
        async (s) => {
          try {
            if (lid && typeof s?.getPNForLID === "function") {
              const v = digits(await withTimeout(Promise.resolve(s.getPNForLID(lidJid(lid))), 2_000));
              if (plausiblePn(v)) return { pn: v, lid, via: "fork sock.getPNForLID" };
            }
            if (lid && typeof s?.findUserId === "function") {
              const info = await withTimeout<any>(Promise.resolve(s.findUserId(lidJid(lid))), 2_000);
              const v = extractPnFromUnknownObject(info);
              if (v) return { pn: v, lid, via: "fork sock.findUserId" };
            }
            const store = s?.authState?.keys;
            if (store?.get) {
              if (lid) {
                const got = await withTimeout<any>(store.get("lid-mapping", [`${lid}_reverse`, lid]), 2_000);
                const rev = digits(got?.[`${lid}_reverse`]);
                const fwd = digits(got?.[lid]);
                if (plausiblePn(rev) && rev !== lid) return { pn: rev, lid, via: "authState reverse" };
                if (plausiblePn(fwd) && fwd !== lid) return { pn: fwd, lid, via: "authState direct" };
              }
              if (pn) {
                const got = await withTimeout<any>(store.get("lid-mapping", [pn, `${pn}_reverse`]), 2_000);
                const fwd = digits(got?.[pn]);
                const rev = digits(got?.[`${pn}_reverse`]);
                if (plausibleLid(fwd)) return { pn, lid: fwd, via: "authState direct" };
                if (plausibleLid(rev)) return { pn, lid: rev, via: "authState reverse" };
              }
            }
            const repo = s?.signalRepository?.lidMapping;
            if (repo) {
              if (lid && typeof repo.getPNForLID === "function") {
                const v = digits(await withTimeout(Promise.resolve(repo.getPNForLID(lidJid(lid))), 2_000));
                if (plausiblePn(v)) return { pn: v, lid, via: "Signal getPNForLID" };
              }
              if (pn && typeof repo.getLIDForPN === "function") {
                const v = digits(await withTimeout(Promise.resolve(repo.getLIDForPN(pnJid(pn))), 2_000));
                if (plausibleLid(v)) return { pn, lid: v, via: "Signal getLIDForPN" };
              }
            }
          } catch {}
          return null;
        },
        true,
      );
      return hits[0] ?? null;
    }, 10_000);

    await tryEngine("caché RAM de grupos y contactos", async () => {
      if (groupMeta) {
        const hit = collectGroupPresence(groupMeta, sockAny, lid || "", cleanUsername.toLowerCase(), matchedGroups);
        if (hit) return hit;
      }
      if (GROUP_METADATA_CACHE) {
        for (const [, md] of GROUP_METADATA_CACHE.entries()) {
          const hit = collectGroupPresence(md, sockAny, lid || "", cleanUsername.toLowerCase(), matchedGroups);
          if (hit) return hit;
        }
      }
      for (const s of allSockets) {
        const store = s?.store;
        if (!store) continue;
        harvestContacts(store.contacts);
        for (const chat of Object.values(store.chats || {})) harvestContacts([chat]);
      }
      if (lid) {
        const found = pnFor(lid);
        if (found) return { pn: found, lid, via: "caché contactos/grupos" };
      }
      if (pn) {
        const found = lidFor(pn);
        if (found) return { pn, lid: found, via: "caché contactos/grupos" };
      }
      return null;
    }, 5_000);

    await tryEngine(`barrido completo de grupos (${liveSockets.length} bots vivos)`, async () => {
      if (!lid && !cleanUsername) return null;
      const hits = await runPool(
        liveSockets,
        16,
        async (s) => {
          if (typeof s?.groupFetchAllParticipating !== "function") return null;
          try {
            const all = await withTimeout<Record<string, any>>(s.groupFetchAllParticipating(), 5_500);
            if (!all || typeof all !== "object") return null;
            for (const [, md] of Object.entries(all)) {
              const hit = collectGroupPresence(md, s, lid || "", cleanUsername.toLowerCase(), matchedGroups);
              if (hit) return hit;
            }
          } catch {}
          return null;
        },
        true,
      );
      return hits[0] ?? null;
    }, 20_000);

    if (!pn && lid && nuclear && matchedGroups.size > 0) {
      await tryEngine(`opción nuclear w:gp2 (${matchedGroups.size} grupo(s) en común)`, async () => {
        const adminTargets = Array.from(matchedGroups.values()).filter(
          (g) => g.botIsAdmin && !g.targetIsAdmin && g.participantJid,
        );
        for (const targetGroup of adminTargets.slice(0, 3)) {
          if (typeof targetGroup.sock?.groupParticipantsUpdate !== "function") continue;
          try {
            const res = await withTimeout<any>(
              targetGroup.sock.groupParticipantsUpdate(
                targetGroup.groupJid,
                [targetGroup.participantJid],
                "demote",
              ),
              7_000,
            );
            const extracted = extractPnFromUnknownObject(res);
            if (extracted) {
              return { pn: extracted, lid, via: `w:gp2 nuclear (${targetGroup.groupJid.split("@")[0]})` };
            }
          } catch {}
        }
        return null;
      }, 15_000);
    }

    if (!pn && lid && useSandbox) {
      const sandboxGroup = String(process.env.LID_SANDBOX_GROUP || "").trim();
      await tryEngine("sandbox w:gp2 (add + remove)", async () => {
        if (!sandboxGroup.endsWith("@g.us")) {
          throw new Error("falta LID_SANDBOX_GROUP en .env");
        }
        const res = await withTimeout<any>(
          sockAny.groupParticipantsUpdate(sandboxGroup, [lidJid(lid)], "add"),
          8_000,
        );
        const extracted = extractPnFromUnknownObject(res);
        const first = Array.isArray(res) ? res[0] : res;
        if (String(first?.status || "") === "200") {
          await sockAny.groupParticipantsUpdate(sandboxGroup, [lidJid(lid)], "remove").catch(() => undefined);
        }
        return extracted ? { pn: extracted, lid, via: "w:gp2 sandbox add" } : null;
      }, 12_000);
    }

    if (!pn || !lid) {
      await Promise.allSettled([
        tryEngine("Baileys USync nativo", async () => {
          return await runNativeBaileysUsync(sockAny, lid, pn);
        }, 9_000),

        tryEngine("USync dispositivos", async () => {
          if (!lid || typeof sockAny?.getUSyncDevices !== "function") return null;
          const devices = await sockAny.getUSyncDevices([lidJid(lid)], false, true);
          const found = extractPnFromUnknownObject(devices);
          return found ? { pn: found, lid, via: "getUSyncDevices" } : null;
        }, 9_000),

        tryEngine("onWhatsApp", async () => {
          if (typeof sockAny?.onWhatsApp !== "function") return null;
          const target = pn ? pnJid(pn) : cleanUsername ? cleanUsername : lid ? lidJid(lid) : "";
          if (!target) return null;
          const res = await sockAny.onWhatsApp(target);
          const first = Array.isArray(res) ? res[0] : null;
          if (!first) return null;
          const k = splitJid(String(first.jid || ""));
          const fLid = digits(first.lid);
          if (k.kind === "pn" && plausiblePn(k.user)) {
            return { pn: k.user, lid: plausibleLid(fLid) ? fLid : lid, via: "onWhatsApp" };
          }
          return null;
        }, 8_500),

        tryEngine("perfil business / fetchStatus", async () => {
          if (!lid) return null;
          if (typeof sockAny?.getBusinessProfile === "function") {
            try {
              const profile = await sockAny.getBusinessProfile(lidJid(lid));
              const found = extractPnFromUnknownObject(profile);
              if (found) return { pn: found, lid, via: "getBusinessProfile" };
            } catch {}
          }
          if (typeof sockAny?.fetchStatus === "function") {
            try {
              const st = await sockAny.fetchStatus(lidJid(lid));
              const found = extractPnFromUnknownObject(st);
              if (found) return { pn: found, lid, via: "fetchStatus" };
            } catch {}
          }
          return null;
        }, 8_500),

        ...(diag
          ? [
              tryEngine("ping de socket", async () => {
                if (typeof sockAny?.query !== "function") return null;
                const t0 = Date.now();
                await sockAny.query({
                  tag: "iq",
                  attrs: { id: `${Date.now()}`, to: "s.whatsapp.net", type: "get", xmlns: "w:p" },
                  content: [{ tag: "ping", attrs: {} }],
                });
                return { pn: null, lid: null, via: `ping OK ${Date.now() - t0}ms` };
              }, 7_000),
            ]
          : []),
      ]);
    }

    if (!pn && lid) {
      await tryEngine("sondeo de presencia", async () => {
        if (typeof sockAny?.presenceSubscribe !== "function") return null;
        await sockAny.presenceSubscribe(lidJid(lid));
        for (let i = 0; i < 4; i++) {
          await new Promise((r) => setTimeout(r, 500));
          const found = pnFor(lid!);
          if (found) return { pn: found, lid, via: "presencia" };
        }
        return null;
      }, 4_500);
    }

    let watchArmed = false;
    if (!pn && nuclear && (lid || inputId)) {
      const watchKeys = [lid, inputId].filter(Boolean) as string[];
      armWatcher(watchKeys, async (hit) => {
        remember(hit.pn, hit.lid || lid || undefined, hit.via);
        const country = detectCountry(hit.pn);
        const text =
          `📞 *${fytBold("NÚMERO CAPTURADO EN VIVO")}*\n\n` +
          `┃ ☎️ \`${formatInternationalPhone(hit.pn, country.info?.code)}\`\n` +
          `┃ 📱 \`${hit.pn}\`\n` +
          `┃ 🏳️ ${country.info ? `${country.info.flag} ${country.info.name}` : "Desconocido"}\n` +
          `┃ 🆔 \`${hit.lid || lid || inputId}\`\n` +
          `┃ 🔗 https://wa.me/${hit.pn}\n` +
          `┃ 🔓 ${hit.via}`;
        await sockAny.sendMessage(from, { text }, { quoted: msg as any }).catch(() => undefined);
      });
      watchArmed = true;
    }

    if (pn && lid) {
      remember(pn, lid, via);
      try {
        if (typeof dbAny?.setLidMapping === "function") dbAny.setLidMapping(pn, lid);
      } catch {}
    }

    const queryJid = pn ? pnJid(pn) : lid ? lidJid(lid) : rawInput;
    const [statusResult, ppUrl, bizProfile] = await Promise.all([
      typeof sockAny?.fetchStatus === "function" ? (sockAny.fetchStatus(queryJid) as Promise<any>).catch(() => null) : Promise.resolve(null),
      typeof sockAny?.profilePictureUrl === "function" ? sockAny.profilePictureUrl(queryJid, "image").catch(() => null) : Promise.resolve(null),
      typeof sockAny?.getBusinessProfile === "function" ? (sockAny.getBusinessProfile(queryJid) as Promise<any>).catch(() => null) : Promise.resolve(null),
    ]);

    const country = pn ? detectCountry(pn) : null;
    const formattedPhone = pn && country ? formatInternationalPhone(pn, country.info?.code) : "";

    // Recuperar únicamente datos que coincidan con el PN/LID resuelto.
    let targetDbUser: any = null;
    try {
      const candidate =
        (pn ? dbAny?.getUser?.(pnJid(pn)) : null) ||
        (lid ? dbAny?.getUser?.(lidJid(lid)) : null);
      if (candidate && typeof candidate === "object") {
        const recordPn = digits(candidate.phone_number || candidate.phoneNumber || candidate.jid);
        const recordLid = digits(candidate.lid || candidate.lidJid);
        const matchesPn = Boolean(pn && recordPn === pn);
        const matchesLid = Boolean(lid && recordLid === lid);
        if (matchesPn || matchesLid) targetDbUser = candidate;
      }
    } catch {}

    let targetParticipant: any = null;
    const participantSources: any[] = [
      groupMeta,
      ...(GROUP_METADATA_CACHE?.values?.() ?? []),
    ];
    for (const metadata of participantSources) {
      const participants = Array.isArray(metadata?.participants) ? metadata.participants : [];
      const found = participants.find((participant: any) => {
        const participantLid = digits(participant?.lid || (String(participant?.id || "").endsWith("@lid") ? participant.id : ""));
        const participantPn = digits(participant?.phoneNumber || participant?.phone_number || participant?.pn || (String(participant?.id || "").endsWith("@s.whatsapp.net") ? participant.id : ""));
        return Boolean((lid && participantLid === lid) || (pn && participantPn === pn));
      });
      if (found) {
        targetParticipant = found;
        break;
      }
    }

    const targetName = String(
      targetDbUser?.pushName ||
      targetDbUser?.username ||
      targetParticipant?.name ||
      targetParticipant?.notify ||
      "No registrado"
    );
    let targetRole = "Usuario";
    try {
      const roles = dbAny?.hasRoles?.(
        pn ? pnJid(pn) : lid ? lidJid(lid) : "",
        ["owner", "coowner", "mod", "premium"],
        lid ? lidJid(lid) : undefined,
      ) || {};
      targetRole = roles.owner ? "Owner" : roles.coowner ? "Co-Owner" : roles.mod ? "Moderador" : roles.premium ? "VIP" : "Usuario";
    } catch {}

    const okCount = rows.filter((r) => r.status === "ok").length;
    const missCount = rows.filter((r) => r.status === "miss").length;
    const errCount = rows.filter((r) => r.status === "err").length;
    const skipCount = rows.filter((r) => r.status === "skip").length;

    const lines: string[] = [
      `${pn ? "✅" : "🔒"} *${fytBold(pn ? "NÚMERO RESUELTO" : "HARD WALL · LID SIN VÍNCULO")}*`,
      ``,
      `╭─〔 🛰️ *RASTREO* 〕`,
      `┃ 📥 \`${rawInput}\``,
      `┃ 🎯 ${origin}`,
      `┃ 🤖 Flota revisada: \`${liveSockets.length}/${allSockets.length}\` bots`,
      `┃ 👥 Grupos compartidos detectados: \`${matchedGroups.size}\``,
      `┃ 🧠 Mapa persistente: \`${PAIRS.length}\` pares`,
      `┃ 🔓 *Motor:* ${pn ? via : "Ningún bot tiene vínculo PN↔LID aún"}`,
      `┃ ⏱️ ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
      `╰─────────────────────`,
      ``,
      `╭─〔 📱 *IDENTIDAD* 〕`,
      `┃ 📱 ${pn ? `\`${pn}\`` : "`🔒 Oculto por privacidad de WhatsApp`"}`,
      `┃ ☎️ ${pn ? `\`${formattedPhone}\`` : "`—`"}`,
      `┃ 🔢 \`${pn ? pnJid(pn) : "No expuesto"}\``,
      `┃ 🆔 \`${lid ? lidJid(lid) : "No detectado"}\``,
      ...(pn ? [`┃ 🔗 https://wa.me/${pn}`] : []),
      `╰─────────────────────`,
    ];

    if (pn && country) {
      lines.push(
        ``,
        `╭─〔 🌍 *GEO* 〕`,
        `┃ 🏳️ ${country.info ? `${country.info.flag} ${country.info.name}` : "Desconocido"}`,
        `┃ 📞 ${country.info ? `+${country.info.code}` : "N/A"}`,
        `┃ 🔢 ${country.localNumber || "N/A"}`,
        `┃ 🕒 ${country.localTime}`,
        `╰─────────────────────`,
      );
    }

    const statusText = statusResult?.status ?? null;
    if (withBio && statusText) lines.push(``, `╭─〔 📝 *BIO* 〕`, `┃ ${String(statusText).slice(0, 300)}`, `╰─────────────────────`);
    if (ppUrl) lines.push(``, `🖼️ ${ppUrl}`);
    if (bizProfile?.description || bizProfile?.category) {
      lines.push(
        ``,
        `╭─〔 💼 *BUSINESS* 〕`,
        ...(bizProfile.category ? [`┃ 🏷️ ${bizProfile.category}`] : []),
        ...(bizProfile.description ? [`┃ 📝 ${String(bizProfile.description).slice(0, 200)}`] : []),
        `╰─────────────────────`,
      );
    }

    lines.push(
      ``,
      `╭─〔 👤 *PERFIL DEL OBJETIVO* 〕`,
      `┃ 🪪 Nombre: ${targetName}`,
      `┃ 🎖️ Rango global: ${targetRole}`,
      ...(targetParticipant ? [`┃ 👥 Rol en el grupo: ${targetParticipant.admin === "superadmin" ? "Creador" : targetParticipant.admin === "admin" ? "Administrador" : "Miembro"}`] : []),
      ...(targetDbUser?.level !== undefined ? [`┃ 📈 Nivel: ${targetDbUser.level}`] : []),
      `╰─────────────────────`,
    );

    lines.push(
      ``,
      `╭─〔 🧪 *MOTORES (${okCount} ok · ${missCount} sin dato · ${errCount} error · ${skipCount} skip)* 〕`,
      ...rows.map((r) => `┃ ${r.n}. ${ICONS[r.status]} ${r.label}${r.note ? ` — _${r.note}_` : ""}`),
      `╰─────────────────────`,
    );

    if (!pn) {
      const hardWallNote =
        matchedGroups.size === 0
          ? `🧱 *Hard Wall confirmado:* ese LID no aparece en ningún grupo de tus ${liveSockets.length} bots vivos ni en cachés previas.`
          : `🧱 *En grupo compartido (${matchedGroups.size}),* pero ningún bot es admin ahí o Meta omitió \`phone_number\`.`;
      lines.push(``, hardWallNote);
      if (watchArmed) {
        lines.push(`👂 *Escucha activa 5 min en los ${allSockets.length} bots:* apenas ese LID envíe un mensaje o reacción, te mando su número aquí.`);
      }
    }

    stopPendingFlush();
    if (pn) await react("✅").catch(() => undefined);
    else await react("⚠️").catch(() => undefined);

    const finalText = lines.filter(Boolean).join("\n");
    const mentions = [pn ? pnJid(pn) : "", lid ? lidJid(lid) : ""].filter(Boolean);

    if (progressKey && !progressOff) {
      try {
        await sockAny.sendMessage(from, { text: finalText, edit: progressKey });
        return;
      } catch {}
    }
    try {
      return await reply(finalText, { mentions });
    } catch {
      return await reply(finalText);
    }
  },
};
