// Una entrada por sesión, incluido el tiempo en cola tras vencer el temporizador.
export function createReconnectPolicy(premium: boolean) {
  const pending = new Map<
    string,
    { timer: NodeJS.Timeout; forbidden: boolean }
  >();
  const failures = new Map<string, { denials: number; network: number }>();
  const pauses = [15, 60, 360];

  function cancel(name: string) {
    const job = pending.get(name);
    if (job) clearTimeout(job.timer);
    pending.delete(name);
  }

  function reset(name: string) {
    cancel(name);
    failures.delete(name);
  }

  function schedule(
    name: string,
    forbidden: boolean,
    enqueue: (task: () => Promise<void>) => void,
    retry: () => Promise<void>,
  ) {
    cancel(name);
    // Sólo reset() confirma la recuperación o el cierre de la sesión.
    const counts = failures.get(name) ?? { denials: 0, network: 0 };
    if (forbidden) counts.network = 0;
    const attempt = forbidden ? ++counts.denials : ++counts.network;
    failures.set(name, counts);
    let delay: number;
    if (forbidden) {
      const minutes = pauses[Math.min(attempt - 1, pauses.length - 1)];
      delay = minutes * 60_000 + Math.floor(Math.random() * 60_000);
    } else {
      const jitter = premium
        ? 1500 + Math.floor(Math.random() * 3500)
        : 1000 + Math.floor(Math.random() * 2500);
      const base = premium ? 3000 : 2500;
      const cap = premium ? 25000 : 22000;
      delay =
        jitter +
        (attempt > 6 ? 180_000 : Math.min(base * 1.4 ** (attempt - 1), cap));
    }
    const timer = setTimeout(() => {
      enqueue(async () => {
        if (pending.get(name)?.timer !== timer) return;
        pending.delete(name);
        await retry();
      });
    }, delay);
    timer.unref?.();
    pending.set(name, { timer, forbidden });
    return { attempt, delay };
  }

  function stats() {
    let forbidden = 0;
    for (const job of pending.values()) if (job.forbidden) forbidden++;
    return { waiting: pending.size, forbidden };
  }
  return { schedule, cancel, reset, stats };
}

export const subRetries = createReconnectPolicy(false);
export const premiumRetries = createReconnectPolicy(true);

export function reconnectStats() {
  const sub = subRetries.stats();
  const prem = premiumRetries.stats();
  return {
    waiting: sub.waiting + prem.waiting,
    forbidden: sub.forbidden + prem.forbidden,
  };
}
