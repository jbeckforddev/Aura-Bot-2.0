import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { CommandContext } from "../../types/index.d.ts";
import { fytBold } from "../../core/socketText.ts";
import { t } from "../../src/langs/index.ts";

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

/* ─────────────────────────── JID utils ─────────────────────────── */

type Kind = "pn" | "lid" | "hosted" | "hosted.lid" | "group" | "newsletter" | "unknown";

const digits = (v?: string | null): string => String(v ?? "").replace(/\D/g, "");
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
  return d.length >= 10 && d.length <= 13;
};
const plausibleLid = (v: string): boolean => {
  const d = digits(v);
  return d.length >= 13 && d.length <= 17;
};

/* ─────────────────────────── caché ─────────────────────────── */

interface Pair {
  pn: string;
  lid: string;
  via: string;
  at: number;
}

const MAX_PAIRS = 8000;
const PAIRS: Pair[] = [];
const BY_PN = new Map<string, string>();
const BY_LID = new Map<string, string>();

function remember(pn?: string | null, lid?: string | null, via = "desconocido"): void {
  const p = digits(pn);
  const l = digits(lid);
  if (!plausiblePn(p) || !plausibleLid(l)) return;
  if (BY_LID.get(l) === p) return;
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
}

const pnFor = (lid: string): string | null => BY_LID.get(digits(lid)) ?? null;
const lidFor = (pn: string): string | null => BY_PN.get(digits(pn)) ?? null;

/* ─────────────────────────── archivos de sesión ─────────────────────────── */

const AUTH_CANDIDATES = [
  "session", "sessions", "auth", "auth_info", "auth_info_baileys", "baileys_auth_info",
  "data/session", "db/session", "storage/session", "store/session", "whatsapp/session", "sessao",
];

let authDirsCache: string[] | null = null;
let authLoaded = false;

function authDirs(): string[] {
  if (authDirsCache) return authDirsCache;
  const found: string[] = [];
  const env = process.env.SESSION_DIR || process.env.AUTH_DIR || process.env.AUTH_FOLDER;
  if (env) {
    try {
      if (existsSync(env)) found.push(env);
    } catch {}
  }
  for (const candidate of AUTH_CANDIDATES) {
    try {
      if (existsSync(candidate)) found.push(candidate);
    } catch {}
  }
  try {
    for (const entry of readdirSync(process.cwd(), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      try {
        if (existsSync(join(entry.name, "creds.json"))) found.push(entry.name);
      } catch {}
    }
  } catch {}
  authDirsCache = [...new Set(found)];
  return authDirsCache;
}

function loadAuthPairs(): number {
  if (authLoaded) return 0;
  authLoaded = true;
  let count = 0;
  for (const dir of authDirs()) {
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
      if (raw.endsWith("_reverse")) remember(value, raw.slice(0, -"_reverse".length), "archivo lid-mapping");
      else remember(value, raw, "archivo lid-mapping");
      if (PAIRS.length > before) count++;
    }
  }
  return count;
}

/* ─────────────────────────── watchers ─────────────────────────── */

