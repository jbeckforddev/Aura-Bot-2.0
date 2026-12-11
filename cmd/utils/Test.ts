import ffmpegPath from "ffmpeg-static";
import {
  downloadMediaMessage,
  extractMessageContent,
  type proto,
  type WAMessage,
} from "baileys";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { CommandContext } from "../../types/index.d.ts";
import { fytBold } from "../../core/socketText.ts";

const execFileAsync = promisify(execFile);

const COMMAND_NAMES = ["mp4hd", "videohd", "hdvideo", "estadohd"];
const CPU_FFMPEG_BIN = ffmpegPath || "ffmpeg";
const GPU_FFMPEG_BIN = "ffmpeg";
const FFMPEG_MAX_BUFFER = 256 * 1024 * 1024;
const WHATSAPP_VIDEO_SAFE_BYTES = 58 * 1024 * 1024;
const H264_L52_MAX_FS = 36864;
const H264_L52_MAX_MBPS = 2073600;
const MOBILE_MAX_LONG_EDGE = 3840;
const MOBILE_MAX_SHORT_EDGE = 2160;

interface AuraHardwareProfile {
  cpuThreads: number;
  cuda: boolean;
  h264Nvenc: boolean;
  runWithGpuSlot: <T>(task: () => Promise<T>) => Promise<T>;
  runWithCpuSlot: <T>(task: () => Promise<T>) => Promise<T>;
}

type QualityKey = "720p" | "1080p" | "1440p" | "4k";

interface QualitySpec {
  key: QualityKey;
  label: string;
  shortName: string;
  maxLong: number;
  maxShort: number;
  crf: string;
  cq: string;
  maxrate: string;
  bufsize: string;
}

const QUALITY_SPECS: Record<QualityKey, QualitySpec> = {
  "720p": {
    key: "720p",
    label: "HD (720p)",
    shortName: "720P",
    maxLong: 1280,
    maxShort: 720,
    crf: "19",
    cq: "20",
    maxrate: "6M",
    bufsize: "12M",
  },
  "1080p": {
    key: "1080p",
    label: "Full HD (1080p)",
    shortName: "1080P",
    maxLong: 1920,
    maxShort: 1080,
    crf: "18",
    cq: "19",
    maxrate: "12M",
    bufsize: "24M",
  },
  "1440p": {
    key: "1440p",
    label: "2K QHD (1440p)",
    shortName: "2K",
    maxLong: 2560,
    maxShort: 1440,
    crf: "18",
    cq: "19",
    maxrate: "18M",
    bufsize: "36M",
  },
  "4k": {
    key: "4k",
    label: "4K Ultra HD (2160p)",
    shortName: "4K",
    maxLong: 3840,
    maxShort: 2160,
    crf: "18",
    cq: "20",
    maxrate: "28M",
    bufsize: "56M",
  },
};

interface VideoProbe {
  valid: boolean;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  bitrateKbps: number;
  vCodec: string;
  aCodec: string;
  pixFmt: string;
  hasAudio: boolean;
  fileSizeBytes: number;
}

interface IntegrityReport {
  corruptedLines: number;
  missingMetadata: string[];
  needsRepair: boolean;
}

interface TargetGeometry {
  outW: number;
  outH: number;
  targetFps: number;
  h264Level: string;
  mbPerFrame: number;
  mbPerSec: number;
}

interface RenderMethodResult {
  outputPath: string;
  methodName: string;
  probe: VideoProbe;
  geometry: TargetGeometry;
}

function getHwProfile(): AuraHardwareProfile {
  const hw = (globalThis as any).__AURA_HW__ as
    | Partial<AuraHardwareProfile>
    | undefined;
  const fallbackThreads =
    typeof os.availableParallelism === "function"
      ? os.availableParallelism()
      : os.cpus().length || 4;
  return {
    cpuThreads: hw?.cpuThreads ?? fallbackThreads,
    cuda: Boolean(hw?.cuda),
    h264Nvenc: Boolean(hw?.h264Nvenc),
    runWithGpuSlot: hw?.runWithGpuSlot ?? (<T>(fn: () => Promise<T>) => fn()),
    runWithCpuSlot: hw?.runWithCpuSlot ?? (<T>(fn: () => Promise<T>) => fn()),
  };
}

