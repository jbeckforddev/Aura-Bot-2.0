// Sólo para el archivo revisado de curve25519-js 0.0.4.
import { createHash } from "node:crypto";

const reviewed =
  "39d6d8e3d0f3d6cbe5b4f85b1616704a41d55b8d108f195d76d0b194fc192d2d";
const digest = (source) => createHash("sha256").update(source).digest("hex");

const edits = [
  [
    "function add(p, q) {\n    var a = gf(), b = gf(), c = gf(), d = gf(), e = gf(), f = gf(), g = gf(), h = gf(), t = gf();",
    "function add(p, q, tmp = newAddScratch()) {\n    var a = tmp[0], b = tmp[1], c = tmp[2], d = tmp[3], e = tmp[4], f = tmp[5], g = tmp[6], h = tmp[7], t = tmp[8];",
  ],
  [
    "function scalarmult(p, q, s) {",
    "function newAddScratch() { return [gf(), gf(), gf(), gf(), gf(), gf(), gf(), gf(), gf()]; }\nfunction scalarmult(p, q, s) {\n    var tmp = newAddScratch();",
  ],
  [
    "        add(q, p);\n        add(p, p);",
    "        add(q, p, tmp);\n        add(p, p, tmp);",
  ],
];

// A, Z y M escriben los 16 elementos antes de leer cada temporal.
// El espacio pertenece a una multiplicación, nunca se comparte entre llamadas.
export function transform(source, enable) {
  const original = edits.reduce(
    (s, [old, next]) => s.replace(next, old),
    source,
  );
  if (digest(original) !== reviewed)
    throw Error("Versión de Curve25519 desconocida. Se conserva el archivo.");
  const optimized = edits.reduce((s, [old, next]) => {
    if (s.split(old).length !== 2)
      throw Error("Patrón inesperado en Curve25519");
    return s.replace(old, next);
  }, original);
  if (source !== original && source !== optimized)
    throw Error("Modificación parcial de Curve25519");
  return enable ? optimized : original;
}
