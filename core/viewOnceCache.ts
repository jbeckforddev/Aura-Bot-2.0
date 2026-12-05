import { downloadMediaMessage, normalizeMessageContent, type WAMessage } from "baileys";
import { mkdir, writeFile, readFile, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";

const DIR = path.resolve("tmp/viewonce");
const TTL = 6 * 3600 * 1000;

export interface CachedMedia {
  type: "image" | "video" | "audio";
  caption: string;
  mimetype?: string;
  buffer: Buffer;
}

function detect(msg: WAMessage) {
  const raw = msg.message;
  if (!raw) return null;
  const c = normalizeMessageContent(raw);
  if (!c) return null;
  const wrapped = !!(
    raw.viewOnceMessage ||
    raw.viewOnceMessageV2 ||
    raw.viewOnceMessageV2Extension
  );
  const pick = (m: any, type: CachedMedia["type"]) =>
    m && (m.viewOnce || wrapped) ? { type, m } : null;
  return (
    pick(c.imageMessage, "image") ||
    pick(c.videoMessage, "video") ||
    pick(c.audioMessage, "audio")
  );
}

export async function cacheViewOnce(sock: any, msg: WAMessage) {
  const hit = detect(msg);
  const id = msg.key?.id;
  if (!hit || !id) return;
  await mkdir(DIR, { recursive: true });
  const buffer = (await downloadMediaMessage(
    msg,
    "buffer",
    {},
    { logger: sock.logger, reuploadRequest: sock.updateMediaMessage },
  )) as Buffer;
  if (!buffer?.length) return;
  await writeFile(path.join(DIR, `${id}.bin`), buffer);
  await writeFile(
    path.join(DIR, `${id}.json`),
    JSON.stringify({
      type: hit.type,
      caption: hit.m.caption || "",
      mimetype: hit.m.mimetype,
    }),
  );
}

export async function getViewOnce(id?: string | null): Promise<CachedMedia | null> {
  if (!id) return null;
  try {
    const meta = JSON.parse(await readFile(path.join(DIR, `${id}.json`), "utf8"));
    const buffer = await readFile(path.join(DIR, `${id}.bin`));
    return { ...meta, buffer };
  } catch {
    return null;
  }
}

export async function cleanViewOnce() {
  try {
    const now = Date.now();
    for (const f of await readdir(DIR)) {
      const p = path.join(DIR, f);
      if (now - (await stat(p)).mtimeMs > TTL) await rm(p, { force: true });
    }
  } catch {}
}

setInterval(cleanViewOnce, 30 * 60 * 1000).unref();
EOF
