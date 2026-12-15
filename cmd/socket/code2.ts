import { jidNormalizedUser } from "baileys";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import path from "node:path";
import type { CommandContext, ExtendedWASocket } from "../../types/index.d.ts";
import { fytBold } from "../../core/socketText.ts";
import {
  getActiveSubBots,
  requestSubBotLink,
} from "../../connection/subbotManager.ts";
import { db } from "../../database/AuraDB.ts";

const COMMAND_NAMES = ["code2", "serbotweb", "subbotweb"];
const PORT = Number(process.env.CODE2_PORT || 3085);
const HOST = String(process.env.CODE2_HOST || "127.0.0.1").trim();
const ENV_PUBLIC_URL = String(process.env.CODE2_PUBLIC_URL || "")
  .trim()
  .replace(/\/+$/, "");
const SESSION_TTL_MS = 10 * 60 * 1000;
const PAIRING_TTL_MS = 62 * 1000;
const MAX_BODY_BYTES = 16 * 1024;
const MAX_RETRIES = 2;
const TUNNEL_BOOT_TIMEOUT_MS = 18_000;
const BIN_CACHE_DIR = path.resolve(process.cwd(), "cache", "bin");

type SessionStatus =
  | "waiting_form"
  | "requesting_code"
  | "code_ready"
  | "qr_ready"
  | "connected"
  | "error"
  | "expired"
  | "cancelled";

type PairingMethod = "code" | "qr";

interface Code2Session {
  token: string;
  requester: string;
  chatJid: string;
  sock: ExtendedWASocket;
  prefixUsed: string;
  status: SessionStatus;
  method: PairingMethod;
  countryPrefix: string;
  phoneNumber: string;
  fullPhone: string;
  botName: string;
  premiumToken: string;
  pairingCode: string;
  qrDataUrl: string;
  botType: string;
  sessionName: string;
  errorMessage: string;
  retriesUsed: number;
  createdAt: number;
  updatedAt: number;
  codeIssuedAt: number;
  closeNotified: boolean;
  resultNotified: boolean;
  sseClients: Set<ServerResponse>;
}

const gCode2 = globalThis as unknown as {
  __auraCode2Sessions?: Map<string, Code2Session>;
  __auraCode2ByRequester?: Map<string, string>;
  __auraCode2Server?: Server;
  __auraCode2ServerPromise?: Promise<void>;
  __auraCode2TunnelProc?: ChildProcess;
  __auraCode2TunnelUrl?: string;
  __auraCode2TunnelPromise?: Promise<string>;
  __auraCode2ExitHooked?: boolean;
  __auraCode2Cleanup?: NodeJS.Timeout;
  __auraCode2Ping?: NodeJS.Timeout;
};

const sessions = (gCode2.__auraCode2Sessions ??= new Map<string, Code2Session>());
const requesterToToken = (gCode2.__auraCode2ByRequester ??= new Map<
  string,
  string
>());

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function cleanDigits(val: unknown): string {
  return String(val || "").replace(/\D/g, "");
}

function sanitizeName(val: unknown): string {
  return String(val || "")
    .replace(/[\u0000-\u001F\u007F<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 32);
}

function sanitizeToken(val: unknown): string {
  return String(val || "")
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .trim()
    .slice(0, 64);
}

function normalizeLocalPhone(prefix: string, rawPhone: string): string {
  const p = cleanDigits(prefix);
  let n = cleanDigits(rawPhone);
  if (p && n.startsWith(p) && n.length - p.length >= 7) {
    n = n.slice(p.length);
  }
  return n;
}

function isLocalUrl(url: string): boolean {
  return /^https?:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0)(:|\/|$)/i.test(url);
}

async function qrToDataUrl(qrText: string): Promise<string> {
  try {
    const mod: any = await import("qrcode");
    const fn = mod?.toDataURL || mod?.default?.toDataURL;
    if (typeof fn === "function") {
      return await fn(qrText, { width: 260, margin: 2 });
    }
  } catch {}
  return "";
}

function registerTunnelExitHook(): void {
  if (gCode2.__auraCode2ExitHooked) return;
  gCode2.__auraCode2ExitHooked = true;

  const killActiveTunnel = () => {
    const proc = gCode2.__auraCode2TunnelProc;
    if (proc && !proc.killed) {
      try {
        proc.kill("SIGTERM");
      } catch {}
    }
    gCode2.__auraCode2TunnelProc = undefined;
    gCode2.__auraCode2TunnelUrl = undefined;
  };

  process.once("exit", killActiveTunnel);
  process.once("SIGINT", killActiveTunnel);
  process.once("SIGTERM", killActiveTunnel);
}

function getCloudflaredDownloadSpec(): { url: string; fileName: string } | null {
  const plat = process.platform;
  const arch = process.arch;
  const base =
    "https://github.com/cloudflare/cloudflared/releases/latest/download";

  if (plat === "linux") {
    if (arch === "x64") {
      return { url: `${base}/cloudflared-linux-amd64`, fileName: "cloudflared" };
    }
    if (arch === "arm64") {
      return { url: `${base}/cloudflared-linux-arm64`, fileName: "cloudflared" };
    }
    if (arch === "arm") {
      return { url: `${base}/cloudflared-linux-arm`, fileName: "cloudflared" };
    }
  } else if (plat === "win32") {
    if (arch === "x64") {
      return {
        url: `${base}/cloudflared-windows-amd64.exe`,
        fileName: "cloudflared.exe",
      };
    }
    if (arch === "ia32") {
      return {
        url: `${base}/cloudflared-windows-386.exe`,
        fileName: "cloudflared.exe",
      };
    }
  }

  return null;
}

