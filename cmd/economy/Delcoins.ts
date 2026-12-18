
import type { CommandContext } from "../../types/index.d.ts";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import {
  economyTarget,
  economyUser,
  saveEconomy,
  formatMoney,
} from "../../core/economyRuntime.ts";
import { getTargetJids } from "../../core/groupUtils.ts";
import { GROUP_METADATA_CACHE } from "../../handler.ts";
import { withEconomyTransaction } from "../../database/AuraDB.ts";

const AUDIT_LOG_PATH = `${process.cwd()}/data/delcoins_audit.log`;
const LID_MAP_PATH = `${process.cwd()}/data/lid_map.json`;

function cleanDigits(val: unknown): string {
  return String(val || "")
    .split("@")[0]
    .split(":")[0]
    .replace(/\D/g, "");
}

function writeAuditLog(entry: Record<string, unknown>): void {
  try {
    mkdirSync(`${process.cwd()}/data`, { recursive: true });

    appendFileSync(
      AUDIT_LOG_PATH,
      `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`,
      "utf8",
    );
  } catch {}
}

function readPocket(u: Record<string, any> | null | undefined): number {
  const val = Number(u?.bolsillo ?? u?.coins ?? 0);
  return Number.isFinite(val) && val > 0 ? Math.floor(val) : 0;
}

function readBank(u: Record<string, any> | null | undefined): number {
  const val = Number(u?.banco ?? u?.bank ?? 0);
  return Number.isFinite(val) && val > 0 ? Math.floor(val) : 0;
}

function zeroEconomyObject(user: Record<string, any>): Record<string, any> {
  const next: Record<string, any> = {
    ...user,
    bolsillo: 0,
    coins: 0,
    banco: 0,
    bank: 0,
  };

  if (next.data && typeof next.data === "object") {
    next.data = {
      ...next.data,
      ...(typeof next.data.bolsillo === "number" ? { bolsillo: 0 } : {}),
      ...(typeof next.data.coins === "number" ? { coins: 0 } : {}),
      ...(typeof next.data.banco === "number" ? { banco: 0 } : {}),
      ...(typeof next.data.bank === "number" ? { bank: 0 } : {}),
    };
  }

  return next;
}

function expandFromLidMapFile(found: Set<string>): void {
  try {
    if (!existsSync(LID_MAP_PATH)) return;

    const raw = JSON.parse(readFileSync(LID_MAP_PATH, "utf8")) as Record<
      string,
      { pn?: string } | string
    >;

    if (!raw || typeof raw !== "object") return;

    for (const [lidKey, entry] of Object.entries(raw)) {
      const l = cleanDigits(lidKey);
      const p = cleanDigits(typeof entry === "string" ? entry : entry?.pn);

      if (!l || !p) continue;

      if (found.has(l)) found.add(p);
      if (found.has(p)) found.add(l);
    }
  } catch {}
}

async function resolveIdentityDigits(
  ctx: CommandContext,
  rawJid: string,
): Promise<Set<string>> {
  const found = new Set<string>();

  const add = (v: unknown) => {
    const d = cleanDigits(v);
    if (!d) return;

    found.add(d);

    if (d.startsWith("57") && d.length === 12) {
      found.add(d.slice(2));
    }

    if (d.length === 10 && d.startsWith("3")) {
      found.add(`57${d}`);
    }
  };

  add(rawJid);

  let participants: any[] = Array.isArray(
    (ctx as any).groupMeta?.participants,
  )
    ? (ctx as any).groupMeta.participants
    : [];

  if (participants.length === 0 && ctx.from?.endsWith("@g.us")) {
    const cached = GROUP_METADATA_CACHE?.get?.(ctx.from) as any;

    if (Array.isArray(cached?.participants)) {
      participants = cached.participants;
    } else if (typeof ctx.sock?.groupMetadata === "function") {
      try {
        const live = await ctx.sock.groupMetadata(ctx.from);

        if (Array.isArray(live?.participants)) {
          participants = live.participants;
        }
      } catch {}
    }
  }

  for (const p of participants) {
    const pIds = [p?.id, p?.lid, p?.phoneNumber, p?.phone_number, p?.pn]
      .map(cleanDigits)
      .filter(Boolean);

    if (pIds.some((d) => found.has(d))) {
      for (const d of pIds) add(d);
    }
  }

  expandFromLidMapFile(found);

  try {
    const dbAny = (ctx.db || db) as Record<string, any> | undefined;
    const rec = dbAny?.getUser?.(rawJid);

    if (rec) {
      add(rec.jid);
      add(rec.lid);
      add(rec.lidJid);
      add(rec.phone_number);
      add(rec.phoneNumber);
      add(rec.number);
    }
  } catch {}

  try {
    const lidMap = (ctx.sock as any)?.signalRepository?.lidMapping;

    if (lidMap) {
      const candidates = Array.from(found);

      for (const d of candidates) {
        if (d.length >= 13 && typeof lidMap.getPNForLID === "function") {
          add(await lidMap.getPNForLID(`${d}@lid`));
        } else if (
          d.length >= 10 &&
          d.length <= 13 &&
          typeof lidMap.getLIDForPN === "function"
        ) {
          add(await lidMap.getLIDForPN(`${d}@s.whatsapp.net`));
        }
      }
    }
  } catch {}

  return found;
}