interface Watcher {
  keys: Set<string>;
  cb: (hit: { pn: string; lid?: string; via: string }) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

const WATCHERS: Watcher[] = [];

function armWatcher(keys: string[], cb: Watcher["cb"]): Watcher {
  const watcher: Watcher = { keys: new Set(keys.map(digits).filter(Boolean)), cb, timer: null };
  WATCHERS.push(watcher);
  watcher.timer = setTimeout(() => {
    const i = WATCHERS.indexOf(watcher);
    if (i >= 0) WATCHERS.splice(i, 1);
  }, 180_000);
  return watcher;
}

function fireWatchers(pn?: string | null, lid?: string | null, via = ""): void {
  const p = digits(pn);
  const l = digits(lid);
  if (!plausiblePn(p)) return;
  for (const watcher of [...WATCHERS]) {
    const match = (p && watcher.keys.has(p)) || (l && watcher.keys.has(l));
    if (!match) continue;
    try {
      watcher.cb({ pn: p, lid: l || undefined, via });
    } catch {}
  }
}

/* ─────────────────────────── cosechadores ─────────────────────────── */

const HOOKED = new WeakSet<object>();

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
        remember(pn, l, gjid ? `metadatos del grupo ${gjid.split("@")[0]}` : "metadatos de grupo");
        fireWatchers(pn, l, "metadatos de grupo");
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
  if (remote.kind === "lid" && remoteAlt.kind === "pn" && plausiblePn(remoteAlt.user)) {
    remember(remoteAlt.user, remote.user, "remoteJidAlt");
    fireWatchers(remoteAlt.user, remote.user, "remoteJidAlt");
  }
  if (remote.kind === "pn" && remoteAlt.kind === "lid" && plausibleLid(remoteAlt.user)) {
    remember(remote.user, remoteAlt.user, "remoteJidAlt");
    fireWatchers(remote.user, remoteAlt.user, "remoteJidAlt");
  }
  const part = splitJid(String(key.participant || ""));
  const partAlt = splitJid(String(key.participantAlt || ""));
  if (part.kind === "lid" && partAlt.kind === "pn" && plausiblePn(partAlt.user)) {
    remember(partAlt.user, part.user, "participantAlt");
    fireWatchers(partAlt.user, part.user, "participantAlt");
  }
  if (part.kind === "pn" && partAlt.kind === "lid" && plausibleLid(partAlt.user)) {
    remember(part.user, partAlt.user, "participantAlt");
    fireWatchers(part.user, partAlt.user, "participantAlt");
  }
  const senderPn = digits(key.senderPn);
  const senderLid = digits(key.senderLid);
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
    const lid = digits(m?.lid);
    const pn = digits(m?.pn);
    if (plausibleLid(lid) && plausiblePn(pn)) {
      remember(pn, lid, "evento lid-mapping.update");
      fireWatchers(pn, lid, "evento lid-mapping.update");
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
      harvestMetadata(await sock.groupMetadata(gjid));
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

/* ─────────────────────────── IQ con reintento ─────────────────────────── */

async function safeQuery(sock: any, node: any, ms = 25_000): Promise<any> {
  if (typeof sock?.query !== "function") throw new Error("query no disponible");
  let lastError: any = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await (sock.query as any)(node, ms);
    } catch (err) {
      lastError = err;
      await new Promise((r) => setTimeout(r, 350));
    }
  }
  throw lastError ?? new Error("query falló");
}

function collectNodePairs(node: any, out: { lids: string[]; pns: string[] }): void {
  if (!node) return;
  const attrs = node.attrs || {};
  for (const value of [attrs.jid, attrs.lid, attrs.phone_number, attrs.phoneNumber, attrs.pn]) {
    if (!value) continue;
    const k = splitJid(String(value));
    if (k.kind === "lid") out.lids.push(digits(value));
    else if (k.kind === "pn") out.pns.push(digits(value));
  }
  for (const child of node.content || []) collectNodePairs(child, out);
}

async function rawGroupQuery(sock: any, gjid: string): Promise<{ lids: string[]; pns: string[] }> {
  const empty = { lids: [] as string[], pns: [] as string[] };
  try {
    const res = await safeQuery(sock, {
      tag: "iq",
      attrs: { id: randomTag(), type: "get", xmlns: "w:gp2", to: gjid },
      content: [{ tag: "query", attrs: {} }],
    }, 20_000);
    const out = { lids: [] as string[], pns: [] as string[] };
    collectNodePairs(res, out);
    return out;
  } catch {
    return empty;
  }
}

const MAX_GROUPS = 12;