async function ensureCloudflaredBinary(): Promise<string | null> {
  const spec = getCloudflaredDownloadSpec();
  const exeName = process.platform === "win32" ? "cloudflared.exe" : "cloudflared";
  const localPath = path.join(BIN_CACHE_DIR, spec?.fileName || exeName);

  if (existsSync(localPath)) {
    return localPath;
  }

  if (!spec) return null;

  try {
    await mkdir(BIN_CACHE_DIR, { recursive: true });
    const res = await fetch(spec.url, {
      redirect: "follow",
      signal: AbortSignal.timeout(45_000),
    });
    if (!res.ok) return null;
    const data = new Uint8Array(await res.arrayBuffer());
    if (data.byteLength < 1024 * 1024) return null;

    const tmpPath = `${localPath}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(tmpPath, data);
    if (process.platform !== "win32") {
      await chmod(tmpPath, 0o755);
    }
    await rename(tmpPath, localPath);
    return localPath;
  } catch {
    return null;
  }
}

function spawnTunnelAndExtractUrl(
  bin: string,
  args: string[],
  urlRegex: RegExp,
): Promise<{ url: string; proc: ChildProcess }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let outputTail = "";

    let proc: ChildProcess;
    try {
      proc = spawn(bin, args, {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }

    const cleanupFailure = (reason: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        proc.kill("SIGTERM");
      } catch {}
      reject(new Error(reason));
    };

    const timer = setTimeout(() => {
      cleanupFailure(`Timeout iniciando túnel con ${path.basename(bin)}.`);
    }, TUNNEL_BOOT_TIMEOUT_MS);
    timer.unref?.();

    const onChunk = (chunk: Buffer | string) => {
      const text = chunk.toString();
      outputTail = (outputTail + text).slice(-4096);
      const match = outputTail.match(urlRegex);
      if (match?.[0] && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve({
          url: match[0].replace(/\/+$/, ""),
          proc,
        });
      }
    };

    proc.stdout?.on("data", onChunk);
    proc.stderr?.on("data", onChunk);

    proc.once("error", (err) => {
      cleanupFailure(err.message || `No se pudo ejecutar ${bin}.`);
    });

    proc.once("exit", (code) => {
      if (!settled) {
        cleanupFailure(`${path.basename(bin)} cerró antes de entregar URL (código ${code ?? "?"}).`);
      }
    });
  });
}

async function waitForPublicHealth(baseUrl: string): Promise<boolean> {
  const healthUrl = `${baseUrl}/code2/health`;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const res = await fetch(healthUrl, {
        signal: AbortSignal.timeout(3_500),
      });
      if (res.ok) return true;
    } catch {}
    await sleep(900);
  }
  return false;
}

async function openFreePublicTunnel(): Promise<string> {
  registerTunnelExitHook();

  const nullFile = process.platform === "win32" ? "NUL" : "/dev/null";
  const targetHttp = `http://127.0.0.1:${PORT}`;
  const attempts: Array<{
    name: string;
    run: () => Promise<{ url: string; proc: ChildProcess }>;
  }> = [
    {
      name: "cloudflared-path",
      run: () =>
        spawnTunnelAndExtractUrl(
          "cloudflared",
          ["tunnel", "--no-autoupdate", "--url", targetHttp],
          /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i,
        ),
    },
    {
      name: "cloudflared-auto",
      run: async () => {
        const bin = await ensureCloudflaredBinary();
        if (!bin) throw new Error("No se pudo descargar cloudflared.");
        return spawnTunnelAndExtractUrl(
          bin,
          ["tunnel", "--no-autoupdate", "--url", targetHttp],
          /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i,
        );
      },
    },
    {
      name: "localhost-run",
      run: () =>
        spawnTunnelAndExtractUrl(
          "ssh",
          [
            "-T",
            "-o",
            "StrictHostKeyChecking=no",
            "-o",
            `UserKnownHostsFile=${nullFile}`,
            "-o",
            "ServerAliveInterval=30",
            "-o",
            "ServerAliveCountMax=3",
            "-o",
            "ExitOnForwardFailure=yes",
            "-R",
            `80:127.0.0.1:${PORT}`,
            "nokey@localhost.run",
          ],
          /https:\/\/[a-z0-9-]+\.lhr\.life/i,
        ),
    },
    {
      name: "serveo",
      run: () =>
        spawnTunnelAndExtractUrl(
          "ssh",
          [
            "-T",
            "-o",
            "StrictHostKeyChecking=no",
            "-o",
            `UserKnownHostsFile=${nullFile}`,
            "-o",
            "ServerAliveInterval=30",
            "-o",
            "ServerAliveCountMax=3",
            "-o",
            "ExitOnForwardFailure=yes",
            "-R",
            `80:127.0.0.1:${PORT}`,
            "serveo.net",
          ],
          /https:\/\/[a-z0-9-]+\.(?:serveo\.net|serveousercontent\.com)/i,
        ),
    },
  ];

  let lastError = "No se pudo abrir ningún túnel público.";

  for (const attempt of attempts) {
    try {
      const { url, proc } = await attempt.run();
      const reachable = await waitForPublicHealth(url);
      if (!reachable) {
        try {
          proc.kill("SIGTERM");
        } catch {}
        lastError = `El túnel ${attempt.name} no respondió en /code2/health.`;
        continue;
      }

      if (gCode2.__auraCode2TunnelProc && gCode2.__auraCode2TunnelProc !== proc) {
        try {
          gCode2.__auraCode2TunnelProc.kill("SIGTERM");
        } catch {}
      }

      gCode2.__auraCode2TunnelProc = proc;
      gCode2.__auraCode2TunnelUrl = url;

      proc.once("exit", () => {
        if (gCode2.__auraCode2TunnelProc === proc) {
          gCode2.__auraCode2TunnelProc = undefined;
          gCode2.__auraCode2TunnelUrl = undefined;
        }
      });

      return url;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  throw new Error(lastError);
}

async function resolvePublicBaseUrl(): Promise<string> {
  if (ENV_PUBLIC_URL && !isLocalUrl(ENV_PUBLIC_URL)) {
    return ENV_PUBLIC_URL;
  }

  if (
    gCode2.__auraCode2TunnelUrl &&
    gCode2.__auraCode2TunnelProc &&
    !gCode2.__auraCode2TunnelProc.killed &&
    gCode2.__auraCode2TunnelProc.exitCode === null
  ) {
    return gCode2.__auraCode2TunnelUrl;
  }

  if (!gCode2.__auraCode2TunnelPromise) {
    gCode2.__auraCode2TunnelPromise = openFreePublicTunnel().finally(() => {
      gCode2.__auraCode2TunnelPromise = undefined;
    });
  }

  return gCode2.__auraCode2TunnelPromise;
}

function serializeSession(session: Code2Session) {
  const remainingSec =
    (session.status === "code_ready" || session.status === "qr_ready") &&
    session.codeIssuedAt > 0
      ? Math.max(
          0,
          Math.ceil((session.codeIssuedAt + PAIRING_TTL_MS - Date.now()) / 1000),
        )
      : 0;

  return {
    status: session.status,
    method: session.method,
    countryPrefix: session.countryPrefix,
    phoneNumber: session.phoneNumber,
    fullPhone: session.fullPhone,
    botName: session.botName,
    pairingCode: session.pairingCode,
    qrDataUrl: session.qrDataUrl,
    botType: session.botType,
    errorMessage: session.errorMessage,
    remainingSec,
    canRetry:
      (session.status === "error" || session.status === "expired") &&
      session.retriesUsed < MAX_RETRIES,
    retriesLeft: Math.max(0, MAX_RETRIES - session.retriesUsed),
  };
}

function broadcastSession(session: Code2Session): void {
  if (session.sseClients.size === 0) return;
  const payload = `event: state\ndata: ${JSON.stringify(serializeSession(session))}\n\n`;
  for (const client of Array.from(session.sseClients)) {
    try {
      client.write(payload);
    } catch {
      session.sseClients.delete(client);
    }
  }
}

function closeSessionStreams(session: Code2Session): void {
  for (const client of Array.from(session.sseClients)) {
    try {
      client.end();
    } catch {}
  }
  session.sseClients.clear();
}

function sendJson(res: ServerResponse, code: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function sendHtml(res: ServerResponse, code: number, html: string): void {
  res.writeHead(code, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Content-Length": Buffer.byteLength(html),
  });
  res.end(html);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new Error("Cuerpo de solicitud demasiado grande.");
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, any>;
}

function getValidSession(token: string): Code2Session | null {
  const session = sessions.get(token);
  if (!session) return null;
  if (Date.now() - session.createdAt > SESSION_TTL_MS) {
    closeSessionStreams(session);
    sessions.delete(token);
    if (requesterToToken.get(session.requester) === token) {
      requesterToToken.delete(session.requester);
    }
    return null;
  }
  return session;
}

function applyCustomSubBotName(session: Code2Session): void {
  if (!session.botName) return;
  try {
    const active = getActiveSubBots();
    const matched = active.find(
      (s) =>
        s.sessionName === session.sessionName ||
        (session.fullPhone && cleanDigits(s.user?.id) === session.fullPhone),
    );
    const botJid = matched?.user?.id
      ? jidNormalizedUser(matched.user.id)
      : session.fullPhone
        ? `${session.fullPhone}@s.whatsapp.net`
        : "";
    if (!botJid) return;
    const prev = db.getBot(botJid);
    if (!prev) return;
    db.setBot(botJid, {
      ...prev,
      bot_name: session.botName,
      data: {
        ...(prev.data || {}),
        customBotName: true,
      },
    });
    db.invalidateBotDbCache?.(botJid);
  } catch {}
}

async function sendWhatsAppStatus(
  session: Code2Session,
  trigger: "event" | "close",
): Promise<void> {
  if ((session.sock as any)?.isClosed) return;

  if (trigger === "close") {
    if (session.closeNotified) return;
    session.closeNotified = true;
  } else {
    if (session.resultNotified) return;
    session.resultNotified = true;
  }

  const tag = cleanDigits(session.requester);
  const mentions = session.requester ? [session.requester] : [];
  const labelNum = session.fullPhone
    ? `+${session.countryPrefix} ${session.phoneNumber}`
    : session.method === "qr"
      ? "Vinculación por QR"
      : "No ingresado";
  const labelName = session.botName || "Sin nombre personalizado";
  const fromClose = trigger === "close";

  let text = "";

  if (session.status === "connected") {
    text =
      `╭〔 ✅ ${fytBold(fromClose ? "FORMULARIO CERRADO · VINCULADO" : "SUB-BOT VINCULADO CON ÉXITO")} 〕⬣\n` +
      `┃ @${tag} tu cuenta quedó vinculada correctamente.\n` +
      `┃\n` +
      `┃ • *Estado:* ✅ Vinculado con éxito\n` +
      `┃ • *Nombre:* ${labelName}\n` +
      `┃ • *Número:* \`${labelNum}\`\n` +
      `┃ • *Tipo:* \`${session.botType || "Sub-Bot"}\`\n` +
      `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`;
  } else if (session.status === "expired") {
    text =
      `╭〔 ⏰ ${fytBold(fromClose ? "FORMULARIO CERRADO · NO VINCULADO" : "CÓDIGO EXPIRADO · NO VINCULADO")} 〕⬣\n` +
      `┃ @${tag} venció el tiempo de vinculación antes de completarse.\n` +
      `┃\n` +
      `┃ • *Estado:* ❌ No vinculado\n` +
      `┃ • *Número:* \`${labelNum}\`\n` +
      `┃ • *Solución:* ejecuta \`${session.prefixUsed}code2\` para generar un nuevo formulario.\n` +
      `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`;
  } else if (session.status === "error") {
    text =
      `╭〔 ❌ ${fytBold(fromClose ? "FORMULARIO CERRADO · NO VINCULADO" : "ERROR AL VINCULAR")} 〕⬣\n` +
      `┃ @${tag} no fue posible completar tu vinculación.\n` +
      `┃\n` +
      `┃ • *Estado:* ❌ No vinculado\n` +
      `┃ • *Motivo:* ${session.errorMessage || "Error inesperado"}\n` +
      `┃ • *Solución:* vuelve a intentarlo con \`${session.prefixUsed}code2\`.\n` +
      `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`;
  } else if (
    session.status === "code_ready" ||
    session.status === "qr_ready" ||
    session.status === "requesting_code"
  ) {
    text =
      `╭〔 ⏳ ${fytBold("FORMULARIO CERRADO · EN PROCESO")} 〕⬣\n` +
      `┃ @${tag} cerraste la ventana antes de finalizar.\n` +
      `┃\n` +
      `┃ • *Estado:* ⏳ Esperando confirmación de WhatsApp\n` +
      (session.pairingCode ? `┃ • *Tu código:* \`${session.pairingCode}\`\n` : "") +
      `┃ • En cuanto WhatsApp confirme si quedaste vinculado o no, te avisaré por aquí.\n` +
      `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`;
  } else {
    session.status = "cancelled";
    text =
      `╭〔 ℹ️ ${fytBold("FORMULARIO CERRADO · SIN VINCULAR")} 〕⬣\n` +
      `┃ @${tag} cerraste el formulario sin completar el registro.\n` +
      `┃\n` +
      `┃ • *Estado:* ❌ No vinculado\n` +
      `┃ • Usa \`${session.prefixUsed}code2\` cuando quieras intentarlo de nuevo.\n` +
      `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`;
  }

  try {
    await session.sock.sendMessage(session.chatJid, {
      text,
      mentions,
    });
  } catch {}
}

function startSubBotPairing(session: Code2Session): void {
  session.status = "requesting_code";
  session.pairingCode = "";
  session.qrDataUrl = "";
  session.errorMessage = "";
  session.resultNotified = false;
  session.closeNotified = false;
  session.updatedAt = Date.now();
  broadcastSession(session);

  void requestSubBotLink({
    method: session.method,
    requester: session.requester,
    phoneNumber: session.method === "code" ? session.fullPhone : undefined,
    botType: session.premiumToken ? "Prem-Bot" : "Sub-Bot",
    premiumToken: session.premiumToken || undefined,
    onQr: async (qr: string) => {
      if (session.method !== "qr") return;
      const dataUrl = await qrToDataUrl(qr);
      if (!dataUrl) {
        session.status = "error";
        session.errorMessage =
          "El servidor no tiene renderizador QR activo. Cambia al método de Código de 8 dígitos.";
        session.updatedAt = Date.now();
        broadcastSession(session);
        await sendWhatsAppStatus(session, "event");
        return;
      }
      session.qrDataUrl = dataUrl;
      session.status = "qr_ready";
      session.codeIssuedAt = Date.now();
      session.updatedAt = Date.now();
      broadcastSession(session);
    },
    onPairingCode: async (code: string) => {
      session.pairingCode = code;
      session.status = "code_ready";
      session.codeIssuedAt = Date.now();
      session.updatedAt = Date.now();
      broadcastSession(session);
    },
    onConnected: async (botType?: string) => {
      session.botType = String(botType || "Sub-Bot");
      session.status = "connected";
      session.updatedAt = Date.now();
      applyCustomSubBotName(session);
      broadcastSession(session);
      await sendWhatsAppStatus(session, "event");
    },
    onPairingError: async (err: Error) => {
      if (session.status === "connected") return;
      session.status = "error";
      session.errorMessage = err?.message || "WhatsApp rechazó la vinculación.";
      session.updatedAt = Date.now();
      broadcastSession(session);
      await sendWhatsAppStatus(session, "event");
    },
    onPairingExpired: async () => {
      if (session.status === "connected") return;
      session.status = "expired";
      session.errorMessage = "El tiempo del código expiró sin completarse.";
      session.updatedAt = Date.now();
      broadcastSession(session);
      await sendWhatsAppStatus(session, "event");
    },
  })
    .then((sessionName) => {
      session.sessionName = sessionName;
    })
    .catch(async (err) => {
      if (session.status === "connected") return;
      session.status = "error";
      session.errorMessage =
        err instanceof Error ? err.message : String(err);
      session.updatedAt = Date.now();
      broadcastSession(session);
      await sendWhatsAppStatus(session, "event");
    });
}

function renderFormPage(token: string, defaultPremToken: string): string {
  const safeToken = JSON.stringify(token);
  const safePrem = JSON.stringify(defaultPremToken);
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0">
<title>Aura Reed · Portal Sub-Bot</title>
<style>
  :root {
    --bg: #07070d;
    --card: rgba(19, 19, 34, 0.92);
    --surface: #0d0e1a;
    --border: rgba(139, 92, 246, 0.24);
    --border-soft: rgba(255, 255, 255, 0.08);
    --accent: #8b5cf6;
    --accent-2: #6366f1;
    --text: #f3f4f6;
    --muted: #9ca3af;
    --ok: #10b981;
    --err: #ef4444;
    --warn: #f59e0b;
  }
  * { box-sizing: border-box; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
  body {
    margin: 0;
    min-height: 100vh;
    background:
      radial-gradient(circle at 15% 10%, rgba(139, 92, 246, 0.22), transparent 42%),
      radial-gradient(circle at 85% 90%, rgba(99, 102, 241, 0.18), transparent 45%),
      var(--bg);
    color: var(--text);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }
  .card {
    width: 100%;
    max-width: 450px;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 22px;
    padding: 24px;
    box-shadow: 0 24px 70px rgba(0, 0, 0, 0.65);
    backdrop-filter: blur(12px);
  }
  .top-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 14px;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 12px;
    border-radius: 999px;
    background: rgba(139, 92, 246, 0.16);
    border: 1px solid rgba(139, 92, 246, 0.4);
    color: #ddd6fe;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.6px;
  }
  .live-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--ok);
    box-shadow: 0 0 10px var(--ok);
  }
  .stepper {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
    margin-bottom: 18px;
  }
  .step {
    font-size: 11px;
    text-align: center;
    padding: 6px 4px;
    border-radius: 10px;
    background: rgba(255, 255, 255, 0.04);
    color: var(--muted);
    border: 1px solid var(--border-soft);
    font-weight: 600;
  }
  .step.active {
    background: rgba(139, 92, 246, 0.2);
    border-color: rgba(139, 92, 246, 0.5);
    color: #fff;
  }
  .step.done {
    background: rgba(16, 185, 129, 0.18);
    border-color: rgba(16, 185, 129, 0.45);
    color: #6ee7b7;
  }
  h1 { margin: 0 0 6px; font-size: 21px; }
  p.sub { margin: 0 0 16px; color: var(--muted); font-size: 13.5px; line-height: 1.45; }
  .tabs {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    margin-bottom: 14px;
    padding: 4px;
    background: var(--surface);
    border-radius: 14px;
    border: 1px solid var(--border-soft);
  }
  .tab {
    padding: 10px;
    border: none;
    border-radius: 10px;
    background: transparent;
    color: var(--muted);
    font-size: 13px;
    font-weight: 700;
    cursor: pointer;
    transition: all .18s ease;
  }
  .tab.active {
    background: linear-gradient(135deg, var(--accent), var(--accent-2));
    color: #fff;
    box-shadow: 0 6px 18px rgba(99, 102, 241, 0.32);
  }
  label { display: block; font-size: 12.5px; color: #d1d5db; margin: 12px 0 6px; font-weight: 600; }
  .row { display: grid; grid-template-columns: 126px 1fr; gap: 10px; }
  input, select {
    width: 100%;
    padding: 12px 13px;
    border-radius: 12px;
    border: 1px solid var(--border-soft);
    background: var(--surface);
    color: var(--text);
    font-size: 14.5px;
    outline: none;
    transition: border-color .15s;
  }
  input:focus, select:focus { border-color: var(--accent); }
  .preview {
    margin-top: 8px;
    font-size: 12px;
    color: #a5b4fc;
    display: flex;
    justify-content: space-between;
  }
  .opt-toggle {
    margin-top: 10px;
    font-size: 12px;
    color: #c4b5fd;
    background: none;
    border: none;
    padding: 0;
    cursor: pointer;
    text-decoration: underline;
  }
  .btn {
    width: 100%;
    margin-top: 16px;
    padding: 13px 16px;
    border: none;
    border-radius: 13px;
    font-size: 14.5px;
    font-weight: 700;
    cursor: pointer;
    color: #fff;
    background: linear-gradient(135deg, var(--accent), var(--accent-2));
    transition: opacity .2s, transform .1s;
  }
  .btn:disabled { opacity: 0.55; cursor: not-allowed; }
  .btn:active { transform: scale(0.99); }
  .btn-secondary {
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid var(--border-soft);
    color: #e5e7eb;
    margin-top: 10px;
  }
  .btn-retry {
    background: rgba(245, 158, 11, 0.16);
    border: 1px solid rgba(245, 158, 11, 0.45);
    color: #fde68a;
    margin-top: 12px;
  }
  .panel {
    display: none;
    margin-top: 8px;
    padding: 18px;
    border-radius: 16px;
    border: 1px solid var(--border-soft);
    background: var(--surface);
    text-align: center;
  }
  .status-pill {
    display: inline-block;
    padding: 6px 13px;
    border-radius: 999px;
    font-size: 12.5px;
    font-weight: 700;
    margin-bottom: 10px;
  }
  .st-wait { background: rgba(245, 158, 11, 0.16); color: #fcd34d; }
  .st-ok { background: rgba(16, 185, 129, 0.18); color: #6ee7b7; }
  .st-err { background: rgba(239, 68, 68, 0.18); color: #fca5a5; }
  .code-box {
    font-size: 29px;
    font-weight: 800;
    letter-spacing: 3.5px;
    padding: 15px 12px;
    border-radius: 14px;
    background: #17172b;
    border: 1.5px dashed var(--accent);
    color: #ede9fe;
    margin: 14px 0 8px;
    user-select: all;
  }
  .qr-wrap {
    display: none;
    margin: 14px auto 8px;
    width: 240px;
    height: 240px;
    padding: 10px;
    border-radius: 16px;
    background: #fff;
  }
  .qr-wrap img { width: 100%; height: 100%; display: block; }
  .progress-track {
    width: 100%;
    height: 6px;
    background: rgba(255, 255, 255, 0.08);
    border-radius: 999px;
    overflow: hidden;
    margin: 10px 0 6px;
    display: none;
  }
  .progress-bar {
    height: 100%;
    width: 100%;
    background: linear-gradient(90deg, var(--accent), #22d3ee);
    transition: width 1s linear;
  }
  .steps {
    text-align: left;
    font-size: 12.5px;
    color: var(--muted);
    margin: 12px 0 0;
    padding-left: 18px;
    line-height: 1.55;
  }
  .err-inline {
    color: #fca5a5;
    font-size: 12.5px;
    margin-top: 10px;
    min-height: 18px;
  }
  .spinner {
    width: 34px;
    height: 34px;
    border: 3px solid rgba(139, 92, 246, 0.22);
    border-top-color: var(--accent);
    border-radius: 50%;
    margin: 12px auto;
    animation: spin 0.9s linear infinite;
    display: none;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
</style>
</head>
<body>
  <div class="card">
    <div class="top-bar">
      <div class="badge"><span class="live-dot"></span> AURA REED · SUB-BOT</div>
      <span id="connLabel" style="font-size:11px;color:#9ca3af;">En vivo</span>
    </div>

    <div class="stepper">
      <div class="step active" id="step1">1. Datos</div>
      <div class="step" id="step2">2. Código / QR</div>
      <div class="step" id="step3">3. Estado</div>
    </div>

    <h1>Vinculación Inteligente</h1>
    <p class="sub">Hola bro, llena el formulario y te daremos tu acceso en vivo para ser Sub-Bot. Al cerrar, el bot te confirmará por WhatsApp.</p>

    <form id="subForm">
      <div class="tabs">
        <button type="button" class="tab active" id="tabCode">Código (8 dígitos)</button>
        <button type="button" class="tab" id="tabQr">Código QR</button>
      </div>

      <div id="phoneSection">
        <label>Prefijo de país y número</label>
        <div class="row">
          <select id="prefixSelect">
            <option value="57">🇨🇴 +57</option>
            <option value="52">🇲🇽 +52</option>
            <option value="51">🇵🇪 +51</option>
            <option value="54">🇦🇷 +54</option>
            <option value="591">🇧🇴 +591</option>
            <option value="56">🇨🇱 +56</option>
            <option value="593">🇪🇨 +593</option>
            <option value="58">🇻🇪 +58</option>
            <option value="506">🇨🇷 +506</option>
            <option value="55">🇧🇷 +55</option>
            <option value="34">🇪🇸 +34</option>
            <option value="1">🇺🇸 +1</option>
            <option value="custom">Otro...</option>
          </select>
          <input id="phoneInput" type="tel" inputmode="numeric" placeholder="Ej: 3118353868" />
        </div>

        <div id="customPrefixWrap" style="display:none;">
          <label for="customPrefix">Prefijo manual (solo números)</label>
          <input id="customPrefix" type="tel" inputmode="numeric" placeholder="Ej: 502" maxlength="4" />
        </div>

        <div class="preview">
          <span id="numPreview">Número final: —</span>
          <span id="autoFixHint" style="color:#6ee7b7;"></span>
        </div>
      </div>

      <label for="nameInput">Nombre para tu Sub-Bot</label>
      <input id="nameInput" type="text" maxlength="32" placeholder="Ej: Aura Mini" required />

      <button type="button" class="opt-toggle" id="premToggle">¿Tienes token Prem-Bot? (opcional)</button>
      <div id="premWrap" style="display:none;">
        <label for="premInput">Token Prem-Bot</label>
        <input id="premInput" type="text" maxlength="64" placeholder="Pega tu token aquí" />
      </div>

      <div class="err-inline" id="formErr"></div>

      <button class="btn" id="submitBtn" type="submit">Generar código de vinculación</button>
      <button class="btn btn-secondary" id="cancelBtn" type="button">Cerrar formulario</button>
    </form>

    <div class="panel" id="statusPanel">
      <div class="status-pill st-wait" id="statusPill">⏳ Preparando...</div>
      <div id="statusTitle" style="font-size:16.5px;font-weight:700;margin-top:2px;">Iniciando sesión</div>
      <div id="statusDesc" style="font-size:13px;color:#9ca3af;margin-top:6px;">No cierres hasta completar la vinculación.</div>
      <div class="spinner" id="spinner"></div>
      <div class="code-box" id="codeBox" style="display:none;"></div>
      <div class="qr-wrap" id="qrWrap"><img id="qrImg" alt="QR de vinculación" /></div>
      <div class="progress-track" id="progressTrack"><div class="progress-bar" id="progressBar"></div></div>
      <button class="btn" id="copyBtn" type="button" style="display:none;margin-top:10px;">Copiar código</button>
      <ol class="steps" id="stepsBox" style="display:none;"></ol>
      <button class="btn btn-retry" id="retryBtn" type="button" style="display:none;">Reintentar vinculación</button>
      <button class="btn btn-secondary" id="closeDoneBtn" type="button">Cerrar y confirmar en WhatsApp</button>
    </div>
  </div>

<script>
  const TOKEN = ${safeToken};
  const DEFAULT_PREM = ${safePrem};
  const MAX_TIME = 62;
  const form = document.getElementById("subForm");
  const tabCode = document.getElementById("tabCode");
  const tabQr = document.getElementById("tabQr");
  const phoneSection = document.getElementById("phoneSection");
  const prefixSelect = document.getElementById("prefixSelect");
  const customPrefixWrap = document.getElementById("customPrefixWrap");
  const customPrefix = document.getElementById("customPrefix");
  const phoneInput = document.getElementById("phoneInput");
  const nameInput = document.getElementById("nameInput");
  const premToggle = document.getElementById("premToggle");
  const premWrap = document.getElementById("premWrap");
  const premInput = document.getElementById("premInput");
  const numPreview = document.getElementById("numPreview");
  const autoFixHint = document.getElementById("autoFixHint");
  const formErr = document.getElementById("formErr");
  const submitBtn = document.getElementById("submitBtn");
  const cancelBtn = document.getElementById("cancelBtn");
  const statusPanel = document.getElementById("statusPanel");
  const statusPill = document.getElementById("statusPill");
  const statusTitle = document.getElementById("statusTitle");
  const statusDesc = document.getElementById("statusDesc");
  const spinner = document.getElementById("spinner");
  const codeBox = document.getElementById("codeBox");
  const qrWrap = document.getElementById("qrWrap");
  const qrImg = document.getElementById("qrImg");
  const progressTrack = document.getElementById("progressTrack");
  const progressBar = document.getElementById("progressBar");
  const copyBtn = document.getElementById("copyBtn");
  const stepsBox = document.getElementById("stepsBox");
  const retryBtn = document.getElementById("retryBtn");
  const closeDoneBtn = document.getElementById("closeDoneBtn");
  const step1 = document.getElementById("step1");
  const step2 = document.getElementById("step2");
  const step3 = document.getElementById("step3");
  const connLabel = document.getElementById("connLabel");

  let selectedMethod = "code";
  let currentStatus = "waiting_form";
  let remainingLocal = 0;
  let countdownTimer = null;
  let fallbackPollTimer = null;
  let eventSource = null;
  let closedSent = false;

  if (DEFAULT_PREM) {
    premWrap.style.display = "block";
    premInput.value = DEFAULT_PREM;
  }

  premToggle.addEventListener("click", () => {
    premWrap.style.display = premWrap.style.display === "none" ? "block" : "none";
  });

  function setMethod(m) {
    selectedMethod = m;
    tabCode.classList.toggle("active", m === "code");
    tabQr.classList.toggle("active", m === "qr");
    phoneSection.style.display = m === "code" ? "block" : "none";
    submitBtn.textContent = m === "code" ? "Generar código de vinculación" : "Generar código QR en vivo";
    formErr.textContent = "";
  }

  tabCode.addEventListener("click", () => setMethod("code"));
  tabQr.addEventListener("click", () => setMethod("qr"));

  function activePrefix() {
    if (prefixSelect.value === "custom") {
      return customPrefix.value.replace(/\\D/g, "");
    }
    return prefixSelect.value.replace(/\\D/g, "");
  }

  function normalizedPhone() {
    const p = activePrefix();
    let n = phoneInput.value.replace(/\\D/g, "");
    let trimmedPrefix = false;
    if (p && n.startsWith(p) && n.length - p.length >= 7) {
      n = n.slice(p.length);
      trimmedPrefix = true;
    }
    return { p, n, trimmedPrefix };
  }

  function updatePreview() {
    const res = normalizedPhone();
    numPreview.textContent = res.p && res.n ? "Número final: +" + res.p + " " + res.n : "Número final: —";
    autoFixHint.textContent = res.trimmedPrefix ? "Prefijo duplicado ajustado" : "";
  }

  prefixSelect.addEventListener("change", () => {
    customPrefixWrap.style.display = prefixSelect.value === "custom" ? "block" : "none";
    updatePreview();
  });
  customPrefix.addEventListener("input", updatePreview);
  phoneInput.addEventListener("input", updatePreview);

  function setStepper(stage, failed) {
    step1.className = "step " + (stage === 1 ? "active" : "done");
    step2.className = "step " + (stage === 2 ? "active" : stage > 2 ? "done" : "");
    step3.className = "step " + (stage === 3 ? (failed ? "active" : "done") : "");
  }

  function startCountdown(seconds) {
    remainingLocal = Math.max(0, Number(seconds || 0));
    if (countdownTimer) clearInterval(countdownTimer);
    progressTrack.style.display = "block";
    const tick = () => {
      const pct = Math.max(0, Math.min(100, (remainingLocal / MAX_TIME) * 100));
      progressBar.style.width = pct + "%";
      if (currentStatus === "code_ready") {
        statusPill.textContent = "🔑 Código listo · " + remainingLocal + "s";
      } else if (currentStatus === "qr_ready") {
        statusPill.textContent = "📷 Escanea el QR · " + remainingLocal + "s";
      }
      if (remainingLocal > 0) remainingLocal--;
    };
    tick();
    countdownTimer = setInterval(tick, 1000);
  }

  function stopCountdown() {
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
    progressTrack.style.display = "none";
  }

  function notifyClose(useBeacon) {
    if (closedSent) return;
    closedSent = true;
    const url = "/code2/api/close/" + encodeURIComponent(TOKEN);
    if (useBeacon && navigator.sendBeacon) {
      navigator.sendBeacon(url, new Blob([JSON.stringify({ closed: true })], { type: "application/json" }));
      return;
    }
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ closed: true }),
      keepalive: true
    }).catch(() => {});
  }

  function renderState(data) {
    currentStatus = data.status || currentStatus;
    if (currentStatus === "waiting_form") {
      setStepper(1, false);
      form.style.display = "block";
      statusPanel.style.display = "none";
      submitBtn.disabled = false;
      stopCountdown();
      return;
    }

    form.style.display = "none";
    statusPanel.style.display = "block";
    spinner.style.display = "none";
    codeBox.style.display = "none";
    qrWrap.style.display = "none";
    copyBtn.style.display = "none";
    stepsBox.style.display = "none";
    retryBtn.style.display = "none";

    if (currentStatus === "requesting_code") {
      setStepper(2, false);
      stopCountdown();
      statusPill.className = "status-pill st-wait";
      statusPill.textContent = "⏳ Conectando...";
      statusTitle.textContent = "Solicitando vinculación a WhatsApp";
      statusDesc.textContent = "Espera unos segundos mientras preparamos tu sesión.";
      spinner.style.display = "block";
    } else if (currentStatus === "code_ready") {
      setStepper(2, false);
      statusPill.className = "status-pill st-wait";
      statusTitle.textContent = "Ingresa este código en WhatsApp";
      statusDesc.textContent = "+" + data.countryPrefix + " " + data.phoneNumber + " · " + data.botName;
      codeBox.textContent = data.pairingCode || "";
      codeBox.style.display = "block";
      copyBtn.style.display = "block";
      stepsBox.innerHTML =
        "<li>Abre WhatsApp → <b>Dispositivos vinculados</b> → <b>Vincular dispositivo</b>.</li>" +
        "<li>Toca <b>Vincular con el número de teléfono</b>.</li>" +
        "<li>Pega el código y vuelve aquí para ver la confirmación al instante.</li>";
      stepsBox.style.display = "block";
      startCountdown(data.remainingSec);
    } else if (currentStatus === "qr_ready") {
      setStepper(2, false);
      statusPill.className = "status-pill st-wait";
      statusTitle.textContent = "Escanea este QR con WhatsApp";
      statusDesc.textContent = "Nombre: " + data.botName;
      qrImg.src = data.qrDataUrl || "";
      qrWrap.style.display = "block";
      stepsBox.innerHTML =
        "<li>Abre WhatsApp → <b>Dispositivos vinculados</b> → <b>Vincular dispositivo</b>.</li>" +
        "<li>Apunta la cámara al código QR de arriba.</li>" +
        "<li>Esta pantalla se actualizará automáticamente al conectar.</li>";
      stepsBox.style.display = "block";
      startCountdown(data.remainingSec);
    } else if (currentStatus === "connected") {
      setStepper(3, false);
      stopCountdown();
      statusPill.className = "status-pill st-ok";
      statusPill.textContent = "✅ ¡VINCULADO CON ÉXITO!";
      statusTitle.textContent = "Tu " + (data.botType || "Sub-Bot") + " ya está en línea";
      statusDesc.textContent = "Vinculado como " + (data.botName || "Sub-Bot") + (data.fullPhone ? " (+" + data.fullPhone + ")" : "") + ". Ya puedes cerrar este formulario.";
    } else if (currentStatus === "expired") {
      setStepper(3, true);
      stopCountdown();
      statusPill.className = "status-pill st-err";
      statusPill.textContent = "⏰ NO VINCULADO · VENCIDO";
      statusTitle.textContent = "El código venció";
      statusDesc.textContent = data.canRetry ? "Puedes pedir otro código ahora mismo sin volver a WhatsApp." : "Cierra este formulario y vuelve a escribir .code2 en WhatsApp.";
      if (data.canRetry) {
        retryBtn.style.display = "block";
        retryBtn.textContent = "Reintentar (" + data.retriesLeft + " intento(s) disponible(s))";
      }
    } else if (currentStatus === "error") {
      setStepper(3, true);
      stopCountdown();
      statusPill.className = "status-pill st-err";
      statusPill.textContent = "❌ NO SE PUDO VINCULAR";
      statusTitle.textContent = "Ocurrió un error";
      statusDesc.textContent = data.errorMessage || "WhatsApp rechazó la solicitud.";
      if (data.canRetry) {
        retryBtn.style.display = "block";
        retryBtn.textContent = "Corregir datos y reintentar (" + data.retriesLeft + ")";
      }
    }
  }

  async function pollOnce() {
    try {
      const res = await fetch("/code2/api/status/" + encodeURIComponent(TOKEN), { cache: "no-store" });
      if (!res.ok) return;
      renderState(await res.json());
    } catch {}
  }

  function connectStream() {
    if (typeof EventSource === "undefined") {
      fallbackPollTimer = setInterval(pollOnce, 1500);
      return;
    }
    try {
      eventSource = new EventSource("/code2/api/events/" + encodeURIComponent(TOKEN));
      eventSource.addEventListener("state", (ev) => {
        connLabel.textContent = "SSE en vivo";
        try { renderState(JSON.parse(ev.data)); } catch {}
      });
      eventSource.onerror = () => {
        connLabel.textContent = "Reconectando...";
        if (!fallbackPollTimer) {
          fallbackPollTimer = setInterval(pollOnce, 2000);
        }
      };
    } catch {
      fallbackPollTimer = setInterval(pollOnce, 1500);
    }
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    formErr.textContent = "";
    const resNum = normalizedPhone();
    const botName = nameInput.value.trim();
    const premiumToken = premInput.value.trim();

    if (selectedMethod === "code") {
      if (!resNum.p || resNum.p.length > 4) {
        formErr.textContent = "Ingresa un prefijo de país válido.";
        return;
      }
      if (resNum.n.length < 6 || resNum.n.length > 13) {
        formErr.textContent = "Ingresa un número válido sin el prefijo de país.";
        return;
      }
    }
    if (!botName) {
      formErr.textContent = "Escribe un nombre para tu Sub-Bot.";
      return;
    }

    submitBtn.disabled = true;
    closedSent = false;
    try {
      const res = await fetch("/code2/api/submit/" + encodeURIComponent(TOKEN), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          method: selectedMethod,
          countryPrefix: resNum.p,
          phoneNumber: resNum.n,
          botName,
          premiumToken
        })
      });
      const data = await res.json();
      if (!res.ok) {
        formErr.textContent = data.error || "No se pudo iniciar la vinculación.";
        submitBtn.disabled = false;
        return;
      }
      renderState(data);
    } catch {
      formErr.textContent = "Error de conexión con el servidor del bot.";
      submitBtn.disabled = false;
    }
  });

  retryBtn.addEventListener("click", async () => {
    retryBtn.disabled = true;
    closedSent = false;
    try {
      const res = await fetch("/code2/api/retry/" + encodeURIComponent(TOKEN), {
        method: "POST",
        headers: { "Content-Type": "application/json" }
      });
      const data = await res.json();
      if (res.ok) {
        renderState(data);
      }
    } finally {
      retryBtn.disabled = false;
    }
  });

  copyBtn.addEventListener("click", async () => {
    const val = codeBox.textContent.trim();
    let copied = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(val);
        copied = true;
      }
    } catch {}
    if (!copied) {
      const ta = document.createElement("textarea");
      ta.value = val;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try { copied = document.execCommand("copy"); } catch {}
      document.body.removeChild(ta);
    }
    if (copied) {
      copyBtn.textContent = "✅ Código copiado";
      setTimeout(() => { copyBtn.textContent = "Copiar código"; }, 2000);
    }
  });

  function handleExplicitClose() {
    notifyClose(false);
    closeDoneBtn.disabled = true;
    cancelBtn.disabled = true;
    closeDoneBtn.textContent = "✅ Confirmación enviada a WhatsApp";
    cancelBtn.textContent = "✅ Aviso enviado a WhatsApp";
    if (eventSource) {
      try { eventSource.close(); } catch {}
    }
    setTimeout(() => { window.close(); }, 450);
  }

  cancelBtn.addEventListener("click", handleExplicitClose);
  closeDoneBtn.addEventListener("click", handleExplicitClose);

  window.addEventListener("pagehide", (event) => {
    if (event.persisted) return;
    notifyClose(true);
  });

  connectStream();
  pollOnce();
