import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { OptimizationConfig, StickerFraming } from './configStore.ts';

const execFileAsync = promisify(execFile);
const TMP_DIR = path.resolve(process.cwd(), 'tmp');
function getSafeFfmpegThreads(): string {
  const rssMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
  if (rssMb > 220 || process.env.RENDER) return '1';
  return os.totalmem() <= 1024 * 1024 * 1024 ? '1' : String(Math.min(2, Math.max(1, os.cpus().length || 2)));
}

export interface StickerProbedInfo {
  isAnimated: boolean;
  hasAudio: boolean;
  durationSec: number;
  videoCodec: string;
}

export interface StickerBuildOptions {
  inputPath: string;
  audioInputPath?: string;
  knownIsStaticImage?: boolean;
  probed?: StickerProbedInfo;
  framing: StickerFraming;
  withAudio: boolean;
  packName: string;
  packAuthor: string;
  optimization: OptimizationConfig;
  signal?: AbortSignal;
}

export interface StickerStageTimings {
  probeMs: number;
  encodeMs: number;
  exifMs: number;
  totalMs: number;
}

export interface StickerBuildResult {
  webpBuffer: Buffer;
  audioBuffer: Buffer | null;
  isAnimated: boolean;
  hasAudio: boolean;
  durationSec: number;
  webpBytes: number;
  audioBytes: number;
  processMs: number;
  framing: StickerFraming;
  stages: StickerStageTimings;
}

function ensureTmpDir(): void {
  if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true });
}

function isValidOggOpusBuffer(buf: Buffer | null | undefined): buf is Buffer {
  return Boolean(
    buf &&
      buf.length > 100 &&
      buf.subarray(0, 4).toString('ascii') === 'OggS' &&
      buf.includes(Buffer.from('OpusHead'))
  );
}

async function verifyExtractedOggHasSound(oggPath: string, signal?: AbortSignal): Promise<boolean> {
  throwIfAborted(signal);
  try {
    const { stderr } = await execFileAsync(
      'ffmpeg',
      ['-hide_banner', '-nostats', '-i', oggPath, '-af', 'volumedetect', '-f', 'null', '-'],
      { timeout: 6000, signal }
    );
    const samplesMatch = stderr.match(/n_samples:\s*(\d+)/i);
    if (samplesMatch && Number(samplesMatch[1]) <= 0) {
      return false;
    }
    const maxVolMatch = stderr.match(/max_volume:\s*(-inf|[-+]?\d+(?:\.\d+)?)\s*dB/i);
    if (maxVolMatch) {
      if (maxVolMatch[1].toLowerCase() === '-inf') return false;
      const maxDb = Number(maxVolMatch[1]);
      if (Number.isFinite(maxDb) && maxDb <= -75) {
        return false;
      }
    }
    return true;
  } catch (err) {
    if (signal?.aborted) throw err;
    return true;
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const reason = signal.reason;
  if (reason instanceof Error) throw reason;
  throw new Error(typeof reason === 'string' && reason ? reason : 'Operação cancelada por tempo limite.');
}

export function injectWhatsAppExif(
  webpBuffer: Buffer,
  packName: string,
  packAuthor: string,
  forceOverwriteAnmf = false,
  soundSha256?: string
): Buffer {
  if (webpBuffer.subarray(0, 4).toString('ascii') !== 'RIFF' || webpBuffer.subarray(8, 12).toString('ascii') !== 'WEBP') {
    return webpBuffer;
  }

  const exifMetadata: Record<string, unknown> = {
    'sticker-pack-id': crypto.createHash('md5').update(`${packName}:${packAuthor}`).digest('hex'),
    'sticker-pack-name': packName || 'Criado por Neitan',
    'sticker-pack-publisher': packAuthor || 'natansoarex',
    emojis: ['🔥', '🎵'],
  };
  if (soundSha256) {
    exifMetadata['sound-sha256'] = soundSha256;
  }

  const jsonPayload = Buffer.from(JSON.stringify(exifMetadata), 'utf-8');

  const exifHeader = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
  ]);
  exifHeader.writeUInt32LE(jsonPayload.length, 14);
  const exifData = Buffer.concat([exifHeader, jsonPayload]);

  const chunks: Array<{ id: string; data: Buffer }> = [];
  let offset = 12;
  let vp8xIndex = -1;
  let isAnimated = false;
  let hasAlpha = false;
  const alphTag = Buffer.from('ALPH');
  const vp8lTag = Buffer.from('VP8L');

  while (offset + 8 <= webpBuffer.length) {
    const id = webpBuffer.subarray(offset, offset + 4).toString('ascii');
    const size = webpBuffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = Math.min(dataStart + size, webpBuffer.length);
    const data = webpBuffer.subarray(dataStart, dataEnd);

    if (id === 'VP8X') {
      vp8xIndex = chunks.length;
      chunks.push({ id, data: Buffer.from(data) });
    } else if (id === 'ANIM') {
      isAnimated = true;
      // FFmpeg writes 0xFFFFFFFF (solid white) canvas background; force 0x00000000 (transparent)
      // so frame disposal, alpha blending, or contain padding never flashes white artifacts.
      const animBuf = Buffer.from(data);
      if (animBuf.length >= 4) {
        animBuf[0] = 0x00;
        animBuf[1] = 0x00;
        animBuf[2] = 0x00;
        animBuf[3] = 0x00;
      }
      chunks.push({ id, data: animBuf });
    } else if (id !== 'EXIF') {
      if (id === 'ANMF') {
        isAnimated = true;
        if (data.includes(alphTag) || data.includes(vp8lTag)) {
          hasAlpha = true;
        }
        if (data.length >= 16) {
          const anmfBuf = Buffer.from(data);
          // Bit 1 (0x02) = Do not blend (prevents white background flash or alpha ghosting).
          // Bit 0 (0x01) = Dispose to transparent bg (0x00000000) when transparent/contain; clear for full-canvas cover.
          anmfBuf[15] = forceOverwriteAnmf ? anmfBuf[15] | 0x03 : (anmfBuf[15] & ~0x01) | 0x02;
          chunks.push({ id, data: anmfBuf });
          offset = dataStart + size + (size % 2);
          continue;
        }
      }
      if (id === 'ALPH' || id === 'VP8L') hasAlpha = true;
      chunks.push({ id, data });
    }

    offset = dataStart + size + (size % 2);
  }

  if (vp8xIndex !== -1) {
    const updated = chunks[vp8xIndex].data;
    if (updated.length >= 1) {
      let flags = (updated[0] & ~0x12) | 0x08;
      if (isAnimated) flags |= 0x02;
      if (hasAlpha) flags |= 0x10;
      updated[0] = flags;
    }
  } else {
    const vp8x = Buffer.alloc(10);
    let flags = 0x08;
    if (isAnimated) flags |= 0x02;
    if (hasAlpha) flags |= 0x10;
    vp8x[0] = flags;
    vp8x.writeUIntLE(511, 4, 3);
    vp8x.writeUIntLE(511, 7, 3);
    chunks.unshift({ id: 'VP8X', data: vp8x });
  }

  chunks.push({ id: 'EXIF', data: exifData });

  const bodyParts: Buffer[] = [Buffer.from('WEBP')];
  for (const chunk of chunks) {
    const header = Buffer.alloc(8);
    header.write(chunk.id, 0, 4, 'ascii');
    header.writeUInt32LE(chunk.data.length, 4);
    bodyParts.push(header, chunk.data);
    if (chunk.data.length % 2 === 1) {
      bodyParts.push(Buffer.from([0x00]));
    }
  }

  const body = Buffer.concat(bodyParts);
  const riffHeader = Buffer.alloc(8);
  riffHeader.write('RIFF', 0, 4, 'ascii');
  riffHeader.writeUInt32LE(body.length, 4);
  return Buffer.concat([riffHeader, body]);
}

