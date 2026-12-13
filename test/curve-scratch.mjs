import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { transform } from "../curve-scratch.mjs";

const require = createRequire(import.meta.url);
const file = createRequire(require.resolve("libsignal/src/curve.js")).resolve(
  "curve25519-js",
);
const original = transform(readFileSync(file, "utf8"), false);
const fast = transform(original, true);
assert.notEqual(fast, original);
assert.equal(transform(fast, true), fast);
assert.equal(transform(fast, false), original);
assert.throws(() => transform(original + " ", true));
const dir = mkdtempSync(join(tmpdir(), "aura-curve-"));
function load(name, source) {
  const file = join(dir, name + ".cjs");
  writeFileSync(file, source);
  return require(file);
}
try {
  const a = load("original", original),
    b = load("optimized", fast);
  const batch = [];
  for (let i = 0; i < 24; i++) {
    const seed = randomBytes(32);
    const key = a.generateKeyPair(seed);
    assert.deepEqual(b.generateKeyPair(seed), key);
    const msg = randomBytes([0, 1, 31, 64, 127, 128, 1024, 16384][i % 8]);
    const nonce = i % 2 ? randomBytes(64) : undefined;
    const sig = a.sign(key.private, msg, nonce);
    assert.deepEqual(b.sign(key.private, msg, nonce), sig);
    assert(a.verify(key.public, msg, sig));
    assert(b.verify(key.public, msg, sig));
    const bad = sig.slice();
    bad[i] ^= 1;
    assert.equal(b.verify(key.public, msg, bad), false);
    assert.equal(
      b.verify(key.public, Buffer.concat([msg, Buffer.of(1)]), sig),
      false,
    );
    assert.equal(
      b.verify(b.generateKeyPair(randomBytes(32)).public, msg, sig),
      false,
    );
    assert.deepEqual(
      b.openMessage(key.public, a.signMessage(key.private, msg)),
      new Uint8Array(msg),
    );
    batch.push([key.public, msg, sig]);
  }
  for (let i = 0; i < 4; i++) {
    for (const lib of i % 2 ? [b, a] : [a, b]) {
      const start = performance.now();
      for (const args of batch) assert(lib.verify(...args));
      console.log(
        lib === a ? "original" : "optimized",
        batch.length,
        (performance.now() - start).toFixed(1),
        "ms",
      );
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