function deductSingleJidAmount(
  ctx: CommandContext,
  targetJid: string,
  amount: number,
): {
  deductedPocket: number;
  deductedBank: number;
  nextPocket: number;
  nextBank: number;
} {
  const runOp = () => {
    const user = economyUser(ctx, targetJid) as Record<string, any>;

    const curPocket = readPocket(user);
    const curBank = readBank(user);

    const deductedPocket = Math.min(curPocket, amount);
    const remaining = amount - deductedPocket;
    const deductedBank = Math.min(curBank, remaining);

    const nextPocket = Math.max(0, curPocket - deductedPocket);
    const nextBank = Math.max(0, curBank - deductedBank);

    const updated: Record<string, any> = {
      ...user,
      bolsillo: nextPocket,
      coins: nextPocket,
      banco: nextBank,
      bank: nextBank,
    };

    saveEconomy(ctx, targetJid, updated as any);

    return {
      deductedPocket,
      deductedBank,
      nextPocket,
      nextBank,
    };
  };

  try {
    return withEconomyTransaction(targetJid, runOp);
  } catch {
    return runOp();
  }
}

export default {
  name: ["delcoins"],
  category: "economy",
  description: "Resta una cantidad específica de monedas del bolsillo y, si hace falta, del banco de un usuario.",
  groupOnly: true,
  modOnly: true,

  async run(ctx: CommandContext) {
    const prefix = ctx.usedPrefix || ctx.prefix || ".";

    const rawArgs = Array.isArray(ctx.args)
      ? ctx.args.map((a) => String(a || "").trim()).filter(Boolean)
      : [];

    const targets = ctx.isGroup ? getTargetJids(ctx) : [];

    const nonMentionArgs = rawArgs.filter(
      (x) => !/^@\d{5,25}(?:@(?:lid|s\.whatsapp\.net))?$/.test(x),
    );

    let expectedTarget = "";
    let deductAmount: number | null = null;

    if (Array.isArray(targets) && targets.length === 1) {
      expectedTarget = String(targets[0] || "");

      if (
        nonMentionArgs.length === 1 &&
        /^[1-9]\d*$/.test(nonMentionArgs[0]!)
      ) {
        deductAmount = Number(nonMentionArgs[0]);
      } else {
        return ctx.reply(
          "╭〔 🧹 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣\n┃ Uso: `" +
            prefix +
            "delcoins @usuario 5000` *(cantidad obligatoria)*\n╰━━━━━━━━━━━━⬣",
        );
      }
    } else if (
      rawArgs.length >= 1 &&
      (/^@?\+?\d{7,18}$/.test(rawArgs[0]!) ||
        /^\d{7,20}@(?:lid|s\.whatsapp\.net)$/i.test(rawArgs[0]!))
    ) {
      const tok = rawArgs[0]!;

      if (tok.includes("@")) {
        expectedTarget = tok.replace(/^@/, "");
      } else {
        const d = cleanDigits(tok);
        expectedTarget =
          d.length >= 14 ? `${d}@lid` : `${d}@s.whatsapp.net`;
      }

      if (
        rawArgs.length === 2 &&
        /^[1-9]\d*$/.test(rawArgs[1]!)
      ) {
        deductAmount = Number(rawArgs[1]);
      } else {
        return ctx.reply(
          "╭〔 🧹 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣\n┃ Uso: `" +
            prefix +
            "delcoins @usuario 5000`\n┃ La cantidad es obligatoria.\n╰━━━━━━━━━━━━⬣",
        );
      }
    } else {
      return ctx.reply(
        [
          "╭〔 🧹 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 · 𝐃𝐄𝐋𝐂𝐎𝐈𝐍𝐒 〕⬣",
          "┃ • Restar una cantidad: `" + prefix + "delcoins @usuario 5000`",
          "┃ • También puedes responder al mensaje del usuario e indicar la cantidad.",
          "╰━━━━━━━━━━━━⬣",
        ].join("\n"),
      );
    }

    if (
      deductAmount === null ||
      !Number.isSafeInteger(deductAmount) ||
      deductAmount <= 0
    ) {
      return ctx.reply("Indica una cantidad válida. Ejemplo: `" + prefix + "delcoins @usuario 5000`.");
    }

    let target = expectedTarget;

    if (Array.isArray(targets) && targets.length === 1) {
      try {
        const resolved = await economyTarget(ctx);

        if (/^\d+@(?:lid|s\.whatsapp\.net)$/.test(resolved)) {
          const expIds = await resolveIdentityDigits(ctx, expectedTarget);
          const resIds = await resolveIdentityDigits(ctx, resolved);

          if (Array.from(expIds).some((d) => resIds.has(d))) {
            target = resolved;
          }
        }
      } catch {}
    }

    if (!/^\d+@(?:lid|s\.whatsapp\.net)$/.test(target)) {
      return ctx.reply("Usuario inválido.");
    }

    if (deductAmount !== null) {
      const res = deductSingleJidAmount(ctx, target, deductAmount);

      writeAuditLog({
        status: "USER_DEDUCT",
        chat: ctx.from,
        sender: ctx.sender,
        target,
        requested: deductAmount,
        ...res,
      });

      return ctx.reply({
        text: [
          "╭〔 💸 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣",
          "┃ 𝐌𝐎𝐍𝐄𝐃𝐀𝐒 𝐃𝐄𝐒𝐂𝐎𝐍𝐓𝐀𝐃𝐀𝐒",
          "╰━━━━━━━━━━━━⬣",
          "┃ Usuario: @" + target.split("@")[0],
          "┃ Descontado bolsillo: -" +
            formatMoney(res.deductedPocket, ctx),
          "┃ Descontado banco: -" +
            formatMoney(res.deductedBank, ctx),
          "┃ Bolsillo actual: " + formatMoney(res.nextPocket, ctx),
          "┃ Banco actual: " + formatMoney(res.nextBank, ctx),
          "╰〔 ⚡ 𝐄𝐂𝐎𝐍𝐎𝐌𝐘 〕⬣",
        ].join("\n"),
        mentions: [target],
      });
    }


  },
};
