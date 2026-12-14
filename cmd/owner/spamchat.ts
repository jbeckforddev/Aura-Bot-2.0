import type { CommandContext } from "../../types/index.d.ts";
import { fytBold } from "../../core/socketText.ts";

const G = globalThis as any;
const jobs: Map<string, { stop: boolean }> = (G.__spamChatJobs ??= new Map());
const dead: Map<any, number> = (G.__spamDead ??= new Map());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const digits = (j: string) => String(j || "").split("@")[0].split(":")[0].replace(/\D/g, "");
const bare = (j: string) => `${digits(j)}@s.whatsapp.net`;

const CONC = Math.max(1, Number(process.env.SPAM_CONCURRENCY || 25));

/* ───────────────────────── subbots ───────────────────────── */

const isSock = (v: any) =>
  v && typeof v.sendMessage === "function" && v.ws && v.authState?.creds?.me?.id;

const isLive = (s: any) => {
  if (!s?.ws) return false;
  if (typeof s.ws.readyState === "number") return s.ws.readyState === 1;
  if (typeof s.ws.isOpen === "boolean") return s.ws.isOpen;
  return true;
};

function fromAny(x: any): any[] {
  if (!x) return [];
  if (isSock(x)) return [x];
  let arr: any[] = [];
  if (typeof x.values === "function") { try { arr = [...x.values()]; } catch {} }
  else if (Array.isArray(x)) arr = x;
  else if (typeof x === "object") arr = Object.values(x);
  return arr.map((v: any) => v?.sock ?? v?.client ?? v?.conn ?? v).filter(isSock);
}

function pool(ctx: any): any[] {
  const found: any[] = [];
  for (const k of Object.keys(G)) {
    if (k.startsWith("__spam")) continue;
    if (!/sub|bot|conn|sock|client|instance/i.test(k)) continue;
    let v: any;
    try { v = G[k]; } catch { continue; }
    found.push(...fromAny(v));
  }
  for (const c of [G.subbots, G.__subbots, ctx.subbots]) found.push(...fromAny(c));
  return [...new Set(found)];
}

/* ───────────────────────── texto ───────────────────────── */

function armar(plantilla: string, i: number, total: number): string {
  return plantilla
    .replace(/\{n\}/gi, String(i + 1))
    .replace(/\{total\}/gi, String(total));
}

function cuerpo(msg: any): string {
  const m: any = msg.message || {};
  return String(m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || m.videoMessage?.caption || "");
}

function textoCitado(msg: any): string {
  const q: any = (msg.message as any)?.extendedTextMessage?.contextInfo?.quotedMessage;
  if (!q) return "";
  return String(q.conversation || q.extendedTextMessage?.text || q.imageMessage?.caption || q.videoMessage?.caption || "").trim();
}

/* ───────────────────────── comando ───────────────────────── */

