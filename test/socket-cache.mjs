import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { LRUCache } from "lru-cache";
import { socketCache } from "../core/socketCache.ts";

const small = socketCache(2, 50);
small.set("a", 1).set("b", 2);
small.get("a");
small.set("c", 3);
assert.equal(small.has("b"), false);
assert.equal(small.get("a"), 1);
small.set("a", 4);
assert.equal(small.size, 2);
await wait(70);
assert.equal(small.get("c"), undefined);
small.clear();
assert.equal(small.size, 0);

const baseline = process.argv.includes("--baseline");
const limits = [6000, 1500, 5000, 2000, 4000];
const counts = [35977, 251, 9595, 480, 17811];
global.gc?.();
const before = process.memoryUsage().rss;
const sockets = Array.from({ length: 245 }, () =>
  limits.map((max) =>
    baseline ? new LRUCache({ max, ttl: 600000 }) : socketCache(max, 600000),
  ),
);
for (const [i, count] of counts.entries()) {
  for (let j = 0; j < count; j++) sockets[j % 245][i].set("entry" + j, true);
  assert.equal(
    sockets.reduce((n, s) => n + s[i].size, 0),
    count,
  );
}
global.gc?.();
console.log(
  baseline ? "baseline" : "dynamic",
  sockets.length,
  Math.round((process.memoryUsage().rss - before) / 1048576),
  "MiB RSS growth",
);
