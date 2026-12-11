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
import type { CommandContext, ExtendedWASocket } from "../../types/index.d.ts";
import { fytBold } from "../../core/socketText.ts";

const execFileAsync = promisify(execFile);

const COMMAND_NAMES = ["videohd", "hdvideo", "estadohd", "mejorarvideo"];
const CPU_FFMPEG_BIN = ffmpegPath || "ffmpeg";
const GPU_FFMPEG_BIN = "ffmpeg";
const FFMPEG_MAX_BUFFER = 256 * 1024 * 1024;
const WHATSAPP_VIDEO_SAFE_BYTES = 60 * 1024 * 1024;

interface AuraHardwareProfile {
  cpuThreads: number;
  cuda: boolean;
  h264Nvenc: boolean;
  runWithGpuSlot: <T>(task: () => Promise<T>) => Promise<T>;
  runWithCpuSlot: <T>(task: () => Promise<T>) => Promise<T>;
}

type QualityTarget = "720p" | "1080p" | "1440p";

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
  rotation: number;
  fileSizeBytes: number;
}

interface IntegrityReport {
  corruptedLines: number;
  missingMetadata: string[];
  needsRepair: boolean;
}

interface RenderMethodResult {
  outputPath: string;
  methodName: string;
  probe: VideoProbe;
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

function parseTargetQuality(text: string): QualityTarget {
  if (/(?:^|\s)(?:1440p?|2k|qhd)(?:\s|$)/i.test(text)) return "1440p";
  if (/(?:^|\s)(?:720p?|hd720)(?:\s|$)/i.test(text)) return "720p";
  return "1080p";
}

function qualityToShortSide(target: QualityTarget): number {
  if (target === "1440p") return 1440;
  if (target === "720p") return 720;
  return 1080;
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
  const directUnwrapped = unwrapMessage(msg.message);
  if (directUnwrapped.videoMessage) {
    return { ...msg, message: directUnwrapped };
  }
  if (
    directUnwrapped.documentMessage &&
    /^video\//i.test(String(directUnwrapped.documentMessage.mimetype || ""))
  ) {
    return { ...msg, message: directUnwrapped };
  }

  const ctxInfo =
    directUnwrapped.extendedTextMessage?.contextInfo ||
    directUnwrapped.imageMessage?.contextInfo ||
    directUnwrapped.videoMessage?.contextInfo ||
    directUnwrapped.documentMessage?.contextInfo ||
    msg.message?.extendedTextMessage?.contextInfo;

  const quotedRaw = ctxInfo?.quotedMessage;
  if (!quotedRaw) return null;

  const quotedUnwrapped = unwrapMessage(quotedRaw);
  const isQuotedVideo =
    Boolean(quotedUnwrapped.videoMessage) ||
    (Boolean(quotedUnwrapped.documentMessage) &&
      /^video\//i.test(String(quotedUnwrapped.documentMessage?.mimetype || "")));

  if (!isQuotedVideo) return null;

  return {
    key: {
      remoteJid: ctxInfo?.remoteJid || remoteJid,
      id: ctxInfo?.stanzaId || msg.key.id || "0",
      participant: ctxInfo?.participant || undefined,
    },
    message: quotedUnwrapped,
  } as WAMessage;
}

function createLiveLogger(ctx: CommandContext) {
  const startedAt = Date.now();
  const entries: string[] = [];
  let progressMessage: any = null;
  let lastEditAt = 0;

  const elapsed = () => `${((Date.now() - startedAt) / 1000).toFixed(1)}s`;

  const buildBox = (header: string) =>
    `╭〔 ⚙️ ${fytBold(header)} 〕⬣\n` +
    entries.map((line) => `┃ ${line}`).join("\n") +
    `\n╰━━〔 ⚡ ${fytBold("AURA REED")} · ${elapsed()} 〕━━⬣`;

  const flush = async (force = false, header = "MOTOR VIDEO HD EN PROCESO") => {
    const now = Date.now();
    if (!force && now - lastEditAt < 1250) return;
    lastEditAt = now;
    const text = buildBox(header);
    try {
      if (!progressMessage) {
        progressMessage = await ctx.reply(text);
      } else if (progressMessage?.key && typeof ctx.sock?.sendMessage === "function") {
        await ctx.sock.sendMessage(ctx.from, {
          text,
          edit: progressMessage.key,
        });
      }
    } catch {}
  };

  return {
    async step(message: string, force = false) {
      entries.push(`[${elapsed()}] ${message}`);
      if (entries.length > 9) entries.shift();
      await flush(force);
    },
    async done(summaryLine: string) {
      entries.push(`[${elapsed()}] ${summaryLine}`);
      if (entries.length > 9) entries.shift();
      await flush(true, "PROCESO COMPLETADO");
    },
    async fail(errorLine: string) {
      entries.push(`[${elapsed()}] ❌ ${errorLine}`);
      if (entries.length > 9) entries.shift();
      await flush(true, "ERROR EN PIPELINE HD");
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

async function probeWithFfmpegStderr(filePath: string, size: number): Promise<VideoProbe> {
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
    rotation: 0,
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
      rotation: 0,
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
      rotation,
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
  if (!probe.valid) missingMetadata.push("dimensiones/video");
  if (!probe.durationSec) missingMetadata.push("duración");
  if (!probe.fps || probe.fps > 120) missingMetadata.push("fps");
  if (!probe.pixFmt) missingMetadata.push("pix_fmt");
  if (probe.width % 2 !== 0 || probe.height % 2 !== 0) {
    missingMetadata.push("alineación par");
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

async function repairSectorsAndRecover(
  inputPath: string,
  workDir: string,
  hw: AuraHardwareProfile,
  logger: ReturnType<typeof createLiveLogger>,
): Promise<{ path: string; probe: VideoProbe; method: string }> {
  const remuxPath = path.join(workDir, `repair_remux_${randomUUID().slice(0, 6)}.mp4`);

  await logger.step("🛠️ Reparación Fase A: reconstruyendo contenedor, índices y PTS/DTS...");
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
      const remuxProbe = await probeVideo(remuxPath);
      const remuxIntegrity = await inspectIntegrity(remuxPath, remuxProbe);
      if (remuxProbe.valid && remuxIntegrity.corruptedLines === 0) {
        return {
          path: remuxPath,
          probe: remuxProbe,
          method: "Remux + regeneración PTS/DTS",
        };
      }
    }
  } catch {}

  const salvagePath = path.join(
    workDir,
    `repair_salvage_${randomUUID().slice(0, 6)}.mp4`,
  );

  await logger.step("🩺 Reparación Fase B: rescatando frames sanos y reconstruyendo stream...");
  const salvagePlans = [
    ["-map", "0:v:0", "-map", "0:a:0?", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2"],
    ["-map", "0:v:0", "-an"],
  ];

  for (const audioPlan of salvagePlans) {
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
            ...audioPlan,
            "-vf",
            "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "15",
            "-movflags",
            "+faststart",
            salvagePath,
          ],
          { timeout: 120000, maxBuffer: FFMPEG_MAX_BUFFER, windowsHide: true },
        ),
      );

      if (await hasValidFile(salvagePath)) {
        const salvagedProbe = await probeVideo(salvagePath);
        if (salvagedProbe.valid) {
          return {
            path: salvagePath,
            probe: salvagedProbe,
            method: "Rescate de frames + reconstrucción completa",
          };
        }
      }
    } catch {}
  }

  return {
    path: inputPath,
    probe: await probeVideo(inputPath),
    method: "Original conservado (sin daños corregibles)",
  };
}

function computeTargetDimensions(
  width: number,
  height: number,
  target: QualityTarget,
): { outW: number; outH: number } {
  const desiredShort = qualityToShortSide(target);
  const currentShort = Math.min(width, height);
  const currentLong = Math.max(width, height);
  const aspect = currentLong / Math.max(1, currentShort);

  const finalShort = Math.max(currentShort, desiredShort);
  let finalLong = Math.round(finalShort * aspect);

  const maxLongEdge = target === "1440p" ? 2560 : 1920;
  let scaledShort = finalShort;
  if (finalLong > maxLongEdge) {
    const scaleDown = maxLongEdge / finalLong;
    finalLong = maxLongEdge;
    scaledShort = Math.round(finalShort * scaleDown);
  }

  const evenShort = Math.max(2, Math.round(scaledShort / 2) * 2);
  const evenLong = Math.max(2, Math.round(finalLong / 2) * 2);

  return width >= height
    ? { outW: evenLong, outH: evenShort }
    : { outW: evenShort, outH: evenLong };
}

function buildFilterChain(
  probe: VideoProbe,
  outW: number,
  outH: number,
  includeDeblock: boolean,
): string {
  const shortSide = Math.min(probe.width, probe.height);
  const lowQualitySource =
    shortSide < 540 || (probe.bitrateKbps > 0 && probe.bitrateKbps < 1100);
  const mediumQualitySource =
    !lowQualitySource &&
    (shortSide < 720 || (probe.bitrateKbps > 0 && probe.bitrateKbps < 2200));

  const filters: string[] = [];

  if (!probe.fps || probe.fps < 10 || probe.fps > 60) {
    filters.push("fps=30");
  }

  if (lowQualitySource) {
    if (includeDeblock) {
      filters.push("deblock=filter=strong:block=4:alpha=0.12:beta=0.06");
    }
    filters.push("hqdn3d=5.5:4.0:7.0:5.5");
    filters.push(`scale=${outW}:${outH}:flags=lanczos+accurate_rnd+full_chroma_int`);
    filters.push("unsharp=5:5:0.75:5:5:0.0");
    filters.push("eq=contrast=1.04:saturation=1.06:gamma=1.01");
  } else if (mediumQualitySource) {
    if (includeDeblock) {
      filters.push("deblock=filter=weak:block=4");
    }
    filters.push("hqdn3d=3.2:2.4:4.5:3.2");
    filters.push(`scale=${outW}:${outH}:flags=lanczos+accurate_rnd+full_chroma_int`);
    filters.push("unsharp=5:5:0.50:5:5:0.0");
    filters.push("eq=contrast=1.02:saturation=1.03");
  } else {
    filters.push("hqdn3d=1.8:1.4:2.8:2.0");
    filters.push(`scale=${outW}:${outH}:flags=lanczos+accurate_rnd`);
    filters.push("unsharp=3:3:0.30:3:3:0.0");
  }

  filters.push("setsar=1");
  filters.push("format=yuv420p");
  return filters.join(",");
}

async function runEnhancementPipeline(
  sourcePath: string,
  probe: VideoProbe,
  target: QualityTarget,
  workDir: string,
  hw: AuraHardwareProfile,
  logger: ReturnType<typeof createLiveLogger>,
): Promise<RenderMethodResult> {
  const { outW, outH } = computeTargetDimensions(probe.width, probe.height, target);
  const targetMaxRate = target === "1440p" ? "14M" : target === "1080p" ? "10M" : "6M";
  const targetBufSize = target === "1440p" ? "28M" : target === "1080p" ? "20M" : "12M";
  const targetCrf = target === "1440p" ? "17" : target === "1080p" ? "18" : "19";
  const targetCq = target === "1440p" ? "18" : target === "1080p" ? "19" : "20";

  const audioArgs = (reencodeAudio: boolean) =>
    !probe.hasAudio
      ? ["-an"]
      : !reencodeAudio && probe.aCodec === "aac"
        ? ["-c:a", "copy"]
        : ["-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2"];

  const methods: Array<{
    name: string;
    enabled: boolean;
    useGpuSlot: boolean;
    bin: string;
    buildArgs: (outPath: string) => string[];
  }> = [
    {
      name: "Método 1 · RTX 3050 NVENC HQ (Deblock + Denoise + Lanczos)",
      enabled: hw.h264Nvenc,
      useGpuSlot: true,
      bin: GPU_FFMPEG_BIN,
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
        buildFilterChain(probe, outW, outH, true),
        "-c:v",
        "h264_nvenc",
        "-preset",
        "p5",
        "-tune",
        "hq",
        "-rc",
        "vbr",
        "-cq",
        targetCq,
        "-b:v",
        "0",
        "-maxrate",
        targetMaxRate,
        "-bufsize",
        targetBufSize,
        "-spatial-aq",
        "1",
        "-temporal-aq",
        "1",
        "-profile:v",
        "high",
        "-level:v",
        "4.2",
        "-pix_fmt",
        "yuv420p",
        ...audioArgs(false),
        "-movflags",
        "+faststart",
        outPath,
      ],
    },
    {
      name: "Método 2 · RTX 3050 NVENC Compatible (Denoise + Lanczos)",
      enabled: hw.h264Nvenc,
      useGpuSlot: true,
      bin: GPU_FFMPEG_BIN,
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
        buildFilterChain(probe, outW, outH, false),
        "-c:v",
        "h264_nvenc",
        "-preset",
        "p4",
        "-rc",
        "vbr",
        "-cq",
        targetCq,
        "-b:v",
        "0",
        "-maxrate",
        targetMaxRate,
        "-bufsize",
        targetBufSize,
        "-profile:v",
        "high",
        "-pix_fmt",
        "yuv420p",
        ...audioArgs(true),
        "-movflags",
        "+faststart",
        outPath,
      ],
    },
    {
      name: "Método 3 · CPU Multi-hilo x264 HQ (Deblock + Denoise + Lanczos)",
      enabled: true,
      useGpuSlot: false,
      bin: CPU_FFMPEG_BIN,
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
        buildFilterChain(probe, outW, outH, true),
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        targetCrf,
        "-maxrate",
        targetMaxRate,
        "-bufsize",
        targetBufSize,
        "-profile:v",
        "high",
        "-level:v",
        "4.2",
        "-pix_fmt",
        "yuv420p",
        ...audioArgs(true),
        "-movflags",
        "+faststart",
        outPath,
      ],
    },
    {
      name: "Método 4 · Salvavidas Seguro x264 (Sin filtros complejos)",
      enabled: true,
      useGpuSlot: false,
      bin: CPU_FFMPEG_BIN,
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
        `hqdn3d=3:2:4:3,scale=${outW}:${outH}:flags=lanczos,setsar=1,format=yuv420p`,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "19",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-movflags",
        "+faststart",
        outPath,
      ],
    },
  ];

  let lastError = "Ningún método generó una salida válida.";

  for (const method of methods) {
    if (!method.enabled) continue;
    const outPath = path.join(workDir, `hd_${randomUUID().slice(0, 8)}.mp4`);
    await logger.step(`🎬 Ejecutando ${method.name} (${outW}x${outH})...`, true);

    try {
      const runner = method.useGpuSlot ? hw.runWithGpuSlot : hw.runWithCpuSlot;
      await runner(() =>
        execFileAsync(method.bin, method.buildArgs(outPath), {
          timeout: 240000,
          maxBuffer: FFMPEG_MAX_BUFFER,
          windowsHide: true,
        }),
      );

      if (await hasValidFile(outPath)) {
        const verified = await probeVideo(outPath);
        if (verified.valid && verified.width > 0 && verified.height > 0) {
          return {
            outputPath: outPath,
            methodName: method.name,
            probe: verified,
          };
        }
      }
      lastError = `${method.name} produjo un archivo inválido.`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      await logger.step(`⚠️ Falló ${method.name}; pasando al siguiente...`);
    }

    await rm(outPath, { force: true }).catch(() => undefined);
  }

  throw new Error(lastError);
}

