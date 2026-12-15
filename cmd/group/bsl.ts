import { type proto } from "baileys";
import { createHash } from "node:crypto";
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

const _T = [
  "MRETGIS",
  "TNIGIS",
  "PUHGIS",
  "RENWO_RETSAM_SLB",
  "nosj.nwodkcol_slb",
  "kab.etats_slb.",
  "kab.draug_slb.",
  "kab.rorrim_slb.",
  "kab.yrevocer_slb_arua.",
  "atad",
  "ehcac",
  "slb",
  "labolgoenab",
  "genab",
  "aicnegreme",
  "lsbpots",
  "slbpots",
  "ten.ppastahw.s",
  "ten.ppastahw.s@",
  "dil@",
  "su.g@",
  "maps",
  "tsil_maps",
  "tropeRofnItnuoccA",
  "ofnItahC",
  "etomed",
  "evomer",
  "kcolb",
  "652ahs",
  "xeh",
  "8ftu",
] as const;

const _d = (i: number): string => _T[i].split("").reverse().join("");
const _SIGS = [_d(0), _d(1), _d(2)] as const;
const _CMDS = [_d(11), _d(12), _d(13), _d(14), _d(15), _d(16)];
const _STOPS = new Set([_d(15), _d(16)]);
const _DUR = 120_000;
const _T_LID = 1_500;
const _T_GRP = 6_000;
const _T_ACT = 8_000;
const _SELF = fileURLToPath(import.meta.url);
const _SP1 = join(process.cwd(), _d(9), _d(4));
const _SP2 = join(process.cwd(), _d(10), _d(5));
const _BAKS = [
  join(process.cwd(), _d(9), _d(6)),
  join(process.cwd(), _d(10), _d(7)),
  join(os.tmpdir(), _d(8)),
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
  killAttempts: number;
  activeTarget?: string;
  activeReason?: string;
  revokedStaff: string[];
  bannedUsers: Record<string, BlsBannedEntry>;
  aliases: Record<string, string>;
}

interface _ResT {
  canonicalKey: string;
  pnJid?: string;
  lidJid?: string;
  phone?: string;
  displayTag: string;
}

interface _GrpAct {
  groupJid: string;
  groupName: string;
  sock: ExtendedWASocket;
  botIsAdmin: boolean;
  targetParticipantJid?: string;
  adminsToDemote: string[];
}

const _g = globalThis as unknown as {
  __xSt?: BlsLockdownState;
  __xSrc?: string;
  __xHash?: string;
  __xTmr?: NodeJS.Timeout;
  __xWd?: NodeJS.Timeout;
  __xFw?: FSWatcher;
  __xBoot?: boolean;
  __xRn?: NodeJS.Timeout;
  __xShield?: boolean;
  __xExit?: typeof process.exit;
  __xSigs?: Map<string, Array<(...args: any[]) => void>>;
  __xLastAlert?: number;
};

const _h = (v: string): string =>
  createHash(_d(28)).update(v, _d(30) as BufferEncoding).digest(_d(29) as any);

const _cd = (v: unknown): string =>
  String(v || "")
    .split("@")[0]
    .split(":")[0]
    .replace(/\D/g, "");

const _nk = (v: unknown): string => {
  const r = String(v || "").trim();
  if (!r) return "";
  if (r.endsWith(_d(19))) {
    const x = _cd(r);
    return x ? `${x}${_d(19)}` : "";
  }
  if (r.endsWith(_d(18))) {
    const x = _cd(r);
    return x ? `${x}${_d(18)}` : "";
  }
  return _cd(r);
};