</script>
</body>
</html>`;
}

function renderExpiredPage(): string {
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Aura Reed · Enlace expirado</title>
<style>
  body { margin:0; min-height:100vh; background:#07070d; color:#f3f4f6; display:flex; align-items:center; justify-content:center; font-family:system-ui,sans-serif; padding:20px; }
  .box { max-width:380px; width:100%; background:#131322; border:1px solid rgba(139,92,246,0.28); border-radius:20px; padding:24px; text-align:center; }
</style>
</head>
<body>
  <div class="box">
    <h2>⏰ Enlace expirado o inválido</h2>
    <p style="color:#9ca3af;font-size:14px;">Vuelve a escribir <b>.code2</b> en WhatsApp para generar un formulario nuevo.</p>
  </div>
</body>
</html>`;
}

function ensureCode2ServerReady(): Promise<void> {
  if (!gCode2.__auraCode2Cleanup) {
    gCode2.__auraCode2Cleanup = setInterval(() => {
      const now = Date.now();
      for (const [tok, sess] of sessions.entries()) {
        if (now - sess.createdAt > SESSION_TTL_MS) {
          closeSessionStreams(sess);
          sessions.delete(tok);
          if (requesterToToken.get(sess.requester) === tok) {
            requesterToToken.delete(sess.requester);
          }
        }
      }
    }, 60_000);
    gCode2.__auraCode2Cleanup.unref?.();
  }

  if (!gCode2.__auraCode2Ping) {
    gCode2.__auraCode2Ping = setInterval(() => {
      for (const sess of sessions.values()) {
        if (sess.sseClients.size === 0) continue;
        for (const client of Array.from(sess.sseClients)) {
          try {
            client.write("event: ping\ndata: {}\n\n");
          } catch {
            sess.sseClients.delete(client);
          }
        }
      }
    }, 20_000);
    gCode2.__auraCode2Ping.unref?.();
  }

  if (gCode2.__auraCode2ServerPromise) {
    return gCode2.__auraCode2ServerPromise;
  }

  gCode2.__auraCode2ServerPromise = new Promise<void>((resolve, reject) => {
    const server = createServer(async (req, res) => {
      try {
        const parsed = new URL(
          req.url || "/",
          `http://${req.headers.host || "localhost"}`,
        );
        const pathname = parsed.pathname;

        if (req.method === "GET" && pathname === "/code2/health") {
          sendJson(res, 200, { ok: true, activeForms: sessions.size });
          return;
        }

        const pageMatch = pathname.match(/^\/code2\/([a-f0-9]{24,64})$/i);
        if (req.method === "GET" && pageMatch) {
          const session = getValidSession(pageMatch[1]);
          if (!session) {
            sendHtml(res, 404, renderExpiredPage());
            return;
          }
          sendHtml(res, 200, renderFormPage(session.token, session.premiumToken));
          return;
        }

        const eventsMatch = pathname.match(
          /^\/code2\/api\/events\/([a-f0-9]{24,64})$/i,
        );
        if (req.method === "GET" && eventsMatch) {
          const session = getValidSession(eventsMatch[1]);
          if (!session) {
            sendJson(res, 404, { error: "Sesión expirada." });
            return;
          }
          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no",
          });
          res.flushHeaders?.();
          session.sseClients.add(res);
          res.write(
            `event: state\ndata: ${JSON.stringify(serializeSession(session))}\n\n`,
          );
          req.on("close", () => {
            session.sseClients.delete(res);
          });
          return;
        }

        const statusMatch = pathname.match(
          /^\/code2\/api\/status\/([a-f0-9]{24,64})$/i,
        );
        if (req.method === "GET" && statusMatch) {
          const session = getValidSession(statusMatch[1]);
          if (!session) {
            sendJson(res, 404, {
              status: "expired",
              errorMessage: "Sesión expirada.",
            });
            return;
          }
          sendJson(res, 200, serializeSession(session));
          return;
        }

        const submitMatch = pathname.match(
          /^\/code2\/api\/submit\/([a-f0-9]{24,64})$/i,
        );
        if (req.method === "POST" && submitMatch) {
          const session = getValidSession(submitMatch[1]);
          if (!session) {
            sendJson(res, 404, {
              error: "El formulario expiró. Solicita otro con .code2.",
            });
            return;
          }
          if (session.status !== "waiting_form") {
            sendJson(res, 409, { error: "Este formulario ya está en curso." });
            return;
          }

          const body = await readJsonBody(req);
          const method: PairingMethod = body.method === "qr" ? "qr" : "code";
          const countryPrefix = cleanDigits(body.countryPrefix);
          const phoneNumber = normalizeLocalPhone(countryPrefix, body.phoneNumber);
          const botName = sanitizeName(body.botName);
          const premiumToken = sanitizeToken(
            body.premiumToken || session.premiumToken,
          );
          const fullPhone =
            method === "code" ? `${countryPrefix}${phoneNumber}` : "";

          if (method === "code") {
            if (!countryPrefix || countryPrefix.length > 4) {
              sendJson(res, 400, { error: "Prefijo de país inválido." });
              return;
            }
            if (fullPhone.length < 7 || fullPhone.length > 15) {
              sendJson(res, 400, {
                error: "Número telefónico fuera de rango válido.",
              });
              return;
            }
          }
          if (!botName) {
            sendJson(res, 400, { error: "Debes ingresar un nombre." });
            return;
          }

          session.method = method;
          session.countryPrefix = countryPrefix;
          session.phoneNumber = phoneNumber;
          session.fullPhone = fullPhone;
          session.botName = botName;
          session.premiumToken = premiumToken;

          startSubBotPairing(session);
          sendJson(res, 200, serializeSession(session));
          return;
        }

        const retryMatch = pathname.match(
          /^\/code2\/api\/retry\/([a-f0-9]{24,64})$/i,
        );
        if (req.method === "POST" && retryMatch) {
          const session = getValidSession(retryMatch[1]);
          if (!session) {
            sendJson(res, 404, { error: "Sesión expirada." });
            return;
          }
          if (
            (session.status !== "error" && session.status !== "expired") ||
            session.retriesUsed >= MAX_RETRIES
          ) {
            sendJson(res, 409, { error: "No hay reintentos disponibles." });
            return;
          }
          session.retriesUsed += 1;
          session.status = "waiting_form";
          session.pairingCode = "";
          session.qrDataUrl = "";
          session.errorMessage = "";
          session.closeNotified = false;
          session.resultNotified = false;
          session.updatedAt = Date.now();
          broadcastSession(session);
          sendJson(res, 200, serializeSession(session));
          return;
        }

        const closeMatch = pathname.match(
          /^\/code2\/api\/close\/([a-f0-9]{24,64})$/i,
        );
        if (req.method === "POST" && closeMatch) {
          const session = getValidSession(closeMatch[1]);
          if (session) {
            await sendWhatsAppStatus(session, "close");
          }
          sendJson(res, 200, { ok: true });
          return;
        }

        sendJson(res, 404, { error: "Ruta no encontrada." });
      } catch (err) {
        sendJson(res, 500, {
          error: err instanceof Error ? err.message : "Error interno.",
        });
      }
    });

    server.once("error", (err) => {
      gCode2.__auraCode2Server = undefined;
      gCode2.__auraCode2ServerPromise = undefined;
      reject(err);
    });

    server.listen(PORT, HOST, () => {
      gCode2.__auraCode2Server = server;
      resolve();
    });
  });

  return gCode2.__auraCode2ServerPromise;
}

