import { signalStatus } from "../../signal-tuning.mjs";
import { cpuReport } from "../../core/cpuProbe.ts";
import { reconnectStats } from "../../core/reconnectPolicy.ts";
import { getDownloadQueueStatus } from "../../core/downloadUtils.ts";
import { mediaCacheStats } from "../../core/mediaCache.ts";
import { downloads } from "../../core/downloadSlots.ts";
import type { CommandContext } from "../../types/index.d.ts";
import { fytBold } from "../../core/socketText.ts";
import { getActiveBotSockets } from "../../connection/activeBotRegistry.ts";
import { whatsappStats } from "../../core/whatsappStats.ts";
import {
  getRuntimeHistory,
  activeDownloadStats,
  getCacheStats,
  getRuntimeStats,
} from "../../core/diagnostics.ts";
import * as auraDb from "../../database/AuraDB.ts";

const toMB = (bytes: number): string => (bytes / 1024 / 1024).toFixed(2);
const toKB = (bytes: number): string => (bytes / 1024).toFixed(1);
const fmt = (value: number): string =>
  Number.isFinite(value) ? value.toLocaleString("en-US") : "0";

const clock = (time: number) => new Date(time).toISOString().slice(11, 19);
const largest = (m: ReturnType<typeof getRuntimeStats>["media"]) =>
  m.largestName ? `${m.largestName} ${toMB(m.largest)} MiB` : "—";

const biggestReply = (m: ReturnType<typeof getRuntimeStats>["media"]) =>
  m.replyName ? `${m.replyName} ${toMB(m.largestReply)} MiB` : "—";