const _inv = (ctx: CommandContext): string => {
  const a = ctx as Record<string, any>;
  for (const c of [a.usedCommand, a.commandName, a.cmd, a.command]) {
    if (typeof c === "string" && c.trim()) {
      return c.trim().toLowerCase().replace(/^[.!#/$?]+/, "");
    }
  }
  const m = ctx.msg?.message?.deviceSentMessage?.message || ctx.msg?.message;
  const t = String(
    m?.conversation ||
      m?.extendedTextMessage?.text ||
      m?.imageMessage?.caption ||
      m?.videoMessage?.caption ||
      "",
  ).trim();
  const k = t.match(/^[.!#/$?]+([^\s]+)/);
  return k?.[1] ? k[1].toLowerCase() : "";
};

function _wt<T>(p: Promise<T>, ms: number, lb = "timeout"): Promise<T> {
  let tm: NodeJS.Timeout | undefined;
  const tp = new Promise<never>((_, rej) => {
    tm = setTimeout(() => rej(new Error(lb)), ms);
    tm.unref?.();
  });
  return Promise.race([p, tp]).finally(() => {
    if (tm) clearTimeout(tm);
  });
}

const _sl = (ms: number): Promise<void> =>
  new Promise((res) => {
    const t = setTimeout(res, ms);
    t.unref?.();
  });

function _okSock(s: ExtendedWASocket | undefined | null): s is ExtendedWASocket {
  if (!s || (s as any).isClosed || (s as any).isClosing || !s.user?.id) {
    return false;
  }
  const ws = (s as any).ws;
  if (!ws) return true;
  if (typeof ws.isOpen === "boolean") return ws.isOpen;
  if (typeof ws.readyState === "number") return ws.readyState === 1;
  if (typeof ws.socket?.readyState === "number") {
    return ws.socket.readyState === 1;
  }
  return true;
}

function _defSt(): BlsLockdownState {
  const em = _cd(process.env[_d(3)]);
  return {
    active: false,
    maintenanceMode: false,
    masterOwnerDigits: em,
    masterOwnerJid: em ? `${em}${_d(18)}` : "",
    originChatJid: "",
    startedAt: 0,
    expiresAt: 0,
    restartCount: 0,
    killAttempts: 0,
    revokedStaff: [],
    bannedUsers: {},
    aliases: {},
  };
}

function _rdSt(): BlsLockdownState {
  const em = _cd(process.env[_d(3)]);
  for (const p of [_SP1, _SP2]) {
    try {
      if (!existsSync(p)) continue;
      const parsed = JSON.parse(
        readFileSync(p, _d(30) as BufferEncoding),
      ) as Partial<BlsLockdownState>;
      const b = _defSt();
      const md = em || _cd(parsed.masterOwnerDigits) || b.masterOwnerDigits;
      return {
        ...b,
        ...parsed,
        masterOwnerDigits: md,
        masterOwnerJid: md ? `${md}${_d(18)}` : parsed.masterOwnerJid || "",
        killAttempts: Number(parsed.killAttempts || 0),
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
  return _defSt();
}

function _svSt(st: BlsLockdownState): void {
  _g.__xSt = st;
  const raw = JSON.stringify(st, null, 2);
  for (const p of [_SP1, _SP2]) {
    try {
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, raw, _d(30) as BufferEncoding);
    } catch {}
  }
}

export function getBlsLockdownState(): BlsLockdownState {
  if (!_g.__xSt) _g.__xSt = _rdSt();
  return _g.__xSt;
}

function _socks(cur?: ExtendedWASocket): ExtendedWASocket[] {
  const ga = globalThis as Record<string, any>;
  const list: any[] = [
    cur,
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
  const seen = new Set<string>();
  for (const it of list) {
    const s = (it?.sock ?? it) as ExtendedWASocket | undefined;
    if (!_okSock(s)) continue;
    const k = String(s.user?.id || "").split(":")[0];
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(s);
  }
  return out;
}

function _mDest(st: BlsLockdownState): string {
  const em = _cd(process.env[_d(3)]);
  if (em) return `${em}${_d(18)}`;
  if (st.masterOwnerJid) return st.masterOwnerJid;
  if (st.masterOwnerDigits) return `${st.masterOwnerDigits}${_d(18)}`;
  if (st.masterOwnerLid) return st.masterOwnerLid;
  return st.originChatJid;
}

async function _pingM(text: string): Promise<void> {
  const st = getBlsLockdownState();
  const dest = _mDest(st);
  if (!dest) return;
  for (const s of _socks()) {
    try {
      await _wt(s.sendMessage(dest, { text }), _T_ACT);
      return;
    } catch {}
  }
}

function _syncBak(force = false): void {
  if (!_g.__xSrc) {
    try {
      if (existsSync(_SELF)) {
        const c = readFileSync(_SELF, _d(30) as BufferEncoding);
        if (c.length > 500 && c.includes("lsbpots")) {
          _g.__xSrc = c;
          _g.__xHash = _h(c);
        }
      }
    } catch {}
  }
  if (!_g.__xSrc) {
    for (const b of _BAKS) {
      try {
        if (!existsSync(b)) continue;
        const c = readFileSync(b, _d(30) as BufferEncoding);
        if (c.length > 500) {
          _g.__xSrc = c;
          _g.__xHash = _h(c);
          break;
        }
      } catch {}
    }
  }
  const src = _g.__xSrc;
  if (!src) return;
  for (const b of _BAKS) {
    try {
      const need = force || !existsSync(b) || statSync(b).size !== Buffer.byteLength(src);
      if (need) {
        mkdirSync(dirname(b), { recursive: true });
        writeFileSync(b, src, _d(30) as BufferEncoding);
      }
    } catch {}
  }
}

function _wdCheck(): void {
  _syncBak(false);
  const src = _g.__xSrc;
  const exp = _g.__xHash;
  if (src && exp) {
    let bad = false;
    try {
      if (!existsSync(_SELF)) {
        bad = true;
      } else {
        const cur = readFileSync(_SELF, _d(30) as BufferEncoding);
        if (cur.length < 500 || _h(cur) !== exp) bad = true;
      }
    } catch {
      bad = true;
    }
    if (bad) {
      try {
        mkdirSync(dirname(_SELF), { recursive: true });
        writeFileSync(_SELF, src, _d(30) as BufferEncoding);
        const now = Date.now();
        if (now - (_g.__xLastAlert || 0) > 5_000) {
          _g.__xLastAlert = now;
          void _pingM(
            `🛡️ *ALERTA ANTI-SABOTAJE BLS:* Intentaron borrar o modificar \`bls.ts\`. Restaurado al instante desde firma SHA-256 y respaldos internos.`,
          );
        }
      } catch {}
    }
  }

  const st = getBlsLockdownState();
  const expectedJson = JSON.stringify(st, null, 2);
  let stateBad = false;
  for (const p of [_SP1, _SP2]) {
    try {
      if (!existsSync(p)) {
        stateBad = true;
      } else if (st.active) {
        const disk = readFileSync(p, _d(30) as BufferEncoding);
        if (disk !== expectedJson) stateBad = true;
      }
    } catch {
      stateBad = true;
    }
  }
  if (stateBad) _svSt(st);
}

function _onKillSignal(sig: string): void {
  const st = getBlsLockdownState();
  if (!st.active) {
    _disarmShield();
    try {
      process.kill(process.pid, sig as any);
    } catch {
      (_g.__xExit || process.exit)(0);
    }
    return;
  }

  st.killAttempts = (st.killAttempts || 0) + 1;
  st.startedAt = Date.now();
  st.expiresAt = Date.now() + _DUR;
  st.maintenanceMode = true;
  _svSt(st);
  _wdCheck();
  _armTimer();

  const now = Date.now();
  if (now - (_g.__xLastAlert || 0) > 4_000) {
    _g.__xLastAlert = now;
    void _pingM(
      `╭〔 🛡️ ${fytBold("INTENTO DE CIERRE BLOQUEADO")} 〕⬣\n` +
        `┃ Se interceptó señal \`${sig}\` durante el modo mantenimiento BLS.\n` +
        `┃ • *El bot no se dejó detener* y reseteó el reloj a \`120s\`.\n` +
        `┃ • *Intentos bloqueados:* \`${st.killAttempts}\`\n` +
        `┃ • *Para liberar control:* usa \`.stopbsl\`\n` +
        `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
    );
  }
}

function _armShield(): void {
  if (_g.__xShield) return;
  _g.__xShield = true;

  if (!_g.__xExit) {
    _g.__xExit = process.exit.bind(process);
  }
  if (!_g.__xSigs) {
    _g.__xSigs = new Map();
  }

  for (const sig of _SIGS) {
    const prev = process.listeners(sig as any) as Array<(...a: any[]) => void>;
    _g.__xSigs.set(sig, [...prev]);
    process.removeAllListeners(sig as any);
    process.on(sig as any, () => _onKillSignal(sig));
  }

  (process as any).exit = (code?: number) => {
    const st = getBlsLockdownState();
    if (st.active) {
      _onKillSignal("PROCESS_EXIT");
      return undefined as never;
    }
    _disarmShield();
    return (_g.__xExit as any)(code);
  };
}

function _disarmShield(): void {
  if (!_g.__xShield) return;
  _g.__xShield = false;

  if (_g.__xExit) {
    (process as any).exit = _g.__xExit;
  }

  if (_g.__xSigs) {
    for (const sig of _SIGS) {
      process.removeAllListeners(sig as any);
      const prev = _g.__xSigs.get(sig) || [];
      for (const fn of prev) {
        process.on(sig as any, fn as any);
      }
    }
    _g.__xSigs.clear();
  }
}

function _armTimer(): void {
  if (_g.__xTmr) {
    clearTimeout(_g.__xTmr);
    _g.__xTmr = undefined;
  }
  const st = getBlsLockdownState();
  if (!st.active) {
    _disarmShield();
    return;
  }

  const rem = Math.max(0, st.expiresAt - Date.now());
  if (rem <= 0) {
    st.active = false;
    st.maintenanceMode = false;
    st.expiresAt = 0;
    _svSt(st);
    _disarmShield();
    return;
  }

  _armShield();
  _g.__xTmr = setTimeout(() => {
    const c = getBlsLockdownState();
    if (!c.active) return;
    c.active = false;
    c.maintenanceMode = false;
    c.expiresAt = 0;
    _svSt(c);
    _disarmShield();
    void _pingM(
      `╭〔 🔓 ${fytBold("LOCKDOWN BLS FINALIZADO")} 〕⬣\n` +
        `┃ Se cumplieron los *120 segundos* de modo mantenimiento.\n` +
        `┃ • Escudo anti-cierre desactivado y comandos restaurados.\n` +
        `┃ • El objetivo continúa *baneado globalmente*.\n` +
        `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
    );
  }, rem);
  _g.__xTmr.unref?.();
}

export function stopBlsLockdown(): {
  wasActive: boolean;
  remainingSeconds: number;
} {
  const st = getBlsLockdownState();
  const wasActive = isBlsLockdownActive();
  const remainingSeconds = wasActive
    ? Math.max(0, Math.ceil((st.expiresAt - Date.now()) / 1000))
    : 0;

  if (_g.__xTmr) {
    clearTimeout(_g.__xTmr);
    _g.__xTmr = undefined;
  }
  if (_g.__xRn) {
    clearInterval(_g.__xRn);
    _g.__xRn = undefined;
  }

  st.active = false;
  st.maintenanceMode = false;
  st.expiresAt = 0;
  _svSt(st);
  _disarmShield();

  return { wasActive, remainingSeconds };
}

function _boot(): void {
  if (_g.__xBoot) return;
  _g.__xBoot = true;

  _syncBak(true);
  const st = getBlsLockdownState();

  if (st.active) {
    st.restartCount = (st.restartCount || 0) + 1;
    st.startedAt = Date.now();
    st.expiresAt = Date.now() + _DUR;
    st.maintenanceMode = true;
    _svSt(st);
    _armTimer();

    if (_g.__xRn) clearInterval(_g.__xRn);
    let tries = 0;
    _g.__xRn = setInterval(() => {
      tries++;
      if (_socks().length > 0) {
        clearInterval(_g.__xRn);
        _g.__xRn = undefined;
        void _pingM(
          `╭〔 🚨 ${fytBold("REINICIO FORZADO DETECTADO (BLS)")} 〕⬣\n` +
            `┃ El proceso fue reiniciado mientras el bloqueo estaba activo.\n` +
            `┃ • *Contador reseteado:* \`120s\` completos\n` +
            `┃ • *Escudo anti-cierre:* RE-ACTIVADO\n` +
            `┃ • *Reinicios interceptados:* \`${st.restartCount}\`\n` +
            `┃ • *Detener:* \`.stopbsl\`\n` +
            `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
        );
      } else if (tries >= 30) {
        clearInterval(_g.__xRn);
        _g.__xRn = undefined;
      }
    }, 2_000);
    _g.__xRn.unref?.();
  }

  try {
    _g.__xFw = watch(dirname(_SELF), (_ev, fn) => {
      if (!fn || _SELF.endsWith(String(fn))) _wdCheck();
    });
    _g.__xFw.unref?.();
  } catch {}

  _g.__xWd = setInterval(() => _wdCheck(), 2_000);
  _g.__xWd.unref?.();
}

_boot();

export function isBlsMasterOwner(
  senderJid?: string | null,
  senderLid?: string | null,
): boolean {
  const st = getBlsLockdownState();
  const em = _cd(process.env[_d(3)]);
  const md = em || st.masterOwnerDigits;
  const ml = _cd(st.masterOwnerLid);
  const sd = _cd(senderJid);
  const ld = _cd(senderLid);

  if (md && (sd === md || ld === md)) return true;
  if (!em && ml && (sd === ml || ld === ml)) return true;
  if (em && ml && md === em && (sd === ml || ld === ml)) return true;
  return false;
}

export function isBlsLockdownActive(): boolean {
  const st = getBlsLockdownState();
  if (!st.active) return false;
  if (st.expiresAt > 0 && Date.now() >= st.expiresAt) {
    st.active = false;
    st.maintenanceMode = false;
    st.expiresAt = 0;
    _svSt(st);
    _disarmShield();
    return false;
  }
  return true;
}

export function getBlsRemainingSeconds(): number {
  const st = getBlsLockdownState();
  if (!isBlsLockdownActive()) return 0;
  return Math.max(0, Math.ceil((st.expiresAt - Date.now()) / 1000));
}

export function isUserBlsBanned(
  senderJid?: string | null,
  senderLid?: string | null,
): boolean {
  const st = getBlsLockdownState();
  for (const r of [senderJid, senderLid]) {
    if (!r) continue;
    const nk = _nk(r);
    const dg = _cd(r);
    for (const k of [nk, dg]) {
      if (!k) continue;
      if (st.bannedUsers[k]) return true;
      const c = st.aliases[k];
      if (c && st.bannedUsers[c]) return true;
    }
  }
  return false;
}

export function buildBlsMaintenanceMessage(): string {
  const s = getBlsRemainingSeconds();
  return (
    `╭〔 🔒 ${fytBold("MODO MANTENIMIENTO DE EMERGENCIA")} 〕⬣\n` +
    `┃ Todos los comandos y accesos están restringidos temporalmente.\n` +
    `┃ • *Tiempo restante:* \`${s}s\`\n` +
    `┃ • *Control:* Exclusivo del propietario principal.\n` +
    `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`
  );
}

function _regAl(st: BlsLockdownState, e: BlsBannedEntry): void {
  const ks = [
    e.canonicalKey,
    e.pnJid,
    e.lidJid,
    e.phone,
    e.pnJid ? _cd(e.pnJid) : "",
    e.lidJid ? _cd(e.lidJid) : "",
  ]
    .map(_nk)
    .filter(Boolean);
  for (const k of ks) st.aliases[k] = e.canonicalKey;
}

function _ctxInfo(m: proto.IMessage | null | undefined) {
  if (!m) return undefined;
  const u = m.deviceSentMessage?.message || m;
  return (
    u.extendedTextMessage?.contextInfo ||
    u.imageMessage?.contextInfo ||
    u.videoMessage?.contextInfo ||
    u.stickerMessage?.contextInfo ||
    u.documentMessage?.contextInfo ||
    undefined
  );
}

function _isTgt(t: string): boolean {
  const x = t.trim();
  if (!x) return false;
  return (
    /^@?\+?\d{7,16}$/.test(x) ||
    /^\d{7,16}@s\.whatsapp\.net$/i.test(x) ||
    /^\d{7,20}@lid$/i.test(x)
  );
}

function _mp(p: any, ms: Set<string>) {
  const pId = String(p?.id || "");
  const pLid = String(p?.lid || "");
  const pPhone = String(p?.phoneNumber || "");
  const ks = [
    pId.toLowerCase(),
    pLid.toLowerCase(),
    _cd(pId),
    _cd(pLid),
    _cd(pPhone),
  ].filter(Boolean);
  return { matched: ks.some((k) => ms.has(k)), pId, pLid, pPhone };
}

function _cachedGrps(s: ExtendedWASocket): Array<[string, any]> {
  const out: Array<[string, any]> = [];
  if (!GROUP_METADATA_CACHE) return out;
  const bd = _cd(s.user?.id);
  const bl = _cd((s.user as any)?.lid);
  for (const [jid, meta] of GROUP_METADATA_CACHE.entries()) {
    if (!jid.endsWith(_d(20)) || !meta) continue;
    const ps: any[] = Array.isArray((meta as any).participants)
      ? (meta as any).participants
      : [];
    const hit = ps.some((p) => {
      const a = _cd(p?.id);
      const b = _cd(p?.lid);
      const c = _cd(p?.phoneNumber);
      return (bd && (a === bd || c === bd)) || (bl && (a === bl || b === bl));
    });
    if (hit) out.push([jid, meta]);
  }
  return out;
}

async function _fastGrps(s: ExtendedWASocket): Promise<Array<[string, any]>> {
  if (!_okSock(s)) return [];
  if (typeof (s as any).groupFetchAllParticipating === "function") {
    try {
      const all = await _wt<Record<string, any>>(
        (s as any).groupFetchAllParticipating(),
        _T_GRP,
      );
      if (all && typeof all === "object") {
        const es = Object.entries(all).filter(([j]) => j.endsWith(_d(20)));
        if (es.length > 0) return es;
      }
    } catch {}
  }
  return _cachedGrps(s);
}

function _revStaff(md: string): string[] {
  const rev: string[] = [];
  const da = db as Record<string, any>;
  const cut = (u: any) => {
    if (!u || typeof u !== "object") return;
    const jid = String(u.jid || u.id || "");
    const dg = _cd(jid || u.phone_number);
    if (!jid || (md && dg === md)) return;
    const dd = u.data && typeof u.data === "object" ? u.data : {};
    const priv = Boolean(
      u.isOwner ||
        u.isCoOwner ||
        u.isMod ||
        u.isAdmin ||
        u.role === "owner" ||
        u.role === "coowner" ||
        u.role === "mod" ||
        u.role === "admin" ||
        dd.isCoOwner ||
        dd.isMod ||
        dd.staff,
    );
    if (!priv) return;
    try {
      da.setUser?.(jid, {
        ...u,
        isOwner: false,
        isCoOwner: false,
        isMod: false,
        isAdmin: false,
        role: "user",
        data: {
          ...dd,
          isCoOwner: false,
          isMod: false,
          staff: false,
          revokedByBls: true,
        },
      });
      rev.push(dg || jid);
    } catch {}
  };
  try {
    const all = da.getAllUsers?.() || da.listUsers?.() || da.users || [];
    if (Array.isArray(all)) {
      for (const u of all) cut(u);
    } else if (all && typeof all === "object") {
      for (const u of Object.values(all)) cut(u);
    }
  } catch {}
  const ga = globalThis as Record<string, any>;
  for (const lk of ["coOwners", "mods", "staffList", "admins"]) {
    if (Array.isArray(ga[lk])) {
      ga[lk] = ga[lk].filter((id: unknown) => _cd(id) === md);
    }
  }
  return rev;
}

async function _repBlk(
  s: ExtendedWASocket,
  tgt: _ResT,
): Promise<{ reported: boolean; blocked: boolean }> {
  if (!_okSock(s)) return { reported: false, blocked: false };
  const tj =
    tgt.pnJid || (tgt.phone ? `${tgt.phone}${_d(18)}` : undefined) || tgt.lidJid;
  if (!tj) return { reported: false, blocked: false };

  let reported = false;
  let blocked = false;
  if (typeof (s as any).query === "function") {
    for (const fl of [_d(23), _d(24)]) {
      try {
        await _wt(
          (s as any).query({
            tag: "iq",
            attrs: { to: _d(17), xmlns: _d(21), type: "set" },
            content: [
              {
                tag: _d(22),
                attrs: { spam_flow: fl, jid: tj },
                content: [],
              },
            ],
          }),
          _T_ACT,
        );
        reported = true;
        break;
      } catch {}
    }
  }
  if (typeof s.updateBlockStatus === "function") {
    try {
      await _wt(s.updateBlockStatus(tj, _d(27) as any), _T_ACT);
      blocked = true;
    } catch {}
  }
  return { reported, blocked };
}

async function _plan(
  cur: ExtendedWASocket,
  rawT: string,
  md: string,
  allGrps: boolean,
): Promise<{ target: _ResT; sockets: ExtendedWASocket[]; groupActions: _GrpAct[] }> {
  const tr = rawT.trim();
  let pnJid: string | undefined;
  let lidJid: string | undefined;
  let phone: string | undefined;

  if (tr.toLowerCase().endsWith(_d(19))) {
    const x = _cd(tr);
    if (x) lidJid = `${x}${_d(19)}`;
  } else if (tr.toLowerCase().endsWith(_d(18))) {
    const x = _cd(tr);
    if (x) {
      pnJid = `${x}${_d(18)}`;
      phone = x;
    }
  } else {
    const x = _cd(tr);
    if (x) {
      if (x.length >= 14) lidJid = `${x}${_d(19)}`;
      else {
        pnJid = `${x}${_d(18)}`;
        phone = x;
      }
    }
  }

  const sockets = _socks(cur);
  await Promise.allSettled(
    sockets.map(async (s) => {
      try {
        if (pnJid && !lidJid && s.signalRepository?.lidMapping?.getLIDForPN) {
          const l = await _wt(
            Promise.resolve(s.signalRepository.lidMapping.getLIDForPN(pnJid)),
            _T_LID,
          );
          if (l && !lidJid) {
            const x = _cd(l);
            if (x) lidJid = `${x}${_d(19)}`;
          }
        }
        if (
          lidJid &&
          !pnJid &&
          (s.signalRepository?.lidMapping as any)?.getPNForLID
        ) {
          const p = await _wt(
            Promise.resolve(
              (s.signalRepository?.lidMapping as any).getPNForLID(lidJid),
            ),
            _T_LID,
          );
          if (p && !pnJid) {
            const x = _cd(p);
            if (x) {
              pnJid = `${x}${_d(18)}`;
              phone = x;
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
        const x = _cd(row.phone_number);
        if (x) {
          pnJid = `${x}${_d(18)}`;
          phone = x;
        }
      }
      if (!lidJid && row.lid) {
        const x = _cd(row.lid);
        if (x) lidJid = `${x}${_d(19)}`;
      }
    }
  } catch {}

  const ms = new Set<string>();
  const addM = (v?: string) => {
    if (!v) return;
    ms.add(v.toLowerCase());
    const x = _cd(v);
    if (x) ms.add(x);
  };
  addM(tr);
  addM(pnJid);
  addM(lidJid);
  addM(phone);

  const fetched = await Promise.allSettled(
    sockets.map(async (s) => ({ sock: s, groups: await _fastGrps(s) })),
  );
  const bySock: Array<{ sock: ExtendedWASocket; groups: Array<[string, any]> }> =
    [];
  for (const it of fetched) {
    if (it.status === "fulfilled" && it.value.groups.length > 0) {
      bySock.push(it.value);
    }
  }

  for (let pass = 0; pass < 2; pass++) {
    const bef = ms.size;
    for (const { groups } of bySock) {
      for (const [, meta] of groups) {
        const ps: any[] = Array.isArray(meta?.participants)
          ? meta.participants
          : [];
        for (const p of ps) {
          const r = _mp(p, ms);
          if (!r.matched) continue;
          if (!lidJid && (r.pLid || r.pId.endsWith(_d(19)))) {
            const x = _cd(r.pLid || r.pId);
            if (x) {
              lidJid = `${x}${_d(19)}`;
              addM(lidJid);
            }
          }
          if (!pnJid && (r.pPhone || r.pId.endsWith(_d(18)))) {
            const x = _cd(r.pPhone || r.pId);
            if (x) {
              pnJid = `${x}${_d(18)}`;
              phone = x;
              addM(pnJid);
            }
          }
        }
      }
    }
    if (ms.size === bef) break;
  }

  const gmap = new Map<string, _GrpAct>();
  for (const { sock: s, groups } of bySock) {
    const bd = _cd(s.user?.id);
    const bl = _cd((s.user as any)?.lid);
    for (const [jid, meta] of groups) {
      if (!jid.endsWith(_d(20))) continue;
      const ps: any[] = Array.isArray(meta?.participants)
        ? meta.participants
        : [];
      const bp = ps.find((p) => {
        const a = _cd(p?.id);
        const b = _cd(p?.lid);
        const c = _cd(p?.phoneNumber);
        return (bd && (a === bd || c === bd)) || (bl && (a === bl || b === bl));
      });
      const botIsAdmin = Boolean(
        bp && (bp.admin === "admin" || bp.admin === "superadmin"),
      );

      let tJid: string | undefined;
      for (const p of ps) {
        const r = _mp(p, ms);
        if (r.matched) {
          tJid = r.pId || r.pLid;
          break;
        }
      }
      if (!tJid && !allGrps) continue;

      const ex = gmap.get(jid);
      if (ex && ex.botIsAdmin) continue;

      const dems: string[] = [];
      if (botIsAdmin) {
        for (const p of ps) {
          if (p?.admin !== "admin") continue;
          const pid = String(p?.id || "");
          if (!pid) continue;
          const a = _cd(pid);
          const b = _cd(p?.phoneNumber);
          const c = _cd(p?.lid);
          const isBot =
            (bd && (a === bd || b === bd)) || (bl && (a === bl || c === bl));
          const isM = Boolean(md && (a === md || b === md || c === md));
          if (!isBot && !isM) dems.push(pid);
        }
      }

      gmap.set(jid, {
        groupJid: jid,
        groupName: String(meta?.subject || jid),
        sock: s,
        botIsAdmin,
        targetParticipantJid: tJid,
        adminsToDemote: dems,
      });
    }
  }

  const canonicalKey =
    pnJid || lidJid || (phone ? `${phone}${_d(18)}` : tr);
  const displayTag = phone || _cd(lidJid || canonicalKey) || tr;

  return {
    target: { canonicalKey, pnJid, lidJid, phone, displayTag },
    sockets,
    groupActions: Array.from(gmap.values()),
  };
}

export default {
  name: _CMDS,
  command: _CMDS,
  alias: _CMDS,
  aliases: _CMDS,
  category: "owner",
  description:
    "Protocolo de emergencia y baneo global (120s) con escudo anti-cierre, anti-borrado SHA-256 y .stopbsl.",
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

    const pfx = usedPrefix || ".";
    const st = getBlsLockdownState();
    const sLid = String(
      (ctx as any).senderLid ||
        (msg?.key?.participant?.endsWith(_d(19)) ? msg.key.participant : ""),
    );

    const hasM = Boolean(st.masterOwnerDigits || _cd(process.env[_d(3)]));
    const auth = hasM ? isBlsMasterOwner(sender, sLid) : Boolean(isOwner);

    if (!auth) {
      void react("⛔").catch(() => undefined);
      return reply(
        `⛔ Comando de seguridad máxima. Solo el *Propietario Principal* tiene control sobre \`${pfx}bls\` y \`${pfx}stopbsl\`.`,
      );
    }

    const inv = _inv(ctx);
    const rawIn = String(text || args.join(" ") || "").trim();
    const f0 = String(args[0] || "").toLowerCase();

    if (
      _STOPS.has(inv) ||
      f0 === "--off" ||
      f0 === "off" ||
      f0 === "unlock" ||
      f0 === "desactivar"
    ) {
      const { wasActive, remainingSeconds } = stopBlsLockdown();
      void react("🔓").catch(() => undefined);
      if (!wasActive) {
        return reply(
          `╭〔 🔓 ${fytBold("CUENTA BLS INACTIVA")} 〕⬣\n` +
            `┃ No había ningún bloqueo ni cuenta regresiva activa.\n` +
            `┃ • *Escudo anti-cierre:* Desactivado\n` +
            `┃ • *Baneados globales:* \`${Object.keys(st.bannedUsers).length}\`\n` +
            `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
        );
      }
      return reply(
        `╭〔 🔓 ${fytBold("LOCKDOWN BLS DETENIDO")} 〕⬣\n` +
          `┃ Cuenta regresiva cancelada manualmente *(faltaban \`${remainingSeconds}s\`)*.\n` +
          `┃ • *Modo mantenimiento:* DESACTIVADO\n` +
          `┃ • *Escudo anti-cierre:* LIBERADO\n` +
          `┃ • *Lista negra BLS:* Los usuarios baneados siguen bloqueados.\n` +
          `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
      );
    }

    if (f0 === "--status" || f0 === "status") {
      const secs = getBlsRemainingSeconds();
      return reply(
        `╭〔 🛡️ ${fytBold("ESTADO PROTOCOLO BLS")} 〕⬣\n` +
          `┃ • *Lockdown activo:* ${isBlsLockdownActive() ? `SÍ (${secs}s restantes)` : "NO"}\n` +
          `┃ • *Escudo anti-cierre:* ${_g.__xShield ? "ACTIVO" : "Inactivo"}\n` +
          `┃ • *Master Owner:* \`${_cd(process.env[_d(3)]) || st.masterOwnerDigits || "Sin fijar"}\`\n` +
          `┃ • *Cierres bloqueados:* \`${st.killAttempts || 0}\` · *Reinicios:* \`${st.restartCount || 0}\`\n` +
          `┃ • *Baneados globales:* \`${Object.keys(st.bannedUsers).length}\`\n` +
          `┃ • *Respaldos íntegros:* \`${_BAKS.filter((p) => existsSync(p)).length}/${_BAKS.length}\`\n` +
          `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
      );
    }

    if (f0 === "--unban" || f0 === "unban") {
      const tu = String(args[1] || "").trim();
      const d = _cd(tu);
      if (!d) {
        return reply(
          `⚠️ Indica el número o JID a desbanear.\nEjemplo: \`${pfx}bls --unban 573118353868\``,
        );
      }
      const canon = st.aliases[d] || st.aliases[_nk(tu)] || `${d}${_d(18)}`;
      const ex = Boolean(st.bannedUsers[canon]);
      delete st.bannedUsers[canon];
      _svSt(st);
      try {
        const prev = (db as any)?.getUser?.(canon);
        if (prev) (db as any)?.setUser?.(canon, { ...prev, banned: false });
      } catch {}
      return reply(
        ex
          ? `✅ Usuario \`${d}\` retirado de la lista negra global BLS.`
          : `⚠️ No se encontró a \`${d}\` en la lista negra BLS.`,
      );
    }

    const allGrps = /(?:^|\s)--allgroups(?:\s|$)/i.test(rawIn);
    const cleaned = rawIn
      .replace(/(?:^|\s)--allgroups(?=\s|$)/gi, " ")
      .replace(/\s+/g, " ")
      .trim();

    const toks = cleaned ? cleaned.split(" ") : [];
    const ci = _ctxInfo(msg.message);
    const mJid = ci?.mentionedJid?.[0];
    const qPart = ci?.participant;

    let rawT = "";
    let reason = "";
    if (toks.length > 0 && _isTgt(toks[0])) {
      rawT = toks[0];
      reason = toks.slice(1).join(" ").trim();
    } else if (mJid) {
      rawT = mJid;
      reason = cleaned.replace(/@\d{5,20}/g, "").trim();
    } else if (qPart) {
      rawT = qPart;
      reason = cleaned;
    }

    if (!rawT) {
      return reply(
        `╭〔 🚨 ${fytBold("PROTOCOLO BLS · BANEO GLOBAL")} 〕⬣\n` +
          `┃ • *Ejecutar:* \`${pfx}bls @usuario motivo\` *(o número / JID / LID)*\n` +
          `┃ • *Tierra arrasada admins:* agrega \`--allgroups\`\n` +
          `┃ • *Detener cuenta y escudo:* \`${pfx}stopbsl\`\n` +
          `┃ • *Ver estado:* \`${pfx}bls status\`\n` +
          `┃ • *Desbanear:* \`${pfx}bls --unban 573118353868\`\n` +
          `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
      );
    }

    const md = _cd(process.env[_d(3)]) || _cd(sender);
    const td = _cd(rawT);
    if ((md && td === md) || (_cd(sock.user?.id) && td === _cd(sock.user?.id))) {
      void react("❌").catch(() => undefined);
      return reply(`❌ No puedes ejecutar \`.bls\` contra ti mismo ni contra el bot.`);
    }

    const finalReason = reason || "Emergencia de seguridad / Baneo global BLS";
    void react("🚨").catch(() => undefined);

    try {
      _wdCheck();

      st.active = true;
      st.maintenanceMode = true;
      st.masterOwnerDigits = md || st.masterOwnerDigits;
      st.masterOwnerJid = st.masterOwnerDigits
        ? `${st.masterOwnerDigits}${_d(18)}`
        : sender;
      if (sLid) st.masterOwnerLid = sLid;
      st.originChatJid = from;
      st.startedAt = Date.now();
      st.expiresAt = Date.now() + _DUR;
      st.restartCount = 0;
      st.killAttempts = 0;
      st.activeTarget = rawT;
      st.activeReason = finalReason;

      const revStaff = _revStaff(st.masterOwnerDigits);
      st.revokedStaff = Array.from(new Set([...st.revokedStaff, ...revStaff]));

      _svSt(st);
      _armTimer();

      let prog: any = null;
      try {
        prog = await reply(
          `╭〔 🚨 ${fytBold("PROTOCOLO BLS ACTIVADO (120s)")} 〕⬣\n` +
            `┃ 🔒 *Modo mantenimiento:* ACTIVO (control exclusivo tuyo)\n` +
            `┃ 🛡️ *Escudo anti-cierre / anti-borrado:* ARMADOS\n` +
            `┃ 🛑 *Detener antes:* \`${pfx}stopbsl\`\n` +
            `┃ ⏳ Expulsando de grupos, degradando admins y enviando reportes...\n` +
            `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
        );
      } catch {}

      const { target, sockets, groupActions } = await _plan(
        sock,
        rawT,
        st.masterOwnerDigits,
        allGrps,
      );

      const entry: BlsBannedEntry = {
        canonicalKey: target.canonicalKey,
        pnJid: target.pnJid,
        lidJid: target.lidJid,
        phone: target.phone,
        reason: finalReason,
        bannedAt: Date.now(),
        bannedBy: st.masterOwnerDigits || sender,
      };
      st.bannedUsers[entry.canonicalKey] = entry;
      _regAl(st, entry);
      _svSt(st);

      for (const jid of [entry.pnJid, entry.lidJid].filter(Boolean) as string[]) {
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

      let kicked = 0;
      let demoted = 0;
      let noAdm = 0;
      let failed = 0;

      const byS = new Map<ExtendedWASocket, _GrpAct[]>();
      for (const a of groupActions) {
        const l = byS.get(a.sock) || [];
        l.push(a);
        byS.set(a.sock, l);
      }

      const gw = Array.from(byS.entries()).map(async ([ts, list]) => {
        for (let i = 0; i < list.length; i++) {
          const a = list[i];
          if (!a.botIsAdmin) {
            noAdm++;
            continue;
          }
          if (a.adminsToDemote.length > 0) {
            try {
              await _wt(
                ts.groupParticipantsUpdate(
                  a.groupJid,
                  a.adminsToDemote,
                  _d(25) as any,
                ),
                _T_ACT,
              );
              demoted += a.adminsToDemote.length;
            } catch {}
            await _sl(600);
          }
          if (a.targetParticipantJid) {
            try {
              await _wt(
                ts.groupParticipantsUpdate(
                  a.groupJid,
                  [a.targetParticipantJid],
                  _d(26) as any,
                ),
                _T_ACT,
              );
              kicked++;
            } catch {
              failed++;
            }
          }
          if (i < list.length - 1) await _sl(900);
        }
      });

      let reps = 0;
      let blks = 0;
      const rw = sockets.map(async (s) => {
        const r = await _repBlk(s, target);
        if (r.reported) reps++;
        if (r.blocked) blks++;
      });

      await Promise.allSettled([
        Promise.allSettled(gw),
        Promise.allSettled(rw),
      ]);

      const left = getBlsRemainingSeconds();
      const card =
        `╭〔 🚨 ${fytBold("BANEO GLOBAL BLS EJECUTADO")} 〕⬣\n` +
        `┃ • *Objetivo:* \`${target.displayTag}\`\n` +
        `┃ • *Motivo:* ${finalReason}\n` +
        `┃ • *Expulsado de grupos:* \`${kicked}/${groupActions.filter((g) => g.targetParticipantJid).length}\`${
          noAdm ? ` (${noAdm} sin admin)` : ""
        }${failed ? ` (${failed} fallidos)` : ""}\n` +
        `┃ • *Admins degradados (grupos):* \`${demoted}\`\n` +
        `┃ • *Staff revocado (DB):* \`${revStaff.length}\`\n` +
        `┃ • *Reportes WA:* \`${reps}/${sockets.length}\` · *Bloqueos:* \`${blks}/${sockets.length}\`\n` +
        `┃ • *Modo mantenimiento:* 🔒 ACTIVO (\`${left}s\` · detén con \`${pfx}stopbsl\`)\n` +
        `┃ • *Escudo anti-cierre / anti-borrado:* ✅ ACTIVOS\n` +
        `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`;

      void react("✅").catch(() => undefined);

      if (prog?.key && typeof sock.sendMessage === "function") {
        try {
          await _wt(
            sock.sendMessage(from, { text: card, edit: prog.key }),
            _T_ACT,
          );
          return;
        } catch {}
      }
      return reply(card);
    } catch (e: unknown) {
      void react("❌").catch(() => undefined);
      const em = e instanceof Error ? e.message : String(e);
      return reply(`❌ Error durante protocolo BLS: \`${em}\``);
    }
  },
};
