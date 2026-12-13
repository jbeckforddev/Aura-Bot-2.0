import { LRUCache } from "lru-cache";

// Con "max", lru-cache preasigna los arreglos para cada socket al conectar.
// Con una unidad por entrada conservamos el límite y crecemos bajo demanda.
const oneEntry = () => 1;

// Una caché por turno. Las referencias débiles no retienen sockets cerrados.
type Expirable = { purgeStale(): boolean };
const pending = new Set<WeakRef<Expirable>>();
const sweep = () => {
  const next = pending.values().next().value;
  if (!next) return;
  pending.delete(next);
  const cache = next.deref();
  if (cache) {
    cache.purgeStale();
    pending.add(next);
  }
};
setInterval(sweep, 100).unref();

export function socketCache<T extends {}>(entries: number, ttl: number) {
  const cache = new LRUCache<string, T>({
    maxSize: entries,
    sizeCalculation: oneEntry,
    ttl,
  });
  pending.add(new WeakRef(cache));
  return cache;
}