export default {
  name: ["vitals", "sysdiag", "kernelcheck"],
  category: "system",
  description:
    "Diagnóstico profundo del runtime Node.js, recolección de basura, loop de eventos, cachés y base de datos.",
  groupOnly: false,
  ownerOnly: true,
  async run(ctx: CommandContext) {
    const { reply, react } = ctx;

    await react("🩺").catch(() => undefined);

    const profiles = await cpuReport();
    const history = getRuntimeHistory();
    const historyLines = history.length
      ? history.map(
          ({ endedAt, media: m, lag, cpuPercent, traffic, seconds }) =>
            `• ${clock(endedAt)} · CPU ${cpuPercent.toFixed(0)}% · p95/p99/máx ${lag.p95Ms}/${lag.p99Ms}/${lag.maxMs} ms · ${(traffic.received / seconds).toFixed(1)} msg/s · ${traffic.duplicates} duplicados\n  RAM ${toMB(m.peakRss)} · buffers ${toMB(m.peakBuffers)} · ${m.peakActive} desc. simultáneas máx.\n  Disco ${toMB(m.bytes)} MiB · mayor ${largest(m)} · mayor respuesta ${biggestReply(m)}`,
        )
      : ["Aún no ha terminado el primer minuto de diagnóstico."];
    const sockets = getActiveBotSockets();
    if (globalThis.mainSocket) sockets.push(globalThis.mainSocket);
    const wa = whatsappStats(sockets);
    const retries = reconnectStats();
    const jobs = activeDownloadStats();
    const transfers = getDownloadQueueStatus();
    const {
      media,
      endedAt,
      lag: loopLag,
      gc,
      cpuPercent,
      traffic,
      seconds,
      commands: slowCommands,
    } = getRuntimeStats();
    const mem = process.memoryUsage();
    const caches = getCacheStats();

    // ── Base de datos ──
    const database = auraDb.getDatabaseStats?.();
    const hasHandler = caches.some((cache) =>
      cache.name.startsWith("handler."),
    );

    // ── Subbots activos (import dinámico para evitar ciclos al cargar el plugin) ──
    let activeSubBots = 0;
    try {
      const { getActiveSubBots } =
        await import("../../connection/subbotManager.ts");
      activeSubBots = getActiveSubBots().length;
    } catch {}

    const nodeVersion = process.version;
    const arch = process.arch;
    const pid = process.pid;

    const handles =
      typeof (process as any)._getActiveHandles === "function"
        ? (process as any)._getActiveHandles().length
        : "N/A";
    const requests =
      typeof (process as any)._getActiveRequests === "function"
        ? (process as any)._getActiveRequests().length
        : "N/A";

    let lagStatus = loopLag.samples < 50 ? "Muestra corta" : "🟢 Óptimo";
    if (loopLag.maxMs > 500) lagStatus = "🟠 Pico de bloqueo";
    if (loopLag.p95Ms > 40) lagStatus = "🟡 Ligera congestión";
    if (loopLag.p95Ms > 60 || loopLag.maxMs > 1000)
      lagStatus = "🔴 Bloqueo crítico";

    const cacheLines =
      caches.length > 0
        ? caches.map((cache) => {
            const instances =
              cache.instances > 1 ? ` ×${fmt(cache.instances)}` : "";
            return `┃ • \`${cache.name}\`${instances}: \`${fmt(cache.entries)}\``;
          })
        : ["┃ _Sin cachés registradas_"];

    const commandLines =
      slowCommands.length > 0
        ? slowCommands.map(
            (command) =>
              `┃ • \`${command.name}\`: \`${command.avgMs} ms\` total prom / \`${command.pluginAvgMs} ms\` plugin / \`${command.maxMs} ms\` máx (\`${fmt(command.count)} usos\`)`,
          )
        : ["┃ _Aún sin comandos medidos_"];

    const dbLines = database
      ? [
          `┃ 🗄️ *Archivo:* \`${database.path}\``,
          `┃ 📦 *DB principal:* \`${toMB(database.mainBytes)} MB\``,
          `┃ 📝 *WAL:* \`${toKB(database.walBytes)} KB\``,
          `┃ 🧩 *SHM:* \`${toKB(database.shmBytes)} KB\``,
          `┃ 📄 *Páginas:* \`${fmt(database.pageCount)} × ${database.pageSize} B\``,
          `┃ 🔧 *Journal:* \`${database.journalMode}\``,
        ]
      : ["┃ _No se pudo leer el estado de la base de datos_"];

    const report = [
      `🩺 *${fytBold("DIAGNÓSTICO EN TIEMPO REAL - RUNTIME")}* 🩺`,
      `━━━━━━━━━━━━━━━━━━━━━━`,
      `╭─〔 ⚡ *EVENT LOOP SOSTENIDO* 〕`,
      `┃ ⏳ *p50 / p95:* \`${loopLag.p50Ms} / ${loopLag.p95Ms} ms\``,
      `┃ 📈 *p99 / máx:* \`${loopLag.p99Ms} / ${loopLag.maxMs} ms\``,
      `┃ 📊 *Media:* \`${loopLag.meanMs} ms\` (\`${fmt(loopLag.samples)}\` muestras)`,
      `┃ 🚦 *Estado:* ${lagStatus}`,
      `┃ 🎛️ *Handles activos:* \`${handles}\``,
      `┃ 📬 *Peticiones I/O pendientes:* \`${requests}\``,
      `╰─────────────────────`,
      ``,
      `╭─〔 🧠 *MEMORIA Y GARBAGE COLLECTOR* 〕`,
      `┃ 📦 *RSS (Total proceso):* \`${toMB(mem.rss)} MB\``,
      `┃ 📈 *Heap Total:* \`${toMB(mem.heapTotal)} MB\``,
      `┃ 📉 *Heap Usado:* \`${toMB(mem.heapUsed)} MB\``,
      `┃ 🧱 *Buffers externos (C++):* \`${toMB(mem.external)} MB\``,
      `┃ 🗄️ *ArrayBuffers:* \`${toMB(mem.arrayBuffers || 0)} MB\``,
      `┃ ♻️ *GC:* \`${fmt(gc.count)}\` ciclos | prom \`${gc.avgMs} ms\` | máx \`${gc.maxMs} ms\``,
      `╰─────────────────────`,
      ``,
      `╭─〔 🗃️ *CACHÉS EN MEMORIA (entradas)* 〕`,
      ...mediaCacheStats().map(
        ({ name, entries, bytes, limit }) =>
          `┃ ${name}: ${entries} · ${toMB(bytes)}/${toMB(limit)} MiB`,
      ),
      ...cacheLines,
      `╰─────────────────────`,
      `╭─〔 📲 *BAILEYS · entradas / sockets medidos* 〕`,
      ...(wa.length
        ? wa.map(
            (row) => `┃ ${row.label}: ${fmt(row.entries)} / ${row.sockets}`,
          )
        : ["┃ Sin métricas accesibles"]),
      `╰─────────────────────`,
      ``,
      `╭─〔 💾 *BASE DE DATOS* 〕`,
      ...dbLines,
      ...(hasHandler
        ? [
            `┃ Rankings: ${traffic.rankingWrites} escrituras en ${traffic.rankingMs.toFixed(1)} ms`,
            `┃ Entrada: ${(traffic.received / seconds).toFixed(1)} msg/s · ${traffic.duplicates} duplicados de grupo`,
          ]
        : [
            "┃ Recarga parcial. Tráfico, rankings, cachés y tiempos de comandos requieren el nuevo proceso.",
          ]),
      `╰─────────────────────`,
      ``,
      `╭─〔 🐢 *COMANDOS MÁS LENTOS* 〕`,
      ...commandLines,
      `╰─────────────────────`,
      `╭─〔 📥 *DESCARGAS Y PICOS* 〕`,
      `┃ Pico RSS / buffers / externos (MiB): ${toMB(media.peakRss)} / ${toMB(media.peakBuffers)} / ${toMB(media.peakExternal)}`,
      `┃ A disco: ${toMB(media.bytes)} MiB · ${media.files} completas · ${media.failures} fallidas`,
      `┃ Mayor acumulado a disco: ${largest(media)}`,
      `┃ Respuestas multimedia medidas: ${toMB(media.replyBytes)} MiB · mayor ${biggestReply(media)}`,
      ...(hasHandler && downloads.enabled
        ? [
            `┃ Comandos: ${media.started} iniciados · ${media.finished} terminados · ${media.rejected} sin cupo · pico ${media.peakActive}`,
            ...jobs
              .slice(0, 5)
              .map((job) => `┃ En curso: ${job.name} · ${job.seconds} s`),
            `┃ Pesadas: ${downloads.heavyActive}/${downloads.heavyLimit} · a disco: ${transfers.active}/${transfers.maxConcurrent} · en espera: ${transfers.waiting}`,
            `┃ Descargas ahora: ${downloads.active}/${downloads.limit} · en espera: ${downloads.waiting}`,
          ]
        : []),
      `╰─────────────────────`,
      ``,
      `╭─〔 ⚙️ *PROCESO Y NÚCLEO* 〕`,
      `┃ 🆔 *PID:* \`${pid}\``,
      `┃ 🟢 *Node.js:* \`${nodeVersion}\` (\`${arch}\`)`,
      `┃ 🤖 *Subbots activos:* \`${fmt(activeSubBots)}\``,
      `┃ Signal: ${signalStatus()}`,
      `┃ 🔄 Reconexiones pendientes: ${retries.waiting} · por 403: ${retries.forbidden}`,
      `┃ ⏱️ *Uptime proceso:* \`${Math.floor(process.uptime())}s\``,
      `┃ 📊 *CPU (100% por núcleo):* \`${cpuPercent.toFixed(1)}%\``,
      `╰─────────────────────`,
      ``,
      `*Ventana de ${seconds.toFixed(1)} s. Fin ${clock(endedAt)} UTC. Memoria y cachés actuales. Picos cada 2 s.*`,
      "",
      "🔬 *Últimas capturas de CPU · hilo principal*",
      profiles,
      "",
      "📊 *Historial · fin en UTC · picos de RAM y buffers en MiB*",
      ...historyLines,
    ].join("\n");

    await react("✅").catch(() => undefined);
    return reply(report);
  },
};