function parseArgsOptions(rawText: string): {
  spec: QualitySpec;
  requestedFps: number | null;
  forceDoc: boolean;
  useSmoothBlend: boolean;
} {
  let key: QualityKey = "1080p";
  if (/(?:^|\s)(?:4k|2160p?|uhd)(?:\s|$)/i.test(rawText)) {
    key = "4k";
  } else if (/(?:^|\s)(?:2k|1440p?|qhd)(?:\s|$)/i.test(rawText)) {
    key = "1440p";
  } else if (/(?:^|\s)(?:720p?|hd720)(?:\s|$)/i.test(rawText)) {
    key = "720p";
  } else if (/(?:^|\s)(?:1080p?|fhd|fullhd)(?:\s|$)/i.test(rawText)) {
    key = "1080p";
  }

  let requestedFps: number | null = null;
  const fpsMatch = rawText.match(/(?:^|\s)(24|30|48|50|60)\s*fps(?:\s|$)/i);
  if (fpsMatch?.[1]) {
    requestedFps = Number(fpsMatch[1]);
  }

  const forceDoc = /(?:^|\s)(?:--doc|--raw|--sincompresion)(?:\s|$)/i.test(
    rawText,
  );
  const useSmoothBlend = /(?:^|\s)(?:--smooth|--blend)(?:\s|$)/i.test(rawText);

  return {
    spec: QUALITY_SPECS[key],
    requestedFps,
    forceDoc,
    useSmoothBlend,
  };
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx === 0 ? 0 : 2)} ${units[idx]}`;
}

function unwrapMessage(raw: proto.IMessage | null | undefined): proto.IMessage {
  if (!raw) return {};
  let current: proto.IMessage = raw;
  for (let i = 0; i < 8 && current; i++) {
    const next =
      current.deviceSentMessage?.message ||
      current.ephemeralMessage?.message ||
      current.viewOnceMessageV2?.message ||
      current.viewOnceMessageV2Extension?.message ||
      current.viewOnceMessage?.message ||
      current.documentWithCaptionMessage?.message ||
      current.editedMessage?.message;
    if (!next) break;
    current = next;
  }
  if (typeof extractMessageContent === "function") {
    const extracted = extractMessageContent(current);
    if (extracted && (extracted.videoMessage || extracted.documentMessage)) {
      return extracted;
    }
  }
  return current || {};
}

function extractVideoTarget(msg: WAMessage, remoteJid: string): WAMessage | null {
  const direct = unwrapMessage(msg.message);
  if (direct.videoMessage) {
    return { ...msg, message: direct };
  }
  if (
    direct.documentMessage &&
    /^video\//i.test(String(direct.documentMessage.mimetype || ""))
  ) {
    return { ...msg, message: direct };
  }

  const ctxInfo =
    direct.extendedTextMessage?.contextInfo ||
    direct.imageMessage?.contextInfo ||
    direct.videoMessage?.contextInfo ||
    direct.documentMessage?.contextInfo ||
    msg.message?.extendedTextMessage?.contextInfo;

  const quotedRaw = ctxInfo?.quotedMessage;
  if (!quotedRaw) return null;

  const quoted = unwrapMessage(quotedRaw);
  const isQuotedVideo =
    Boolean(quoted.videoMessage) ||
    (Boolean(quoted.documentMessage) &&
      /^video\//i.test(String(quoted.documentMessage?.mimetype || "")));

  if (!isQuotedVideo) return null;

  return {
    key: {
      remoteJid: ctxInfo?.remoteJid || remoteJid,
      id: ctxInfo?.stanzaId || msg.key.id || "0",
      participant: ctxInfo?.participant || undefined,
    },
    message: quoted,
  } as WAMessage;
}

function createLiveLogger(ctx: CommandContext, title: string) {
  const startedAt = Date.now();
  const lines: string[] = [];
  let statusMsg: any = null;
  let lastEditAt = 0;

  const elapsed = () => `${((Date.now() - startedAt) / 1000).toFixed(1)}s`;

  const render = async (force = false, heading = title) => {
    const now = Date.now();
    if (!force && now - lastEditAt < 1200) return;
    lastEditAt = now;
    const text =
      `╭〔 ⚙️ ${fytBold(heading)} 〕⬣\n` +
      lines.map((l) => `┃ ${l}`).join("\n") +
      `\n╰━━〔 ⚡ ${fytBold("LuferOS MP4-HD")} · ${elapsed()} 〕━━⬣`;

    try {
      if (!statusMsg) {
        statusMsg = await ctx.reply(text);
      } else if (statusMsg?.key && typeof ctx.sock?.sendMessage === "function") {
        await ctx.sock.sendMessage(ctx.from, {
          text,
          edit: statusMsg.key,
        });
      }
    } catch {}
  };

  return {
    async step(line: string, force = false) {
      lines.push(`[${elapsed()}] ${line}`);
      if (lines.length > 9) lines.shift();
      await render(force);
    },
    async finish(line: string) {
      lines.push(`[${elapsed()}] ${line}`);
      if (lines.length > 9) lines.shift();
      await render(true, "MP4-HD COMPLETADO");
    },
    async fail(line: string) {
      lines.push(`[${elapsed()}] ❌ ${line}`);
      if (lines.length > 9) lines.shift();
      await render(true, "ERROR EN MP4-HD");
    },
  };
}

function parseFrameRate(raw: unknown): number {
  const str = String(raw || "").trim();
  if (!str) return 0;
  if (str.includes("/")) {
    const [num, den] = str.split("/").map(Number);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Number((num / den).toFixed(2));
    }
    return 0;
  }
  const n = Number(str);
  return Number.isFinite(n) && n > 0 ? Number(n.toFixed(2)) : 0;
}

async function probeWithFfmpegStderr(
  filePath: string,
  size: number,
): Promise<VideoProbe> {
  let stderr = "";
  try {
    await execFileAsync(CPU_FFMPEG_BIN, ["-hide_banner", "-i", filePath], {
      timeout: 12000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (err: any) {
    stderr = String(err?.stderr || "");
  }

  const videoLine = stderr.match(/Stream #0:\d+.*Video:.*/i)?.[0] || "";
  const codecMatch = videoLine.match(/Video:\s*([a-z0-9_]+)/i);
  const resMatch = videoLine.match(/\b(\d{2,5})x(\d{2,5})\b/);
  const fpsMatch = videoLine.match(/(\d+(?:\.\d+)?)\s*(?:fps|tbr)\b/i);
  const brMatch = stderr.match(/bitrate:\s*(\d+)\s*kb\/s/i);
  const durMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/i);
  const audioMatch = stderr.match(/Stream #0:\d+.*Audio:\s*([a-z0-9_]+)/i);
  const pixMatch = videoLine.match(/\b(yuv[a-z0-9]+|rgb[a-z0-9]+|nv12)\b/i);

  const width = resMatch ? Number(resMatch[1]) : 0;
  const height = resMatch ? Number(resMatch[2]) : 0;
  const durationSec = durMatch
    ? Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3])
    : 0;

  return {
    valid: width > 0 && height > 0,
    width,
    height,
    fps: fpsMatch ? Number(fpsMatch[1]) : 0,
    durationSec: Number.isFinite(durationSec) ? Math.round(durationSec) : 0,
    bitrateKbps: brMatch ? Number(brMatch[1]) : 0,
    vCodec: codecMatch ? codecMatch[1].toLowerCase() : "",
    aCodec: audioMatch ? audioMatch[1].toLowerCase() : "",
    pixFmt: pixMatch ? pixMatch[1].toLowerCase() : "",
    hasAudio: Boolean(audioMatch),
    fileSizeBytes: size,
  };
}

async function probeVideo(filePath: string): Promise<VideoProbe> {
  let fileSizeBytes = 0;
  try {
    const info = await stat(filePath);
    fileSizeBytes = info.size;
  } catch {
    return {
      valid: false,
      width: 0,
      height: 0,
      fps: 0,
      durationSec: 0,
      bitrateKbps: 0,
      vCodec: "",
      aCodec: "",
      pixFmt: "",
      hasAudio: false,
      fileSizeBytes: 0,
    };
  }

  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_format",
        "-show_streams",
        "-of",
        "json",
        filePath,
      ],
      { timeout: 12000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
    );

    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string; bit_rate?: string };
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        width?: number;
        height?: number;
        pix_fmt?: string;
        avg_frame_rate?: string;
        r_frame_rate?: string;
        bit_rate?: string;
        duration?: string;
        tags?: { rotate?: string };
        side_data_list?: Array<{ rotation?: number }>;
      }>;
    };

    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const vStream = streams.find((s) => s.codec_type === "video");
    const aStream = streams.find((s) => s.codec_type === "audio");

    const rawW = Number(vStream?.width || 0);
    const rawH = Number(vStream?.height || 0);
    const rotation = Math.abs(
      Number(
        vStream?.tags?.rotate ||
          vStream?.side_data_list?.find((d) => typeof d.rotation === "number")
            ?.rotation ||
          0,
      ),
    );
    const swapped = rotation === 90 || rotation === 270;
    const width = swapped ? rawH : rawW;
    const height = swapped ? rawW : rawH;
    const fps =
      parseFrameRate(vStream?.avg_frame_rate) ||
      parseFrameRate(vStream?.r_frame_rate);
    const durationRaw = Number(
      vStream?.duration || parsed.format?.duration || 0,
    );
    const bitRateRaw = Number(vStream?.bit_rate || parsed.format?.bit_rate || 0);

    return {
      valid: Boolean(vStream && width > 0 && height > 0),
      width,
      height,
      fps: Number.isFinite(fps) ? fps : 0,
      durationSec:
        Number.isFinite(durationRaw) && durationRaw > 0
          ? Math.round(durationRaw)
          : 0,
      bitrateKbps:
        Number.isFinite(bitRateRaw) && bitRateRaw > 0
          ? Math.round(bitRateRaw / 1000)
          : 0,
      vCodec: String(vStream?.codec_name || "").toLowerCase(),
      aCodec: String(aStream?.codec_name || "").toLowerCase(),
      pixFmt: String(vStream?.pix_fmt || "").toLowerCase(),
      hasAudio: Boolean(aStream),
      fileSizeBytes,
    };
  } catch {
    return probeWithFfmpegStderr(filePath, fileSizeBytes);
  }
}

async function inspectIntegrity(
  filePath: string,
  probe: VideoProbe,
): Promise<IntegrityReport> {
  const missingMetadata: string[] = [];
  if (!probe.valid) missingMetadata.push("stream de video");
  if (!probe.durationSec) missingMetadata.push("duración");
  if (!probe.fps || probe.fps > 120) missingMetadata.push("fps");
  if (!probe.pixFmt) missingMetadata.push("pix_fmt");
  if (probe.width % 2 !== 0 || probe.height % 2 !== 0) {
    missingMetadata.push("dimensiones pares");
  }

  let corruptedLines = 0;
  try {
    await execFileAsync(
      CPU_FFMPEG_BIN,
      [
        "-v",
        "error",
        "-err_detect",
        "crccheck+bitstream+buffer",
        "-i",
        filePath,
        "-map",
        "0:v:0",
        "-f",
        "null",
        "-",
      ],
      { timeout: 25000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
    );
  } catch (err: any) {
    const stderr = String(err?.stderr || "");
    const lines = stderr
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    corruptedLines = Math.max(1, lines.length);
  }

  return {
    corruptedLines,
    missingMetadata,
    needsRepair: corruptedLines > 0 || missingMetadata.length > 0,
  };
}

async function hasValidFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile() && info.size > 1024;
  } catch {
    return false;
  }
}

function resolveH264Level(mbPerFrame: number, mbPerSec: number): string {
  if (mbPerFrame <= 8192 && mbPerSec <= 245760) return "4.1";
  if (mbPerFrame <= 8704 && mbPerSec <= 522240) return "4.2";
  if (mbPerFrame <= 22080 && mbPerSec <= 589824) return "5.0";
  if (mbPerFrame <= 36864 && mbPerSec <= 983040) return "5.1";
  return "5.2";
}

function computeMobileSafeGeometry(
  srcW: number,
  srcH: number,
  srcFps: number,
  spec: QualitySpec,
  requestedFps: number | null,
): TargetGeometry {
  const safeW = Math.max(16, srcW);
  const safeH = Math.max(16, srcH);
  const isLandscape = safeW >= safeH;

  const boxW = Math.min(
    isLandscape ? spec.maxLong : spec.maxShort,
    isLandscape ? MOBILE_MAX_LONG_EDGE : MOBILE_MAX_SHORT_EDGE,
  );
  const boxH = Math.min(
    isLandscape ? spec.maxShort : spec.maxLong,
    isLandscape ? MOBILE_MAX_SHORT_EDGE : MOBILE_MAX_LONG_EDGE,
  );

  const scaleFactor = Math.min(boxW / safeW, boxH / safeH);
  let outW = Math.max(16, Math.floor((safeW * scaleFactor) / 2) * 2);
  let outH = Math.max(16, Math.floor((safeH * scaleFactor) / 2) * 2);

  const baseFps =
    srcFps >= 10 && srcFps <= 60 ? Math.round(srcFps) : 30;
  let targetFps = requestedFps
    ? Math.max(24, Math.min(60, requestedFps))
    : baseFps;

  let mbPerFrame = Math.ceil(outW / 16) * Math.ceil(outH / 16);
  let mbPerSec = mbPerFrame * targetFps;

  while (mbPerFrame > H264_L52_MAX_FS || mbPerSec > H264_L52_MAX_MBPS) {
    outW = Math.max(16, Math.floor((outW * 0.94) / 2) * 2);
    outH = Math.max(16, Math.floor((outH * 0.94) / 2) * 2);
    mbPerFrame = Math.ceil(outW / 16) * Math.ceil(outH / 16);
    mbPerSec = mbPerFrame * targetFps;
  }

  const h264Level = resolveH264Level(mbPerFrame, mbPerSec);

  return {
    outW,
    outH,
    targetFps,
    h264Level,
    mbPerFrame,
    mbPerSec,
  };
}

async function repairSectorsAndContainer(
  inputPath: string,
  workDir: string,
  hw: AuraHardwareProfile,
  logger: ReturnType<typeof createLiveLogger>,
): Promise<{ path: string; probe: VideoProbe; summary: string }> {
  const remuxPath = path.join(workDir, `repair_remux_${randomUUID().slice(0, 6)}.mp4`);
  await logger.step("🛠️ Reparación A: reconstruyendo índices MP4 y PTS/DTS...");

  try {
    await hw.runWithCpuSlot(() =>
      execFileAsync(
        CPU_FFMPEG_BIN,
        [
          "-y",
          "-hide_banner",
          "-loglevel",
          "error",
          "-fflags",
          "+genpts+igndts+discardcorrupt",
          "-err_detect",
          "ignore_err",
          "-i",
          inputPath,
          "-map",
          "0:v:0?",
          "-map",
          "0:a:0?",
          "-c",
          "copy",
          "-movflags",
          "+faststart",
          remuxPath,
        ],
        { timeout: 60000, maxBuffer: FFMPEG_MAX_BUFFER, windowsHide: true },
      ),
    );

    if (await hasValidFile(remuxPath)) {
      const p = await probeVideo(remuxPath);
      const check = await inspectIntegrity(remuxPath, p);
      if (p.valid && check.corruptedLines === 0) {
        return {
          path: remuxPath,
          probe: p,
          summary: "Contenedor e índices reparados sin pérdida",
        };
      }
    }
  } catch {}

  const salvagePath = path.join(
    workDir,
    `repair_salvage_${randomUUID().slice(0, 6)}.mp4`,
  );
  await logger.step("🩺 Reparación B: rescatando frames íntegros...");

  for (const audioArgs of [
    ["-map", "0:v:0", "-map", "0:a:0?", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2"],
    ["-map", "0:v:0", "-an"],
  ]) {
    try {
      await hw.runWithCpuSlot(() =>
        execFileAsync(
          CPU_FFMPEG_BIN,
          [
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-fflags",
            "+genpts+igndts+discardcorrupt",
            "-err_detect",
            "ignore_err",
            "-threads",
            "0",
            "-i",
            inputPath,
            ...audioArgs,
            "-vf",
            "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "15",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            salvagePath,
          ],
          { timeout: 120000, maxBuffer: FFMPEG_MAX_BUFFER, windowsHide: true },
        ),
      );

      if (await hasValidFile(salvagePath)) {
        const p = await probeVideo(salvagePath);
        if (p.valid) {
          return {
            path: salvagePath,
            probe: p,
            summary: "Sectores corruptos aislados y stream reconstruido",
          };
        }
      }
    } catch {}
  }

  return {
    path: inputPath,
    probe: await probeVideo(inputPath),
    summary: "Entrada conservada",
  };
}

function buildFilterChain(
  probe: VideoProbe,
  geometry: TargetGeometry,
  includeDeblock: boolean,
  useSmoothBlend: boolean,
): string {
  const shortSide = Math.min(probe.width, probe.height);
  const lowQuality =
    shortSide < 540 || (probe.bitrateKbps > 0 && probe.bitrateKbps < 1200);
  const medQuality =
    !lowQuality &&
    (shortSide < 900 || (probe.bitrateKbps > 0 && probe.bitrateKbps < 2800));

  const filters: string[] = [];

  if (lowQuality) {
    if (includeDeblock) {
      filters.push("deblock=filter=strong:block=4:alpha=0.10:beta=0.05");
    }
    filters.push("hqdn3d=4.5:3.5:6.0:4.5");
    filters.push(
      `scale=${geometry.outW}:${geometry.outH}:flags=lanczos+accurate_rnd+full_chroma_int`,
    );
    filters.push("unsharp=3:3:0.65:3:3:0.0");
    filters.push("eq=contrast=1.03:saturation=1.05");
  } else if (medQuality) {
    if (includeDeblock) {
      filters.push("deblock=filter=weak:block=4");
    }
    filters.push("hqdn3d=2.6:2.0:3.8:2.8");
    filters.push(
      `scale=${geometry.outW}:${geometry.outH}:flags=lanczos+accurate_rnd+full_chroma_int`,
    );
    filters.push("unsharp=3:3:0.45:3:3:0.0");
    filters.push("eq=contrast=1.02:saturation=1.03");
  } else {
    filters.push("hqdn3d=1.5:1.2:2.2:1.8");
    filters.push(`scale=${geometry.outW}:${geometry.outH}:flags=lanczos+accurate_rnd`);
    filters.push("unsharp=3:3:0.25:3:3:0.0");
  }

  if (useSmoothBlend && geometry.targetFps > (probe.fps || 30) + 5) {
    filters.push(`minterpolate=fps=${geometry.targetFps}:mi_mode=blend`);
  } else {
    filters.push(`fps=${geometry.targetFps}`);
  }

  filters.push("setsar=1");
  filters.push("format=yuv420p");
  return filters.join(",");
}

async function runMultiMethodRender(
  sourcePath: string,
  probe: VideoProbe,
  spec: QualitySpec,
  requestedFps: number | null,
  useSmoothBlend: boolean,
  workDir: string,
  hw: AuraHardwareProfile,
  logger: ReturnType<typeof createLiveLogger>,
): Promise<RenderMethodResult> {
  const geometry = computeMobileSafeGeometry(
    probe.width,
    probe.height,
    probe.fps,
    spec,
    requestedFps,
  );

  const safe1080Geometry = computeMobileSafeGeometry(
    probe.width,
    probe.height,
    probe.fps,
    QUALITY_SPECS["1080p"],
    Math.min(geometry.targetFps, 60),
  );

  const audioArgs = (reencode: boolean) =>
    !probe.hasAudio
      ? ["-an"]
      : !reencode && probe.aCodec === "aac"
        ? ["-c:a", "copy"]
        : ["-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2"];

  const commonColorFlags = [
    "-colorspace",
    "bt709",
    "-color_primaries",
    "bt709",
    "-color_trc",
    "bt709",
    "-color_range",
    "tv",
    "-tag:v",
    "avc1",
    "-movflags",
    "+faststart",
  ];

  const methods: Array<{
    name: string;
    enabled: boolean;
    useGpu: boolean;
    bin: string;
    geom: TargetGeometry;
    buildArgs: (outPath: string) => string[];
  }> = [
    {
      name: "Método 1 · RTX NVENC H.264 L" + geometry.h264Level + " (Deblock + HQDN3D + Lanczos)",
      enabled: hw.h264Nvenc,
      useGpu: true,
      bin: GPU_FFMPEG_BIN,
      geom: geometry,
      buildArgs: (outPath) => [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-threads",
        "0",
        "-fflags",
        "+genpts",
        "-err_detect",
        "ignore_err",
        "-i",
        sourcePath,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-map_metadata",
        "-1",
        "-sn",
        "-dn",
        "-vf",
        buildFilterChain(probe, geometry, true, useSmoothBlend),
        "-c:v",
        "h264_nvenc",
        "-preset",
        "p5",
        "-tune",
        "hq",
        "-rc",
        "vbr",
        "-cq",
        spec.cq,
        "-b:v",
        "0",
        "-maxrate",
        spec.maxrate,
        "-bufsize",
        spec.bufsize,
        "-spatial-aq",
        "1",
        "-temporal-aq",
        "1",
        "-profile:v",
        "high",
        "-level:v",
        geometry.h264Level,
        "-pix_fmt",
        "yuv420p",
        ...audioArgs(false),
        ...commonColorFlags,
        outPath,
      ],
    },
    {
      name: "Método 2 · RTX NVENC H.264 L" + geometry.h264Level + " Compatible",
      enabled: hw.h264Nvenc,
      useGpu: true,
      bin: GPU_FFMPEG_BIN,
      geom: geometry,
      buildArgs: (outPath) => [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-threads",
        "0",
        "-fflags",
        "+genpts",
        "-err_detect",
        "ignore_err",
        "-i",
        sourcePath,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-map_metadata",
        "-1",
        "-sn",
        "-dn",
        "-vf",
        buildFilterChain(probe, geometry, false, useSmoothBlend),
        "-c:v",
        "h264_nvenc",
        "-preset",
        "p4",
        "-rc",
        "vbr",
        "-cq",
        spec.cq,
        "-b:v",
        "0",
        "-maxrate",
        spec.maxrate,
        "-bufsize",
        spec.bufsize,
        "-profile:v",
        "high",
        "-level:v",
        geometry.h264Level,
        "-pix_fmt",
        "yuv420p",
        ...audioArgs(true),
        ...commonColorFlags,
        outPath,
      ],
    },
    {
      name: "Método 3 · CPU Multi-hilo x264 L" + geometry.h264Level + " HQ",
      enabled: true,
      useGpu: false,
      bin: CPU_FFMPEG_BIN,
      geom: geometry,
      buildArgs: (outPath) => [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-threads",
        "0",
        "-fflags",
        "+genpts",
        "-err_detect",
        "ignore_err",
        "-i",
        sourcePath,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-map_metadata",
        "-1",
        "-sn",
        "-dn",
        "-vf",
        buildFilterChain(probe, geometry, true, useSmoothBlend),
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        spec.crf,
        "-maxrate",
        spec.maxrate,
        "-bufsize",
        spec.bufsize,
        "-profile:v",
        "high",
        "-level:v",
        geometry.h264Level,
        "-pix_fmt",
        "yuv420p",
        ...audioArgs(true),
        ...commonColorFlags,
        outPath,
      ],
    },
    {
      name: "Método 4 · Salvavidas Universal x264 1080p L" + safe1080Geometry.h264Level,
      enabled: true,
      useGpu: false,
      bin: CPU_FFMPEG_BIN,
      geom: safe1080Geometry,
      buildArgs: (outPath) => [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-threads",
        "0",
        "-fflags",
        "+genpts+discardcorrupt",
        "-err_detect",
        "ignore_err",
        "-i",
        sourcePath,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-vf",
        `hqdn3d=2.5:2:3.5:2.5,scale=${safe1080Geometry.outW}:${safe1080Geometry.outH}:flags=lanczos,fps=${safe1080Geometry.targetFps},setsar=1,format=yuv420p`,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "19",
        "-profile:v",
        "high",
        "-level:v",
        safe1080Geometry.h264Level,
        "-pix_fmt",
        "yuv420p",
        ...audioArgs(true),
        ...commonColorFlags,
        outPath,
      ],
    },
  ];

  let lastErr = "Ningún método completó el renderizado.";

  for (const m of methods) {
    if (!m.enabled) continue;
    const outPath = path.join(workDir, `out_${randomUUID().slice(0, 8)}.mp4`);
    await logger.step(
      `🎬 ${m.name} → \`${m.geom.outW}x${m.geom.outH} @ ${m.geom.targetFps}fps\`...`,
      true,
    );

    try {
      const runner = m.useGpu ? hw.runWithGpuSlot : hw.runWithCpuSlot;
      await runner(() =>
        execFileAsync(m.bin, m.buildArgs(outPath), {
          timeout: 240000,
          maxBuffer: FFMPEG_MAX_BUFFER,
          windowsHide: true,
        }),
      );

      if (await hasValidFile(outPath)) {
        const verified = await probeVideo(outPath);
        const outMb = Math.ceil(verified.width / 16) * Math.ceil(verified.height / 16);
        if (
          verified.valid &&
          verified.vCodec === "h264" &&
          verified.pixFmt === "yuv420p" &&
          outMb <= H264_L52_MAX_FS
        ) {
          return {
            outputPath: outPath,
            methodName: m.name,
            probe: verified,
            geometry: m.geom,
          };
        }
        lastErr = `Salida fuera de estándar móvil (${verified.vCodec} ${verified.pixFmt} ${verified.width}x${verified.height}).`;
      }
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
      await logger.step(`⚠️ Falló ${m.name}, saltando al respaldo...`);
    }

    await rm(outPath, { force: true }).catch(() => undefined);
  }

  throw new Error(lastErr);
}

