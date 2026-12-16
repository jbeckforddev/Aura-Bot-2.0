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
  { code: "502", name: "Guatemala", flag: "🇬🇹", tz: "America/Guatemala" },
  { code: "503", name: "El Salvador", flag: "🇸🇻", tz: "America/El_Salvador" },
  { code: "504", name: "Honduras", flag: "🇭🇳", tz: "America/Tegucigalpa" },
  { code: "505", name: "Nicaragua", flag: "🇳🇮", tz: "America/Managua" },
  { code: "506", name: "Costa Rica", flag: "🇨🇷", tz: "America/Costa_Rica" },
  { code: "507", name: "Panamá", flag: "🇵🇦", tz: "America/Panama" },
  { code: "509", name: "Haití", flag: "🇭🇹", tz: "America/Port-au-Prince" },
  { code: "591", name: "Bolivia", flag: "🇧🇴", tz: "America/La_Paz" },
  { code: "593", name: "Ecuador", flag: "🇪🇨", tz: "America/Guayaquil" },
  { code: "595", name: "Paraguay", flag: "🇵🇾", tz: "America/Asuncion" },
  { code: "598", name: "Uruguay", flag: "🇺🇾", tz: "America/Montevideo" },
  { code: "51", name: "Perú", flag: "🇵🇪", tz: "America/Lima" },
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

/* ─────────────────────────── utilidades de JID ─────────────────────────── */

type JidKind = "pn" | "lid" | "hosted_pn" | "hosted_lid" | "unknown";

const digits = (v: unknown): string => String(v ?? "").replace(/\D/g, "");

function splitJid(raw: string): { user: string; server: string; kind: JidKind } {
  const clean = String(raw ?? "").trim();
  const [left, server = ""] = clean.split("@");
  const user = (left || "").split(":")[0].replace(/\D/g, "");
  const kind: JidKind =
    server === "s.whatsapp.net"
      ? "pn"
      : server === "lid"
        ? "lid"
        : server === "hosted"
          ? "hosted_pn"
          : server === "hosted.lid"
            ? "hosted_lid"
            : "unknown";
  return { user, server, kind };
}

const isPnKind = (k: JidKind) => k === "pn" || k === "hosted_pn";
const isLidKind = (k: JidKind) => k === "lid" || k === "hosted_lid";

const pnJid = (u: string) => `${u}@s.whatsapp.net`;
const lidJid = (u: string) => `${u}@lid`;

const plausiblePn = (u: string) => /^\d{10,13}$/.test(u);
const plausibleLid = (u: string) => /^\d{13,17}$/.test(u);

/* ───────────────────── cache bidirecional em memória ───────────────────── */

const PAIRS = new Map<string, { pn?: string; lid?: string; at: number }>();
const LISTENED = new WeakSet<object>();

function remember(pn?: string | null, lid?: string | null) {
  const p = digits(pn);
  const l = digits(lid);
  if (!p && !l) return;
  const now = Date.now();
  if (p && plausiblePn(p)) PAIRS.set(`pn:${p}`, { pn: p, lid: l || undefined, at: now });
  if (l && plausibleLid(l)) PAIRS.set(`lid:${l}`, { lid: l, pn: p || undefined, at: now });
  if (p && l) {
    PAIRS.set(`pn:${p}`, { pn: p, lid: l, at: now });
    PAIRS.set(`lid:${l}`, { lid: l, pn: p, at: now });
  }
}

function recall(user: string, kind: JidKind) {
  if (isPnKind(kind)) return PAIRS.get(`pn:${user}`) || null;
  if (isLidKind(kind)) return PAIRS.get(`lid:${user}`) || null;
  return null;
}

