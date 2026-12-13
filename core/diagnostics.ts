import { AsyncLocalStorage } from "node:async_hooks";
import { monitorEventLoopDelay, PerformanceObserver } from "node:perf_hooks";

/**
 * Telemetría ligera y compartida del runtime.
 *
 * - Histograma de lag del event loop (resolución 20 ms, activo desde el arranque).
 * - Conteo y duración de recolecciones de basura (V8 GC).
 * - Registro de cachés LRU/Map para reportar su tamaño real.
 * - Tiempos por comando (top de comandos lentos).
 *
 * No importa nada del proyecto, así que puede ser importado por cualquier
 * módulo (handler, base de datos, conexiones y comandos) sin ciclos.
 */

const loopDelay = monitorEventLoopDelay({ resolution: 20 });
loopDelay.enable();

type GcTotals = { count: number; totalMs: number; maxMs: number };
const gcTotals: GcTotals = { count: 0, totalMs: 0, maxMs: 0 };

try {
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      const duration = Number(entry.duration) || 0;
      gcTotals.count += 1;
      gcTotals.totalMs += duration;
      if (duration > gcTotals.maxMs) gcTotals.maxMs = duration;
    }
  });
  observer.observe({ entryTypes: ["gc"] });
} catch {
  // PerformanceObserver puede no estar disponible en runtimes recortados.
}

const nsToMs = (value: number): number =>
  Number.isFinite(value) ? Math.round((value / 1_000_000) * 100) / 100 : 0;

export interface EventLoopStats {
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  meanMs: number;
  samples: number;
}

export function getEventLoopStats(): EventLoopStats {
  return {
    p50Ms: nsToMs(loopDelay.percentile(50)),
    p95Ms: nsToMs(loopDelay.percentile(95)),
    p99Ms: nsToMs(loopDelay.percentile(99)),
    maxMs: nsToMs(loopDelay.max),
    meanMs: nsToMs(loopDelay.mean),
    samples: Number(loopDelay.count) || 0,
  };
}

/** Reinicia el histograma para medir una ventana nueva. */
export function resetEventLoopStats(): void {
  try {
    loopDelay.reset();
  } catch {}
}

export interface GcStats extends GcTotals {
  avgMs: number;
}

export function getGcStats(): GcStats {
  return {
    count: gcTotals.count,
    totalMs: Math.round(gcTotals.totalMs * 100) / 100,
    maxMs: Math.round(gcTotals.maxMs * 100) / 100,
    avgMs:
      gcTotals.count > 0
        ? Math.round((gcTotals.totalMs / gcTotals.count) * 100) / 100
        : 0,
  };
}

interface SizedCache {
  readonly size: number;
}

const trackedCaches = new Map<string, Set<SizedCache>>();

/**
 * Registra una caché bajo un nombre. Si se registra el mismo nombre para varias
 * instancias (p. ej. las cachés por socket de cada subbot), el reporte las
 * agrega en una sola fila con el número de instancias y la suma de entradas.
 */
export function trackCache(name: string, cache: SizedCache): void {
  let group = trackedCaches.get(name);
  if (!group) {
    group = new Set();
    trackedCaches.set(name, group);
  }
  group.add(cache);
}

export function untrackCache(name: string, cache: SizedCache): void {
  const group = trackedCaches.get(name);
  if (!group) return;
  group.delete(cache);
  if (group.size === 0) trackedCaches.delete(name);
}

export interface CacheStat {
  name: string;
  instances: number;
  entries: number;
}

export function getCacheStats(): CacheStat[] {
  const stats: CacheStat[] = [];
  for (const [name, group] of trackedCaches) {
    let entries = 0;
    for (const cache of group) {
      entries += Math.max(0, Number(cache.size) || 0);
    }
    stats.push({ name, instances: group.size, entries });
  }
  return stats.sort((a, b) => b.entries - a.entries);
}

interface CommandTiming {
  pluginMs: number;
  count: number;
  totalMs: number;
  maxMs: number;
}

const commandTimings = new Map<string, CommandTiming>();

export function recordCommandTiming(
  name: string,
  ms: number,
  pluginMs: number,
): void {
  const command = String(name || "").trim();
  if (!command || !Number.isFinite(ms) || ms < 0) return;

  let timing = commandTimings.get(command);
  if (!timing) {
    timing = { pluginMs: 0, count: 0, totalMs: 0, maxMs: 0 };
    commandTimings.set(command, timing);
  }
  timing.pluginMs += Math.max(0, pluginMs);
  timing.count += 1;
  timing.totalMs += ms;
  if (ms > timing.maxMs) timing.maxMs = ms;
}

export interface CommandStat {
  pluginAvgMs: number;
  name: string;
  count: number;
  avgMs: number;
  maxMs: number;
}