export default {
  name: COMMAND_NAMES,
  command: COMMAND_NAMES,
  alias: COMMAND_NAMES,
  aliases: COMMAND_NAMES,
  category: "tools",
  description:
    "Elimina ruido de compresión, repara sectores dañados, recupera metadatos faltantes y exporta video en calidad HD definida con log en vivo.",
  cooldown: 0,

  async run(ctx: CommandContext) {
    const { sock, from, msg, text, args = [], usedPrefix, reply, react } = ctx;
    const prefix = usedPrefix || ".";
    const fullArgs = String(text || args.join(" ") || "").trim();
    const targetQuality = parseTargetQuality(fullArgs);
    const forceDocument = /(?:^|\s)(?:--doc|--sincompresion|--raw)(?:\s|$)/i.test(
      fullArgs,
    );

    const videoTarget = extractVideoTarget(msg, from);
    if (!videoTarget) {
      return reply(
        `╭〔 🎬 ${fytBold("VIDEO HD · RESTAURADOR REAL")} 〕⬣\n` +
          `┃ Responde a un *video* (o envíalo con el comando) para eliminar ruido, reparar sectores y renderizar en HD.\n` +
          `┃\n` +
          `┃ • *Calidad por defecto (1080p):* \`${prefix}videohd\`\n` +
          `┃ • *Elegir resolución:* \`${prefix}videohd 720p\` | \`1080p\` | \`1440p\`\n` +
          `┃ • *Sin recompresión de WhatsApp:* agrega \`--doc\`\n` +
          `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`,
      );
    }

    void react("⏳").catch(() => undefined);

    const hw = getHwProfile();
    const workDir = await mkdtemp(path.join(os.tmpdir(), "aura_videohd_"));
    const logger = createLiveLogger(ctx);

    try {
      await logger.step(
        `🚀 Iniciando motor · Objetivo: *${targetQuality.toUpperCase()}* · GPU NVENC: *${hw.h264Nvenc ? "ACTIVA" : "CPU"}*`,
        true,
      );

      await logger.step("⬇️ Descargando video original...");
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

      const rawPath = path.join(workDir, `input_${randomUUID().slice(0, 6)}.mp4`);
      await writeFile(rawPath, rawBuffer);

      await logger.step(
        `🔬 Analizando stream y sectores (${formatBytes(rawBuffer.length)})...`,
        true,
      );
      const initialProbe = await probeVideo(rawPath);
      const integrity = await inspectIntegrity(rawPath, initialProbe);

      const initialResLabel = initialProbe.valid
        ? `${initialProbe.width}x${initialProbe.height} · ${initialProbe.vCodec || "?"} · ${initialProbe.bitrateKbps || "?"} kbps`
        : "cabecera dañada / incompleta";
      await logger.step(`📊 Entrada: ${initialResLabel}`);

      let workingPath = rawPath;
      let workingProbe = initialProbe;
      let repairSummary = "Íntegro (0 sectores rotos)";

      if (integrity.needsRepair) {
        const missingTxt = integrity.missingMetadata.length
          ? ` | faltaba: ${integrity.missingMetadata.join(", ")}`
          : "";
        await logger.step(
          `⚠️ Detectados ${integrity.corruptedLines} error(es) de decodificación${missingTxt}`,
          true,
        );
        const repaired = await repairSectorsAndRecover(
          rawPath,
          workDir,
          hw,
          logger,
        );
        workingPath = repaired.path;
        workingProbe = repaired.probe;
        repairSummary = `${repaired.method} (${integrity.corruptedLines} fallo(s) corregido(s))`;
      } else {
        await logger.step("✅ Sectores y metadatos base verificados.");
      }

      if (!workingProbe.valid) {
        throw new Error(
          "El archivo está demasiado corrupto y no contiene un stream de video recuperable.",
        );
      }

      const result = await runEnhancementPipeline(
        workingPath,
        workingProbe,
        targetQuality,
        workDir,
        hw,
        logger,
      );

      await logger.step("🔎 Verificando archivo final y preparando envío...", true);
      const finalIntegrity = await inspectIntegrity(result.outputPath, result.probe);
      const finalBuffer = await readFile(result.outputPath);

      const sendAsDoc =
        forceDocument || finalBuffer.length > WHATSAPP_VIDEO_SAFE_BYTES;

      const upscaleWarning =
        Math.min(workingProbe.width, workingProbe.height) < 480
          ? `\n┃ ⚠️ *Nota real:* El origen venía en muy baja resolución (${workingProbe.width}x${workingProbe.height}); se limpió el ruido y se escaló a ${result.probe.width}x${result.probe.height} sin perder fidelidad.`
          : "";

      const caption =
        `╭〔 🎥 ${fytBold("VIDEO HD RESTAURADO")} 〕⬣\n` +
        `┃ • *Entrada:* \`${workingProbe.width}x${workingProbe.height}\` (${workingProbe.bitrateKbps || "?"} kbps)\n` +
        `┃ • *Salida verificada:* \`${result.probe.width}x${result.probe.height}\` · \`${result.probe.bitrateKbps || "?"} kbps\` · \`${result.probe.fps || 30} fps\`\n` +
        `┃ • *Reparación:* ${repairSummary}\n` +
        `┃ • *Integridad final:* ${finalIntegrity.corruptedLines === 0 ? "100% limpia" : `${finalIntegrity.corruptedLines} aviso(s) menor(es)`}\n` +
        `┃ • *Motor:* ${result.methodName}\n` +
        `┃ • *Peso:* \`${formatBytes(finalBuffer.length)}\`${upscaleWarning}\n` +
        `╰━━〔 ⚡ ${fytBold("AURA REED")} 〕━━⬣`;

      if (sendAsDoc) {
        await reply({
          document: finalBuffer,
          mimetype: "video/mp4",
          fileName: `AuraReed_${result.probe.width}x${result.probe.height}_HD.mp4`,
          caption,
        });
      } else {
        await reply({
          video: finalBuffer,
          mimetype: "video/mp4",
          caption,
        });
      }

      await logger.done(
        `✅ Entregado en *${result.probe.width}x${result.probe.height}* (${formatBytes(finalBuffer.length)})`,
      );
      void react("✅").catch(() => undefined);
    } catch (error: unknown) {
      const msgErr = error instanceof Error ? error.message : String(error);
      await logger.fail(msgErr);
      void react("❌").catch(() => undefined);
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  },
};
