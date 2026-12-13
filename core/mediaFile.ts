import { beginTransfer } from "./diagnostics.ts";
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

// Baileys acepta rutas locales. El archivo se conserva hasta terminar sendMessage.
export async function saveMedia(body: AsyncIterable<Uint8Array>) {
  const path = join(tmpdir(), "aura-media-" + randomUUID());
  const dispose = () =>
    rm(path, { force: true }).catch((err) =>
      console.warn(
        "No se pudo borrar el archivo temporal de descarga",
        err.code,
      ),
    );
  const transfer = beginTransfer();
  async function* measured() {
    for await (const chunk of body) {
      transfer.add(chunk.byteLength);
      yield chunk;
    }
  }
  try {
    await pipeline(
      measured(),
      createWriteStream(path, { flags: "wx", mode: 0o600 }),
    );
    const { size } = await stat(path);
    if (!size) throw new Error("La descarga está vacía.");
    transfer.end(true);
    return { media: { url: path }, size, dispose };
  } catch (error) {
    transfer.end(false);
    await dispose();
    throw error;
  }
}
