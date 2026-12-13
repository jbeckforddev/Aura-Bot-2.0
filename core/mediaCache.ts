import { LRUCache } from "lru-cache";

const MiB = 1024 * 1024;

// Las vistas pequeñas también pueden mantener vivo un ArrayBuffer grande.
function buffers(max: number, mib: number, minutes: number) {
  return new LRUCache<string, Buffer>({
    max,
    maxSize: mib * MiB,
    sizeCalculation: (value) => Math.max(1, value.buffer.byteLength),
    ttl: minutes * 60_000,
    ttlAutopurge: true,
  });
}

export const mediaCaches = {
  TikTok: buffers(35, 32, 5),
  original: buffers(128, 24, 5),
  webp: buffers(192, 16, 5),
  ogg: buffers(192, 8, 5),
};

export function mediaCacheStats() {
  return Object.entries(mediaCaches).map(([name, cache]) => ({
    name,
    entries: cache.size,
    bytes: cache.calculatedSize,
    limit: cache.maxSize,
  }));
}