async function groupScan(
  sock: any,
  target: { lid?: string | null; username?: string | null },
  currentGroup?: string
): Promise<{ pn: string; via: string } | null> {
  const wantedLid = digits(target.lid);
  const wantedUser = (target.username || "").toLowerCase();
  const groups: string[] = [];
  if (currentGroup?.endsWith("@g.us")) groups.push(currentGroup);

  try {
    if (typeof sock?.groupFetchAllParticipating === "function") {
      const all = await sock.groupFetchAllParticipating();
      for (const gjid of Object.keys(all || {})) {
        if (!groups.includes(gjid)) groups.push(gjid);
        if (groups.length >= MAX_GROUPS) break;
      }
    }
  } catch {}
  if (!groups.length) return null;

  for (const gjid of groups) {
    let md: any = null;
    try {
      md = await sock.groupMetadata(gjid);
      harvestMetadata(md);
    } catch {
      continue;
    }
    let touched = false;
    for (const p of Array.isArray(md?.participants) ? md.participants : []) {
      const pLid = digits(p?.lid || (splitJid(String(p?.id)).kind === "lid" ? p?.id : ""));
      const pUser = String(p?.username || "").toLowerCase();
      const hitLid = wantedLid && pLid && digits(pLid) === wantedLid;
      const hitUser = wantedUser && pUser && pUser === wantedUser;
      if (!hitLid && !hitUser) continue;
      touched = true;
      const directPn = digits(p?.phoneNumber || p?.phone_number || p?.pn);
      if (plausiblePn(directPn)) return { pn: directPn, via: `participante del grupo ${gjid.split("@")[0]}` };
      if (pLid) {
        const cached = pnFor(pLid);
        if (cached) return { pn: cached, via: `caché del grupo ${gjid.split("@")[0]}` };
      }
    }
    if (touched && wantedLid) {
      const raw = await rawGroupQuery(sock, gjid);
      if (raw.lids.some((l) => digits(l) === wantedLid)) {
        const pn = raw.pns.find((p) => plausiblePn(p));
        if (pn) return { pn: digits(pn), via: `atributo crudo del grupo ${gjid.split("@")[0]}` };
      }
    }
  }
  return null;
}

