import { compileFunction } from "node:vm";
import * as modules from "node:module";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { transform } from "./curve-scratch.mjs";

const reviewedGroup =
  "d05f353e5cf2aa698ed73d59d7c6fcef6d3b7067052722fcd3b9e172d811c6ee";

// Un presupuesto compartido por todos los sockets. Cada tarea es síncrona.
// Las promesas se reanudan en la transacción original de Baileys.
const scheduler = `
let auraUntil = 0;
let auraFirst, auraLast;
function auraDrain() {
    auraUntil = 0;
    while (auraFirst) {
        const job = auraFirst;
        auraFirst = job.next;
        if (!auraFirst) auraLast = undefined;
        try { job.resolve(auraRun(job.run)); } catch (error) { job.reject(error); }
        if (performance.now() >= auraUntil) break;
    }
}
function auraRun(run) {
    if (!auraUntil) {
        auraUntil = performance.now() + 8;
        setImmediate(auraDrain);
    }
    return run();
}
function auraSignature(run) {
    if (!auraFirst && (!auraUntil || performance.now() < auraUntil)) return auraRun(run);
    return new Promise((resolve, reject) => {
        const job = { run, resolve, reject, next: undefined };
        if (auraLast) auraLast.next = job;
        else auraFirst = job;
        auraLast = job;
    });
}
`;
const sign =
  "new SenderKeyMessage(senderKeyState.getKeyId(), senderKey.getIteration(), ciphertext, senderKeyState.getSigningKeyPrivate())";
const verify =
  "senderKeyMessage.verifySignature(senderKeyState.getSigningKeyPublic())";
export function groupSource(source, enable) {
  const original = source
    .replace(scheduler, "")
    .replace(`await auraSignature(() => ${sign})`, sign)
    .replace(`await auraSignature(() => ${verify})`, verify);
  if (createHash("sha256").update(original).digest("hex") !== reviewedGroup)
    throw Error("GroupCipher distinto del revisado");
  const tuned =
    scheduler +
    original
      .replace(sign, `await auraSignature(() => ${sign})`)
      .replace(verify, `await auraSignature(() => ${verify})`);
  if (source !== original && source !== tuned)
    throw Error("GroupCipher parcialmente modificado");
  return enable ? tuned : original;
}

// Ninguna escritura en node_modules. El estado sólo describe este proceso.
const statusKey = Symbol.for("aura.signal.tuning");
export function signalStatus() {
  return globalThis[statusKey] ?? "Sin cargar en este proceso";
}
export async function prepareSignal(root = import.meta.url) {
  globalThis[statusKey] = "Estándar";
  if (process.env.AURA_SIGNAL_TUNING === "0" || !modules.registerHooks) return;
  try {
    const require = createRequire(root);
    const group = join(
      dirname(require.resolve("baileys")),
      "Signal/Group/group_cipher.js",
    );
    const curve = createRequire(
      createRequire(group).resolve("libsignal/src/curve.js"),
    ).resolve("curve25519-js");

    // tsx puede cargar CommonJS sin usar el hook ESM. libsignal conserva
    // la referencia al objeto exports de curve25519-js durante todo el proceso.
    const code = transform(readFileSync(curve, "utf8"), true);
    const source = groupSource(readFileSync(group, "utf8"), true);
    const optimized = {};
    compileFunction(code, ["exports"], { filename: curve })(optimized);
    const current = require(curve);
    const groupUrl = pathToFileURL(group).href;
    let loaded = false;
    const hook = modules.registerHooks({
      load(url, context, next) {
        if (url !== groupUrl) return next(url, context);
        loaded = true;
        return { format: "module", source, shortCircuit: true };
      },
    });
    try {
      await import(groupUrl);
    } finally {
      hook.deregister();
    }
    if (!loaded) return;
    Object.assign(current, optimized);
    globalThis[statusKey] = "Optimizado · un hilo";
  } catch {
    globalThis[statusKey] = "Estándar · dependencias no reconocidas";
    return;
  }
}
