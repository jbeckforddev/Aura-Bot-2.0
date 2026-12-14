import { readFile } from "node:fs/promises";
import { Session } from "node:inspector/promises";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";

export function cpuSource(url: string) {
  const path = url.split(/[?#]/, 1)[0].replaceAll("\\", "/");
  const parts = path.split("/");
  const file = parts.pop()?.replace(/[^\w.-]/g, "").slice(-48) ?? "";
  const index = parts.lastIndexOf("node_modules");
  if (!file || index < 0) return file;
  const first = parts[index + 1] ?? "";
  const pkg = first.startsWith("@") ? first + "/" + (parts[index + 2] ?? "") : first;
  return /^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(pkg) && pkg.length <= 64
    ? pkg + "/" + file
    : file;
}

async function quota() {
  try {
    const raw = await readFile("/sys/fs/cgroup/cpu.stat", "utf8");
    const periods = raw.match(/^nr_periods (\d+)/m);
    const limited = raw.match(/^nr_throttled (\d+)/m);
    if (periods && limited)
      return { periods: Number(periods[1]), limited: Number(limited[1]) };
  } catch {}
}

async function capture(trigger: string) {
  const session = new Session();
  const before = await quota();
  const start = Date.now();
  const usage = process.cpuUsage();
  const loop = performance.eventLoopUtilization();
  try {
    session.connect();
    await session.post("Profiler.enable");
    await session.post("Profiler.setSamplingInterval", { interval: 10000 });
    await session.post("Profiler.start");
    await sleep(5000);
    const { profile } = await session.post("Profiler.stop");
    const elapsed = Math.max(1, Date.now() - start);
    const cpu = process.cpuUsage(usage);
    const busy = performance.eventLoopUtilization(loop).utilization;
    const after = await quota();
    const hits = new Map<string, number>();
    let total = 0;
    let idle = 0;
    for (const { callFrame: frame, hitCount = 0 } of profile.nodes) {
      if (!hitCount) continue;
      total += hitCount;
      if (frame.functionName === "(idle)") {
        idle += hitCount;
        continue;
      }
      // Nunca conservar el perfil completo, argumentos, rutas absolutas ni consultas.
      const file = cpuSource(frame.url);
      const name =
        frame.functionName.replace(/[^\w.$ ()-]/g, "").slice(0, 55) ||
        "anónima";
      const key = file ? `${name} · ${file}:${frame.lineNumber + 1}` : name;
      hits.set(key, (hits.get(key) ?? 0) + hitCount);
    }
    const periods = before && after ? after.periods - before.periods : 0;
    return [
      `🩺 CPU · ${new Date(start).toISOString().slice(11, 19)} UTC · ${trigger}`,
      `Duración ${(elapsed / 1000).toFixed(1)} s · CPU proceso ${Math.round((cpu.user + cpu.system) / (elapsed * 10))}% · loop ocupado ${Math.round(busy * 100)}%`,
      before && after && periods > 0 && after.limited >= before.limited
        ? `Periodos con CPU limitada en el contenedor: ${after.limited - before.limited}/${periods}`
        : "Límite del contenedor sin datos",
      `Hilo principal · ${total} muestras · ${idle} inactivas`,
      ...[...hits]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([key, n]) => `${((100 * n) / total).toFixed(1)}% · ${key}`),
    ].join("\n");
  } finally {
    session.disconnect();
  }
}

const reports: string[] = [];
let running: Promise<void> | undefined;
let next = 0;
let refresh = 0;

function startCpuProbe(trigger: string, automatic = true) {
  if (running || performance.now() < next) return;
  running = capture(trigger)
    .then((report) => {
      reports.unshift(report);
    })
    .catch(() => {
      reports.unshift("No se pudo capturar la CPU con V8.");
    })
    .finally(() => {
      reports.splice(3);
      // Una consulta normal no debe impedir detectar el siguiente bloqueo.
      refresh = performance.now() + 300_000;
      next = automatic ? refresh : performance.now() + 15_000;
      running = undefined;
    });
}

export async function cpuReport() {
  if (performance.now() >= refresh)
    startCpuProbe("muestra al consultar", false);
  await running;
  return reports.join("\n\n");
}

// Histograma independiente para no reiniciar la ventana de un minuto de vitals.
const lag = monitorEventLoopDelay({ resolution: 50 });
lag.enable();
setInterval(() => {
  const p95 = lag.percentile(95) / 1e6;
  const max = lag.max / 1e6;
  lag.reset();
  if (p95 >= 150 || max >= 1500)
    startCpuProbe(`tras p95 ${Math.round(p95)} ms y máx ${Math.round(max)} ms`);
}, 5000).unref();
