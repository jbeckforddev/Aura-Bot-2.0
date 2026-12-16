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
const randomTag = (): string => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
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

const PERSIST_PATH = join(process.cwd(), "data", "lid_map.json");
const MAX_PAIRS = 25_000;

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
  if (!plausiblePn(p) || !plausibleLid(l)) return;
  if (p === l) return;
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
        const lidKey = raw.slice(0, -"_reverse".length);
        remember(value, lidKey, "archivo lid-mapping reverse");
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
  on("group-participants.update", async (u: any) => {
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
    for (const c of Array.isArray(list) ? list : [list]) harvestKey({ participant: c?.from, participantAlt: c?.fromAlt });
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

async function safeQuery(sock: any, node: any, ms = 8_000): Promise<any> {
  if (typeof sock?.query !== "function") throw new Error("query no disponible");
  return await (sock.query as any)(node, ms);
}

function collectScopedPairs(node: any, out: Array<{ pn: string; lid: string }>): void {
  if (!node) return;
  const attrs = node.attrs || {};
  const vals = [attrs.jid, attrs.lid, attrs.phone_number, attrs.phoneNumber, attrs.pn]
    .filter(Boolean)
    .map(String);
  const localLids: string[] = [];
  const localPns: string[] = [];
  for (const v of vals) {
    const k = splitJid(v);
    if (k.kind === "lid" || k.kind === "hosted.lid") localLids.push(digits(v));
    else if (k.kind === "pn" || k.kind === "hosted") localPns.push(digits(v));
  }
  for (const l of localLids) {
    for (const p of localPns) {
      if (plausibleLid(l) && plausiblePn(p)) {
        out.push({ pn: p, lid: l });
        remember(p, l, "atributo IQ");
      }
    }
  }
  const children = Array.isArray(node.content) ? node.content : [];
  for (const child of children) collectScopedPairs(child, out);
}

async function rawGroupQueryPair(sock: any, gjid: string, wantedLid: string): Promise<string | null> {
  try {
    const res = await safeQuery(
      sock,
      {
        tag: "iq",
        attrs: { id: randomTag(), type: "get", xmlns: "w:gp2", to: gjid },
        content: [{ tag: "query", attrs: {} }],
      },
      7_000,
    );
    const pairs: Array<{ pn: string; lid: string }> = [];
    collectScopedPairs(res, pairs);
    const hit = pairs.find((pair) => pair.lid === wantedLid);
    return hit ? hit.pn : null;
  } catch {
    return null;
  }
}

async function fastMultiSocketGroupScan(
  sockets: any[],
  target: { lid?: string | null; username?: string | null },
  currentGroup?: string,
  includeLiveFetch = false,
): Promise<{ pn: string; lid?: string | null; via: string } | null> {
  const wantedLid = digits(target.lid);
  const wantedUser = (target.username || "").toLowerCase();

  if (GROUP_METADATA_CACHE) {
    for (const [gjid, md] of GROUP_METADATA_CACHE.entries()) {
      harvestMetadata(md);
      if (wantedLid) {
        const cached = pnFor(wantedLid);
        if (cached) return { pn: cached, lid: wantedLid, via: `caché RAM grupo ${gjid.split("@")[0]}` };
      }
      if (wantedUser && Array.isArray((md as any)?.participants)) {
        const found = (md as any).participants.find(
          (p: any) => String(p?.username || "").toLowerCase() === wantedUser,
        );
        if (found) {
          const directPn = digits(found?.phoneNumber || found?.phone_number || found?.pn);
          const directLid = digits(found?.lid || (splitJid(String(found?.id)).kind === "lid" ? found?.id : ""));
          if (plausiblePn(directPn)) {
            return { pn: directPn, lid: plausibleLid(directLid) ? directLid : wantedLid || null, via: `caché RAM grupo ${gjid.split("@")[0]}` };
          }
        }
      }
    }
  }

  if (!includeLiveFetch) return null;

  const liveSockets = sockets.filter(isSocketAlive).slice(0, 6);
  const settled = await Promise.allSettled(
    liveSockets.map(async (s) => {
      if (currentGroup?.endsWith("@g.us") && typeof s.groupMetadata === "function") {
        try {
          const md = await Promise.race([
            s.groupMetadata(currentGroup),
            new Promise<null>((_, rej) => setTimeout(() => rej(new Error("timeout")), 5_500)),
          ]);
          if (md) {
            harvestMetadata(md);
            if (wantedLid) {
              const found = pnFor(wantedLid);
              if (found) return { pn: found, lid: wantedLid, via: `grupo actual (${digits(s.user?.id)})` };
            }
          }
        } catch {}
      }

      if (typeof s.groupFetchAllParticipating === "function") {
        try {
          const all = await Promise.race([
            s.groupFetchAllParticipating(),
            new Promise<null>((_, rej) => setTimeout(() => rej(new Error("timeout")), 7_000)),
          ]);
          if (all && typeof all === "object") {
            for (const [gjid, md] of Object.entries(all)) {
              harvestMetadata(md);
              if (wantedLid) {
                const found = pnFor(wantedLid);
                if (found) return { pn: found, lid: wantedLid, via: `barrido subbot grupo ${gjid.split("@")[0]}` };
              }
            }
          }
        } catch {}
      }

      if (currentGroup?.endsWith("@g.us") && wantedLid) {
        const rawPn = await rawGroupQueryPair(s, currentGroup, wantedLid);
        if (rawPn) return { pn: rawPn, lid: wantedLid, via: `w:gp2 grupo ${currentGroup.split("@")[0]}` };
      }

      return null;
    }),
  );

  for (const res of settled) {
    if (res.status === "fulfilled" && res.value) return res.value;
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
  description: "Resuelve el número real detrás de un LID usando mapa persistente, bot + subbots, cachés RAM/disco y red en paralelo.",
  groupOnly: false,
  async run(ctx: CommandContext) {
    const { reply, react, db, msg, args, groupMeta, sock, from } = ctx;
    const dbAny: any = db;
    const sockAny: any = sock;
    const startedAt = Date.now();

    attachLidHarvesters(sockAny);
    const allSockets = collectAllSockets(sockAny);

    const contextInfo: any =
      msg.message?.extendedTextMessage?.contextInfo ||
      msg.message?.imageMessage?.contextInfo ||
      msg.message?.videoMessage?.contextInfo ||
      msg.message?.documentMessage?.contextInfo ||
      msg.message?.audioMessage?.contextInfo ||
      msg.message?.stickerMessage?.contextInfo;

    const flags = (args || []).filter((a) => String(a).startsWith("-")).map((f) => String(f).toLowerCase());
    const force = flags.some((f) => ["--forcar", "-f", "--force", "--forzar"].includes(f));
    const deep = flags.some((f) => ["--profundo", "-p", "--deep"].includes(f)) || force;
    const askPhone = flags.some((f) => ["--pedir", "--ask"].includes(f));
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
          `• \`lid --forcar 136765381812392@lid\` *(barrido en todos los subbots + escucha 5 min)*\n` +
          `• \`lid --diag\` *(probar IQ del socket)*`,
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
      ms = 9_000,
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

    const runParallel = async (
      list: Array<[string, () => Promise<{ pn?: string | null; lid?: string | null; via: string } | null>, number?]>,
    ): Promise<void> => {
      await Promise.allSettled(list.map(([label, fn, ms]) => tryEngine(label, fn, ms)));
    };

    await tryEngine("contexto del mensaje", async () => {
      const candidates = [
        contextInfo?.participantAlt,
        contextInfo?.remoteJidAlt,
        (msg as any)?.key?.remoteJidAlt,
        (msg as any)?.key?.participantAlt,
        (msg as any)?.key?.senderPn,
        (msg as any)?.key?.participantPn,
      ]
        .filter(Boolean)
        .map(String);
      for (const candidate of candidates) {
        const k = splitJid(candidate);
        if ((k.kind === "pn" || k.kind === "hosted") && plausiblePn(k.user)) {
          return { pn: k.user, lid: lid || (inputIsLid ? inputId : null), via: "contextInfo alt" };
        }
        if ((k.kind === "lid" || k.kind === "hosted.lid") && plausibleLid(k.user)) {
          return { pn: null, lid: k.user, via: "contextInfo alt" };
        }
      }
      return null;
    }, 3_000);

    await tryEngine("mapa persistente y archivos lid-mapping", async () => {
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
    }, 5_000);

    await tryEngine("AuraDB", async () => {
      if (typeof dbAny?.getUser !== "function") return null;
      const record =
        (pn && dbAny.getUser(pnJid(pn))) ||
        (lid && dbAny.getUser(lidJid(lid))) ||
        dbAny.getUser(rawInput);
      if (!record) return null;
      const recLid = digits(record.lid || record.lidJid || record.data?.lid);
      const recPn = digits(
        record.phone_number ||
          record.phoneNumber ||
          record.number ||
          record.pn ||
          (String(record.jid || "").endsWith("@s.whatsapp.net") ? record.jid : ""),
      );
      if (plausiblePn(recPn) || plausibleLid(recLid)) {
        return {
          pn: plausiblePn(recPn) ? recPn : null,
          lid: plausibleLid(recLid) ? recLid : lid,
          via: "AuraDB",
        };
      }
      return null;
    }, 4_000);

    await tryEngine(`authState + Signal (${allSockets.length} bots)`, async () => {
      for (const s of allSockets) {
        try {
          const store = s?.authState?.keys;
          if (store?.get) {
            if (lid) {
              const got = await store.get("lid-mapping", [`${lid}_reverse`, lid]);
              const rev = digits(got?.[`${lid}_reverse`]);
              const fwd = digits(got?.[lid]);
              if (plausiblePn(rev)) return { pn: rev, lid, via: "authState reverse" };
              if (plausiblePn(fwd) && fwd !== lid) return { pn: fwd, lid, via: "authState direct" };
            }
            if (pn) {
              const got = await store.get("lid-mapping", [pn, `${pn}_reverse`]);
              const direct = digits(got?.[pn]);
              const rev = digits(got?.[`${pn}_reverse`]);
              if (plausibleLid(direct)) return { pn, lid: direct, via: "authState direct" };
              if (plausibleLid(rev)) return { pn, lid: rev, via: "authState reverse" };
            }
          }
          const repo = s?.signalRepository?.lidMapping;
          if (repo) {
            if (lid) {
              if (typeof repo.getPNForLID === "function") {
                const value = digits(await repo.getPNForLID(lidJid(lid)));
                if (plausiblePn(value)) return { pn: value, lid, via: "Signal getPNForLID" };
              }
              if (typeof repo.getPNsForLIDs === "function") {
                const list = await repo.getPNsForLIDs([lidJid(lid)]);
                const first = digits(Array.isArray(list) ? list[0] : list?.[0]);
                if (plausiblePn(first)) return { pn: first, lid, via: "Signal getPNsForLIDs" };
              }
            }
            if (pn) {
              if (typeof repo.getLIDForPN === "function") {
                const value = digits(await repo.getLIDForPN(pnJid(pn)));
                if (plausibleLid(value)) return { pn, lid: value, via: "Signal getLIDForPN" };
              }
              if (typeof repo.getLIDsForPNs === "function") {
                const list = await repo.getLIDsForPNs([pnJid(pn)]);
                const first = digits(Array.isArray(list) ? list[0] : list?.[0]);
                if (plausibleLid(first)) return { pn, lid: first, via: "Signal getLIDsForPNs" };
              }
            }
          }
        } catch {}
      }
      return null;
    }, 6_000);

    await tryEngine("caché de grupos y contactos (RAM)", async () => {
      if (groupMeta) harvestMetadata(groupMeta);
      for (const s of allSockets) {
        const store = s?.store;
        if (!store) continue;
        harvestContacts(store.contacts);
        for (const chat of Object.values(store.chats || {})) harvestContacts([chat]);
      }
      const ramHit = await fastMultiSocketGroupScan(
        allSockets,
        { lid, username: cleanUsername },
        from,
        false,
      );
      if (ramHit) return ramHit;
      if (lid) {
        const found = pnFor(lid);
        if (found) return { pn: found, lid, via: "caché de contactos/grupos" };
      }
      if (pn) {
        const found = lidFor(pn);
        if (found) return { pn, lid: found, via: "caché de contactos/grupos" };
      }
      return null;
    }, 4_000);

    if (!pn || !lid) {
      await runParallel([
        ["ping de socket", async () => {
          if (!diag || typeof sockAny?.query !== "function") return null;
          const t0 = Date.now();
          await safeQuery(
            sockAny,
            {
              tag: "iq",
              attrs: { id: randomTag(), to: "s.whatsapp.net", type: "get", xmlns: "w:p" },
              content: [{ tag: "ping", attrs: {} }],
            },
            7_000,
          );
          return { pn: null, lid: null, via: `ping OK ${Date.now() - t0}ms` };
        }, 8_000],

        ["barrido vivo de grupos (bot + subbots)", async () => {
          if (!lid && !cleanUsername) return null;
          return await fastMultiSocketGroupScan(
            allSockets,
            { lid, username: cleanUsername },
            from,
            true,
          );
        }, 9_500],

        ["USync IQ (s.whatsapp.net)", async () => {
          if (!lid && !pn) return null;
          const targetJid = lid ? lidJid(lid) : pnJid(pn!);
          const res = await safeQuery(
            sockAny,
            {
              tag: "iq",
              attrs: { id: randomTag(), type: "get", xmlns: "usync", to: "s.whatsapp.net" },
              content: [
                {
                  tag: "usync",
                  attrs: { context: "interactive", sid: randomTag(), mode: "query", last: "true", index: "0" },
                  content: [
                    { tag: "query", attrs: {}, content: [{ tag: "lid", attrs: {} }, { tag: "contact", attrs: {} }, { tag: "device", attrs: {} }] },
                    {
                      tag: "list",
                      attrs: {},
                      content: [{ tag: "user", attrs: { jid: targetJid } }],
                    },
                  ],
                },
              ],
            },
            8_000,
          );
          const pairs: Array<{ pn: string; lid: string }> = [];
          collectScopedPairs(res, pairs);
          if (lid) {
            const hit = pairs.find((pair) => pair.lid === lid);
            if (hit) return { pn: hit.pn, lid, via: "USync IQ" };
          }
          if (pn) {
            const hit = pairs.find((pair) => pair.pn === pn);
            if (hit) return { pn, lid: hit.lid, via: "USync IQ" };
          }
          return null;
        }, 9_000],

        ["USync dispositivos", async () => {
          if (!lid || typeof sockAny?.getUSyncDevices !== "function") return null;
          const devices = await sockAny.getUSyncDevices([lidJid(lid)], false, true);
          for (const device of devices || []) {
            const k = splitJid(String(device?.userJid || device?.jid || ""));
            if (k.kind === "pn" && plausiblePn(k.user)) return { pn: k.user, lid, via: "USync getUSyncDevices" };
          }
          return null;
        }, 9_000],

        ["onWhatsApp", async () => {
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
        }, 8_500],

        ["perfil business (wid)", async () => {
          if (!lid || typeof sockAny?.getBusinessProfile !== "function") return null;
          const profile = await sockAny.getBusinessProfile(lidJid(lid));
          const k = splitJid(String(profile?.wid || profile?.jid || ""));
          return k.kind === "pn" && plausiblePn(k.user) ? { pn: k.user, lid, via: "getBusinessProfile wid" } : null;
        }, 8_500],

        ["fetchStatus", async () => {
          if (!lid || typeof sockAny?.fetchStatus !== "function") return null;
          const status = await sockAny.fetchStatus(lidJid(lid));
          for (const value of [status?.id, status?.jid, status?.participant]) {
            if (!value) continue;
            const k = splitJid(String(value));
            if (k.kind === "pn" && plausiblePn(k.user)) return { pn: k.user, lid, via: "fetchStatus" };
          }
          return null;
        }, 8_500],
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
    if (!pn && (force || deep) && (lid || inputId)) {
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

      if (askPhone) {
        await tryEngine("PhoneNumberShare (--pedir)", async () => {
          const sent = await sockAny.sendMessage(lid ? lidJid(lid) : rawInput, { text: "👋", requestPhoneNumber: true });
          const k = splitJid(String(sent?.key?.remoteJidAlt || ""));
          return k.kind === "pn" && plausiblePn(k.user) ? { pn: k.user, lid, via: "requestPhoneNumber" } : null;
        }, 12_000);
      }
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

    let groupParticipantData: any = null;
    if (Array.isArray(groupMeta?.participants)) {
      groupParticipantData =
        groupMeta.participants.find((p: any) => {
          const id = digits(p?.id);
          const pLid = digits(p?.lid);
          const uname = String(p?.username || "").toLowerCase();
          return (
            (lid && (id === digits(lid) || pLid === digits(lid))) ||
            (pn && id === digits(pn)) ||
            (cleanUsername && uname === cleanUsername.toLowerCase())
          );
        }) || null;
    }

    let groupRole = "—";
    if (groupParticipantData) {
      if (groupParticipantData.admin === "superadmin") groupRole = "👑 Creador";
      else if (groupParticipantData.admin === "admin") groupRole = "🛡️ Administrador";
      else groupRole = "👤 Miembro";
    }

    let isMuted = false;
    if (from?.endsWith("@g.us") && typeof dbAny?.getGroup === "function") {
      try {
        const gData = dbAny.getGroup(from);
        if (Array.isArray(gData?.mutedUsers)) {
          isMuted = Boolean((pn && gData.mutedUsers.includes(pnJid(pn))) || (lid && gData.mutedUsers.includes(lidJid(lid))));
        }
      } catch {}
    }

    let botRecord: any = null;
    if (typeof dbAny?.getBot === "function" && pn) {
      try {
        botRecord = dbAny.getBot(pnJid(pn));
      } catch {}
    }

    let dbUserRecord: any = null;
    if (typeof dbAny?.getUser === "function") {
      try {
        dbUserRecord = (pn && dbAny.getUser(pnJid(pn))) || (lid && dbAny.getUser(lidJid(lid))) || dbAny.getUser(rawInput);
      } catch {}
    }

    const pushName =
      dbUserRecord?.pushName ||
      dbUserRecord?.username ||
      groupParticipantData?.name ||
      groupParticipantData?.notify ||
      (contextInfo?.participant === rawInput ? msg.pushName : null) ||
      "No registrado";

    const country = pn ? detectCountry(pn) : null;
    const formattedPhone = pn && country ? formatInternationalPhone(pn, country.info?.code) : "";

    const okCount = rows.filter((r) => r.status === "ok").length;
    const missCount = rows.filter((r) => r.status === "miss").length;
    const errCount = rows.filter((r) => r.status === "err").length;
    const skipCount = rows.filter((r) => r.status === "skip").length;
    const networkDown = errCount >= 3 && okCount === 0;

    const lines: string[] = [
      `${pn ? "✅" : "🔒"} *${fytBold(pn ? "NÚMERO RESUELTO" : "LID SIN VÍNCULO EXPUESTO")}*`,
      ``,
      `╭─〔 🛰️ *RASTREO* 〕`,
      `┃ 📥 \`${rawInput}\``,
      ...(cleanUsername ? [`┃ 👤 \`@${cleanUsername}\``] : []),
      `┃ 🧩 \`${input.server || "sin servidor"}\``,
      `┃ 🎯 ${origin}`,
      `┃ 🔓 *Motor:* ${pn ? via : "Ningún bot/subbot tiene aún este par PN↔LID"}`,
      `┃ ⏱️ ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
      `╰─────────────────────`,
      ``,
      `╭─〔 📱 *IDENTIDAD* 〕`,
      `┃ 👤 ${pushName}`,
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

    lines.push(
      ``,
      `╭─〔 🗂️ *LOCAL* 〕`,
      `┃ 🧾 ${dbUserRecord ? "✅ Registrado" : "❌ No"}`,
      `┃ 🎭 ${groupRole}`,
      `┃ 🔇 ${isMuted ? "✅ Sí" : "❌ No"}`,
      `┃ 🤖 ${botRecord ? "✅ Sí" : "❌ No"}`,
      `┃ 🧠 Mapa persistente: \`${PAIRS.length}\` pares`,
      `╰─────────────────────`,
    );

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
      `╭─〔 🧪 *MOTORES* 〕`,
      `┃ ✅ ${okCount} · ➖ ${missCount} · ⚠️ ${errCount} · ⏭️ ${skipCount}`,
      `┃`,
      ...rows.map((r) => `┃ ${r.n}. ${ICONS[r.status]} ${r.label}${r.note ? ` — _${r.note}_` : ""}`),
      `╰─────────────────────`,
    );

    if (networkDown) {
      lines.push(
        ``,
        `🚨 *La red IQ del socket está inestable:* ${errCount} motores dieron timeout. Los motores locales siguen operando.`,
      );
    }

    if (!pn) {
      lines.push(
        ``,
        `ℹ️ *Límite real de Meta:* WhatsApp bloquea consultas inversas \`LID → número\` si el usuario no compartió su teléfono con tu sesión.`,
      );
      if (watchArmed) {
        lines.push(`👂 *Escucha activa 5 min:* apenas ese LID escriba o reaccione en cualquier grupo de tus bots/subbots, te mando su número aquí.`);
      } else {
        lines.push(`💡 Usa \`lid --forcar ${lid ? lidJid(lid) : rawInput}\` para activar la escucha en vivo en todos tus bots.`);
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