/* escuta o evento oficial do Baileys que entrega cada par PN↔LID aprendido */
function ensureListener(sock: any) {
  if (!sock?.ev || LISTENED.has(sock)) return;
  LISTENED.add(sock);
  try {
    sock.ev.on("lid-mapping.update", (payload: any) => {
      const list = Array.isArray(payload) ? payload : [payload];
      for (const item of list) {
        if (!item) continue;
        remember(item.pn || item.phoneNumber, item.lid || item.id);
      }
    });
    sock.ev.on("contacts.update", (list: any) => {
      for (const c of Array.isArray(list) ? list : [list]) {
        if (!c) continue;
        const id = String(c.id || "");
        const k = splitJid(id);
        remember(c.phoneNumber || (isPnKind(k.kind) ? k.user : null), c.lid || (isLidKind(k.kind) ? k.user : null));
      }
    });
    sock.ev.on("call", (c: any) => {
      if (!c) return;
      const k = splitJid(String(c.from || ""));
      remember(c.callerPn || (isPnKind(k.kind) ? k.user : null), c.callerLid || (isLidKind(k.kind) ? k.user : null));
    });
  } catch {}
}

/* ─────────────────────────── USync bruto (sem import) ─────────────────────────── */

function tag() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function findChild(node: any, name: string): any {
  if (!node?.content || !Array.isArray(node.content)) return null;
  return node.content.find((c: any) => c?.tag === name) || null;
}

function children(node: any, name: string): any[] {
  if (!node?.content || !Array.isArray(node.content)) return [];
  return node.content.filter((c: any) => c?.tag === name);
}

/**
 * Executa um USync direto no socket (funciona em qualquer fork, sem depender
 * dos helpers USyncQuery/USyncUser do pacote).
 * Protocolos suportados: 'lid' (par PN↔LID), 'contact' (existe?), 'device'.
 */
async function usync(
  sock: any,
  targetJid: string,
  protocols: Array<"lid" | "contact" | "device">
): Promise<{ pn?: string; lid?: string; exists?: boolean; via: string }[]> {
  if (typeof sock?.query !== "function") return [];

  const userChildren = protocols
    .filter((p) => p !== "lid")
    .map((p) => ({ tag: p, attrs: {} }));

  const iq = {
    tag: "iq",
    attrs: { to: "s.whatsapp.net", type: "get", xmlns: "usync" },
    content: [
      {
        tag: "usync",
        attrs: {
          context: "background",
          mode: "query",
          sid: tag(),
          last: "true",
          index: "0",
        },
        content: [
          { tag: "query", attrs: {}, content: protocols.map((p) => ({ tag: p, attrs: {} })) },
          {
            tag: "list",
            attrs: {},
            content: [{ tag: "user", attrs: { jid: targetJid }, content: userChildren }],
          },
        ],
      },
    ],
  };

  let res: any;
  try {
    res = await sock.query(iq);
  } catch {
    return [];
  }

  const listNode = findChild(findChild(res, "usync"), "list");
  const out: { pn?: string; lid?: string; exists?: boolean; via: string }[] = [];

  for (const item of children(listNode, "user")) {
    const idJid = String(item?.attrs?.jid || "");
    const idKind = splitJid(idJid).kind;
    const lidVal = digits(findChild(item, "lid")?.attrs?.val);
    const contactNode = findChild(item, "contact");

    const record: any = { via: "USync" };
    if (lidVal && plausibleLid(lidVal)) record.lid = lidVal;
    if (isPnKind(idKind) && plausiblePn(splitJid(idJid).user)) record.pn = splitJid(idJid).user;
    if (lidVal && plausiblePn(lidVal) && !record.pn) record.pn = lidVal;
    if (contactNode) record.exists = contactNode?.attrs?.type === "in";
    if (findChild(item, "device") || findChild(item, "device-list")) record.via = "USync (device-list)";
    if (record.pn || record.lid) out.push(record);
  }

  return out;
}

/* ─────────────────────────── país / formato ─────────────────────────── */

function detectCountry(phoneNumber: string) {
  const clean = digits(phoneNumber);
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
      return { info: item, localTime };
    }
  }
  return { info: null as CountryInfo | null, localTime: "Desconocida" };
}