export default {
  name: COMMAND_NAMES,
  command: COMMAND_NAMES,
  alias: COMMAND_NAMES,
  aliases: COMMAND_NAMES,
  category: "tools",
  description:
    "Repara sectores, elimina ruido de compresión y exporta video HD/4K 100% compatible con decodificadores móviles H.264 Level ≤ 5.2.",
  cooldown: 0,

  async run(ctx: CommandContext) {
    const { sock, from, msg, text, args = [], usedPrefix, reply, react } = ctx;
    const prefix = usedPrefix || ".";
    const fullArgs = String(text || args.join(" ") || "").trim();
    const { spec, requestedFps, forceDoc, useSmoothBlend } =
      parseArgsOptions(fullArgs);

    const videoTarget = extractVideoTarget(msg, from);
    if (!videoTarget) {
      return reply(
        `╭〔 🎬 ${fytBold("LuferOS MP4-HD · COMPATIBLE MÓVIL")} 〕⬣\n` +
          `┃ Responde a un *video* para limpiarlo, reparar sectores y renderizarlo sin romper el códec del celular.\n` +
          `┃\n` +
          `┃ • *Uso:* \`${prefix}mp4hd [720p|1080p|2k|4k] [30fps|60fps]\`\n` +
          `┃ • *Sin recompresión WhatsApp:* agrega \`--doc\`\n` +
          `┃ • *Fluidez mezclada:* agrega \`--smooth\`\n` +
          `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`,
      );
    }

    void react("⏳").catch(() => undefined);

    const hw = getHwProfile();
    const workDir = await mkdtemp(path.join(os.tmpdir(), "aura_mp4hd_"));
    const logger = createLiveLogger(ctx, `Procesando en ${spec.label}`);

    try {
      await logger.step(
        `🚀 Motor: *${hw.h264Nvenc ? "GPU NVENC + CPU" : `CPU (${hw.cpuThreads} hilos)`}* · Perfil: *${spec.label}*`,
        true,
      );

      await logger.step("⬇️ Descargando video de origen...");
      const rawBuffer = Buffer.from(
        await downloadMediaMessage(
          videoTarget,
          "buffer",
          {},
          {
            logger: sock.logger,
            reuploadRequest: (m) => sock.updateMediaMessage(m),
          },
        ),
      );

      if (!rawBuffer.length) {
        throw new Error("El video descargado llegó vacío.");
      }

      const rawPath = path.join(workDir, `src_${randomUUID().slice(0, 6)}.mp4`);
      await writeFile(rawPath, rawBuffer);

      await logger.step(
        `🔬 Inspeccionando stream y sectores (${formatBytes(rawBuffer.length)})...`,
        true,
      );
      const initialProbe = await probeVideo(rawPath);
      const integrity = await inspectIntegrity(rawPath, initialProbe);

      const srcLabel = initialProbe.valid
        ? `${initialProbe.width}x${initialProbe.height} @ ${Math.round(initialProbe.fps || 30)}fps (${initialProbe.vCodec || "?"})`
        : "cabecera incompleta";
      await logger.step(`📊 Origen: \`${srcLabel}\``);

      let workingPath = rawPath;
      let workingProbe = initialProbe;
      let repairSummary = "Íntegro (0 sectores dañados)";

      if (integrity.needsRepair) {
        const missingNote = integrity.missingMetadata.length
          ? ` | faltaba: ${integrity.missingMetadata.join(", ")}`
          : "";
        await logger.step(
          `⚠️ Detectados ${integrity.corruptedLines} error(es)${missingNote}`,
          true,
        );
        const repaired = await repairSectorsAndContainer(
          rawPath,
          workDir,
          hw,
          logger,
        );
        workingPath = repaired.path;
        workingProbe = repaired.probe;
        repairSummary = repaired.summary;
      } else {
        await logger.step("✅ Sectores y metadatos base limpios.");
      }

      if (!workingProbe.valid) {
        throw new Error(
          "El archivo no contiene un stream de video recuperable.",
        );
      }

      const plannedGeom = computeMobileSafeGeometry(
        workingProbe.width,
        workingProbe.height,
        workingProbe.fps,
        spec,
        requestedFps,
      );

      await logger.step(
        `📐 Salida segura móvil: \`${plannedGeom.outW}x${plannedGeom.outH} @ ${plannedGeom.targetFps}fps\` (H.264 High L${plannedGeom.h264Level})`,
        true,
      );

      const rendered = await runMultiMethodRender(
        workingPath,
        workingProbe,
        spec,
        requestedFps,
        useSmoothBlend,
        workDir,
        hw,
        logger,
      );

      await logger.step("🔎 Validando integridad y códec final...", true);
      const finalIntegrity = await inspectIntegrity(
        rendered.outputPath,
        rendered.probe,
      );
      const outBuffer = await readFile(rendered.outputPath);

      await logger.step(
        `📤 Subiendo video procesado (${formatBytes(outBuffer.length)})...`,
        true,
      );

      const sendAsDoc =
        forceDoc || outBuffer.length > WHATSAPP_VIDEO_SAFE_BYTES;

      const fileName = `LuferOS_${spec.shortName}_${rendered.probe.width}x${rendered.probe.height}_${rendered.geometry.targetFps}FPS.mp4`;

      const caption =
        `✅ ${fytBold("LuferOS MP4-HD Completado")}\n` +
        `• *Origen:* \`${workingProbe.width}x${workingProbe.height} @ ${Math.round(workingProbe.fps || 30)}fps\`\n` +
        `• *Calidad real:* \`${spec.label} (${rendered.probe.width}x${rendered.probe.height})\`\n` +
        `• *Fluidez:* \`${rendered.geometry.targetFps} FPS\`\n` +
        `• *Códec verificado:* \`H.264 High L${rendered.geometry.h264Level} · yuv420p · avc1\`\n` +
        `• *Reparación:* ${repairSummary}\n` +
        `• *Integridad:* ${finalIntegrity.corruptedLines === 0 ? "100% limpia" : `${finalIntegrity.corruptedLines} aviso(s)`}\n` +
        `• *Motor:* ${rendered.methodName}\n` +
        `• *Peso:* \`${formatBytes(outBuffer.length)}\``;

      if (sendAsDoc) {
        await reply({
          document: outBuffer,
          mimetype: "video/mp4",
          fileName,
          caption,
        });
      } else {
        await reply({
          video: outBuffer,
          mimetype: "video/mp4",
          fileName,
          caption,
        });
      }

      await logger.finish(
        `✅ Listo: \`${rendered.probe.width}x${rendered.probe.height} @ ${rendered.geometry.targetFps}fps\` (${formatBytes(outBuffer.length)})`,
      );
      void react("✅").catch(() => undefined);
    } catch (error: unknown) {
      const errMsg = error instanceof Error ? error.message : String(error);
      await logger.fail(errMsg);
      void react("❌").catch(() => undefined);
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  },
};
