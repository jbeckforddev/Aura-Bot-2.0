import { LRUCache } from "lru-cache";

// Con "max", lru-cache preasigna los arreglos para cada socket al conectar.
// Con una unidad por entrada conservamos el límite y crecemos bajo demanda.
const oneEntry = () => 1;
export function socketCache<T extends {}>(entries: number, ttl: number) {
  return new LRUCache<string, T>({
    maxSize: entries,
    sizeCalculation: oneEntry,
    ttl,
  });
}