function formatInternationalPhone(phone: string, code?: string): string {
  if (!code) return `+${phone}`;
  const rest = phone.slice(code.length);
  if (rest.length === 10) return `+${code} ${rest.slice(0, 3)} ${rest.slice(3, 6)} ${rest.slice(6)}`;
  if (rest.length === 8) return `+${code} ${rest.slice(0, 4)}-${rest.slice(4)}`;
  if (rest.length === 9) return `+${code} ${rest.slice(0, 3)} ${rest.slice(3, 6)} ${rest.slice(6)}`;
  return `+${code} ${rest}`;
}

/* ─────────────────────────── watcher de phoneNumberShare ─────────────────────────── */

interface Watcher {
  keys: Set<string>;
  cb: (hit: { pn: string; via: string }) => void;
  timer: any;
}

const WATCHERS: Watcher[] = [];

function armWatcher(sock: any, keys: string[], cb: Watcher["cb"], ttlMs = 120_000) {
  const norm = new Set(keys.map((k) => digits(k)).filter(Boolean));
  if (!norm.size || !sock?.ev) return;

  const watcher: Watcher = {
    keys: norm,
    cb,
    timer: setTimeout(() => disarmWatcher(watcher), ttlMs),
  };
  WATCHERS.push(watcher);

  const feed = (pn?: string, lid?: string, via = "Notificação") => {
    const p = digits(pn);
    const l = digits(lid);
    if (!p) return;
    if (norm.has(p) || (l && norm.has(l))) {
      disarmWatcher(watcher);
      try {
        watcher.cb({ pn: p, via });
      } catch {}
    }
  };

  try {
    sock.ev.on("lid-mapping.update", (payload: any) => {
      for (const item of Array.isArray(payload) ? payload : [payload]) {
        if (item) feed(item.pn, item.lid, "PhoneNumberShare (mapping)");
      }
    });
    sock.ev.on("contacts.update", (list: any) => {
      for (const c of Array.isArray(list) ? list : [list]) {
        if (!c) continue;
        const k = splitJid(String(c.id || ""));
        feed(c.phoneNumber || (isPnKind(k.kind) ? k.user : null), c.lid || (isLidKind(k.kind) ? k.user : null), "PhoneNumberShare (contato)");
      }
    });
  } catch {}
}

function disarmWatcher(w: Watcher) {
  const i = WATCHERS.indexOf(w);
  if (i >= 0) WATCHERS.splice(i, 1);
  clearTimeout(w.timer);
}

/* ─────────────────────────── comando ─────────────────────────── */

