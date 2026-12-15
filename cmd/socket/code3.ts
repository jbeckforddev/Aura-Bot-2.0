import {
  generateWAMessageFromContent,
  jidNormalizedUser,
  type proto,
  type WAMessage,
} from "baileys";
import { LRUCache } from "lru-cache";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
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

const COMMAND_NAMES = ["code3", "serbotflow", "subbotflow"];
const PORT = Number(process.env.CODE3_PORT || 3086);
const HOST = String(process.env.CODE3_HOST || "127.0.0.1").trim();
const ENV_PUBLIC_URL = String(process.env.CODE3_PUBLIC_URL || "")
  .trim()
  .replace(/\/+$/, "");
const ENV_FLOW_ID = String(
  process.env.CODE3_FLOW_ID || "1307913409923914",
).trim();
const ENV_FLOW_SCREEN = String(
  process.env.CODE3_FLOW_SCREEN || "SUBBOT_FORM",
).trim();
const SESSION_TTL_MS = 10 * 60 * 1000;
const PAIRING_TTL_MS = 62 * 1000;
const MAX_BODY_BYTES = 16 * 1024;
const MAX_RETRIES = 2;
const TUNNEL_BOOT_TIMEOUT_MS = 18_000;
const SSE_CLOSE_GRACE_MS = 3_500;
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
type CardMode = "cta" | "webview" | "galaxy";

interface Code3Session {
  token: string;
  flowToken: string;
  requester: string;
  chatJid: string;
  sock: ExtendedWASocket;
  prefixUsed: string;
  cardMode: CardMode;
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
  openedAt: number;
  closeNotified: boolean;
  resultNotified: boolean;
  sseClients: Set<ServerResponse>;
  disconnectTimer?: NodeJS.Timeout;
}

const gCode3 = globalThis as unknown as {
  __auraCode3Sessions?: Map<string, Code3Session>;
  __auraCode3ByRequester?: Map<string, string>;
  __auraCode3ByFlowToken?: Map<string, Code3Session>;
  __auraCode3Server?: Server;
  __auraCode3ServerPromise?: Promise<void>;
  __auraCode3TunnelProc?: ChildProcess;
  __auraCode3TunnelUrl?: string;
  __auraCode3TunnelPromise?: Promise<string>;
  __auraCode3ExitHooked?: boolean;
  __auraCode3HookedSockets?: WeakSet<object>;
  __auraCode3ProcessedIds?: LRUCache<string, true>;
  __auraCode3Cleanup?: NodeJS.Timeout;
  __auraCode3Ping?: NodeJS.Timeout;
};

const sessions = (gCode3.__auraCode3Sessions ??= new Map<
  string,
  Code3Session
>());
const requesterToToken = (gCode3.__auraCode3ByRequester ??= new Map<
  string,
  string
>());
const flowTokenIndex = (gCode3.__auraCode3ByFlowToken ??= new Map<
  string,
  Code3Session
>());
const hookedSockets = (gCode3.__auraCode3HookedSockets ??=
  new WeakSet<object>());
const processedMsgIds = (gCode3.__auraCode3ProcessedIds ??= new LRUCache<
  string,
  true
>({
  max: 3_000,
  ttl: 5 * 60 * 1000,
}));

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function cleanDigits(val: unknown): string {
  return String(val || "")
    .split("@")[0]
    .split(":")[0]
    .replace(/\D/g, "");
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

function buildAdditionalBizNodes(
  chatJid: string,
  nativeFlowName: string,
  nativeFlowVersion: string,
) {
  const nodes: any[] = [
    {
      tag: "biz",
      attrs: {},
      content: [
        {
          tag: "interactive",
          attrs: { type: "native_flow", v: "1" },
          content: [
            {
              tag: "native_flow",
              attrs: { v: nativeFlowVersion, name: nativeFlowName },
            },
          ],
        },
      ],
    },
  ];

  if (!chatJid.endsWith("@g.us")) {
    nodes.push({
      tag: "bot",
      attrs: { biz_bot: "1" },
    });
  }

  return nodes;
}

async function relayNativeInteractiveCard(params: {
  sock: ExtendedWASocket;
  chatJid: string;
  headerTitle: string;
  headerSubtitle?: string;
  bodyText: string;
  footerText: string;
  buttons: Array<{ name: string; buttonParamsJson: string }>;
  mentions?: string[];
  flowNodeName?: string;
  flowNodeVersion?: string;
  wrapViewOnce?: boolean;
}): Promise<string> {
  const {
    sock,
    chatJid,
    headerTitle,
    headerSubtitle = "",
    bodyText,
    footerText,
    buttons,
    mentions = [],
    flowNodeName = "mixed",
    flowNodeVersion = "2",
    wrapViewOnce = false,
  } = params;

  const coreMessage = {
    messageContextInfo: {
      deviceListMetadata: {},
      deviceListMetadataVersion: 2,
    },
    interactiveMessage: {
      body: { text: bodyText },
      footer: { text: footerText },
      header: {
        title: headerTitle,
        subtitle: headerSubtitle,
        hasMediaAttachment: false,
      },
      nativeFlowMessage: {
        buttons,
        messageParamsJson: "",
      },
      contextInfo: {
        mentionedJid: mentions,
      },
    },
  };

  const payload = wrapViewOnce
    ? { viewOnceMessage: { message: coreMessage } }
    : coreMessage;

  const waMsg = generateWAMessageFromContent(chatJid, payload as any, {
    userJid: sock.user?.id || chatJid,
  });

  if (!waMsg.message || !waMsg.key.id) {
    throw new Error("No se pudo construir la tarjeta interactiva.");
  }

  await sock.relayMessage(chatJid, waMsg.message, {
    messageId: waMsg.key.id,
    additionalNodes: buildAdditionalBizNodes(
      chatJid,
      flowNodeName,
      flowNodeVersion,
    ),
  } as any);

  return waMsg.key.id;
}

function registerTunnelExitHook(): void {
  if (gCode3.__auraCode3ExitHooked) return;
  gCode3.__auraCode3ExitHooked = true;

  const killActiveTunnel = () => {
    const proc = gCode3.__auraCode3TunnelProc;
    if (proc && !proc.killed) {
      try {
        proc.kill("SIGTERM");
      } catch {}
    }
    gCode3.__auraCode3TunnelProc = undefined;
    gCode3.__auraCode3TunnelUrl = undefined;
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
        cleanupFailure(
          `${path.basename(bin)} cerró antes de entregar URL (código ${code ?? "?"}).`,
        );
      }
    });
  });
}