/* ─────────────────────────── progreso ─────────────────────────── */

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
  description: "Resuelve el número real detrás de un LID: local primero, red en paralelo, progreso en vivo.",
  groupOnly: false,
  async run(ctx: CommandContext) {
    const { reply, react, db, msg, args, groupMeta, sock, from } = ctx;
    const dbAny: any = db;
    const sockAny: any = sock;
    const startedAt = Date.now();

    installHooks(sockAny);

    const contextInfo: any =
      msg.message?.extendedTextMessage?.contextInfo ||
      msg.message?.imageMessage?.contextInfo ||
      msg.message?.videoMessage?.contextInfo ||
      msg.message?.documentMessage?.contextInfo ||
      msg.message?.audioMessage?.contextInfo ||
      msg.message?.stickerMessage?.contextInfo;

    const flags = (args || []).filter((a) => String(a).startsWith("-"));
    const force = flags.some((f) => ["--forcar", "-f", "--force"].includes(String(f)));
    const deep = flags.some((f) => ["--profundo", "-p", "--deep"].includes(String(f))) || force;
    const diag = flags.some((f) => ["--diag", "-d"].includes(String(f)));
    const withBio = flags.some((f) => ["--bio", "-b"].includes(String(f)));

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
      return reply(`🔎 *${fytBold("USO")}*\n\n${needTarget}\n\n\`lid --forcar 123456789012345@lid\`\n\`lid --diag\``);
    }

    await react("🔎").catch(() => undefined);

    const input = splitJid(rawInput);
    const username = input.user && !isNumeric(input.user) ? input.user : "";
    const inputId = digits(input.user);
    const inputIsLid = input.kind === "lid" || input.kind === "hosted.lid";
    const inputIsPn = input.kind === "pn" || input.kind === "hosted";

    let lid: string | null = inputIsLid && inputId ? inputId : null;
    let pn: string | null = inputIsPn && plausiblePn(inputId) ? inputId : null;
    let via = "entrada directa";

    /* ── progreso ── */
    const rows: EngineRow[] = [];
    let progressKey: any = null;
    let progressOff = false;
    let lastFlush = 0;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;

    const header = `🔎 *${fytBold("RESOLVIENDO LID")}*\n📥 \`${rawInput}\`${username ? `\n👤 \`${username}\`` : ""}`;

    const render = (): string => {
      const body = rows
        .map((r) => `${r.n}. ${ICONS[r.status]} ${r.label}${r.note ? ` — _${r.note}_` : ""}`)
        .join("\n");
      return `${header}\n\n${body || "_iniciando…_"}\n\n⏱️ ${((Date.now() - startedAt) / 1000).toFixed(1)}s`;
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
        }
        return;
      }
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

    const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> =>
      Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`timeout ${ms}ms`)), ms))]);

    const tryEngine = async (
      label: string,
      fn: () => Promise<{ pn?: string | null; lid?: string | null; via: string } | null>,
      ms = 25_000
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
      list: Array<[string, () => Promise<{ pn?: string | null; lid?: string | null; via: string } | null>, number?]>
    ): Promise<void> => {
      await Promise.allSettled(list.map(([label, fn, ms]) => tryEngine(label, fn, ms)));
    };

    /* ══════════ FASE 1 · LOCAL (sin red) ══════════ */

    await tryEngine("archivos lid-mapping de sesión", async () => {
      const loaded = loadAuthPairs();
      if (lid) {
        const found = pnFor(lid);
        if (found) return { pn: found, lid, via: "archivo lid-mapping en disco" };
      }
      if (pn) {
        const found = lidFor(pn);
        if (found) return { pn, lid: found, via: "archivo lid-mapping en disco" };
      }
      return loaded ? null : null;
    }, 8000);

    if (username) {
      await tryEngine("usuario → participante local", async () => {
        if (!Array.isArray(groupMeta?.participants)) return null;
        const found = groupMeta.participants.find(
          (p: any) => String(p?.username || "").toLowerCase() === username.toLowerCase()
        );
        if (!found) return null;
        const foundLid = digits(found?.lid || (splitJid(String(found?.id)).kind === "lid" ? found?.id : ""));
        const foundPn = digits(found?.phoneNumber || found?.phone_number || found?.pn);
        if (!plausibleLid(foundLid) && !plausiblePn(foundPn)) return null;
        return { pn: foundPn || null, lid: foundLid || null, via: "usuario en el grupo actual" };
      }, 4000);
    }

    await tryEngine("contexto del mensaje", async () => {
      const candidates = [
        contextInfo?.participantAlt,
        contextInfo?.remoteJidAlt,
        (msg as any)?.key?.remoteJidAlt,
        (msg as any)?.key?.participantAlt,
      ]
        .filter(Boolean)
        .map(String);
      for (const candidate of candidates) {
        const k = splitJid(candidate);
        if (k.kind === "pn" && plausiblePn(k.user)) return { pn: k.user, lid: lid || inputId || null, via: "contextInfo alt" };
        if (k.kind === "lid" && plausibleLid(k.user)) return { pn: null, lid: k.user, via: "contextInfo alt" };
      }
      return null;
    }, 4000);

    await tryEngine("caché en memoria", async () => {
      if (lid) {
        const found = pnFor(lid);
        if (found) return { pn: found, lid, via: "caché en memoria" };
      }
      if (pn) {
        const found = lidFor(pn);
        if (found) return { pn, lid: found, via: "caché en memoria" };
      }
      return null;
    }, 3000);

    await tryEngine("volcado de authState", async () => {
      const store = sockAny?.authState?.keys;
      if (!store?.get) return null;
      if (lid) {
        const got = await store.get("lid-mapping", [lid, `${lid}_reverse`]);
        const forward = digits(got?.[lid]);
        const reverse = digits(got?.[`${lid}_reverse`]);
        if (plausiblePn(forward)) return { pn: forward, lid, via: "authState lid-mapping" };
        if (plausiblePn(reverse)) return { pn: reverse, lid, via: "authState lid-mapping reverse" };
      }
      if (pn) {
        const got = await store.get("lid-mapping", [`${pn}_reverse`]);
        const value = digits(got?.[`${pn}_reverse`]);
        if (plausibleLid(value)) return { pn, lid: value, via: "authState lid-mapping reverse" };
      }
      return null;
    }, 6000);

    await tryEngine("AuraDB", async () => {
      if (typeof dbAny?.getUser !== "function") return null;
      const record =
        (pn && dbAny.getUser(pnJid(pn))) ||
        (lid && dbAny.getUser(lidJid(lid))) ||
        dbAny.getUser(rawInput);
      const recLid = digits(record?.lid || record?.lidJid);
      const recPn = digits(record?.phoneNumber || record?.number || record?.pn);
      if (plausiblePn(recPn)) return { pn: recPn, lid: plausibleLid(recLid) ? recLid : lid, via: "AuraDB" };
      return null;
    }, 5000);

    await tryEngine("repositorio Signal", async () => {
      const repo = sockAny?.signalRepository?.lidMapping;
      if (!repo) return null;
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
      if (pn && typeof repo.getLIDsForPNs === "function") {
        try {
          const list = await repo.getLIDsForPNs([pnJid(pn)], { useUSync: false } as any);
          const first = digits(Array.isArray(list) ? list[0] : list?.[0]);
          if (plausibleLid(first)) return { pn, lid: first, via: "Signal getLIDsForPNs" };
        } catch {}
      }
      return null;
    }, 8000);

    await tryEngine("almacén de contactos", async () => {
      const store = sockAny?.store;
      if (!store) return null;
      harvestContacts(store.contacts);
      for (const chat of Object.values(store.chats || {})) harvestContacts([chat]);
      if (lid) {
        const found = pnFor(lid);
        if (found) return { pn: found, lid, via: "almacén de contactos" };
      }
      return null;
    }, 6000);

    await tryEngine("metadatos del grupo actual", async () => {
      if (groupMeta) harvestMetadata(groupMeta);
      if (lid) {
        const cached = pnFor(lid);
        if (cached) return { pn: cached, lid, via: "metadatos del grupo actual" };
      }
      if (from?.endsWith("@g.us") && (lid || username)) {
        const scan = await groupScan(sockAny, { lid, username }, from);
        if (scan) return { pn: scan.pn, lid: lid || null, via: scan.via };
      }
      return null;
    }, 22_000);

    /* ══════════ FASE 2 · RED EN PARALELO ══════════ */

    if (!pn || !lid) {
      await runParallel([
        ["ping de socket", async () => {
          if (!diag || typeof sockAny?.query !== "function") return null;
          const t0 = Date.now();
          await safeQuery(sockAny, {
            tag: "iq",
            attrs: { id: randomTag(), to: "s.whatsapp.net", type: "get", xmlns: "w:p" },
            content: [{ tag: "ping", attrs: {} }],
          }, 15_000);
          return { pn: null, lid: null, via: `ping OK ${Date.now() - t0}ms` };
        }, 18_000],

        ["USync crudo (lid)", async () => {
          if (!lid) return null;
          const res = await safeQuery(sockAny, {
            tag: "iq",
            attrs: { id: randomTag(), type: "get", xmlns: "usync", to: "@s.whatsapp.net" },
            content: [
              {
                tag: "usync",
                attrs: { context: "message", sid: randomTag(), mode: "query", last: "true", index: "0" },
                content: [
                  { tag: "query", attrs: {}, content: [{ tag: "lid", attrs: {} }, { tag: "contact", attrs: {} }, { tag: "device", attrs: {} }] },
                  {
                    tag: "list",
                    attrs: {},
                    content: [
                      {
                        tag: "user",
                        attrs: { jid: lidJid(lid) },
                        content: [{ tag: "lid", attrs: {} }, { tag: "contact", attrs: {} }, { tag: "device", attrs: {} }],
                      },
                    ],
                  },
                ],
              },
            ],
          }, 25_000);
          const out = { lids: [] as string[], pns: [] as string[] };
          collectNodePairs(res, out);
          const found = out.pns.find((p) => plausiblePn(p));
          return found ? { pn: digits(found), lid, via: "USync lid crudo" } : null;
        }, 30_000],

        ["USync dispositivos", async () => {
          if (!lid || typeof sockAny?.getUSyncDevices !== "function") return null;
          const devices = await sockAny.getUSyncDevices([lidJid(lid)], false, true);
          for (const device of devices || []) {
            const k = splitJid(String(device?.userJid || device?.jid || ""));
            if (k.kind === "pn" && plausiblePn(k.user)) return { pn: k.user, lid, via: "USync getUSyncDevices" };
          }
          return null;
        }, 30_000],

        ["onWhatsApp (LID)", async () => {
          if (!lid || typeof sockAny?.onWhatsApp !== "function") return null;
          for (const target of [lidJid(lid), digits(lid), `${digits(lid)}@s.whatsapp.net`]) {
            try {
              const res = await sockAny.onWhatsApp(target);
              const first = Array.isArray(res) ? res[0] : null;
              const k = splitJid(String(first?.jid || ""));
              if (k.kind === "pn" && plausiblePn(k.user)) return { pn: k.user, lid, via: "onWhatsApp sobre LID" };
            } catch {}
          }
          return null;
        }, 30_000],

        ["onWhatsApp (usuario)", async () => {
          if (!username || typeof sockAny?.onWhatsApp !== "function") return null;
          const res = await sockAny.onWhatsApp(username);
          const first = Array.isArray(res) ? res[0] : null;
          const k = splitJid(String(first?.jid || ""));
          if (k.kind === "pn" && plausiblePn(k.user)) return { pn: k.user, lid: digits(first?.lid) || lid, via: "onWhatsApp usuario" };
          return null;
        }, 30_000],

        ["perfil business (wid)", async () => {
          if (!lid || typeof sockAny?.getBusinessProfile !== "function") return null;
          const profile = await sockAny.getBusinessProfile(lidJid(lid));
          const k = splitJid(String(profile?.wid || profile?.jid || ""));
          return k.kind === "pn" && plausiblePn(k.user) ? { pn: k.user, lid, via: "getBusinessProfile wid" } : null;
        }, 30_000],

        ["fetchStatus", async () => {
          if (!lid || typeof sockAny?.fetchStatus !== "function") return null;
          const status = await sockAny.fetchStatus(lidJid(lid));
          for (const value of [status?.id, status?.jid, status?.participant]) {
            if (!value) continue;
            const k = splitJid(String(value));
            if (k.kind === "pn" && plausiblePn(k.user)) return { pn: k.user, lid, via: "fetchStatus" };
          }
          return null;
        }, 30_000],
      ]);
    }

    /* ══════════ FASE 3 · SONDEO ══════════ */

    if (!pn && lid) {
      await tryEngine("sondeo de presencia", async () => {
        if (typeof sockAny?.presenceSubscribe !== "function") return null;
        await sockAny.presenceSubscribe(lidJid(lid));
        for (let i = 0; i < 6; i++) {
          await new Promise((r) => setTimeout(r, 700));
          const found = pnFor(lid!);
          if (found) return { pn: found, lid, via: "presencia" };
        }
        return null;
      }, 9000);
    }

    if (deep && !pn && lid) {
      await tryEngine("sondeo por envío", async () => {
        const sent = await sockAny.sendMessage(lidJid(lid!), { text: "🔎" });
        const k = splitJid(String(sent?.key?.remoteJidAlt || ""));
        return k.kind === "pn" && plausiblePn(k.user) ? { pn: k.user, lid, via: "remoteJidAlt del envío" } : null;
      }, 20_000);
    }

    let watchArmed = false;
    if (!pn && (force || deep) && (lid || inputId)) {
      const watchKeys = [lid, inputId].filter(Boolean) as string[];
      armWatcher(watchKeys, async (hit) => {
        remember(hit.pn, hit.lid || lid || undefined, hit.via);
        const country = detectCountry(hit.pn);
        const text =
          `📞 *${fytBold("NÚMERO CAPTURADO")}*\n\n` +
          `┃ ☎️ \`${formatInternationalPhone(hit.pn, country.info?.code)}\`\n` +
          `┃ 📱 \`${hit.pn}\`\n` +
          `┃ 🏳️ ${country.info ? `${country.info.flag} ${country.info.name}` : "Desconocido"}\n` +
          `┃ 🆔 \`${hit.lid || lid || inputId}\`\n` +
          `┃ 🔗 https://wa.me/${hit.pn}\n` +
          `┃ 🔓 ${hit.via}`;
        await sockAny.sendMessage(from, { text }, { quoted: msg as any }).catch(() => undefined);
      });
      watchArmed = true;

      await tryEngine("PhoneNumberShare", async () => {
        const sent = await sockAny.sendMessage(lid ? lidJid(lid) : rawInput, { text: "👋", requestPhoneNumber: true });
        const k = splitJid(String(sent?.key?.remoteJidAlt || ""));
        return k.kind === "pn" && plausiblePn(k.user) ? { pn: k.user, lid, via: "requestPhoneNumber" } : null;
      }, 20_000);
    }

    if (pn && lid) {
      remember(pn, lid, via);
      try {
        if (typeof dbAny?.setLidMapping === "function") dbAny.setLidMapping(pn, lid);
      } catch {}
    }

    /* ── perfil ── */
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
          const uname = String(p?.username || "").toLowerCase();
          return (lid && id === digits(lid)) || (pn && id === digits(pn)) || (username && uname === username);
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
      `${pn ? "✅" : "⚠️"} *${fytBold(pn ? "NÚMERO RESUELTO" : "RESOLUCIÓN INCOMPLETA")}*`,
      ``,
      `╭─〔 🛰️ *RASTREO* 〕`,
      `┃ 📥 \`${rawInput}\``,
      ...(username ? [`┃ 👤 \`${username}\``] : []),
      `┃ 🧩 \`${input.server || "sin servidor"}\``,
      `┃ 🎯 ${origin}`,
      `┃ 🔓 *Motor:* ${pn ? via : "—"}`,
      `┃ ⏱️ ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
      `╰─────────────────────`,
      ``,
      `╭─〔 📱 *IDENTIDAD* 〕`,
      `┃ 👤 ${pushName}`,
      `┃ 📱 ${pn ? `\`${pn}\`` : "`❌ NO RESUELTO`"}`,
      `┃ ☎️ ${pn ? `\`${formattedPhone}\`` : "`—`"}`,
      `┃ 🔢 \`${pn ? pnJid(pn) : "No resuelto"}\``,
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
        `╰─────────────────────`
      );
    }

    lines.push(
      ``,
      `╭─〔 🗂️ *LOCAL* 〕`,
      `┃ 🧾 ${dbUserRecord ? "✅ Registrado" : "❌ No"}`,
      `┃ 🎭 ${groupRole}`,
      `┃ 🔇 ${isMuted ? "✅ Sí" : "❌ No"}`,
      `┃ 🤖 ${botRecord ? "✅ Sí" : "❌ No"}`,
      `╰─────────────────────`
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
        `╰─────────────────────`
      );
    }

    lines.push(
      ``,
      `╭─〔 🧪 *MOTORES* 〕`,
      `┃ ✅ ${okCount} · ➖ ${missCount} · ⚠️ ${errCount} · ⏭️ ${skipCount}`,
      `┃`,
      ...rows.map((r) => `┃ ${r.n}. ${ICONS[r.status]} ${r.label}${r.note ? ` — _${r.note}_` : ""}`),
      `╰─────────────────────`
    );

    if (networkDown) {
      lines.push(
        ``,
        `🚨 *La red del socket no responde*: ${errCount} motores murieron por timeout y ninguno de red devolvió nada.`,
        `Reinicia el bot o reconecta la sesión; con el IQ caído ningún método remoto puede funcionar.`,
        `Los motores locales (archivos, caché, contactos) sí seguirán sirviendo.`
      );
    }

    if (!pn) {
      lines.push(``, `💡 \`lid --forcar ${lid ? lidJid(lid) : rawInput}\` · \`lid --diag\` para probar el socket.`);
      if (watchArmed) lines.push(`👂 Escucha activa 180 s: te aviso aquí si aparece.`);
    }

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