export default {
  name: ["lid", "resolver", "realnum", "whois", "doxlid", "numreal"],
  category: "utils",
  description: "Resolve JID real, LID, metadados de rede e perfil com 12 motores de fallback.",
  groupOnly: false,
  async run(ctx: CommandContext) {
    const { reply, react, db, msg, args, groupMeta, sock, from, sender } = ctx;

    ensureListener(sock);

    const contextInfo = msg.message?.extendedTextMessage?.contextInfo;
    const force = args.some((a) => /^(-f|--forcar|--forçar|--force)$/i.test(a));
    const cleanArgs = args.filter((a) => !/^-/.test(a));

    let rawInput = "";
    let origin = "argumento";

    if (contextInfo?.mentionedJid?.length) {
      rawInput = contextInfo.mentionedJid[0];
      origin = "menção";
    } else if (contextInfo?.participant) {
      rawInput = contextInfo.participant;
      origin = "resposta";
    } else if (cleanArgs.length > 0) {
      const joined = cleanArgs.join("").replace(/[^0-9a-zA-Z@._-]/g, "");
      if (joined.includes("@")) rawInput = joined;
      else if (joined.replace(/\D/g, "").length >= 14) rawInput = `${joined}@lid`;
      else rawInput = `${joined}@s.whatsapp.net`;
      origin = "texto manual";
    }

    if (!rawInput) return reply(t("lidNeedTarget"));

    await react("🔎").catch(() => undefined);

    const entry = splitJid(rawInput);
    const server = entry.server || "desconocido";
    const inputId = entry.user;

    let pn: string | null = isPnKind(entry.kind) && plausiblePn(inputId) ? inputId : null;
    let lid: string | null = isLidKind(entry.kind) && plausibleLid(inputId) ? inputId : null;
    let via = "Direto (entrada)";
    const attempts: string[] = [];
    const dbAny = db as any;

    const accept = (hit: any, label: string): boolean => {
      if (!hit) return false;
      const hp = digits(hit.pn);
      const hl = digits(hit.lid);
      let ok = false;
      if (!pn && hp && plausiblePn(hp)) {
        pn = hp;
        ok = true;
      }
      if (!lid && hl && plausibleLid(hl)) {
        lid = hl;
        ok = true;
      }
      if (ok) via = hit.via || label;
      return ok;
    };

    const tryStep = async (label: string, fn: () => Promise<any>) => {
      if (pn && lid) return true;
      try {
        const hit = await fn();
        if (hit && accept(hit, label)) {
          remember(pn, lid);
          return true;
        }
      } catch {}
      attempts.push(label);
      return false;
    };

    const targetJid = () => (lid ? lidJid(lid) : pn ? pnJid(pn) : rawInput);

    /* 1 — identificadores alternados que já vêm no próprio contexto */
    await tryStep("Contexto (Alt JID)", async () => {
      const altCandidates = [
        contextInfo?.participantAlt,
        (msg as any)?.key?.remoteJidAlt,
        (msg as any)?.key?.participantAlt,
        (contextInfo as any)?.remoteJidAlt,
      ].filter(Boolean) as string[];
      for (const alt of altCandidates) {
        const k = splitJid(alt);
        if (isPnKind(k.kind) && plausiblePn(k.user) && !pn) return { pn: k.user, via: "Contexto (Alt JID)" };
        if (isLidKind(k.kind) && plausibleLid(k.user) && !lid) return { lid: k.user, via: "Contexto (Alt JID)" };
      }
      return null;
    });

    /* 2 — cache de participantes do grupo */
    await tryStep("Caché de Grupo", async () => {
      for (const p of (groupMeta?.participants || []) as any[]) {
        const pLid = digits(String(p.lid || (String(p.id || "").endsWith("@lid") ? p.id : "")));
        const pPn = digits(String(p.phoneNumber || (String(p.id || "").endsWith("@s.whatsapp.net") ? p.id : "")));
        const pAlt = digits(String(p.participantAlt || p.id || ""));
        const match =
          (pLid && pLid === inputId) ||
          (pPn && pPn === inputId) ||
          (pAlt && pAlt === inputId) ||
          (pLid && lid && pLid === lid) ||
          (pPn && pn && pPn === pn);
        if (!match) continue;
        if (pPn && plausiblePn(pPn)) return { pn: pPn, lid: pLid || null, via: "Caché de Grupo" };
        if (pLid) return { lid: pLid, via: "Caché de Grupo" };
      }
      return null;
    });

    /* 3 — cache em memória alimentado pelo listener */
    await tryStep("Caché en Memoria", async () => {
      const hit = recall(inputId, entry.kind);
      if (hit) return { ...hit, via: "Caché en Memoria" };
      return null;
    });

    /* 4 — key store persistido do authState (lid-mapping) */
    await tryStep("AuthState lid-mapping", async () => {
      const keys = (sock as any)?.authState?.keys;
      if (typeof keys?.get !== "function") return null;
      const query: string[] = [];
      if (isLidKind(entry.kind) && inputId) query.push(`${inputId}_reverse`);
      if (isPnKind(entry.kind) && inputId) query.push(inputId);
      if (lid) query.push(`${lid}_reverse`);
      if (pn) query.push(pn);
      if (!query.length) return null;
      const stored = await keys.get("lid-mapping", [...new Set(query)]);
      for (const [k, v] of Object.entries(stored || {})) {
        const val = digits(v);
        if (k.endsWith("_reverse") && plausiblePn(val)) return { pn: val, via: "AuthState lid-mapping" };
        if (!k.endsWith("_reverse") && plausibleLid(val)) return { lid: val, via: "AuthState lid-mapping" };
      }
      return null;
    });

    /* 5 — Signal Repository (só local, sem rede) */
    await tryStep("Signal Repository", async () => {
      const repo = (sock as any)?.signalRepository?.lidMapping;
      if (!repo) return null;
      if (!pn && lid && typeof repo.getPNForLID === "function") {
        const got = digits(await repo.getPNForLID(lidJid(lid)));
        if (plausiblePn(got)) return { pn: got, via: "Signal Repository (getPNForLID)" };
      }
      if (!pn && lid && typeof repo.getPNsForLIDs === "function") {
        const list = await repo.getPNsForLIDs([lidJid(lid)]);
        const got = digits(list?.[0]?.pn);
        if (plausiblePn(got)) return { pn: got, via: "Signal Repository (getPNsForLIDs)" };
      }
      if (!lid && pn && typeof repo.getLIDForPN === "function") {
        const got = digits(await repo.getLIDForPN(pnJid(pn), { useUSync: false }));
        if (plausibleLid(got)) return { lid: got, via: "Signal Repository (getLIDForPN)" };
      }
      if (!pn && typeof repo.getLIDsForPNs === "function") {
        const list = await repo.getLIDsForPNs([pnJid(inputId)], { useUSync: false });
        const got = digits(list?.[0]?.lid);
        if (got) return { lid: got, via: "Signal Repository (getLIDsForPNs)" };
      }
      return null;
    });

    /* 6 — base de dados */
    await tryStep("Base de Datos", async () => {
      if (typeof dbAny?.getUser !== "function") return null;
      const probes = [rawInput, lid && lidJid(lid), pn && pnJid(pn), inputId && lidJid(inputId), inputId && pnJid(inputId)].filter(Boolean) as string[];
      for (const probe of probes) {
        const rec = dbAny.getUser(probe);
        if (!rec) continue;
        const recPn = digits(rec.phone_number || (String(rec.jid || "").endsWith("@s.whatsapp.net") ? rec.jid : ""));
        const recLid = digits(rec.lid || (String(rec.jid || "").endsWith("@lid") ? rec.jid : ""));
        if (recPn || recLid) return { pn: recPn || null, lid: recLid || null, via: "Base de Datos (AuraDB)" };
      }
      return null;
    });

    /* 7 — store de contatos do socket */
    await tryStep("Store de Contactos", async () => {
      const contacts = (sock as any)?.store?.contacts;
      if (!contacts) return null;
      for (const c of Object.values(contacts) as any[]) {
        const cId = splitJid(String(c?.id || ""));
        const cLid = digits(c?.lid);
        const cPn = digits(c?.phoneNumber);
        if (
          (cId.user && cId.user === inputId) ||
          (cLid && cLid === inputId) ||
          (cPn && cPn === inputId) ||
          (cLid && lid && cLid === lid)
        ) {
          if (cPn || cLid) return { pn: cPn || null, lid: cLid || null, via: "Store de Contactos" };
        }
      }
      return null;
    });

    /* 8 — USync protocolo lid + contact + device no LID */
    await tryStep("USync (lid+contact+device)", async () => {
      if (!lid) return null;
      const list = await usync(sock, lidJid(lid), ["lid", "contact", "device"]);
      for (const item of list) {
        if (item.pn && plausiblePn(item.pn)) return item;
        if (item.lid && plausibleLid(item.lid) && item.lid !== lid) return item;
      }
      return null;
    });

    /* 9 — getUSyncDevices (device map revela o servidor canônico) */
    await tryStep("getUSyncDevices", async () => {
      if (typeof (sock as any)?.getUSyncDevices !== "function") return null;
      const target = lid ? lidJid(lid) : pn ? pnJid(pn) : rawInput;
      const map = await (sock as any).getUSyncDevices([target], false, true);
      const items = map instanceof Map ? [...map.values()] : Object.values(map || {});
      for (const it of items as any[]) {
        const user = digits(it?.user);
        const srv = String(it?.server || "");
        if (!user) continue;
        if (srv.includes("s.whatsapp.net") && plausiblePn(user) && !pn) return { pn: user, via: "getUSyncDevices (PN)" };
        if (srv.includes("lid") && plausibleLid(user) && !lid) return { lid: user, via: "getUSyncDevices (LID)" };
      }
      return null;
    });

    /* 10 — onWhatsApp direto no LID (forks que suportam devolvem o PN) */
    await tryStep("onWhatsApp (LID)", async () => {
      if (!lid || typeof (sock as any)?.onWhatsApp !== "function") return null;
      const res = await (sock as any).onWhatsApp(lidJid(lid));
      const first = Array.isArray(res) ? res[0] : null;
      if (!first) return null;
      const jid = String(first.jid || "");
      const k = splitJid(jid);
      if (isPnKind(k.kind) && plausiblePn(k.user)) return { pn: k.user, lid, exists: true, via: "onWhatsApp (LID→PN)" };
      const resLid = digits(first.lid);
      if (resLid) return { lid: resLid, via: "onWhatsApp (LID)" };
      return null;
    });

    /* 11 — USync de confirmação: qualquer candidato numérico vira par validado */
    await tryStep("USync de confirmación", async () => {
      const candidates = [pn, inputId].filter((v): v is string => Boolean(v) && plausiblePn(String(v)));
      for (const cand of [...new Set(candidates)]) {
        const list = await usync(sock, pnJid(cand), ["lid", "contact"]);
        for (const item of list) {
          if (item.exists && plausiblePn(cand)) return { pn: cand, lid: item.lid || null, via: "USync de confirmación" };
        }
      }
      return null;
    });

    /* 12 — barrido onWhatsApp sobre variantes del número */
    await tryStep("Barrido onWhatsApp", async () => {
      if (typeof (sock as any)?.onWhatsApp !== "function") return null;
      const seeds = [pn, inputId].filter((v): v is string => Boolean(v));
      const variants = new Set<string>();
      for (const s of seeds) {
        const d = digits(s);
        if (!d) continue;
        variants.add(d);
        if (d.startsWith("0")) variants.add(d.replace(/^0+/, ""));
        variants.add(`55${d}`);
        variants.add(`1${d}`);
        variants.add(`57${d}`);
        variants.add(`52${d}`);
        variants.add(`54${d}`);
        variants.add(`51${d}`);
        variants.add(`58${d}`);
      }
      const list = [...variants].filter(plausiblePn).slice(0, 12);
      for (const v of list) {
        try {
          const res = await (sock as any).onWhatsApp(pnJid(v));
          const first = Array.isArray(res) ? res[0] : null;
          if (first?.exists) {
            const k = splitJid(String(first.jid || ""));
            const found = isPnKind(k.kind) && plausiblePn(k.user) ? k.user : v;
            return { pn: found, lid: digits(first.lid) || null, via: "Barrido onWhatsApp" };
          }
        } catch {}
      }
      return null;
    });

    remember(pn, lid);

    /* ── persistencia de lo que se descubrió ── */
    if (pn || lid) {
      try {
        if (typeof dbAny?.setLidMapping === "function" && pn && lid) dbAny.setLidMapping(pn, lid);
      } catch {}
    }

    /* ── modo forzar: pide el número al Meta y escucha la respuesta ── */
    let watchArmed = false;
    if (force && !pn) {
      const watchKeys = [lid, inputId].filter(Boolean) as string[];
      armWatcher(sock, watchKeys, async (hit) => {
        remember(hit.pn, lid);
        const c = detectCountry(hit.pn);
        const text =
          `📞 *${fytBold("NÚMERO CAPTURADO (PhoneNumberShare)")}*\n\n` +
          `┃ ☎️ *Formato:* \`${formatInternationalPhone(hit.pn, c.info?.code)}\`\n` +
          `┃ 📱 *Número:* \`${hit.pn}\`\n` +
          `┃ 🏳️ *País:* ${c.info ? `${c.info.flag} ${c.info.name}` : "Desconocido"}\n` +
          `┃ 🆔 *LID:* \`${lid || inputId}\`\n` +
          `┃ 🔗 *Enlace:* https://wa.me/${hit.pn}\n` +
          `┃ 🔓 *Motor:* ${hit.via}`;
        await sock.sendMessage(from, { text, mentions: [lidJid(lid || inputId)] }, { quoted: msg as any }).catch(() => undefined);
      });
      watchArmed = true;

      try {
        await sock.sendMessage(
          lid ? lidJid(lid) : rawInput,
          { text: "👋", requestPhoneNumber: true } as any
        );
      } catch {}
    }

    /* ── metadatos de perfil ── */
    const queryJid = targetJid();
    const [statusResult, ppUrl, bizProfile] = await Promise.all([
      typeof (sock as any).fetchStatus === "function"
        ? ((sock as any).fetchStatus(queryJid) as Promise<any>).catch(() => null)
        : Promise.resolve(null),
      typeof (sock as any).profilePictureUrl === "function"
        ? (sock as any).profilePictureUrl(queryJid, "image").catch(() => null)
        : Promise.resolve(null),
      typeof (sock as any).getBusinessProfile === "function" && pn
        ? (sock as any).getBusinessProfile(pnJid(pn)).catch(() => null)
        : Promise.resolve(null),
    ]);

    let bioText = "Sin info / Privado";
    let bioDate = "No disponible";
    if (statusResult) {
      const statusObj = Array.isArray(statusResult) ? statusResult[0]?.status : statusResult;
      const rawStatus = typeof statusObj?.status === "string" ? statusObj.status : typeof statusObj === "string" ? statusObj : "";
      const rawSetAt = statusObj?.setAt || (Array.isArray(statusResult) ? statusResult[0]?.setAt : null);
      if (rawStatus.trim()) bioText = rawStatus.trim();
      if (rawSetAt) {
        const parsed = new Date(rawSetAt);
        if (!isNaN(parsed.getTime()) && parsed.getFullYear() > 1970) bioDate = parsed.toLocaleString("es-CO");
      }
    }

    const countryData = pn ? detectCountry(pn) : { info: null as CountryInfo | null, localTime: "Desconocida" };
    const formattedPhone = pn ? formatInternationalPhone(pn, countryData.info?.code) : "No resuelto";

    let groupRole = "Fuera del grupo / Chat privado";
    const selfParticipant = (groupMeta?.participants || []).find((p: any) => {
      const pLid = digits(String(p.lid || ""));
      const pPn = digits(String(p.phoneNumber || ""));
      return (lid && pLid === lid) || (pn && pPn === pn) || digits(String(p.id || "")) === inputId;
    }) as any;
    if (selfParticipant) {
      if (selfParticipant.admin === "superadmin") groupRole = "👑 Creador del Grupo (SuperAdmin)";
      else if (selfParticipant.admin === "admin") groupRole = "🛡️ Administrador";
      else groupRole = "👤 Miembro";
    }

    let isMuted = false;
    if (from.endsWith("@g.us") && typeof dbAny?.getGroup === "function") {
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
      selfParticipant?.name ||
      selfParticipant?.notify ||
      (contextInfo?.participant === rawInput ? msg.pushName : null) ||
      "No registrado";

    const lines: string[] = [
      `🔎 *${fytBold("INSPECCIÓN AVANZADA @usuario / LID")}*`,
      ``,
      `╭─〔 🛰️ *DATOS DE RASTREO* 〕`,
      `┃ 📥 *Entrada:* \`${rawInput}\``,
      `┃ 🧩 *Servidor origen:* \`${server}\``,
      `┃ 🎯 *Vía de captura:* ${origin}`,
      `┃ 🔓 *Motor de resolución:* ${via}`,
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

    if (pn) {
      lines.push(
        ``,
        `╭─〔 🌍 *GEOLOCALIZACIÓN TELEFÓNICA* 〕`,
        `┃ 🏳️ *País:* ${countryData.info ? `${countryData.info.flag} ${countryData.info.name}` : "🏳️ Desconocido"}`,
        `┃ 📡 *Prefijo ITU-T:* ${countryData.info ? `+${countryData.info.code}` : "N/A"}`,
        `┃ 🕒 *Zona horaria:* \`${countryData.info?.tz || "N/A"}\``,
        `┃ ⌚ *Hora local estimada:* ${countryData.localTime}`,
        `╰─────────────────────`
      );
    }

    lines.push(
      ``,
      `╭─〔 📝 *PERFIL Y METADATOS* 〕`,
      `┃ 💬 *Info / Bio:* ${bioText}`,
      `┃ 📅 *Fecha de Bio:* ${bioDate}`,
      `┃ 🖼️ *Foto de perfil:* ${ppUrl ? "Pública (Adjunta)" : "Privada / Sin foto"}`,
      `┃ 🏰 *Rol en este chat:* ${groupRole}`,
      ...(from.endsWith("@g.us") ? [`┃ 🤐 *Silenciado aquí:* ${isMuted ? "Sí 🔇" : "No 🔊"}`] : []),
      `╰─────────────────────`
    );

    if (bizProfile) {
      lines.push(
        ``,
        `╭─〔 🏢 *WHATSAPP BUSINESS* 〕`,
        `┃ 🏷️ *Categoría:* ${(bizProfile as any).category || "Comercio"}`,
        `┃ 📄 *Descripción:* ${String((bizProfile as any).description || "Sin descripción").slice(0, 120)}`,
        ...((bizProfile as any).email ? [`┃ 📧 *Email:* ${(bizProfile as any).email}`] : []),
        ...((bizProfile as any).website?.[0] ? [`┃ 🌐 *Web:* ${(bizProfile as any).website[0]}`] : []),
        ...((bizProfile as any).address ? [`┃ 📍 *Dirección:* ${(bizProfile as any).address}`] : []),
        `╰─────────────────────`
      );
    }

    if (dbUserRecord || botRecord) {
      const isOwner = pn === "573118353868" || (pn && dbAny?.hasRole?.(pnJid(pn), "owner"));
      const isMod = pn && dbAny?.hasRole?.(pnJid(pn), "mod");
      lines.push(
        ``,
        `╭─〔 🗄️ *REGISTRO EN AURADB* 〕`,
        `┃ 🎖️ *Rango Global:* ${isOwner ? "👑 Owner" : isMod ? "⚡ Moderador" : "👤 Usuario Estándar"}`,
        `┃ 🤖 *Es Instancia Bot:* ${botRecord ? `✅ Sí (${botRecord.bot_type || "Sub-Bot"} - ${botRecord.status})` : "No"}`,
        ...(dbUserRecord?.coins !== undefined ? [`┃ 🪙 *Monedas:* ${dbUserRecord.coins}`] : []),
        ...(dbUserRecord?.bank !== undefined ? [`┃ 🏦 *Banco:* ${dbUserRecord.bank}`] : []),
        ...(dbUserRecord?.level !== undefined ? [`┃ 📈 *Nivel:* ${dbUserRecord.level}`] : []),
        `╰─────────────────────`
      );
    }

    if (!pn && attempts.length) {
      lines.push(
        ``,
        `╭─〔 🧪 *MOTORES AGOTADOS* 〕`,
        ...attempts.map((a) => `┃ ✖️ ${a}`),
        `╰─────────────────────`,
        ``,
        watchArmed
          ? `⏳ *Solicitud de número enviada.* Esperando respuesta del Meta (hasta 120s)…`
          : `💡 Reintenta con \`--forcar\` para pedir el número directamente al Meta.`
      );
    }

    const reportCaption = lines.join("\n");
    const mentionList = [pn && pnJid(pn), lid && lidJid(lid)].filter((x): x is string => Boolean(x));

    await react(pn ? "✅" : "⚠️").catch(() => undefined);

    if (ppUrl) {
      try {
        return await sock.sendMessage(
          sender,
          { image: { url: ppUrl }, caption: reportCaption, mentions: mentionList },
          { quoted: msg as any }
        );
      } catch {}
    }

    return sock.sendMessage(
      sender,
      { text: reportCaption, mentions: mentionList },
      { quoted: msg as any }
    );
  },
};
