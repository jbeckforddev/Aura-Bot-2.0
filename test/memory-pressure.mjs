import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { mediaCaches, mediaCacheStats } from "../core/mediaCache.ts";
import { MessageWindow } from "../core/messageWindow.ts";
import { socketCache } from "../core/socketCache.ts";

const MiB = 1024 * 1024;
for (const cache of Object.values(mediaCaches)) {
  const file = Buffer.alloc(MiB);
  for (let i = 0; i < 80; i++) cache.set(String(i), file);
  assert.equal(cache.calculatedSize, cache.maxSize);
  assert.equal(cache.has("0"), false);
  assert.equal(cache.get("79"), file);
  cache.clear();
}
const slice = Buffer.alloc(9 * MiB).subarray(0, 1024);
mediaCaches.ogg.set("oversize", slice);
assert.equal(mediaCaches.ogg.size, 0);
assert.equal(
  mediaCacheStats().reduce((n, c) => n + c.limit, 0),
  80 * MiB,
);
const order = new MessageWindow(2);
order.add("a");
order.add("b");
order.add("a");
order.add("c");
assert.equal(order.has("a"), true);
assert.equal(order.has("b"), false);
order.clear();

const socket = socketCache(100, 50);
socket.set("expired", true);
const windows = Array.from({ length: 229 }, () => new MessageWindow(4000, 100));
const group = new MessageWindow(50000, 100);
for (let i = 0; i < 153560; i++) {
  const id = "120363000000000000@g.us:3EB0" + i.toString(16).padStart(24, "0");
  windows[i % 229].add(id);
  if (i < 50000) group.add(id);
}
assert.equal(group.size, 50000);
assert.equal(
  windows.reduce((n, w) => n + w.size, 0),
  153560,
);
await wait(200);
assert.equal(socket.size, 0);
assert.equal(group.has("120363000000000000@g.us:3EB0" + "0".repeat(24)), false);
assert.ok(group.size > 0); // el barrido se divide en turnos
const until = performance.now() + 15000;
while (windows.some((w) => w.size) && performance.now() < until)
  await wait(100);
assert.ok(windows.every((w) => !w.size));
while (group.size && performance.now() < until + 18000) await wait(100);
assert.equal(group.size, 0);
console.log("OK: 229 sockets, 203560 IDs vencidos, límites de 80 MiB");
