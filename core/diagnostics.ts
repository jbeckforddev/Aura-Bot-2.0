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
let since = performance.now();
let cpu = process.cpuUsage();

function snapshot() {
  const seconds = Math.max(0.001, (performance.now() - since) / 1000);
  const delta = process.cpuUsage(cpu);
  return {
    seconds,
    cpuPercent: (delta.user + delta.system) / (seconds * 10_000),
    traffic: { ...traffic },
    gc: getGcStats(),
    lag: getEventLoopStats(),
    commands: getCommandStats(),
  };
}

let previous: ReturnType<typeof snapshot> | undefined;
// Las consultas simultáneas observan la misma ventana sin alterar las métricas.
setInterval(() => {
  previous = snapshot();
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
  return previous ?? snapshot();
}
