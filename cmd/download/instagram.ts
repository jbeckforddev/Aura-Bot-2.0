import { fytBold } from "../../core/socketText.ts";
import { downloadToCache, requestJson } from "../../core/downloadUtils.ts";
import type {
  CommandContext,
  InstagramDownloadResponse,
  InstagramMediaItem,
} from "../../types/index.d.ts";
import {
  prepareDownloadCharge,
  confirmDownloadCharge,
  formatMoney,
} from "../../core/economyConfig.ts";
import { DL_TEMPLATE } from "../../utils/template.ts";
import { t } from "../../src/langs/index.ts";

const INSTAGRAM_URL =
  /(?:instagram\.com|instagr\.am)\/(?:reels?|p|tv|stories)\//i;

const API_ENDPOINTS = [
  "https://api.delirius.online/download/instagramv2",
  "https://api.delirius.online/download/instagram",
];

const RETRYABLE = /\b(52\d|50[234])\b|timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|socket hang up/i;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function withRetry<T>(
  label: string,
  fn: () => Promise<T>,
  tries = 3,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      const msg = error instanceof Error ? error.message : String(error);
      if (attempt === tries || !RETRYABLE.test(msg)) break;
      await sleep(1500 * attempt);
    }
  }
  const msg = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`[${label}] ${msg}`);
}

function cleanInstagramUrl(raw: string): string {
  try {
    const u = new URL(raw);
    return `${u.origin}${u.pathname}`;
  } catch {
    return raw;
  }
}

function extractItems(response: InstagramDownloadResponse | undefined): {
  items: InstagramMediaItem[];
  caption?: string;
} {
  const data: any = response?.data;
  const list = Array.isArray(data?.download)
    ? data.download
    : Array.isArray(data)
      ? data
      : [];
  return { items: list, caption: data?.caption };
}

async function fetchInstagramData(url: string) {
  let lastError: unknown;
  for (const endpoint of API_ENDPOINTS) {
    try {
      const response = await withRetry("api", () =>
        requestJson<InstagramDownloadResponse>(
          `${endpoint}?url=${encodeURIComponent(url)}`,
          60000,
        ),
      );
      const result = extractItems(response);
      if (result.items.length) return result;
      lastError = new Error("[api] Respuesta sin contenido multimedia.");
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error("[api] No se pudo obtener el contenido.");
}

export default {
  name: ["ig", "instagram"],
  category: "download",
  description: t("cmd_descarga_videos_o_imagenes_de__23a7e153"),
  async run(ctx: CommandContext) {
    const { args, reply, react } = ctx;
    const rawUrl = args.join(" ").trim();
    if (!rawUrl || !INSTAGRAM_URL.test(rawUrl))
      return reply(t("cmd_proporciona_un_enlace_valido_d_6c6eb77e"));
    const url = cleanInstagramUrl(rawUrl);
    await react("⏳");
    try {
      const { items, caption: apiCaption } = await fetchInstagramData(url);

      const video = items.find(
        (item): item is InstagramMediaItem & { url: string } =>
          item.type === "video" && Boolean(item.url),
      );
      const images = items.filter(
        (item): item is InstagramMediaItem & { url: string } =>
          item.type === "image" && Boolean(item.url),
      );
      const mediaType = video ? "video" : "image";
      const title = apiCaption || t("cmd_sin_titulo_fd8beeee");

      if (video) {
        const file = await withRetry("descarga", () =>
          downloadToCache(video.url, 180000),
        );
        const { cost } = await prepareDownloadCharge(ctx, mediaType, file);
        const caption = DL_TEMPLATE({
          bold: fytBold,
          label: t("cmd_instagram_video_50270846"),
          icon: t("cmd_text_c6b09845"),
          title,
          total: t("cmd_1_video_9fa45ef1"),
          type: t("cmd_video_mp4_1275e211"),
          cost: formatMoney(cost, ctx),
          url: rawUrl,
          showTotal: true,
          showType: true,
          showLoading: false,
        });
        await reply({
          video: { url: file },
          mimetype: "video/mp4",
          fileName: "instagram.mp4",
          caption,
        });
      } else if (images.length) {
        const files: string[] = [];
        let cost = 0;
        for (const item of images) {
          const file = await withRetry("descarga", () =>
            downloadToCache(item.url, 180000),
          );
          cost = (await prepareDownloadCharge(ctx, mediaType, file)).cost;
          files.push(file);
        }
        const caption = DL_TEMPLATE({
          bold: fytBold,
          label: t("cmd_instagram_post_93a5d9fb"),
          icon: t("cmd_text_c6b09845"),
          title,
          total: t("cmd_value0_imagenes_b7d4804f", { value0: images.length }),
          type: t("cmd_imagenes_072d8942"),
          cost: formatMoney(cost, ctx),
          url: rawUrl,
          showTotal: true,
          showType: true,
          showLoading: false,
        });
        for (const [index, file] of files.entries()) {
          await reply({
            image: { url: file },
            caption: index === 0 ? caption : undefined,
          });
        }
      } else throw new Error("No se encontró contenido multimedia.");

      confirmDownloadCharge(ctx);
      await react("✅");
    } catch (error: unknown) {
      await react("❌");
      return reply({
        text: t("cmd_value0_bb624cd4", {
          value0:
            error instanceof Error
              ? error.message
              : "No se pudo descargar Instagram.",
        }),
      });
    }
  },
};
