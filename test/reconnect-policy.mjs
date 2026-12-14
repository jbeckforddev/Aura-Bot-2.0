import assert from "node:assert/strict";
import { mock } from "node:test";
import {
  subRetries,
  premiumRetries,
  reconnectStats,
} from "../core/reconnectPolicy.ts";

mock.timers.enable({ apis: ["setTimeout"] });
const queue = [];
const enqueue = (job) => queue.push(job);
let runs = 0;
const retry = async () => {
  runs++;
};
try {
  for (const policy of [subRetries, premiumRetries]) {
    const name = "fixture";
    for (const minutes of [15, 60, 360, 360]) {
      const { delay } = policy.schedule(name, true, enqueue, retry);
      assert(delay >= minutes * 60000 && delay < (minutes + 1) * 60000);
      mock.timers.tick(delay - 1);
      assert.equal(queue.length, 0);
      mock.timers.tick(1);
      assert.deepEqual(reconnectStats(), { waiting: 1, forbidden: 1 });
      assert.equal(queue.length, 1);
      await queue.shift()();
      assert.equal(reconnectStats().waiting, 0);
    }
    policy.reset(name);
    // Un fallo de red entre rechazos no implica que WhatsApp aceptó la sesión.
    for (const minutes of [15, 60, 360]) {
      const denied = policy.schedule(name, true, enqueue, retry);
      assert(denied.delay >= minutes * 60000 && denied.delay < (minutes + 1) * 60000);
      mock.timers.tick(denied.delay);
      await queue.shift()();
      const network = policy.schedule(name, false, enqueue, retry);
      assert.equal(network.attempt, 1);
      mock.timers.tick(network.delay);
      await queue.shift()();
      policy.cancel(name);
    }
    policy.reset(name);
    const first = policy.schedule(name, true, enqueue, retry);
    assert.equal(first.attempt, 1);
    mock.timers.tick(first.delay);
    policy.reset(name);
    await queue.shift()();
    for (let i = 1; i <= 7; i++) {
      const next = policy.schedule(name, false, enqueue, retry);
      assert.equal(next.attempt, i);
      assert.equal(next.delay >= 180000, i === 7);
    }
    policy.reset(name);
  }
  assert.equal(runs, 20);
  for (let i = 0; i < 230; i++)
    subRetries.schedule(String(i), true, enqueue, retry);
  premiumRetries.schedule("other", false, enqueue, retry);
  assert.deepEqual(reconnectStats(), { waiting: 231, forbidden: 230 });
  for (let i = 0; i < 230; i++) subRetries.reset(String(i));
  premiumRetries.reset("other");
  mock.timers.tick(86400000);
  assert.equal(queue.length, 0);
  assert.equal(reconnectStats().waiting, 0);
  console.log(
    "OK 403, recuperación, cancelación, 231 sesiones y reintentos de red",
  );
} finally {
  mock.timers.reset();
}