export default {
  name: ["spamchat", "spam"],
  category: "group",
  description: "Manda tu texto a un número. `all` usa TODOS los subbots con 1 mensaje cada uno.",
  async run(ctx: CommandContext) {
    const { sock, from, msg, args, reply, react } = ctx;
    const a0 = (args[0] || "").toLowerCase().trim();

    if (a0 === "stop" || a0 === "parar") {
      const j = jobs.get(from);
      if (!j) { await reply("No hay spam corriendo aquí.").catch(() => undefined); return; }
      j.stop = true;
      await react("⏹️").catch(() => undefined);
      await reply("⏹️ Detenido.").catch(() => undefined);
      return;
    }

    if (a0 === "diag") {
      const todos = pool(ctx);
      const vivos = todos.filter(isLive);
      await reply(
        `Sockets detectados: *${todos.length}*\nVivos: *${vivos.length}*\n` +
          `Libres: *${vivos.filter((s) => !dead.get(s)).length}*\n` +
          `Concurrencia: ${CONC}`,
      ).catch(() => undefined);
      return;
    }

    if (jobs.get(from)) {
      await reply("Ya hay un spam corriendo. Usa `.spamchat stop`.").catch(() => undefined);
      return;
    }

    let rest = cuerpo(msg).replace(/^\S+[ \t]*/, "");

    const info: any = (msg.message as any)?.extendedTextMessage?.contextInfo || {};
    const citado = info.participant ? digits(info.participant) : "";

    let num = "";
    const numM = rest.match(/^\+?(\d{8,})[ \t]*/);
    if (numM) { num = numM[1]; rest = rest.slice(numM[0].length); }
    if (!num) num = citado;

    if (!num) {
      await reply(
        `Uso: \`.spamchat <número> all <texto>\` → todos los subbots, 1 mensaje cada uno\n` +
          `o: \`.spamchat <número> [mensajes] [subbots] <texto>\`\n` +
          `Diag: \`.spamchat diag\` · Cortar: \`.spamchat stop\``,
      ).catch(() => undefined);
      return;
    }

    let porSub = 10;
    let cuantos = 5;
    let useAll = false;

    const allM = rest.match(/^all\b[ \t]*/i);
    if (allM) {
      useAll = true;
      rest = rest.slice(allM[0].length);
    } else {
      const a = rest.match(/^(\d+)[ \t]*/);
      if (a) {
        porSub = Number(a[1]);
        rest = rest.slice(a[0].length);
        const b = rest.match(/^(\d+)[ \t]*/);
        if (b) { cuantos = Number(b[1]); rest = rest.slice(b[0].length); }
      }
    }

    porSub = Math.min(40, Math.max(1, porSub));
    cuantos = Math.min(300, Math.max(1, cuantos));

    let texto = rest.replace(/^[ \t]*\n+/, "").trim();
    if (!texto) texto = textoCitado(msg);

    if (!texto) {
      await reply("Falta el texto. Escríbelo al final o responde a un mensaje.").catch(() => undefined);
      return;
    }

    if (texto.length > 4000) texto = texto.slice(0, 4000);

    const todos = pool(ctx);
    const libres = todos.filter((s) => isLive(s) && !(dead.get(s) && Date.now() - dead.get(s)! < 45000));

    let lista: any[];
    if (useAll) {
      lista = [...libres].sort(() => Math.random() - 0.5);
      porSub = 1;
      if (!lista.length) lista = [sock];
    } else {
      lista = [...libres].sort(() => Math.random() - 0.5).slice(0, cuantos);
      if (!lista.length) lista = [sock];
    }

    const destino = bare(num);
    const total = lista.length * porSub;

    const job = { stop: false };
    jobs.set(from, job);

    await react("📨").catch(() => undefined);
    await reply(
      `📨 ${fytBold("Spam distribuido")} → +${num}\n` +
        `Subbots: ${fytBold(String(lista.length))} · ${porSub} por subbot · ${fytBold(String(total))} total\n\n` +
        `${texto.length > 120 ? texto.slice(0, 120) + "…" : texto}\n\n` +
        `Cortar: \`.spamchat stop\``,
    ).catch(() => undefined);

    let enviados = 0;
    let fallos = 0;

    const trabajo = async (s: any) => {
      if (job.stop) return;
      for (let k = 0; k < porSub; k++) {
        if (job.stop) return;
        try {
          await s.sendMessage(destino, { text: armar(texto, k, porSub) });
          enviados++;
          await sleep(180 + Math.random() * 160);
        } catch {
          fallos++;
          dead.set(s, Date.now());
          await sleep(500);
          if (fallos >= 60) return;
        }
      }
    };

    for (let i = 0; i < lista.length; i += CONC) {
      if (job.stop) break;
      await Promise.all(lista.slice(i, i + CONC).map((s) => trabajo(s)));
      if (i + CONC < lista.length) await sleep(120);
    }

    jobs.delete(from);
    await react(job.stop ? "⏹️" : "✅").catch(() => undefined);

    await reply(
      `${job.stop ? "⏹️ Cortado" : "✅ Terminado"} · ${fytBold(String(enviados))} enviados de ${total}` +
        (fallos ? ` · ${fallos} fallos` : ""),
    ).catch(() => undefined);
  },
};
