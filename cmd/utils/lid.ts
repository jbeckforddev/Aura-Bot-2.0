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

function splitJid(raw?: string | null): { user: string; server: string; kind: Kind } {
  const value = String(raw ?? "").trim();
  if (!value.includes("@")) return { user: digits(value), server: "", kind: "unknown" };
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

/* ─────────────────────────── caché de pares ─────────────────────────── */

interface Pair {
  pn: string;
  lid: string;
  via: string;
  at: number;
}

const MAX_PAIRS = 5000;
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

/* ─────────────────────────── watchers ─────────────────────────── */

interface Watcher {
  keys: Set<string>;
  cb: (hit: { pn: string; lid?: string; via: string }) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

const WATCHERS: Watcher[] = [];

function armWatcher(keys: string[], cb: Watcher["cb"]): Watcher {
  const watcher: Watcher = {
    keys: new Set(keys.map(digits).filter(Boolean)),
    cb,
    timer: null,
  };
  WATCHERS.push(watcher);
  watcher.timer = setTimeout(() => {
    const i = WATCHERS.indexOf(watcher);
    if (i >= 0) WATCHERS.splice(i, 1);
  }, 120_000);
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
  const participants: any[] = Array.isArray(md.participants) ? md.participants : [];
  for (const p of participants) {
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
      const md = await sock.groupMetadata(gjid);
      harvestMetadata(md);
    } catch {}
  });

  on("messaging-history.set", (h: any) => {
    harvestContacts(h?.contacts);
    for (const chat of h?.chats || []) {
      harvestContacts([{ id: chat?.id, phoneNumber: chat?.phoneNumber, lid: chat?.lid }]);
    }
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

/* ─────────────────────────── consulta cruda de grupo ─────────────────────────── */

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
  const empty = { lids: [], pns: [] as string[] };
  if (typeof sock?.query !== "function") return empty;
  try {
    const res = await sock.query({
      tag: "iq",
      attrs: { id: randomTag(), type: "get", xmlns: "w:gp2", to: gjid },
      content: [{ tag: "query", attrs: {} }],
    });
    const out: { lids: string[]; pns: string[] } = { lids: [], pns: [] };
    collectNodePairs(res, out);
    return out;
  } catch {
    return empty;
  }
}

async function groupScan(sock: any, targetLid: string, currentGroup?: string): Promise<{ pn: string; via: string } | null> {
  const wanted = digits(targetLid);
  const groups: string[] = [];
  if (currentGroup?.endsWith("@g.us")) groups.push(currentGroup);
  try {
    if (typeof sock?.groupFetchAllParticipating === "function") {
      const all = await sock.groupFetchAllParticipating();
      for (const gjid of Object.keys(all || {})) if (!groups.includes(gjid)) groups.push(gjid);
    }
  } catch {}
  if (!groups.length) return null;

  for (const gjid of groups) {
    let lids: string[] = [];
    let pns: string[] = [];
    try {
      const md = await sock.groupMetadata(gjid);
      harvestMetadata(md);
      const raw = await rawGroupQuery(sock, gjid);
      lids = raw.lids;
      pns = raw.pns;
    } catch {}
    if (!lids.length) continue;
    if (!lids.some((l) => digits(l) === wanted)) continue;
    const pn = pns.find((p) => plausiblePn(p));
    if (pn) return { pn: digits(pn), via: `metadatos crudos del grupo ${gjid.split("@")[0]}` };
  }
  return null;
}

/* ─────────────────────────── motores ─────────────────────────── */

interface Hit {
  pn?: string | null;
  lid?: string | null;
  via: string;
}

export default {
  name: ["lid", "resolver", "realnum", "whois", "doxlid"],
  category: "utils",
  description: "Resuelve el número real detrás de un LID con 18 motores en cascada y cosecha permanente de pares.",
  groupOnly: false,
  async run(ctx: CommandContext) {
    const { reply, react, db, msg, args, groupMeta, sock, from } = ctx;
    const dbAny: any = db;
    const sockAny: any = sock;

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
      let needTarget = "Menciona, responde o pasa un LID / número.";
      try {
        const key = t("lidNeedTarget");
        if (key && key !== "lidNeedTarget") needTarget = key;
      } catch {}
      await react("ℹ️").catch(() => undefined);
      return reply(`🔎 *${fytBold("USO")}*\n\n${needTarget}\n\nEjemplo:\n\`lid 123456789012345@lid\`\n\`lid --forcar @alguien\``);
    }

    await react("🔎").catch(() => undefined);

    const input = splitJid(rawInput);
    const inputId = digits(input.user);
    const inputIsLid = input.kind === "lid" || input.kind === "hosted.lid";
    const inputIsPn = input.kind === "pn" || input.kind === "hosted";

    let lid: string | null = inputIsLid ? inputId : null;
    let pn: string | null = inputIsPn && plausiblePn(inputId) ? inputId : null;
    let via = "entrada directa";

    const attempts: string[] = [];

    const tryEngine = async (label: string, fn: () => Promise<Hit | null>): Promise<void> => {
      if (pn && lid) return;
      try {
        const hit = await fn();
        if (!hit) return;
        const hitPn = digits(hit.pn);
        const hitLid = digits(hit.lid);
        if (!pn && plausiblePn(hitPn)) {
          pn = hitPn;
          via = hit.via;
        }
        if (!lid && plausibleLid(hitLid)) lid = hitLid;
        if (pn && lid) remember(pn, lid, hit.via);
        attempts.push(`✅ ${label}`);
      } catch (err) {
        attempts.push(`⚠️ ${label}: ${(err as Error)?.message?.slice(0, 40) || "fallo"}`);
      }
    };

    /* 1 — contexto del mensaje */
    await tryEngine("contexto del mensaje", async () => {
      const candidates = [
        contextInfo?.participantAlt,
        contextInfo?.remoteJidAlt,
        (msg as any)?.key?.remoteJidAlt,
        (msg as any)?.key?.participantAlt,
      ].filter(Boolean).map(String);
      for (const candidate of candidates) {
        const k = splitJid(candidate);
        if (inputIsLid && k.kind === "pn" && plausiblePn(k.user)) return { pn: k.user, lid: inputId, via: "contextInfo (alt)" };
        if (inputIsPn && k.kind === "lid" && plausibleLid(k.user)) return { pn: inputId, lid: k.user, via: "contextInfo (alt)" };
      }
      return null;
    });

    /* 2 — caché de memoria */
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
    });

    /* 3 — AuraDB */
    await tryEngine("AuraDB", async () => {
      if (typeof dbAny?.getUser !== "function") return null;
      const record =
        (pn && dbAny.getUser(pnJid(pn))) ||
        (lid && dbAny.getUser(lidJid(lid))) ||
        dbAny.getUser(rawInput);
      const recLid = digits(record?.lid || record?.lidJid);
      const recPn = digits(record?.phoneNumber || record?.number || record?.pn);
      if (plausiblePn(recPn) && plausibleLid(recLid)) return { pn: recPn, lid: recLid, via: "AuraDB" };
      return null;
    });

    /* 4 — almacén authState lid-mapping (ambas direcciones) */
    await tryEngine("almacén lid-mapping", async () => {
      const store = sockAny?.authState?.keys;
      if (!store?.get) return null;
      if (lid) {
        const forward = await store.get("lid-mapping", [lid]);
        const value = digits(forward?.[lid]);
        if (plausiblePn(value)) return { pn: value, lid, via: "authState lid-mapping" };
        const reverse = await store.get("lid-mapping", [`${lid}_reverse`]);
        const revValue = digits(reverse?.[`${lid}_reverse`]);
        if (plausiblePn(revValue)) return { pn: revValue, lid, via: "authState lid-mapping (reverse)" };
      }
      if (pn) {
        const reverse = await store.get("lid-mapping", [`${pn}_reverse`]);
        const value = digits(reverse?.[`${pn}_reverse`]);
        if (plausibleLid(value)) return { pn, lid: value, via: "authState lid-mapping (reverse)" };
      }
      return null;
    });

    /* 5 — repositorio Signal */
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
    });

    /* 6 — USync crudo con protocolo lid */
    await tryEngine("USync crudo (lid)", async () => {
      if (!lid || typeof sockAny?.query !== "function") return null;
      const res = await sockAny.query({
        tag: "iq",
        attrs: { id: randomTag(), type: "get", xmlns: "usync", to: "@s.whatsapp.net" },
        content: [
          {
            tag: "usync",
            attrs: { context: "message", sid: randomTag(), mode: "query", last: "true", index: "0" },
            content: [
              {
                tag: "query",
                attrs: {},
                content: [{ tag: "lid", attrs: {} }, { tag: "contact", attrs: {} }, { tag: "device", attrs: {} }],
              },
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
      });
      const out: { lids: string[]; pns: string[] } = { lids: [], pns: [] };
      collectNodePairs(res, out);
      const found = out.pns.find((p) => plausiblePn(p));
      if (found) return { pn: digits(found), lid, via: "USync lid crudo" };
      return null;
    });

    /* 7 — lista de dispositivos USync */
    await tryEngine("USync dispositivos", async () => {
      if (!lid || typeof sockAny?.getUSyncDevices !== "function") return null;
      const devices = await sockAny.getUSyncDevices([lidJid(lid)], false, true);
      for (const device of devices || []) {
        const k = splitJid(String(device?.userJid || device?.jid || ""));
        if (k.kind === "pn" && plausiblePn(k.user)) return { pn: k.user, lid, via: "USync getUSyncDevices" };
      }
      return null;
    });

    /* 8 — onWhatsApp sobre el LID */
    await tryEngine("onWhatsApp (LID)", async () => {
      if (!lid || typeof sockAny?.onWhatsApp !== "function") return null;
      for (const target of [lidJid(lid), digits(lid), `${digits(lid)}@s.whatsapp.net`]) {
        try {
          const res = await sockAny.onWhatsApp(target);
          const first = Array.isArray(res) ? res[0] : null;
          const k = splitJid(String(first?.jid || ""));
          if (k.kind === "pn" && plausiblePn(k.user)) return { pn: k.user, lid, via: "onWhatsApp sobre LID" };
          const altLid = digits(first?.lid);
          if (plausibleLid(altLid)) return { pn: null, lid: altLid, via: "onWhatsApp (lid)" };
        } catch {}
      }
      return null;
    });

    /* 9 — onWhatsApp confirmando un PN candidato */
    await tryEngine("onWhatsApp (PN)", async () => {
      if (!pn || typeof sockAny?.onWhatsApp !== "function") return null;
      const res = await sockAny.onWhatsApp(pnJid(pn));
      const first = Array.isArray(res) ? res[0] : null;
      if (first?.exists) {
        const k = splitJid(String(first?.jid || ""));
        const confirmed = k.kind === "pn" && plausiblePn(k.user) ? k.user : pn;
        return { pn: confirmed, lid: digits(first?.lid) || lid, via: "onWhatsApp confirmación" };
      }
      return null;
    });

    /* 10 — perfil business (wid) */
    await tryEngine("perfil business (wid)", async () => {
      if (!lid || typeof sockAny?.getBusinessProfile !== "function") return null;
      const profile = await sockAny.getBusinessProfile(lidJid(lid));
      const k = splitJid(String(profile?.wid || profile?.jid || ""));
      if (k.kind === "pn" && plausiblePn(k.user)) return { pn: k.user, lid, via: "getBusinessProfile wid" };
      return null;
    });

    /* 11 — fetchStatus */
    await tryEngine("fetchStatus", async () => {
      if (!lid || typeof sockAny?.fetchStatus !== "function") return null;
      const status = await sockAny.fetchStatus(lidJid(lid));
      for (const value of [status?.id, status?.jid, status?.participant]) {
        if (!value) continue;
        const k = splitJid(String(value));
        if (k.kind === "pn" && plausiblePn(k.user)) return { pn: k.user, lid, via: "fetchStatus" };
      }
      return null;
    });

    /* 12 — metadatos del grupo actual */
    await tryEngine("metadatos del grupo actual", async () => {
      if (!lid) return null;
      if (groupMeta) harvestMetadata(groupMeta);
      const found = pnFor(lid);
      if (found) return { pn: found, lid, via: "metadatos del grupo actual" };
      if (from?.endsWith("@g.us")) {
        const scan = await groupScan(sockAny, lid, from);
        if (scan) return { pn: scan.pn, lid, via: scan.via };
      }
      return null;
    });

    /* 13 — barrido de todos los grupos */
    if (deep || !pn) {
      await tryEngine("barrido de todos los grupos", async () => {
        if (!lid) return null;
        const scan = await groupScan(sockAny, lid, from);
        if (scan) return { pn: scan.pn, lid, via: scan.via };
        return null;
      });
    }

    /* 14 — almacén de contactos */
    await tryEngine("almacén de contactos", async () => {
      if (!lid) return null;
      const store = sockAny?.store;
      if (!store) return null;
      harvestContacts(store.contacts);
      for (const chat of Object.values(store.chats || {})) harvestContacts([chat]);
      const found = pnFor(lid);
      if (found) return { pn: found, lid, via: "almacén de contactos" };
      return null;
    });

    /* 15 — sondeo de presencia */
    await tryEngine("sondeo de presencia", async () => {
      if (!lid || typeof sockAny?.presenceSubscribe !== "function") return null;
      await sockAny.presenceSubscribe(lidJid(lid));
      for (let i = 0; i < 6; i++) {
        await new Promise((r) => setTimeout(r, 700));
        const found = pnFor(lid);
        if (found) return { pn: found, lid, via: "sondeo de presencia" };
      }
      return null;
    });

    /* 16 — sondeo por envío (remoteJidAlt) */
    if (deep && !pn) {
      await tryEngine("sondeo por envío", async () => {
        if (!lid) return null;
        const sent = await sockAny.sendMessage(lidJid(lid), { text: "🔎" });
        const k = splitJid(String(sent?.key?.remoteJidAlt || ""));
        if (k.kind === "pn" && plausiblePn(k.user)) return { pn: k.user, lid, via: "remoteJidAlt del envío" };
        return null;
      });
    }

    /* 17 — PhoneNumberShare forzado */
    let watchArmed = false;
    if (force && !pn) {
      const watchKeys = [lid, inputId].filter(Boolean) as string[];
      armWatcher(watchKeys, async (hit) => {
        remember(hit.pn, hit.lid || lid || undefined, hit.via);
        const country = detectCountry(hit.pn);
        const text =
          `📞 *${fytBold("NÚMERO CAPTURADO")}*\n\n` +
          `┃ ☎️ *Formato:* \`${formatInternationalPhone(hit.pn, country.info?.code)}\`\n` +
          `┃ 📱 *Número:* \`${hit.pn}\`\n` +
          `┃ 🏳️ *País:* ${country.info ? `${country.info.flag} ${country.info.name}` : "Desconocido"}\n` +
          `┃ 🆔 *LID:* \`${hit.lid || lid || inputId}\`\n` +
          `┃ 🔗 *Enlace:* https://wa.me/${hit.pn}\n` +
          `┃ 🔓 *Motor:* ${hit.via}`;
        await sockAny.sendMessage(from, { text }, { quoted: msg as any }).catch(() => undefined);
      });
      watchArmed = true;

      await tryEngine("PhoneNumberShare", async () => {
        const target = lid ? lidJid(lid) : rawInput;
        const sent = await sockAny.sendMessage(target, { text: "👋", requestPhoneNumber: true });
        const k = splitJid(String(sent?.key?.remoteJidAlt || ""));
        if (k.kind === "pn" && plausiblePn(k.user)) return { pn: k.user, lid, via: "requestPhoneNumber" };
        return null;
      });
    }

    /* ── persistencia ── */
    if (pn && lid) {
      remember(pn, lid, via);
      try {
        if (typeof dbAny?.setLidMapping === "function") dbAny.setLidMapping(pn, lid);
      } catch {}
    }

    /* ── metadatos de perfil ── */
    const queryJid = pn ? pnJid(pn) : lid ? lidJid(lid) : rawInput;
    const [statusResult, ppUrl, bizProfile] = await Promise.all([
      typeof sockAny?.fetchStatus === "function"
        ? (sockAny.fetchStatus(queryJid) as Promise<any>).catch(() => null)
        : Promise.resolve(null),
      typeof sockAny?.profilePictureUrl === "function"
        ? sockAny.profilePictureUrl(queryJid, "image").catch(() => null)
        : Promise.resolve(null),
      typeof sockAny?.getBusinessProfile === "function"
        ? (sockAny.getBusinessProfile(queryJid) as Promise<any>).catch(() => null)
        : Promise.resolve(null),
    ]);

    /* ── datos locales ── */
    let groupParticipantData: any = null;
    if (Array.isArray(groupMeta?.participants)) {
      groupParticipantData =
        groupMeta.participants.find((p: any) => {
          const id = digits(p?.id);
          return (lid && id === digits(lid)) || (pn && id === digits(pn));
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
          isMuted = Boolean(
            (pn && gData.mutedUsers.includes(pnJid(pn))) ||
            (lid && gData.mutedUsers.includes(lidJid(lid)))
          );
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
        dbUserRecord =
          (pn && dbAny.getUser(pnJid(pn))) ||
          (lid && dbAny.getUser(lidJid(lid))) ||
          dbAny.getUser(rawInput);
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

    const lines: string[] = [
      `🔎 *${fytBold("INSPECCIÓN AVANZADA @usuario / LID")}*`,
      ``,
      `╭─〔 🛰️ *DATOS DE RASTREO* 〕`,
      `┃ 📥 *Entrada:* \`${rawInput}\``,
      `┃ 🧩 *Servidor origen:* \`${input.server || "sin servidor"}\``,
      `┃ 🎯 *Vía de captura:* ${origin}`,
      `┃ 🔓 *Motor de resolución:* ${pn ? via : "—"}`,
      `╰─────────────────────`,
      ``,
      `╭─〔 📱 *IDENTIDAD DE RED* 〕`,
      `┃ 👤 *Nombre (PushName):* ${pushName}`,
      `┃ 📱 *Número real:* ${pn ? `\`${pn}\`` : "`❌ NO RESUELTO`"}`,
      `┃ ☎️ *Formato:* ${pn ? `\`${formattedPhone}\`` : "`—`"}`,
      `┃ 🔢 *JID completo:* \`${pn ? pnJid(pn) : "No resuelto"}\``,
      `┃ 🆔 *LID asignado:* \`${lid ? lidJid(lid) : "No detectado"}\``,
      `┃ 🔑 *ID numérico LID:* \`${lid || "N/A"}\``,
      `┃ 🌐 *Activo en WhatsApp:* ${pn ? "✅ Sí (confirmado)" : "⚠️ Sin confirmar"}`,
      ...(pn ? [`┃ 🔗 *Enlace directo:* https://wa.me/${pn}`] : []),
      `╰─────────────────────`,
    ];

    if (pn && country) {
      lines.push(
        ``,
        `╭─〔 🌍 *GEOLOCALIZACIÓN TELEFÓNICA* 〕`,
        `┃ 🏳️ *País:* ${country.info ? `${country.info.flag} ${country.info.name}` : "Desconocido"}`,
        `┃ 📞 *Código:* ${country.info ? `+${country.info.code}` : "N/A"}`,
        `┃ 🔢 *Número local:* ${country.localNumber || "N/A"}`,
        `┃ 🕒 *Hora local:* ${country.localTime}`,
        `┃ 🗺️ *Zona horaria:* ${country.info?.tz || "Desconocida"}`,
        `╰─────────────────────`
      );
    }

    lines.push(
      ``,
      `╭─〔 🗂️ *REGISTROS LOCALES* 〕`,
      `┃ 🧾 *En AuraDB:* ${dbUserRecord ? "✅ Registrado" : "❌ No registrado"}`,
      `┃ 🎭 *Rol en grupo:* ${groupRole}`,
      `┃ 🔇 *Silenciado aquí:* ${isMuted ? "✅ Sí" : "❌ No"}`,
      `┃ 🤖 *Bot registrado:* ${botRecord ? "✅ Sí" : "❌ No"}`,
      `╰─────────────────────`
    );

    const statusText = statusResult?.status ?? statusResult?.setAt?.toString?.() ?? null;
    if (withBio && statusText) {
      lines.push(``, `╭─〔 📝 *ESTADO / BIO* 〕`, `┃ ${String(statusText).slice(0, 300)}`, `╰─────────────────────`);
    }

    if (ppUrl) lines.push(``, `🖼️ *Foto de perfil:* ${ppUrl}`);
    if (bizProfile?.description || bizProfile?.category) {
      lines.push(
        ``,
        `╭─〔 💼 *PERFIL BUSINESS* 〕`,
        ...(bizProfile.category ? [`┃ 🏷️ *Categoría:* ${bizProfile.category}`] : []),
        ...(bizProfile.description ? [`┃ 📝 *Descripción:* ${String(bizProfile.description).slice(0, 200)}`] : []),
        `╰─────────────────────`
      );
    }

    if (!pn) {
      lines.push(
        ``,
        `╭─〔 🧪 *DIAGNÓSTICO* 〕`,
        ...(attempts.length ? attempts.slice(-14).map((a) => `┃ ${a}`) : ["┃ Sin motores ejecutados"]),
        `╰─────────────────────`,
        ``,
        `💡 Prueba \`lid --forcar ${lid ? lidJid(lid) : rawInput}\` para pedir el número y quedarme escuchando 120 s.`,
        watchArmed ? `👂 *Escucha activa:* sí, te aviso en cuanto llegue.` : ``
      );
    }

    if (pn) await react("✅").catch(() => undefined);
    else await react("⚠️").catch(() => undefined);

    const mentions = [pn ? pnJid(pn) : "", lid ? lidJid(lid) : ""].filter(Boolean);
    return reply(lines.join("\n"), { mentions });
  },
};