export default {
  name: COMMAND_NAMES,
  command: COMMAND_NAMES,
  alias: COMMAND_NAMES,
  aliases: COMMAND_NAMES,
  category: "subbot",
  description:
    "Abre un portal web público automático (con túnel HTTPS gratuito) para vincularse como Sub-Bot por código o QR y confirmar al cerrar.",
  cooldown: 5,

  async run(ctx: CommandContext) {
    const { sock, from, sender, args = [], usedPrefix, reply, react } = ctx;
    const prefix = usedPrefix || ".";

    void react("⏳").catch(() => undefined);

    let publicBaseUrl = "";
    try {
      await ensureCode2ServerReady();
      publicBaseUrl = await resolvePublicBaseUrl();
    } catch (error) {
      void react("❌").catch(() => undefined);
      const reason = error instanceof Error ? error.message : String(error);
      return reply(
        `❌ No se pudo abrir el túnel público del portal en este momento (\`${reason}\`). Intenta de nuevo en unos segundos.`,
      );
    }

    const prevToken = requesterToToken.get(sender);
    if (prevToken) {
      const prev = getValidSession(prevToken);
      if (prev && prev.status === "waiting_form") {
        closeSessionStreams(prev);
        sessions.delete(prevToken);
      }
    }

    const optionalPremToken = sanitizeToken(args[0] || "");
    const token = randomBytes(20).toString("hex");
    const session: Code2Session = {
      token,
      requester: sender,
      chatJid: from,
      sock,
      prefixUsed: prefix,
      status: "waiting_form",
      method: "code",
      countryPrefix: "",
      phoneNumber: "",
      fullPhone: "",
      botName: "",
      premiumToken: optionalPremToken,
      pairingCode: "",
      qrDataUrl: "",
      botType: optionalPremToken ? "Prem-Bot" : "Sub-Bot",
      sessionName: "",
      errorMessage: "",
      retriesUsed: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      codeIssuedAt: 0,
      closeNotified: false,
      resultNotified: false,
      sseClients: new Set<ServerResponse>(),
    };

    sessions.set(token, session);
    requesterToToken.set(sender, token);

    const formUrl = `${publicBaseUrl}/code2/${token}`;

    void react("🌐").catch(() => undefined);

    return reply(
      `╭〔 🌐 ${fytBold("PORTAL WEB SUB-BOT")} 〕⬣\n` +
        `┃ Hola bro, llena el formulario y te daremos el código (o QR) en tiempo real para ser *Sub-Bot*.\n` +
        `┃\n` +
        `┃ • *Entra aquí:* ${formUrl}\n` +
        `┃ • *Incluye:* prefijo de país, número, nombre y modo Código/QR.\n` +
        `┃ • *Enlace personal válido por:* 10 minutos.\n` +
        `┃ • Al terminar o cerrar el formulario te avisaré aquí si fuiste vinculado con éxito.\n` +
        `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`,
    );
  },
};