export function getCommandStats(limit = 5): CommandStat[] {
  return [...commandTimings.entries()]
    .map(([name, timing]) => ({
      name,
      count: timing.count,
      pluginAvgMs: Math.round((timing.pluginMs / timing.count) * 10) / 10,
      avgMs:
        timing.count > 0
          ? Math.round((timing.totalMs / timing.count) * 10) / 10
          : 0,
      maxMs: Math.round(timing.maxMs * 10) / 10,
    }))
    .sort((a, b) => b.avgMs - a.avgMs)
    .slice(0, Math.max(0, limit));
}

export const traffic = {
  received: 0,
  duplicates: 0,
  rankingWrites: 0,
  rankingMs: 0,
};
// El contexto solo transporta el nombre del comando, nunca el mensaje ni el socket.
const downloadName = new AsyncLocalStorage<string>();
const running = new Set<{ name: string; start: number }>();
function newWindow() {
  const mem = process.memoryUsage();
  return {
    peakRss: mem.rss,
    peakBuffers: mem.arrayBuffers,
    peakExternal: mem.external,
    replyBytes: 0,
    largestReply: 0,
    replyName: "",
    started: 0,
    finished: 0,
    rejected: 0,
    peakActive: running.size,
    bytes: 0,
    largest: 0,
    largestName: "",
    files: 0,
    failures: 0,
  };
}
let media = newWindow();

function sampleMemory() {
  const mem = process.memoryUsage();
  media.peakRss = Math.max(media.peakRss, mem.rss);
  media.peakBuffers = Math.max(media.peakBuffers, mem.arrayBuffers);
  media.peakExternal = Math.max(media.peakExternal, mem.external);
}
setInterval(sampleMemory, 2000).unref();

// Tamaño informado por WhatsApp al terminar una respuesta multimedia.
// Se cuenta aparte de los bytes escritos a disco para evitar sumarlos dos veces.
export function recordMediaReply(message: unknown) {
  const name = downloadName.getStore();
  if (!name || !message) return;
  const content = message as Record<
    string,
    { fileLength?: unknown } | undefined
  >;
  const file =
    content.audioMessage ??
    content.videoMessage ??
    content.documentMessage ??
    content.imageMessage;
  const size = Number(file?.fileLength);
  if (!Number.isSafeInteger(size) || size <= 0) return;
  media.replyBytes += size;
  if (size > media.largestReply) {
    media.largestReply = size;
    media.replyName = name;
  }
}

export function rejectedDownload() {
  media.rejected++;
}

export async function monitorDownload<T>(
  name: string,
  task: () => Promise<T> | T,
) {
  const job = { name, start: performance.now() };
  running.add(job);
  media.started++;
  media.peakActive = Math.max(media.peakActive, running.size);
  try {
    return await downloadName.run(name, task);
  } finally {
    running.delete(job);
    media.finished++;
    sampleMemory();
  }
}

export function activeDownloadStats() {
  const now = performance.now();
  return [...running]
    .map((job) => ({
      name: job.name,
      seconds: Math.floor((now - job.start) / 1000),
    }))
    .sort((a, b) => b.seconds - a.seconds);
}

// Contar bytes de red por ventana y el tamaño acumulado del archivo más grande
// que avanzó en ella, aunque la descarga haya empezado en otro minuto.
export function beginTransfer() {
  const name = downloadName.getStore() ?? "archivo";
  let size = 0;
  return {
    add(bytes: number) {
      size += bytes;
      media.bytes += bytes;
      if (size > media.largest) {
        media.largest = size;
        media.largestName = name;
      }
    },
    end(ok: boolean) {
      if (ok) media.files++;
      else media.failures++;
      sampleMemory();
    },
  };
}

let since = performance.now();
let cpu = process.cpuUsage();

function snapshot() {
  sampleMemory();
  const seconds = Math.max(0.001, (performance.now() - since) / 1000);
  const delta = process.cpuUsage(cpu);
  return {
    seconds,
    endedAt: Date.now(),
    media: { ...media },
    cpuPercent: (delta.user + delta.system) / (seconds * 10_000),
    traffic: { ...traffic },
    gc: getGcStats(),
    lag: getEventLoopStats(),
    commands: getCommandStats(),
  };
}

const history: ReturnType<typeof snapshot>[] = [];
export function getRuntimeHistory() {
  return history.slice();
}
// Las consultas simultáneas observan la misma ventana sin alterar las métricas.
setInterval(() => {
  history.unshift(snapshot());
  if (history.length > 10) history.pop();
  media = newWindow();
  since = performance.now();
  cpu = process.cpuUsage();
  resetEventLoopStats();
  commandTimings.clear();
  Object.assign(traffic, {
    received: 0,
    duplicates: 0,
    rankingWrites: 0,
    rankingMs: 0,
  });
  Object.assign(gcTotals, { count: 0, totalMs: 0, maxMs: 0 });
}, 60_000).unref();

export function getRuntimeStats() {
  return history[0] ?? snapshot();
}