interface FfprobeJson {
  format?: { duration?: string };
  streams?: Array<{ codec_type?: string; codec_name?: string; nb_frames?: string; duration?: string }>;
}

function isAnimatedWebpFile(filePath: string): boolean {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(4096);
    const bytes = fs.readSync(fd, buf, 0, 4096, 0);
    fs.closeSync(fd);
    if (bytes < 16) return false;
    const head = buf.subarray(0, bytes);
    if (head.subarray(0, 4).toString('ascii') !== 'RIFF' || head.subarray(8, 12).toString('ascii') !== 'WEBP') {
      return false;
    }
    return head.includes(Buffer.from('ANIM')) || head.includes(Buffer.from('ANMF'));
  } catch {
    return false;
  }
}

async function convertAnimatedWebpToFrames(
  inputPath: string,
  signal?: AbortSignal
): Promise<{ framesDir: string; framePattern: string; fps: number; durationSec: number }> {
  throwIfAborted(signal);
  ensureTmpDir();
  const framesDir = path.join(TMP_DIR, `webpdec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  fs.mkdirSync(framesDir, { recursive: true });
  const framePattern = path.join(framesDir, 'f_%04d.png');

  try {
    let delayStdout = '';
    try {
      const [delayRes] = await Promise.all([
        execFileAsync('identify', ['-format', '%T\\n', inputPath], { timeout: 6000, signal }).catch(() => ({
          stdout: '',
        })),
        execFileAsync('convert', [inputPath, '-coalesce', framePattern], { timeout: 15000, signal }),
      ]);
      delayStdout = delayRes.stdout || '';
    } catch (imErr) {
      if (signal?.aborted) throw imErr;
      await execFileAsync(
        'ffmpeg',
        ['-y', '-threads', '1', '-i', inputPath, '-vsync', '0', framePattern],
        { timeout: 18000, signal }
      );
    }

    const pngFiles = fs.readdirSync(framesDir).filter((f) => f.endsWith('.png'));
    if (pngFiles.length === 0) {
      throw new Error('Falha ao converter figurinha animada.');
    }

    const delaysCs = delayStdout
      .split(/\r?\n/)
      .map((line) => Number(line.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
    const totalSecRaw =
      delaysCs.length > 0
        ? delaysCs.reduce((acc, cs) => acc + cs / 100, 0)
        : pngFiles.length / 12;
    const durationSec = Math.max(0.5, totalSecRaw);
    const fps = Math.max(8, Math.min(16, Math.round(pngFiles.length / durationSec)));

    return { framesDir, framePattern, fps, durationSec };
  } catch (err) {
    fs.rmSync(framesDir, { recursive: true, force: true });
    if (signal?.aborted) throw err;
    throw new Error('Não foi possível ler essa figurinha WebP animada.');
  }
}

function isTextErrorPayload(filePath: string): boolean {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(256);
    const bytes = fs.readSync(fd, buf, 0, 256, 0);
    fs.closeSync(fd);
    const head = buf.subarray(0, bytes).toString('utf8').trimStart().toLowerCase();
    return (
      head.startsWith('<!doctype') ||
      head.startsWith('<html') ||
      head.startsWith('<?xml') ||
      head.startsWith('{"error') ||
      head.startsWith('{"message') ||
      head.startsWith('{"code"')
    );
  } catch {
    return false;
  }
}

async function runFfprobeJson(
  inputPath: string,
  fast: boolean,
  signal?: AbortSignal
): Promise<FfprobeJson | null> {
  throwIfAborted(signal);
  const args = ['-v', 'quiet'];
  if (fast) {
    args.push('-probesize', '500000', '-analyzeduration', '500000');
  }
  args.push('-print_format', 'json', '-show_format', '-show_streams', inputPath);

  try {
    const { stdout } = await execFileAsync('ffprobe', args, { timeout: 10000, signal });
    const trimmed = (stdout || '').trim();
    if (!trimmed) return null;
    const parsed = JSON.parse(trimmed) as FfprobeJson;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch (err) {
    if (signal?.aborted) throw err;
    return null;
  }
}

function isJpegFile(filePath: string): boolean {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(3);
    const bytes = fs.readSync(fd, buf, 0, 3, 0);
    fs.closeSync(fd);
    return bytes === 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  } catch {
    return false;
  }
}

async function probeMedia(
  inputPath: string,
  signal?: AbortSignal
): Promise<{
  isAnimated: boolean;
  hasAudio: boolean;
  durationSec: number;
  videoCodec: string;
  needsWebpDecode?: boolean;
}> {
  throwIfAborted(signal);
  if (!fs.existsSync(inputPath) || fs.statSync(inputPath).size === 0) {
    throw new Error('O arquivo de mídia chegou vazio.');
  }
  if (isTextErrorPayload(inputPath)) {
    throw new Error('A mídia recebida não é um vídeo ou imagem válido.');
  }
  if (isJpegFile(inputPath)) {
    return {
      isAnimated: false,
      hasAudio: false,
      durationSec: 0,
      videoCodec: 'mjpeg',
    };
  }
  if (isAnimatedWebpFile(inputPath)) {
    return {
      isAnimated: true,
      hasAudio: false,
      durationSec: 0,
      videoCodec: 'webp_anim',
      needsWebpDecode: true,
    };
  }

  let info = await runFfprobeJson(inputPath, true, signal);
  if (!info || !info.streams || info.streams.length === 0) {
    info = await runFfprobeJson(inputPath, false, signal);
  }

  if (!info || !info.streams || info.streams.length === 0) {
    const ext = path.extname(inputPath).toLowerCase();
    const looksLikeVideo = ['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v', '.gif'].includes(ext);
    return {
      isAnimated: looksLikeVideo,
      hasAudio: false,
      durationSec: looksLikeVideo ? 6 : 0,
      videoCodec: looksLikeVideo ? 'h264' : 'image',
    };
  }

  const streams = info.streams || [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  if (!videoStream) {
    throw new Error('O arquivo recebido não possui vídeo ou imagem válida.');
  }
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const durationSec = Math.max(0, Number(info.format?.duration || videoStream.duration || 0));
  const videoCodec = (videoStream?.codec_name || '').toLowerCase();

  const maybeStaticImageCodec = ['png', 'mjpeg', 'bmp', 'tiff', 'webp', 'hevc', 'av1'].includes(videoCodec);
  const isGifOrVideo = Boolean(
    durationSec > 0.25 ||
      Number(videoStream.nb_frames || 0) > 1 ||
      Boolean(audioStream) ||
      (!maybeStaticImageCodec && Boolean(videoCodec))
  );

  return {
    isAnimated: isGifOrVideo,
    hasAudio: Boolean(audioStream),
    durationSec,
    videoCodec,
  };
}

function buildSquareFilter(
  framing: StickerFraming,
  fps: number | null,
  preserveAlpha = false,
  innerSize = 512
): string {
  const safeInner = Math.max(384, Math.min(512, Math.round(innerSize / 2) * 2));
  const outFmt = preserveAlpha ? 'yuva420p' : 'yuv420p';
  // Bicubic cuts downscale CPU by ~25% on Render Free Tier while preserving crisp edges; Lanczos for static frames
  const scaler = fps ? 'bicubic' : 'lanczos';

  let base: string;
  if (framing === 'contain') {
    base = `scale=${safeInner}:${safeInner}:force_original_aspect_ratio=decrease:flags=${scaler},setsar=1,format=yuva420p,pad=512:512:(512-iw)/2:(512-ih)/2:color=0x00000000`;
  } else if (safeInner < 512) {
    base = `crop=min(iw\\,ih):min(iw\\,ih),scale=${safeInner}:${safeInner}:flags=${scaler},setsar=1,format=${outFmt}`;
  } else {
    base = `crop=min(iw\\,ih):min(iw\\,ih),scale=512:512:flags=${scaler},setsar=1,format=${outFmt}`;
  }

  return fps ? `fps=${fps},${base}` : base;
}

class JobQueue {
  private active = 0;
  private waiters: Array<() => void> = [];

  async run<T>(maxConcurrent: number, task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    throwIfAborted(signal);
    if (this.active >= maxConcurrent) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const idx = this.waiters.indexOf(onReady);
          if (idx !== -1) this.waiters.splice(idx, 1);
          const reason = signal?.reason;
          reject(reason instanceof Error ? reason : new Error('Tempo limite excedido na fila de processamento.'));
        };
        const onReady = () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        this.waiters.push(onReady);
      });
    }
    throwIfAborted(signal);
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      const next = this.waiters.shift();
      if (next) next();
    }
  }

  getActiveCount(): number {
    return this.active;
  }

  getQueuedCount(): number {
    return this.waiters.length;
  }
}

export const stickerJobQueue = new JobQueue();

export async function buildSticker(opts: StickerBuildOptions): Promise<StickerBuildResult> {
  const startedAt = Date.now();
  ensureTmpDir();
  const { signal } = opts;

  const rssMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
  const cpuCount = Math.max(1, os.cpus().length || 2);
  // On 1-2 vCPU hosts, encoding 1 job at a time gives 100% CPU to that job -> ~2x faster first delivery
  const safeEncodeConcurrency =
    rssMb > 320 || cpuCount < 4 ? 1 : Math.min(2, Math.max(1, opts.optimization.maxConcurrentJobs || 1));

  return stickerJobQueue.run(
    safeEncodeConcurrency,
    async () => {
      throwIfAborted(signal);
      const probeStart = Date.now();
      const hasValidAudioFile = Boolean(
        opts.audioInputPath &&
          fs.existsSync(opts.audioInputPath) &&
          fs.statSync(opts.audioInputPath).size > 256
      );
      let probe: {
        isAnimated: boolean;
        hasAudio: boolean;
        durationSec: number;
        videoCodec: string;
        needsWebpDecode?: boolean;
      };
      if (opts.knownIsStaticImage) {
        if (opts.withAudio && !hasValidAudioFile) {
          throw new Error('Proteção de áudio: envie um vídeo que tenha áudio para usar este comando.');
        }
        probe = { isAnimated: false, hasAudio: false, durationSec: 0, videoCodec: 'image' };
      } else if (opts.probed && !isAnimatedWebpFile(opts.inputPath)) {
        probe = {
          isAnimated: opts.probed.isAnimated,
          hasAudio: opts.probed.hasAudio,
          durationSec: opts.probed.durationSec,
          videoCodec: opts.probed.videoCodec,
        };
      } else {
        probe = await probeMedia(opts.inputPath, signal);
      }

      let decodedFramesDir: string | null = null;
      let decodedInputFps: number | null = null;
      let effectiveInputPath = opts.inputPath;
      if (probe.needsWebpDecode) {
        const decoded = await convertAnimatedWebpToFrames(opts.inputPath, signal);
        decodedFramesDir = decoded.framesDir;
        decodedInputFps = decoded.fps;
        effectiveInputPath = decoded.framePattern;
        probe = {
          isAnimated: true,
          hasAudio: false,
          durationSec: decoded.durationSec,
          videoCodec: 'png',
        };
      }

      const probeMs = Date.now() - probeStart;
      const useSeparateAudio = hasValidAudioFile;
      const hasAnyAudio = probe.hasAudio || useSeparateAudio;

      // Audio Protection when withAudio (!som) is requested: must be a video with an audio track
      if (opts.withAudio && (!probe.isAnimated || !hasAnyAudio)) {
        if (decodedFramesDir && fs.existsSync(decodedFramesDir)) {
          fs.rmSync(decodedFramesDir, { recursive: true, force: true });
        }
        throw new Error('Proteção de áudio: envie um vídeo que tenha áudio para usar este comando.');
      }

      const targetMaxBytes = Math.max(80, Math.min(495, opts.optimization.targetMaxKb || 495)) * 1024;
      const maxAllowedDuration = 10;
      const clampedDuration = probe.isAnimated
        ? probe.durationSec > 0
          ? Math.min(Math.max(probe.durationSec, 1), maxAllowedDuration)
          : maxAllowedDuration
        : 0;

      const jobId = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const outWebpPath = path.join(TMP_DIR, `stk_${jobId}.webp`);
      const outOggPath = path.join(TMP_DIR, `aud_${jobId}.ogg`);
      const outOggTrimPath = path.join(TMP_DIR, `aud_trim_${jobId}.ogg`);
      const repairedVideoPath = path.join(TMP_DIR, `rep_${jobId}.mp4`);
      const repairedImagePath = path.join(TMP_DIR, `repimg_${jobId}.png`);

      try {
        const encodeStart = Date.now();
        const threads = getSafeFfmpegThreads();

        interface EncodePass {
          fps: number | null;
          quality: number;
          duration: number;
          compressionLevel: number;
          innerSize: number;
        }

        const buildFfmpegVideoArgs = (
          inputFile: string,
          pass: EncodePass,
          mode: 'fast' | 'safe'
        ): string[] => {
          const isTransparentInput =
            inputFile === repairedImagePath || ['gif', 'webp', 'apng', 'png'].includes(probe.videoCodec);
          const needsTrim =
            pass.duration > 0 && (probe.durationSec === 0 || pass.duration < probe.durationSec - 0.08);

          if (probe.isAnimated) {
            const animCodec =
              mode === 'safe' || isTransparentInput ? 'libwebp_anim' : 'libwebp';
            const animPreset = animCodec === 'libwebp_anim' ? 'default' : 'none';
            return [
              '-map',
              '0:v:0',
              ...(needsTrim ? ['-t', pass.duration.toFixed(2)] : []),
              '-vf',
              buildSquareFilter(opts.framing, pass.fps, isTransparentInput, pass.innerSize),
              '-an',
              '-sn',
              '-dn',
              '-vcodec',
              animCodec,
              '-loop',
              '0',
              '-preset',
              animPreset,
              '-compression_level',
              String(pass.compressionLevel),
              '-q:v',
              String(pass.quality),
              '-vsync',
              'cfr',
              '-max_muxing_queue_size',
              '2048',
              outWebpPath,
            ];
          }
          return [
            '-map',
            '0:v:0',
            '-vf',
            buildSquareFilter(opts.framing, pass.fps, true, pass.innerSize),
            '-an',
            '-sn',
            '-dn',
            '-vcodec',
            'libwebp',
            '-frames:v',
            '1',
            '-preset',
            'picture',
            '-compression_level',
            String(pass.compressionLevel),
            '-q:v',
            String(pass.quality),
            outWebpPath,
          ];
        };

        const buildFfmpegAudioArgs = (
          pass: EncodePass,
          mapIndex: '0:a:0' | '1:a:0'
        ): string[] => {
          const needsTrim =
            pass.duration > 0 && (probe.durationSec === 0 || pass.duration < probe.durationSec - 0.08);
          return [
            '-map',
            mapIndex,
            ...(needsTrim ? ['-t', pass.duration.toFixed(2)] : []),
            '-vn',
            '-sn',
            '-dn',
            '-map_metadata',
            '-1',
            '-af',
            'aresample=async=1:first_pts=0',
            '-c:a',
            'libopus',
            '-b:a',
            `${Math.max(24, Math.min(96, opts.optimization.audioBitrateKbps || 48))}k`,
            '-vbr',
            'on',
            '-compression_level',
            '0',
            '-frame_duration',
            '20',
            '-application',
            'audio',
            '-ac',
            '1',
            '-ar',
            '48000',
            '-avoid_negative_ts',
            'make_zero',
            outOggPath,
          ];
        };

        const runFfmpegPass = async (
          pass: EncodePass,
          extractAudioNow: boolean,
          mode: 'fast' | 'safe' = 'fast',
          overrideInputPath?: string
        ): Promise<void> => {
          throwIfAborted(signal);
          const sourcePath = overrideInputPath || effectiveInputPath;
          const isOverride = Boolean(overrideInputPath);
          const ffArgs: string[] = [
            '-y',
            '-threads',
            mode === 'safe' ? '1' : threads,
            '-err_detect',
            'ignore_err',
            ...(mode === 'safe'
              ? ['-ignore_unknown', '-fflags', '+genpts+igndts+discardcorrupt']
              : ['-probesize', '2M', '-analyzeduration', '2M', '-fflags', '+genpts+discardcorrupt']),
          ];

          if (decodedInputFps && !isOverride) {
            ffArgs.push('-framerate', String(decodedInputFps));
          }
          ffArgs.push('-i', sourcePath);

          const attachSeparateAudio = Boolean(
            extractAudioNow && opts.withAudio && useSeparateAudio && opts.audioInputPath
          );
          if (attachSeparateAudio && opts.audioInputPath) {
            ffArgs.push('-i', opts.audioInputPath);
          }

          ffArgs.push(...buildFfmpegVideoArgs(sourcePath, pass, mode));
          if (extractAudioNow && opts.withAudio && mode === 'fast') {
            ffArgs.push(...buildFfmpegAudioArgs(pass, attachSeparateAudio ? '1:a:0' : '0:a:0'));
          }

          await execFileAsync('ffmpeg', ffArgs, { timeout: 80000, signal });

          // In safe mode, extract audio in its own isolated FFmpeg pass so audio stream quirks never abort video
          if (extractAudioNow && opts.withAudio && mode === 'safe') {
            const audioSource = attachSeparateAudio && opts.audioInputPath ? opts.audioInputPath : sourcePath;
            const audioArgs = [
              '-y',
              '-threads',
              '1',
              '-err_detect',
              'ignore_err',
              '-ignore_unknown',
              '-i',
              audioSource,
              ...buildFfmpegAudioArgs(pass, '0:a:0'),
            ];
            await execFileAsync('ffmpeg', audioArgs, { timeout: 30000, signal }).catch(() => {});
          }
        };

        const safeUnlinkLocal = (filePath: string) => {
          if (fs.existsSync(filePath)) {
            try {
              fs.unlinkSync(filePath);
            } catch {
              // Ignore cleanup failure
            }
          }
        };

        const repairMediaInput = async (pass: EncodePass): Promise<string> => {
          throwIfAborted(signal);
          if (!probe.isAnimated) {
            await execFileAsync(
              'convert',
              [`${effectiveInputPath}[0]`, '-auto-orient', '-resize', '512x512', repairedImagePath],
              { timeout: 25000, signal }
            );
            return repairedImagePath;
          }
          const trimDuration = Math.max(1, Math.min(10.5, pass.duration || 10));
          await execFileAsync(
            'ffmpeg',
            [
              '-y',
              '-threads',
              '1',
              '-err_detect',
              'ignore_err',
              '-ignore_unknown',
              '-fflags',
              '+genpts+igndts+discardcorrupt',
              ...(decodedInputFps ? ['-framerate', String(decodedInputFps)] : []),
              '-i',
              effectiveInputPath,
              '-t',
              trimDuration.toFixed(2),
              '-map',
              '0:v:0',
              '-vf',
              'scale=512:512:force_original_aspect_ratio=decrease:flags=bicubic,pad=ceil(iw/2)*2:ceil(ih/2)*2,setsar=1,format=yuv420p',
              '-c:v',
              'libx264',
              '-preset',
              'ultrafast',
              '-crf',
              '20',
              ...(opts.withAudio && !useSeparateAudio
                ? ['-map', '0:a:0?', '-af', 'aresample=async=1:first_pts=0', '-c:a', 'aac', '-ac', '1', '-ar', '48000']
                : ['-an']),
              repairedVideoPath,
            ],
            { timeout: 65000, signal }
          );
          return repairedVideoPath;
        };

        const encodeWebpPass = async (
          pass: EncodePass,
          extractAudioNow: boolean
        ): Promise<{ webp: Buffer; audio: Buffer | null }> => {
          const mustProduceAudio = extractAudioNow && opts.withAudio;
          const resetPassOutputs = () => {
            safeUnlinkLocal(outWebpPath);
            if (extractAudioNow) {
              safeUnlinkLocal(outOggPath);
            }
          };

          const tryRepairAndEncode = async (origErr?: unknown) => {
            try {
              resetPassOutputs();
              const repairedPath = await repairMediaInput(pass);
              await runFfmpegPass(pass, extractAudioNow, 'safe', repairedPath);
            } catch (repairErr) {
              if (signal?.aborted) throw repairErr;
              console.error(
                '[stickerEngine] Falha definitiva no FFmpeg:',
                (repairErr as { stderr?: string })?.stderr ||
                  (repairErr as Error)?.message ||
                  (origErr as Error)?.message
              );
              throw new Error('Não foi possível converter esse vídeo ou imagem para figurinha.');
            }
          };

          const readValidatedAudio = (): Buffer | null => {
            if (!extractAudioNow || !opts.withAudio || !fs.existsSync(outOggPath)) return null;
            const buf = fs.readFileSync(outOggPath);
            return isValidOggOpusBuffer(buf) ? buf : null;
          };

          try {
            resetPassOutputs();
            await runFfmpegPass(pass, extractAudioNow, 'fast');
            if (mustProduceAudio && !readValidatedAudio()) {
              throw new Error('Áudio não extraído no fast pass.');
            }
          } catch (fastErr) {
            if (signal?.aborted) throw fastErr;
            console.warn(
              '[stickerEngine] Fast pass falhou, tentando modo seguro:',
              (fastErr as { stderr?: string })?.stderr?.slice(0, 300) || (fastErr as Error)?.message
            );
            try {
              resetPassOutputs();
              await runFfmpegPass(pass, extractAudioNow, 'safe');
              if (mustProduceAudio && !readValidatedAudio()) {
                throw new Error('Áudio não extraído no modo seguro.');
              }
            } catch (safeErr) {
              if (signal?.aborted) throw safeErr;
              console.warn(
                '[stickerEngine] Modo seguro falhou, reparando mídia para re-encode:',
                (safeErr as { stderr?: string })?.stderr?.slice(0, 300) || (safeErr as Error)?.message
              );
              await tryRepairAndEncode(safeErr);
            }
          }
          throwIfAborted(signal);
          const webp = fs.existsSync(outWebpPath) ? fs.readFileSync(outWebpPath) : Buffer.alloc(0);
          if (webp.length === 0) {
            throw new Error('O motor de conversão gerou uma figurinha vazia.');
          }
          const audio = readValidatedAudio();
          return { webp, audio };
        };

        // Tuned for Render Free Tier (0.1 vCPU): hit <=495KB on 1st pass ~90% of the time with crisp 512px quality
        const passes: EncodePass[] = probe.isAnimated
          ? clampedDuration <= 3.5
            ? [
                { fps: 12, quality: 68, duration: clampedDuration, compressionLevel: 0, innerSize: 512 },
                { fps: 11, quality: 60, duration: clampedDuration, compressionLevel: 1, innerSize: 512 },
                { fps: 10, quality: 55, duration: clampedDuration, compressionLevel: 1, innerSize: 448 },
                { fps: 8, quality: 52, duration: clampedDuration, compressionLevel: 1, innerSize: 400 },
              ]
            : clampedDuration <= 6.0
              ? [
                  { fps: 10, quality: 62, duration: clampedDuration, compressionLevel: 0, innerSize: 512 },
                  { fps: 9, quality: 56, duration: clampedDuration, compressionLevel: 1, innerSize: 512 },
                  { fps: 8, quality: 54, duration: clampedDuration, compressionLevel: 1, innerSize: 448 },
                  { fps: 7, quality: 52, duration: clampedDuration, compressionLevel: 1, innerSize: 400 },
                ]
              : clampedDuration <= 8.0
                ? [
                    { fps: 9, quality: 58, duration: clampedDuration, compressionLevel: 1, innerSize: 512 },
                    { fps: 8, quality: 55, duration: clampedDuration, compressionLevel: 1, innerSize: 480 },
                    { fps: 8, quality: 53, duration: clampedDuration, compressionLevel: 1, innerSize: 448 },
                    { fps: 7, quality: 52, duration: clampedDuration, compressionLevel: 1, innerSize: 400 },
                  ]
                : [
                    { fps: 8, quality: 56, duration: clampedDuration, compressionLevel: 1, innerSize: 512 },
                    { fps: 8, quality: 54, duration: clampedDuration, compressionLevel: 1, innerSize: 480 },
                    { fps: 7, quality: 53, duration: clampedDuration, compressionLevel: 1, innerSize: 448 },
                    {
                      fps: 7,
                      quality: 52,
                      duration: Math.min(clampedDuration, 8.5),
                      compressionLevel: 2,
                      innerSize: 384,
                    },
                  ]
          : [
              { fps: null, quality: 92, duration: 0, compressionLevel: 1, innerSize: 512 },
              { fps: null, quality: 82, duration: 0, compressionLevel: 2, innerSize: 512 },
            ];

        const firstPass = await encodeWebpPass(passes[0], opts.withAudio);
        let audioBuffer = firstPass.audio;

        if (opts.withAudio && !isValidOggOpusBuffer(audioBuffer)) {
          throw new Error('Proteção de áudio: não foi possível extrair o áudio do vídeo.');
        }
        if (opts.withAudio && !(await verifyExtractedOggHasSound(outOggPath, signal))) {
          throw new Error(
            'Proteção de áudio (vídeo mudo): a trilha de áudio deste vídeo está completamente sem som. Marque "Sem áudio" para gerar a figurinha.'
          );
        }

        let rawWebp = firstPass.webp;
        let finalDuration = passes[0].duration;

        if (rawWebp.length > targetMaxBytes) {
          const ratio = rawWebp.length / Math.max(1, targetMaxBytes);
          let startIdx = 1;
          if (probe.isAnimated) {
            if (ratio > 1.55) startIdx = 3;
            else if (ratio > 1.22) startIdx = 2;
          }
          for (let i = startIdx; i < passes.length; i++) {
            throwIfAborted(signal);
            const retry = await encodeWebpPass(passes[i], false);
            rawWebp = retry.webp;
            finalDuration = passes[i].duration;
            if (rawWebp.length <= targetMaxBytes) break;
          }
        }

        // Sound stickers in WhatsApp require animated WebP chunks (ANIM/ANMF).
        // If a short or single-frame video collapsed into a static VP8 frame, pad to >=2 frames via libwebp_anim.
        if (
          opts.withAudio &&
          probe.isAnimated &&
          !(rawWebp.includes(Buffer.from('ANIM')) || rawWebp.includes(Buffer.from('ANMF')))
        ) {
          try {
            safeUnlinkLocal(outWebpPath);
            const padSec = Math.max(1, Math.min(10, finalDuration || 1));
            const baseVf = buildSquareFilter(opts.framing, 8, false, 480);
            await execFileAsync(
              'ffmpeg',
              [
                '-y',
                '-threads',
                '1',
                ...(decodedInputFps ? ['-framerate', String(decodedInputFps)] : []),
                '-i',
                effectiveInputPath,
                '-t',
                padSec.toFixed(2),
                '-vf',
                `${baseVf},tpad=stop_mode=clone:stop_duration=${padSec.toFixed(2)}`,
                '-t',
                padSec.toFixed(2),
                '-an',
                '-vcodec',
                'libwebp_anim',
                '-loop',
                '0',
                '-preset',
                'default',
                '-compression_level',
                '1',
                '-q:v',
                '58',
                '-vsync',
                'cfr',
                outWebpPath,
              ],
              { timeout: 30000, signal }
            );
            if (fs.existsSync(outWebpPath)) {
              const paddedWebp = fs.readFileSync(outWebpPath);
              if (
                paddedWebp.length > 0 &&
                paddedWebp.length <= targetMaxBytes &&
                (paddedWebp.includes(Buffer.from('ANIM')) || paddedWebp.includes(Buffer.from('ANMF')))
              ) {
                rawWebp = paddedWebp;
              }
            }
          } catch {
            // Keep encoded WebP if padding pass fails
          }
        }

        // Keep Opus audio synced when fallback pass shortened video duration
        if (
          audioBuffer &&
          probe.isAnimated &&
          finalDuration > 0 &&
          finalDuration < passes[0].duration - 0.15 &&
          fs.existsSync(outOggPath)
        ) {
          try {
            safeUnlinkLocal(outOggTrimPath);
            await execFileAsync(
              'ffmpeg',
              ['-y', '-i', outOggPath, '-t', finalDuration.toFixed(2), '-c:a', 'copy', outOggTrimPath],
              { timeout: 10000, signal }
            );
            let trimmedBuf = fs.existsSync(outOggTrimPath) ? fs.readFileSync(outOggTrimPath) : null;
            if (!isValidOggOpusBuffer(trimmedBuf)) {
              safeUnlinkLocal(outOggTrimPath);
              await execFileAsync(
                'ffmpeg',
                [
                  '-y',
                  '-i',
                  outOggPath,
                  '-t',
                  finalDuration.toFixed(2),
                  '-c:a',
                  'libopus',
                  '-b:a',
                  `${Math.max(24, Math.min(96, opts.optimization.audioBitrateKbps || 48))}k`,
                  '-ac',
                  '1',
                  '-ar',
                  '48000',
                  outOggTrimPath,
                ],
                { timeout: 12000, signal }
              );
              trimmedBuf = fs.existsSync(outOggTrimPath) ? fs.readFileSync(outOggTrimPath) : null;
            }
            if (isValidOggOpusBuffer(trimmedBuf)) {
              audioBuffer = trimmedBuf;
            }
          } catch {
            // Keep original audioBuffer on trim fallback failure
          }
        }

        if (opts.withAudio && !isValidOggOpusBuffer(audioBuffer)) {
          throw new Error('Proteção de áudio: áudio inválido ao finalizar a figurinha.');
        }

        const encodeMs = Date.now() - encodeStart;
        const exifStart = Date.now();
        const usedOverwriteContain =
          probe.isAnimated &&
          opts.framing === 'contain' &&
          !['gif', 'webp', 'apng', 'png'].includes(probe.videoCodec);
        const soundSha256 =
          audioBuffer && audioBuffer.length > 0
            ? crypto.createHash('sha256').update(audioBuffer).digest('base64')
            : undefined;
        const webpBuffer = injectWhatsAppExif(
          rawWebp,
          opts.packName,
          opts.packAuthor,
          usedOverwriteContain,
          soundSha256
        );
        const exifMs = Date.now() - exifStart;
        const totalMs = Date.now() - startedAt;
        const actuallyAnimated =
          probe.isAnimated &&
          (webpBuffer.includes(Buffer.from('ANIM')) || webpBuffer.includes(Buffer.from('ANMF')));

        return {
          webpBuffer,
          audioBuffer,
          isAnimated: actuallyAnimated,
          hasAudio: Boolean(audioBuffer),
          durationSec: Number(finalDuration.toFixed(2)),
          webpBytes: webpBuffer.length,
          audioBytes: audioBuffer?.length || 0,
          processMs: totalMs,
          framing: opts.framing,
          stages: {
            probeMs,
            encodeMs,
            exifMs,
            totalMs,
          },
        };
      } finally {
        if (decodedFramesDir && fs.existsSync(decodedFramesDir)) {
          fs.rmSync(decodedFramesDir, { recursive: true, force: true });
        }
        if (fs.existsSync(outWebpPath)) fs.unlinkSync(outWebpPath);
        if (fs.existsSync(outOggPath)) fs.unlinkSync(outOggPath);
        if (fs.existsSync(outOggTrimPath)) fs.unlinkSync(outOggTrimPath);
        if (fs.existsSync(repairedVideoPath)) fs.unlinkSync(repairedVideoPath);
        if (fs.existsSync(repairedImagePath)) fs.unlinkSync(repairedImagePath);
      }
    },
    signal
  );
}
