// Un límite compartido entre todos los sockets. No retener contextos sin límite.
export function createSlots(limit: number, maxPending: number, waitMs: number) {
  let active = 0;
  const pending = new Set<() => void>();
  function release() {
    const first = pending.values().next().value;
    if (first) first();
    else active--;
  }
  function acquire(): Promise<typeof release | null> {
    if (active < limit) {
      active++;
      return Promise.resolve(release);
    }
    if (pending.size >= maxPending) return Promise.resolve(null);
    return new Promise((resolve) => {
      const admit = () => {
        clearTimeout(timer);
        pending.delete(admit);
        resolve(release);
      };
      const timer = setTimeout(() => {
        pending.delete(admit);
        resolve(null);
      }, waitMs);
      pending.add(admit);
    });
  }
  return {
    acquire,
    enabled: false,
    get active() {
      return active;
    },
    get waiting() {
      return pending.size;
    },
    limit,
  };
}

const limit = Number(process.env.AURA_MAX_DOWNLOADS);
export const downloads = createSlots(
  Number.isSafeInteger(limit) && limit > 0 ? limit : 3,
  6,
  15000,
);
