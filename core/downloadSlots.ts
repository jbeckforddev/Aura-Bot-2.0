// El nombre principal agrupa todos los alias del mismo comando.
const heavyCommands = new Set([
  "tk",
  "dtk",
  "mp4",
  "dytmp4",
  "apk",
  "md",
  "fb",
  "ig",
  "x",
]);
export function heavyDownload(name: string | string[]) {
  return heavyCommands.has(
    (Array.isArray(name) ? name[0] : name)?.toLowerCase(),
  );
}

// Una única cola: un vídeo nunca espera un segundo permiso mientras retiene otro.
// Con al menos dos cupos, queda uno disponible para audio y descargas ligeras.
export function createSlots(limit: number, maxPending: number, waitMs: number) {
  let active = 0;
  let heavyActive = 0;
  const heavyLimit = Math.max(1, limit - 1);
  const pending = new Set<{ heavy: boolean; admit: () => void }>();
  const available = (heavy: boolean) =>
    active < limit && (!heavy || heavyActive < heavyLimit);

  function reserve(heavy: boolean) {
    active++;
    if (heavy) heavyActive++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active--;
      if (heavy) heavyActive--;
      for (const job of pending) {
        if (available(job.heavy)) {
          job.admit();
          break;
        }
      }
    };
  }
  function acquire(
    heavy = false,
    remainingMs = waitMs,
  ): Promise<(() => void) | null> {
    if (available(heavy)) return Promise.resolve(reserve(heavy));
    if (pending.size >= maxPending) return Promise.resolve(null);
    return new Promise((resolve) => {
      const job = {
        heavy,
        admit() {
          clearTimeout(timer);
          pending.delete(job);
          resolve(reserve(heavy));
        },
      };
      const timer = setTimeout(
        () => {
          pending.delete(job);
          resolve(null);
        },
        Math.min(waitMs, remainingMs),
      );
      pending.add(job);
    });
  }
  return {
    acquire,
    enabled: false,
    limit,
    heavyLimit,
    get active() {
      return active;
    },
    get heavyActive() {
      return heavyActive;
    },
    get waiting() {
      return pending.size;
    },
  };
}

const limit = Number(process.env.AURA_MAX_DOWNLOADS);
export const downloads = createSlots(
  Number.isSafeInteger(limit) && limit > 0 ? limit : 3,
  6,
  15000,
);