async function waitForPublicHealth(baseUrl: string): Promise<boolean> {
  const healthUrl = `${baseUrl}/code3/health`;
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
        lastError = `El túnel ${attempt.name} no respondió en /code3/health.`;
        continue;
      }

      if (
        gCode3.__auraCode3TunnelProc &&
        gCode3.__auraCode3TunnelProc !== proc
      ) {
        try {
          gCode3.__auraCode3TunnelProc.kill("SIGTERM");
        } catch {}
      }

      gCode3.__auraCode3TunnelProc = proc;
      gCode3.__auraCode3TunnelUrl = url;

      proc.once("exit", () => {
        if (gCode3.__auraCode3TunnelProc === proc) {
          gCode3.__auraCode3TunnelProc = undefined;
          gCode3.__auraCode3TunnelUrl = undefined;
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
    gCode3.__auraCode3TunnelUrl &&
    gCode3.__auraCode3TunnelProc &&
    !gCode3.__auraCode3TunnelProc.killed &&
    gCode3.__auraCode3TunnelProc.exitCode === null
  ) {
    return gCode3.__auraCode3TunnelUrl;
  }

  if (!gCode3.__auraCode3TunnelPromise) {
    gCode3.__auraCode3TunnelPromise = openFreePublicTunnel().finally(() => {
      gCode3.__auraCode3TunnelPromise = undefined;
    });
  }

  return gCode3.__auraCode3TunnelPromise;
}

function serializeSession(session: Code3Session) {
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

function broadcastSession(session: Code3Session): void {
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

function closeSessionStreams(session: Code3Session): void {
  if (session.disconnectTimer) {
    clearTimeout(session.disconnectTimer);
    session.disconnectTimer = undefined;
  }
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

function getValidSession(token: string): Code3Session | null {
  const session = sessions.get(token);
  if (!session) return null;
  if (Date.now() - session.createdAt > SESSION_TTL_MS) {
    closeSessionStreams(session);
    sessions.delete(token);
    flowTokenIndex.delete(session.flowToken);
    if (requesterToToken.get(session.requester) === token) {
      requesterToToken.delete(session.requester);
    }
    return null;
  }
  return session;
}

function applyCustomSubBotName(session: Code3Session): void {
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
  session: Code3Session,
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

  if (
    fromClose &&
    session.status === "code_ready" &&
    session.pairingCode &&
    !session.chatJid.endsWith("@g.us")
  ) {
    try {
      await relayNativeInteractiveCard({
        sock: session.sock,
        chatJid: session.chatJid,
        headerTitle: "🔑 CÓDIGO SUB-BOT LISTO",
        bodyText:
          `@${tag} cerraste el formulario mientras tu código sigue activo.\n\n` +
          `• *Número:* +${session.countryPrefix} ${session.phoneNumber}\n` +
          `• *Nombre:* ${labelName}\n` +
          `• *Código:* ${session.pairingCode}\n\n` +
          `Toca el botón para copiarlo y vincularlo. Te avisaré aquí apenas conecte.`,
        footerText: "Aura Reed · Vinculación en vivo",
        mentions,
        flowNodeName: "mixed",
        flowNodeVersion: "2",
        buttons: [
          {
            name: "cta_copy",
            buttonParamsJson: JSON.stringify({
              display_text: "Copiar código",
              id: `copy_${session.token}`,
              copy_code: session.pairingCode,
            }),
          },
        ],
      });
      return;
    } catch {}
  }

  let text = "";

  if (session.status === "connected") {
    text =
      `╭〔 ✅ ${fytBold(fromClose ? "FORMULARIO CERRADO · VINCULADO" : "SUB-BOT VINCULADO CON ÉXITO")} 〕⬣\n` +
      `┃ @${tag} fuiste vinculado con éxito.\n` +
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
      `┃ • Usa \`${session.prefixUsed}code3\` para intentarlo de nuevo.\n` +
      `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`;
  } else if (session.status === "error") {
    text =
      `╭〔 ❌ ${fytBold(fromClose ? "FORMULARIO CERRADO · NO VINCULADO" : "ERROR AL VINCULAR")} 〕⬣\n` +
      `┃ @${tag} no se pudo completar tu vinculación.\n` +
      `┃\n` +
      `┃ • *Estado:* ❌ No vinculado\n` +
      `┃ • *Motivo:* ${session.errorMessage || "Error inesperado"}\n` +
      `┃ • Vuelve a intentarlo con \`${session.prefixUsed}code3\`.\n` +
      `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`;
  } else if (
    session.status === "code_ready" ||
    session.status === "qr_ready" ||
    session.status === "requesting_code"
  ) {
    text =
      `╭〔 ⏳ ${fytBold("FORMULARIO CERRADO · EN PROCESO")} 〕⬣\n` +
      `┃ @${tag} cerraste la ventana antes de terminar la vinculación.\n` +
      `┃\n` +
      `┃ • *Estado:* ⏳ Esperando confirmación de WhatsApp\n` +
      (session.pairingCode ? `┃ • *Código:* \`${session.pairingCode}\`\n` : "") +
      `┃ • Te avisaré aquí en cuanto WhatsApp confirme si fuiste vinculado o no.\n` +
      `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`;
  } else {
    session.status = "cancelled";
    text =
      `╭〔 ℹ️ ${fytBold("FORMULARIO CERRADO · NO VINCULADO")} 〕⬣\n` +
      `┃ @${tag} cerraste el formulario sin completar tus datos.\n` +
      `┃\n` +
      `┃ • *Estado:* ❌ No vinculado\n` +
      `┃ • Cuando quieras intentarlo de nuevo usa \`${session.prefixUsed}code3\`.\n` +
      `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`;
  }

  try {
    await session.sock.sendMessage(session.chatJid, {
      text,
      mentions,
    });
  } catch {}
}

function startSubBotPairing(session: Code3Session): void {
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
          "El servidor no tiene renderizador QR activo. Usa el método de Código de 8 dígitos.";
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

function unwrapIncomingMessage(
  raw: proto.IMessage | null | undefined,
): proto.IMessage {
  if (!raw) return {};
  let current: proto.IMessage = raw;
  for (let i = 0; i < 6 && current; i++) {
    const next =
      current.deviceSentMessage?.message ||
      current.ephemeralMessage?.message ||
      current.viewOnceMessageV2?.message ||
      current.viewOnceMessageV2Extension?.message ||
      current.viewOnceMessage?.message ||
      current.editedMessage?.message;
    if (!next) break;
    current = next;
  }
  return current || {};
}

function attachGalaxyFlowListener(sock: ExtendedWASocket): void {
  if (!sock || typeof sock !== "object" || hookedSockets.has(sock)) return;
  hookedSockets.add(sock);

  sock.ev?.on?.(
    "messages.upsert",
    ({ messages }: { messages?: WAMessage[] }) => {
      if (!Array.isArray(messages)) return;
      for (const m of messages) {
        const chatJid = m?.key?.remoteJid;
        const msgId = m?.key?.id;
        if (!chatJid || !m?.message || m.key.fromMe) continue;
        if (msgId) {
          const dedup = `${chatJid}:${msgId}`;
          if (processedMsgIds.has(dedup)) continue;
          processedMsgIds.set(dedup, true);
        }

        const u = unwrapIncomingMessage(m.message);
        const nfm =
          u.interactiveResponseMessage?.nativeFlowResponseMessage ||
          m.message.interactiveResponseMessage?.nativeFlowResponseMessage;
        if (!nfm?.paramsJson) continue;

        let parsed: Record<string, any> | null = null;
        try {
          parsed = JSON.parse(String(nfm.paramsJson));
        } catch {
          parsed = null;
        }
        if (!parsed || typeof parsed !== "object") continue;

        const fTok = String(parsed.flow_token || "").trim();
        const sess = fTok ? flowTokenIndex.get(fTok) : undefined;
        if (!sess) continue;

        const rawPrefix =
          parsed.country_prefix ?? parsed.prefix ?? parsed.prefijo ?? "";
        const rawPhone =
          parsed.phone_number ?? parsed.phone ?? parsed.numero ?? "";
        const rawName =
          parsed.bot_name ?? parsed.name ?? parsed.nombre ?? "Aura Sub-Bot";

        const countryPrefix = cleanDigits(rawPrefix);
        const phoneNumber = normalizeLocalPhone(countryPrefix, String(rawPhone));
        const fullPhone = `${countryPrefix}${phoneNumber}`;
        const botName = sanitizeName(rawName) || "Aura Sub-Bot";

        if (!countryPrefix || fullPhone.length < 7 || fullPhone.length > 15) {
          sess.status = "error";
          sess.errorMessage =
            "El Flow respondió datos sin prefijo/número válido: " +
            JSON.stringify(parsed).slice(0, 120);
          void sendWhatsAppStatus(sess, "event");
          continue;
        }

        sess.method = "code";
        sess.countryPrefix = countryPrefix;
        sess.phoneNumber = phoneNumber;
        sess.fullPhone = fullPhone;
        sess.botName = botName;
        startSubBotPairing(sess);
      }
    },
  );
}

function renderInAppFormPage(token: string, defaultPremToken: string): string {
  const safeToken = JSON.stringify(token);
  const safePrem = JSON.stringify(defaultPremToken);
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0">
<title>Aura Reed · Sub-Bot</title>
<style>
  :root {
    --bg: #0b141a;
    --card: #111b21;
    --surface: #182229;
    --border: rgba(255, 255, 255, 0.09);
    --accent: #00a884;
    --violet: #8b5cf6;
    --text: #e9edef;
    --muted: #8696a0;
    --err: #f15c6d;
    --warn: #f5b942;
  }
  * { box-sizing: border-box; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
  body {
    margin: 0;
    min-height: 100vh;
    background: var(--bg);
    color: var(--text);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 14px;
  }
  .sheet {
    width: 100%;
    max-width: 440px;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 20px;
    padding: 20px;
    box-shadow: 0 18px 50px rgba(0, 0, 0, 0.55);
  }
  .header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 14px;
  }
  .pill-brand {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 12px;
    font-weight: 700;
    color: #aef2e0;
    background: rgba(0, 168, 132, 0.16);
    border: 1px solid rgba(0, 168, 132, 0.38);
    padding: 5px 11px;
    border-radius: 999px;
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--accent);
    box-shadow: 0 0 8px var(--accent);
  }
  h1 { margin: 0 0 6px; font-size: 20px; }
  p.sub { margin: 0 0 16px; color: var(--muted); font-size: 13.5px; line-height: 1.45; }
  .tabs {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
    padding: 4px;
    border-radius: 12px;
    background: var(--surface);
    border: 1px solid var(--border);
    margin-bottom: 14px;
  }
  .tab {
    border: none;
    border-radius: 9px;
    padding: 9px;
    background: transparent;
    color: var(--muted);
    font-weight: 700;
    font-size: 13px;
    cursor: pointer;
  }
  .tab.active {
    background: var(--accent);
    color: #06211b;
  }
  label { display: block; font-size: 12.5px; color: #d1d7db; margin: 11px 0 6px; font-weight: 600; }
  .row { display: grid; grid-template-columns: 124px 1fr; gap: 8px; }
  input, select {
    width: 100%;
    padding: 12px;
    border-radius: 11px;
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--text);
    font-size: 14.5px;
    outline: none;
  }
  input:focus, select:focus { border-color: var(--accent); }
  .preview {
    margin-top: 7px;
    font-size: 12px;
    color: #7ee2c8;
    display: flex;
    justify-content: space-between;
  }
  .opt-btn {
    margin-top: 10px;
    background: none;
    border: none;
    color: #8ab4f8;
    font-size: 12px;
    padding: 0;
    cursor: pointer;
    text-decoration: underline;
  }
  .btn {
    width: 100%;
    margin-top: 15px;
    padding: 13px;
    border: none;
    border-radius: 12px;
    font-size: 14.5px;
    font-weight: 700;
    cursor: pointer;
    color: #06211b;
    background: linear-gradient(135deg, var(--accent), #25d366);
  }
  .btn:disabled { opacity: 0.55; cursor: not-allowed; }
  .btn-sec {
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--border);
    margin-top: 9px;
  }
  .btn-warn {
    background: rgba(245, 185, 66, 0.16);
    color: #ffd984;
    border: 1px solid rgba(245, 185, 66, 0.4);
    margin-top: 10px;
  }
  .panel {
    display: none;
    padding: 16px;
    border-radius: 14px;
    background: var(--surface);
    border: 1px solid var(--border);
    text-align: center;
  }
  .st-pill {
    display: inline-block;
    padding: 6px 12px;
    border-radius: 999px;
    font-size: 12.5px;
    font-weight: 700;
    margin-bottom: 9px;
  }
  .st-wait { background: rgba(245, 185, 66, 0.16); color: var(--warn); }
  .st-ok { background: rgba(0, 168, 132, 0.2); color: #7ee2c8; }
  .st-err { background: rgba(241, 92, 109, 0.2); color: #ff9aa6; }
  .code-box {
    font-size: 28px;
    font-weight: 800;
    letter-spacing: 3px;
    padding: 14px 10px;
    border-radius: 12px;
    background: #0f181e;
    border: 1.5px dashed var(--accent);
    color: #ffffff;
    margin: 12px 0 8px;
    user-select: all;
  }
  .qr-wrap {
    display: none;
    width: 230px;
    height: 230px;
    margin: 12px auto 8px;
    padding: 10px;
    border-radius: 14px;
    background: #ffffff;
  }
  .qr-wrap img { width: 100%; height: 100%; display: block; }
  .track {
    width: 100%;
    height: 6px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.08);
    overflow: hidden;
    margin: 10px 0 6px;
    display: none;
  }
  .bar {
    height: 100%;
    width: 100%;
    background: linear-gradient(90deg, var(--accent), var(--violet));
    transition: width 1s linear;
  }
  .steps {
    text-align: left;
    font-size: 12.5px;
    color: var(--muted);
    margin: 12px 0 0;
    padding-left: 18px;
    line-height: 1.5;
  }
  .err-inline {
    color: #ff9aa6;
    font-size: 12.5px;
    margin-top: 9px;
    min-height: 18px;
  }
  .spinner {
    width: 32px;
    height: 32px;
    border: 3px solid rgba(0, 168, 132, 0.25);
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
  <div class="sheet">
    <div class="header">
      <div class="pill-brand"><span class="dot"></span> AURA REED · FORMULARIO</div>
      <span id="liveTxt" style="font-size:11px;color:#8696a0;">Conectado</span>
    </div>

    <h1>Solicitar Sub-Bot</h1>
    <p class="sub">Hola bro, llena el formulario y te daremos el código para ser Sub-Bot. Al cerrar la ventana el bot confirmará tu estado en el chat.</p>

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
          <span id="fixHint"></span>
        </div>
      </div>

      <label for="nameInput">Nombre de tu Sub-Bot</label>
      <input id="nameInput" type="text" maxlength="32" placeholder="Ej: Aura Mini" required />

      <button type="button" class="opt-btn" id="premToggle">¿Tienes token Prem-Bot? (opcional)</button>
      <div id="premWrap" style="display:none;">
        <label for="premInput">Token Prem-Bot</label>
        <input id="premInput" type="text" maxlength="64" placeholder="Pega tu token aquí" />
      </div>

      <div class="err-inline" id="formErr"></div>

      <button class="btn" id="submitBtn" type="submit">Obtener código ahora</button>
      <button class="btn btn-sec" id="cancelBtn" type="button">Cerrar formulario</button>
    </form>

    <div class="panel" id="statusPanel">
      <div class="st-pill st-wait" id="statusPill">⏳ Conectando...</div>
      <div id="statusTitle" style="font-size:16px;font-weight:700;">Preparando sesión</div>
      <div id="statusDesc" style="font-size:13px;color:#8696a0;margin-top:5px;">Espera un momento...</div>
      <div class="spinner" id="spinner"></div>
      <div class="code-box" id="codeBox" style="display:none;"></div>
      <div class="qr-wrap" id="qrWrap"><img id="qrImg" alt="QR" /></div>
      <div class="track" id="track"><div class="bar" id="bar"></div></div>
      <button class="btn" id="copyBtn" type="button" style="display:none;margin-top:10px;">Copiar código</button>
      <ol class="steps" id="stepsBox" style="display:none;"></ol>
      <button class="btn btn-warn" id="retryBtn" type="button" style="display:none;">Reintentar</button>
      <button class="btn btn-sec" id="closeDoneBtn" type="button">Cerrar y volver al chat</button>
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
  const fixHint = document.getElementById("fixHint");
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
  const track = document.getElementById("track");
  const bar = document.getElementById("bar");
  const copyBtn = document.getElementById("copyBtn");
  const stepsBox = document.getElementById("stepsBox");
  const retryBtn = document.getElementById("retryBtn");
  const closeDoneBtn = document.getElementById("closeDoneBtn");
  const liveTxt = document.getElementById("liveTxt");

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
    submitBtn.textContent = m === "code" ? "Obtener código ahora" : "Generar QR en vivo";
    formErr.textContent = "";
  }

  tabCode.addEventListener("click", () => setMethod("code"));
  tabQr.addEventListener("click", () => setMethod("qr"));

  function activePrefix() {
    return (prefixSelect.value === "custom" ? customPrefix.value : prefixSelect.value).replace(/\\D/g, "");
  }

  function normalizedPhone() {
    const p = activePrefix();
    let n = phoneInput.value.replace(/\\D/g, "");
    let trimmed = false;
    if (p && n.startsWith(p) && n.length - p.length >= 7) {
      n = n.slice(p.length);
      trimmed = true;
    }
    return { p, n, trimmed };
  }

  function updatePreview() {
    const res = normalizedPhone();
    numPreview.textContent = res.p && res.n ? "Número final: +" + res.p + " " + res.n : "Número final: —";
    fixHint.textContent = res.trimmed ? "Prefijo ajustado" : "";
  }

  prefixSelect.addEventListener("change", () => {
    customPrefixWrap.style.display = prefixSelect.value === "custom" ? "block" : "none";
    updatePreview();
  });
  customPrefix.addEventListener("input", updatePreview);
  phoneInput.addEventListener("input", updatePreview);

  function startCountdown(seconds) {
    remainingLocal = Math.max(0, Number(seconds || 0));
    if (countdownTimer) clearInterval(countdownTimer);
    track.style.display = "block";
    const tick = () => {
      const pct = Math.max(0, Math.min(100, (remainingLocal / MAX_TIME) * 100));
      bar.style.width = pct + "%";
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
    track.style.display = "none";
  }

  function notifyClose(useBeacon) {
    if (closedSent) return;
    closedSent = true;
    const url = "/code3/api/close/" + encodeURIComponent(TOKEN);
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
      stopCountdown();
      statusPill.className = "st-pill st-wait";
      statusPill.textContent = "⏳ Generando...";
      statusTitle.textContent = "Conectando con WhatsApp";
      statusDesc.textContent = "Espera unos segundos mientras preparamos tu vinculación.";
      spinner.style.display = "block";
    } else if (currentStatus === "code_ready") {
      statusPill.className = "st-pill st-wait";
      statusTitle.textContent = "Ingresa este código en WhatsApp";
      statusDesc.textContent = "+" + data.countryPrefix + " " + data.phoneNumber + " · " + data.botName;
      codeBox.textContent = data.pairingCode || "";
      codeBox.style.display = "block";
      copyBtn.style.display = "block";
      stepsBox.innerHTML =
        "<li>Copia el código y cierra esta ventana.</li>" +
        "<li>Ve a <b>Dispositivos vinculados → Vincular con número</b> y pégalo.</li>" +
        "<li>El bot te confirmará en el chat en cuanto conecte.</li>";
      stepsBox.style.display = "block";
      startCountdown(data.remainingSec);
    } else if (currentStatus === "qr_ready") {
      statusPill.className = "st-pill st-wait";
      statusTitle.textContent = "Escanea este código QR";
      statusDesc.textContent = "Nombre: " + data.botName;
      qrImg.src = data.qrDataUrl || "";
      qrWrap.style.display = "block";
      stepsBox.innerHTML =
        "<li>Escanea el QR desde <b>Dispositivos vinculados</b>.</li>" +
        "<li>Aquí verás la confirmación automática al conectar.</li>";
      stepsBox.style.display = "block";
      startCountdown(data.remainingSec);
    } else if (currentStatus === "connected") {
      stopCountdown();
      statusPill.className = "st-pill st-ok";
      statusPill.textContent = "✅ ¡VINCULADO CON ÉXITO!";
      statusTitle.textContent = "Tu " + (data.botType || "Sub-Bot") + " ya está activo";
      statusDesc.textContent = "Vinculado como " + (data.botName || "Sub-Bot") + (data.fullPhone ? " (+" + data.fullPhone + ")" : "") + ". Ya puedes cerrar.";
    } else if (currentStatus === "expired") {
      stopCountdown();
      statusPill.className = "st-pill st-err";
      statusPill.textContent = "⏰ NO VINCULADO · VENCIDO";
      statusTitle.textContent = "El código expiró";
      statusDesc.textContent = data.canRetry ? "Puedes solicitar un código nuevo ahora mismo." : "Cierra esta ventana y vuelve a ejecutar .code3.";
      if (data.canRetry) {
        retryBtn.style.display = "block";
        retryBtn.textContent = "Reintentar (" + data.retriesLeft + " disponible(s))";
      }
    } else if (currentStatus === "error") {
      stopCountdown();
      statusPill.className = "st-pill st-err";
      statusPill.textContent = "❌ NO VINCULADO · ERROR";
      statusTitle.textContent = "No se pudo vincular";
      statusDesc.textContent = data.errorMessage || "WhatsApp rechazó la solicitud.";
      if (data.canRetry) {
        retryBtn.style.display = "block";
        retryBtn.textContent = "Corregir datos y reintentar (" + data.retriesLeft + ")";
      }
    }
  }

  async function pollOnce() {
    try {
      const res = await fetch("/code3/api/status/" + encodeURIComponent(TOKEN), { cache: "no-store" });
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
      eventSource = new EventSource("/code3/api/events/" + encodeURIComponent(TOKEN));
      eventSource.addEventListener("state", (ev) => {
        liveTxt.textContent = "En vivo";
        try { renderState(JSON.parse(ev.data)); } catch {}
      });
      eventSource.onerror = () => {
        liveTxt.textContent = "Reconectando...";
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
        formErr.textContent = "Ingresa un número válido sin prefijo.";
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
      const res = await fetch("/code3/api/submit/" + encodeURIComponent(TOKEN), {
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
      formErr.textContent = "Error de conexión con el bot.";
      submitBtn.disabled = false;
    }
  });

  retryBtn.addEventListener("click", async () => {
    retryBtn.disabled = true;
    closedSent = false;
    try {
      const res = await fetch("/code3/api/retry/" + encodeURIComponent(TOKEN), {
        method: "POST",
        headers: { "Content-Type": "application/json" }
      });
      if (res.ok) renderState(await res.json());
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
    closeDoneBtn.textContent = "✅ Confirmado en WhatsApp";
    cancelBtn.textContent = "✅ Confirmado en WhatsApp";
    if (eventSource) {
      try { eventSource.close(); } catch {}
    }
    setTimeout(() => { window.close(); }, 350);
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
<title>Aura Reed · Formulario expirado</title>
<style>
  body { margin:0; min-height:100vh; background:#0b141a; color:#e9edef; display:flex; align-items:center; justify-content:center; font-family:system-ui,sans-serif; padding:20px; }
  .box { max-width:380px; width:100%; background:#111b21; border:1px solid rgba(255,255,255,0.09); border-radius:18px; padding:22px; text-align:center; }
</style>
</head>
<body>
  <div class="box">
    <h2>⏰ Formulario expirado</h2>
    <p style="color:#8696a0;font-size:14px;">Cierra esta ventana y vuelve a escribir <b>.code3</b> en WhatsApp.</p>
  </div>
</body>
</html>`;
}

function ensureCode3ServerReady(): Promise<void> {
  if (!gCode3.__auraCode3Cleanup) {
    gCode3.__auraCode3Cleanup = setInterval(() => {
      const now = Date.now();
      for (const [tok, sess] of sessions.entries()) {
        if (now - sess.createdAt > SESSION_TTL_MS) {
          closeSessionStreams(sess);
          sessions.delete(tok);
          flowTokenIndex.delete(sess.flowToken);
          if (requesterToToken.get(sess.requester) === tok) {
            requesterToToken.delete(sess.requester);
          }
        }
      }
    }, 60_000);
    gCode3.__auraCode3Cleanup.unref?.();
  }

  if (!gCode3.__auraCode3Ping) {
    gCode3.__auraCode3Ping = setInterval(() => {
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
    }, 18_000);
    gCode3.__auraCode3Ping.unref?.();
  }

  if (gCode3.__auraCode3ServerPromise) {
    return gCode3.__auraCode3ServerPromise;
  }

  gCode3.__auraCode3ServerPromise = new Promise<void>((resolve, reject) => {
    const server = createServer(async (req, res) => {
      try {
        const parsed = new URL(
          req.url || "/",
          `http://${req.headers.host || "localhost"}`,
        );
        const pathname = parsed.pathname;

        if (req.method === "GET" && pathname === "/code3/health") {
          sendJson(res, 200, { ok: true, activeForms: sessions.size });
          return;
        }

        const pageMatch = pathname.match(/^\/code3\/([a-f0-9]{24,64})$/i);
        if (req.method === "GET" && pageMatch) {
          const session = getValidSession(pageMatch[1]);
          if (!session) {
            sendHtml(res, 404, renderExpiredPage());
            return;
          }
          session.openedAt = Date.now();
          if (session.disconnectTimer) {
            clearTimeout(session.disconnectTimer);
            session.disconnectTimer = undefined;
          }
          sendHtml(
            res,
            200,
            renderInAppFormPage(session.token, session.premiumToken),
          );
          return;
        }

        const eventsMatch = pathname.match(
          /^\/code3\/api\/events\/([a-f0-9]{24,64})$/i,
        );
        if (req.method === "GET" && eventsMatch) {
          const session = getValidSession(eventsMatch[1]);
          if (!session) {
            sendJson(res, 404, { error: "Sesión expirada." });
            return;
          }
          if (session.disconnectTimer) {
            clearTimeout(session.disconnectTimer);
            session.disconnectTimer = undefined;
          }
          session.openedAt = Date.now();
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
            if (session.sseClients.size === 0 && !session.closeNotified) {
              if (session.disconnectTimer) clearTimeout(session.disconnectTimer);
              session.disconnectTimer = setTimeout(() => {
                session.disconnectTimer = undefined;
                if (
                  session.sseClients.size === 0 &&
                  !session.closeNotified &&
                  session.openedAt > 0
                ) {
                  void sendWhatsAppStatus(session, "close");
                }
              }, SSE_CLOSE_GRACE_MS);
              session.disconnectTimer.unref?.();
            }
          });
          return;
        }

        const statusMatch = pathname.match(
          /^\/code3\/api\/status\/([a-f0-9]{24,64})$/i,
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
          /^\/code3\/api\/submit\/([a-f0-9]{24,64})$/i,
        );
        if (req.method === "POST" && submitMatch) {
          const session = getValidSession(submitMatch[1]);
          if (!session) {
            sendJson(res, 404, {
              error: "El formulario expiró. Solicita otro con .code3.",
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
          /^\/code3\/api\/retry\/([a-f0-9]{24,64})$/i,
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
          /^\/code3\/api\/close\/([a-f0-9]{24,64})$/i,
        );
        if (req.method === "POST" && closeMatch) {
          const session = getValidSession(closeMatch[1]);
          if (session) {
            if (session.disconnectTimer) {
              clearTimeout(session.disconnectTimer);
              session.disconnectTimer = undefined;
            }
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
      gCode3.__auraCode3Server = undefined;
      gCode3.__auraCode3ServerPromise = undefined;
      reject(err);
    });

    server.listen(PORT, HOST, () => {
      gCode3.__auraCode3Server = server;
      resolve();
    });
  });

  return gCode3.__auraCode3ServerPromise;
}

export default {
  name: COMMAND_NAMES,
  command: COMMAND_NAMES,
  alias: COMMAND_NAMES,
  aliases: COMMAND_NAMES,
  category: "subbot",
  description:
    "Envía una tarjeta interactiva nativa (cta_url, open_webview o galaxy_message) para vincularse como Sub-Bot.",
  cooldown: 5,

  async run(ctx: CommandContext) {
    const { sock, from, sender, text, args = [], usedPrefix, reply, react } =
      ctx;
    const prefix = usedPrefix || ".";

    attachGalaxyFlowListener(sock);

    const rawInput = String(text || args.join(" ") || "").trim();
    const galaxyMatch = rawInput.match(/(?:^|\s)--galaxy(?:=(\d+))?(?:\s|$)/i);
    const wantsGalaxy = Boolean(galaxyMatch);
    const wantsWebview = /(?:^|\s)--webview(?:\s|$)/i.test(rawInput);
    const wantsDm = /(?:^|\s)--dm(?:\s|$)/i.test(rawInput);
    const wrapViewOnce = /(?:^|\s)--v1(?:\s|$)/i.test(rawInput);
    const cardMode: CardMode = wantsGalaxy
      ? "galaxy"
      : wantsWebview
        ? "webview"
        : "cta";

    const cleanPremToken = sanitizeToken(
      rawInput
        .replace(/(?:^|\s)--(?:galaxy(?:=\d+)?|webview|cta|dm|v1)(?=\s|$)/gi, " ")
        .trim()
        .split(/\s+/)[0] || "",
    );

    void react("⏳").catch(() => undefined);

    const prevToken = requesterToToken.get(sender);
    if (prevToken) {
      const prev = getValidSession(prevToken);
      if (prev && prev.status === "waiting_form") {
        closeSessionStreams(prev);
        sessions.delete(prevToken);
        flowTokenIndex.delete(prev.flowToken);
      }
    }

    const targetChatJid =
      wantsDm && from.endsWith("@g.us") && sender ? sender : from;
    const token = randomBytes(20).toString("hex");
    const flowToken = `aura_g3_${randomBytes(10).toString("hex")}`;

    const session: Code3Session = {
      token,
      flowToken,
      requester: sender,
      chatJid: targetChatJid,
      sock,
      prefixUsed: prefix,
      cardMode,
      status: "waiting_form",
      method: "code",
      countryPrefix: "",
      phoneNumber: "",
      fullPhone: "",
      botName: "",
      premiumToken: cleanPremToken,
      pairingCode: "",
      qrDataUrl: "",
      botType: cleanPremToken ? "Prem-Bot" : "Sub-Bot",
      sessionName: "",
      errorMessage: "",
      retriesUsed: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      codeIssuedAt: 0,
      openedAt: 0,
      closeNotified: false,
      resultNotified: false,
      sseClients: new Set<ServerResponse>(),
    };

    sessions.set(token, session);
    requesterToToken.set(sender, token);
    flowTokenIndex.set(flowToken, session);

    const tag = cleanDigits(sender);
    const mentions = sender ? [sender] : [];

    if (cardMode === "galaxy") {
      const flowId = String(galaxyMatch?.[1] || ENV_FLOW_ID).trim();
      try {
        await relayNativeInteractiveCard({
          sock,
          chatJid: targetChatJid,
          headerTitle: "⚡ AURA REED · SUB-BOT FLOW",
          bodyText:
            `Hola bro @${tag}, abre el formulario nativo y llena tus datos para recibir el código de Sub-Bot.`,
          footerText: `Flow ID: ${flowId} · Aura Reed`,
          mentions,
          flowNodeName: "galaxy_message",
          flowNodeVersion: "9",
          wrapViewOnce,
          buttons: [
            {
              name: "galaxy_message",
              buttonParamsJson: JSON.stringify({
                mode: "published",
                flow_message_version: "3",
                flow_token: flowToken,
                flow_id: flowId,
                flow_cta: "Llenar formulario",
                flow_action: "navigate",
                flow_action_payload: {
                  screen: ENV_FLOW_SCREEN,
                  data: {
                    requester: tag,
                  },
                },
              }),
            },
          ],
        });
        if (targetChatJid !== from) {
          await reply({
            text: `📩 @${tag} te envié el Flow interactivo a tu privado.`,
            mentions,
          });
        }
        void react("📋").catch(() => undefined);
        return;
      } catch (err) {
        sessions.delete(token);
        flowTokenIndex.delete(flowToken);
        void react("❌").catch(() => undefined);
        const msgErr = err instanceof Error ? err.message : String(err);
        return reply(`❌ WhatsApp rechazó el nodo galaxy_message (\`${msgErr}\`).`);
      }
    }

    let publicBaseUrl = "";
    try {
      await ensureCode3ServerReady();
      publicBaseUrl = await resolvePublicBaseUrl();
    } catch (error) {
      sessions.delete(token);
      flowTokenIndex.delete(flowToken);
      void react("❌").catch(() => undefined);
      const reason = error instanceof Error ? error.message : String(error);
      return reply(
        `❌ No se pudo levantar el túnel del formulario (\`${reason}\`).`,
      );
    }

    const formUrl = `${publicBaseUrl}/code3/${token}`;

    const primaryButton =
      cardMode === "webview"
        ? {
            name: "open_webview",
            buttonParamsJson: JSON.stringify({
              title: "Llenar formulario",
              link: {
                in_app_webview: true,
                url: formUrl,
              },
            }),
          }
        : {
            name: "cta_url",
            buttonParamsJson: JSON.stringify({
              display_text: "Llenar formulario",
              url: formUrl,
              merchant_url: formUrl,
            }),
          };

    try {
      await relayNativeInteractiveCard({
        sock,
        chatJid: targetChatJid,
        headerTitle: "⚡ AURA REED · SUB-BOT",
        headerSubtitle: "Portal interactivo en vivo",
        bodyText:
          `Hola bro @${tag}, toca el botón de abajo para llenar el formulario y recibir tu código de *Sub-Bot*.\n\n` +
          `• *Campos:* prefijo de país, número y nombre\n` +
          `• *Válido por:* 10 minutos\n` +
          `• Al cerrar el formulario te avisaré aquí si fuiste vinculado con éxito.`,
        footerText: "Aura Reed · Sub-Bot System",
        mentions,
        flowNodeName: "mixed",
        flowNodeVersion: "2",
        wrapViewOnce,
        buttons: [primaryButton],
      });
      if (targetChatJid !== from) {
        await reply({
          text: `📩 @${tag} te envié el formulario interactivo directo a tu privado.`,
          mentions,
        });
      }
      void react("⚡").catch(() => undefined);
      return;
    } catch {
      void react("🌐").catch(() => undefined);
      return reply({
        text:
          `╭〔 📋 ${fytBold("FORMULARIO SUB-BOT")} 〕⬣\n` +
          `┃ Hola bro @${tag}, abre el formulario aquí:\n` +
          `┃ ${formUrl}\n` +
          `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`,
        mentions,
      });
    }
  },
};
