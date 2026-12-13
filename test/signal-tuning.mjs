import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  cpSync,
  symlinkSync,
  readFileSync,
  writeFileSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { prepareSignal, signalStatus } from "../signal-tuning.mjs";
import { GroupCipher as Original } from "baileys/lib/Signal/Group/group_cipher.js";
import { SenderKeyRecord } from "baileys/lib/Signal/Group/sender-key-record.js";
import { generateSenderSigningKey } from "baileys/lib/Signal/Group/keyhelper.js";

const dir = mkdtempSync(join(tmpdir(), "aura-signal-"));
const root = join(dir, "index.js");
const modules = join(dir, "node_modules");
const path = "baileys/lib/Signal/Group";
const group = join(modules, path, "group_cipher.js");
const curve = join(modules, "curve25519-js/lib/index.js");
try {
  for (const name of [
    path,
    "baileys/package.json",
    "baileys/lib/index.js",
    "libsignal",
    "curve25519-js",
  ])
    cpSync(resolve("node_modules", name), join(modules, name), {
      recursive: true,
    });
  for (const name of ["baileys/WAProto", "baileys/lib/Utils"])
    symlinkSync(resolve("node_modules", name), join(modules, name), "dir");
  const original = readFileSync(group);
  const originalCurve = readFileSync(curve);
  writeFileSync(group, "unknown");
  await prepareSignal(root);
  assert.match(signalStatus(), /Estándar/);
  assert.deepEqual(readFileSync(curve), originalCurve);
  writeFileSync(group, original);
  await prepareSignal(root);
  const { GroupCipher: Tuned } = await import(group);
  assert.match(signalStatus(), /Optimizado/);
  assert.match(Tuned.prototype.decrypt.toString(), /auraSignature/);
  const curveApi = createRequire(root)("curve25519-js");
  const pair = curveApi.generateKeyPair(randomBytes(32));
  const message = randomBytes(100);
  const signature = curveApi.sign(pair.private, message);
  const FloatArray = globalThis.Float64Array;
  let allocations = 0;
  try {
    globalThis.Float64Array = class extends FloatArray {
      constructor(...args) {
        super(...args);
        allocations++;
      }
    };
    assert(curveApi.verify(pair.public, message, signature));
  } finally {
    globalThis.Float64Array = FloatArray;
  }
  assert(allocations > 0 && allocations < 100, String(allocations));
  console.log("Float64Array por verificación", allocations);
  const key = generateSenderSigningKey();
  const seed = randomBytes(32);
  function cipher(Type, send) {
    const record = new SenderKeyRecord();
    if (send) record.setSenderKeyState(12, 0, seed, key);
    else record.addSenderKeyState(12, 0, seed, key.public);
    return new Type(
      { loadSenderKey: async () => record, storeSenderKey: async () => {} },
      "fixture",
    );
  }
  const input = Array.from({ length: 40 }, (_, i) => Buffer.alloc(1024, i));
  const sender = cipher(Tuned, true);
  const packets = [];
  for (const msg of input) packets.push(await sender.encrypt(msg));
  const old = cipher(Original, true);
  for (let i = 0; i < 5; i++)
    assert.deepEqual(await old.encrypt(input[i]), packets[i]);
  for (const Type of [Original, Tuned]) {
    const receiver = cipher(Type, false);
    const lag = monitorEventLoopDelay({ resolution: 10 });
    lag.enable();
    await sleep(35);
    const start = performance.now();
    for (let i = 0; i < input.length; i++)
      assert.deepEqual(await receiver.decrypt(packets[i]), input[i]);
    const elapsed = performance.now() - start;
    await sleep(25);
    lag.disable();
    console.log(
      Type === Original ? "base" : "tuned",
      Math.round(elapsed),
      "ms, max lag",
      Math.round(lag.max / 1e6),
    );
    await assert.rejects(receiver.decrypt(packets[0]), /old counter/);
  }
  const order = [];
  const jobs = input.map(async (_, i) => {
    const receiver = cipher(Tuned, false);
    const packet = Buffer.from(packets[0]);
    if (i === 15) packet[packet.length - 3] ^= 1;
    if (i === 15)
      await assert.rejects(receiver.decrypt(packet), /Invalid signature/);
    else {
      assert.deepEqual(await receiver.decrypt(packet), input[0]);
      order.push(i);
    }
    if (i === 15)
      assert.deepEqual(await receiver.decrypt(packets[0]), input[0]);
  });
  await Promise.all(jobs);
  assert.deepEqual(
    order,
    input.map((_, i) => i).filter((i) => i !== 15),
  );

  assert.deepEqual(readFileSync(group), original);
  assert.deepEqual(readFileSync(curve), originalCurve);
  console.log("OK firmas, orden, rechazo, recuperación y archivos intactos");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
