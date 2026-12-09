import { execFile } from 'node:child_process';
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type SupportedPlatform = 'instagram' | 'tiktok' | 'x' | 'web';

const PLATFORM_DOMAINS: Record<Exclude<SupportedPlatform, 'web'>, string[]> = {
  instagram: [
    'instagram.com',
    'instagr.am',
    'ddinstagram.com',
    'kkinstagram.com',
    'uuinstagram.com',
    'vxinstagram.com',
    'eeinstagram.com',
    'instagramez.com',
    'cdninstagram.com',
  ],
  tiktok: [
    'tiktok.com',
    'vxtiktok.com',
    'tiktxk.com',
    'tnktok.com',
    'tfxktok.com',
    'tiktokcdn.com',
    'tiktokcdn-us.com',
    'tiktokv.com',
  ],
  x: [
    'x.com',
    'twitter.com',
    'fxtwitter.com',
    'vxtwitter.com',
    'fixupx.com',
    'fixvx.com',
    'twittpr.com',
    'girlcockx.com',
    'cunnyx.com',
    'xtwitter.com',
    't.co',
    'twimg.com',
  ],
};

function matchesDomain(host: string, baseDomain: string): boolean {
  return host === baseDomain || host.endsWith(`.${baseDomain}`);
}

export function classifyPlatformHost(hostname: string): SupportedPlatform {
  const host = hostname.toLowerCase();
  for (const [platform, domains] of Object.entries(PLATFORM_DOMAINS) as [
    Exclude<SupportedPlatform, 'web'>,
    string[],
  ][]) {
    if (domains.some((d) => matchesDomain(host, d))) {
      return platform;
    }
  }
  return 'web';
}

function stripInvisibleChars(input: string): string {
  return input.replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF\u00AD]/g, '');
}

function unwrapRedirectWrapperUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (host === 'l.instagram.com') {
      const inner = parsed.searchParams.get('u');
      if (inner && /^https?:\/\//i.test(inner)) {
        return inner;
      }
    }
    if (matchesDomain(host, 'instagram.com') && parsed.pathname.startsWith('/accounts/login')) {
      const nextParam = parsed.searchParams.get('next');
      if (nextParam) {
        if (/^https?:\/\//i.test(nextParam)) return nextParam;
        if (nextParam.startsWith('/')) return `https://www.instagram.com${nextParam}`;
      }
    }
  } catch {
    // Ignore malformed wrapper
  }
  return rawUrl;
}

const BARE_SOCIAL_OR_MEDIA_URL_RE =
  /(?:^|[\s<("'\u201C])((?:[a-z0-9-]+\.)?(?:instagram\.com|instagr\.am|ddinstagram\.com|kkinstagram\.com|uuinstagram\.com|vxinstagram\.com|tiktok\.com|vxtiktok\.com|tiktxk\.com|tnktok\.com|x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com|fixupx\.com|fixvx\.com|twittpr\.com|t\.co|twimg\.com|threads\.net|threads\.com|youtube\.com|youtu\.be|facebook\.com|fb\.watch|reddit\.com|redd\.it|v\.redd\.it|kwai\.com|pinterest\.com|pin\.it|vimeo\.com)\/[^\s<>"{}|\\^`[\]]+)/i;

export function normalizeSocialUrlCandidate(rawInput: string): string {
  const cleaned = stripInvisibleChars(rawInput || '').trim();
  if (!cleaned) return '';

  const urlMatch = cleaned.match(/https?:\/\/[^\s<>"{}|\\^`[\]]+/i);
  if (urlMatch) {
    const stripped = urlMatch[0].replace(/[.,;:!?)\]}"'›»]+$/, '');
    return unwrapRedirectWrapperUrl(stripped);
  }

  const bareMatch = cleaned.match(BARE_SOCIAL_OR_MEDIA_URL_RE);
  if (bareMatch?.[1]) {
    const stripped = bareMatch[1].replace(/[.,;:!?)\]}"'›»]+$/, '');
    return unwrapRedirectWrapperUrl(`https://${stripped}`);
  }

  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(cleaned) && /^[a-z0-9.-]+\.[a-z]{2,}\//i.test(cleaned)) {
    const token = cleaned.split(/\s+/)[0].replace(/[.,;:!?)\]}"'›»]+$/, '');
    return unwrapRedirectWrapperUrl(`https://${token}`);
  }

  return cleaned;
}

export function validateSocialMediaUrl(
  rawUrl: string
): { valid: true; url: URL; platform: SupportedPlatform } | { valid: false; reason: string } {
  const candidate = normalizeSocialUrlCandidate(rawUrl);
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { valid: false, reason: 'Link inválido. Cole o endereço completo do vídeo ou foto.' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, reason: 'Apenas links HTTP/HTTPS são permitidos.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || !host.includes('.')) {
    return { valid: false, reason: 'Link inválido. Verifique o endereço informado.' };
  }
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    return { valid: false, reason: 'Endereços locais ou internos não são permitidos.' };
  }
  if (net.isIP(host)) {
    return { valid: false, reason: 'Endereços IP diretos não são permitidos.' };
  }

  const platform = classifyPlatformHost(host);
  parsed.protocol = 'https:';
  return { valid: true, url: parsed, platform };
}

function isPrivateIp(ip: string): boolean {
  if (ip === '::1' || ip === '127.0.0.1' || ip === '0.0.0.0') return true;
  if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:')) return true;
  const ipv4Match = ip.match(/^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/i);
  if (!ipv4Match) return false;
  const [, a, b] = ipv4Match.map(Number);
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export async function assertSafePublicHttpsUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Protocolo de mídia inválido.');
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Host interno bloqueado.');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('Endereço IP privado bloqueado.');
    return parsed;
  }
  const resolved = await dns.lookup(host, { all: true });
  if (!resolved.length || resolved.some((entry) => isPrivateIp(entry.address))) {
    throw new Error('Destino de rede privada bloqueado.');
  }
  return parsed;
}

export function resolveSafeTempPath(baseDir: string, filename: string): string {
  const safeName = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
  const resolved = path.resolve(baseDir, safeName);
  const normalizedBase = path.resolve(baseDir) + path.sep;
  if (!resolved.startsWith(normalizedBase)) {
    throw new Error('Caminho de arquivo inválido.');
  }
  return resolved;
}

export interface ValidatedUploadMedia {
  mimeType: string;
  isVideo: boolean;
  ext: string;
}

async function probeUploadViaFfprobe(filePath: string): Promise<ValidatedUploadMedia | null> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { timeout: 6000 }
    );
    const parsed = JSON.parse((stdout || '').trim()) as {
      format?: { format_name?: string; duration?: string };
      streams?: Array<{ codec_type?: string; codec_name?: string; nb_frames?: string; duration?: string }>;
    };
    const streams = parsed?.streams || [];
    const videoStream = streams.find((s) => s.codec_type === 'video');
    if (!videoStream) return null;

    const codec = (videoStream.codec_name || '').toLowerCase();
    const fmtName = (parsed.format?.format_name || '').toLowerCase();
    // Reject audio containers with album-art cover image (e.g., mp3/flac/ogg cover art)
    if (/^(mp3|flac|aac|wav|opus)$/.test(fmtName)) {
      return null;
    }
    const duration = Number(parsed.format?.duration || videoStream.duration || 0);
    const frames = Number(videoStream.nb_frames || 0);
    const isVideo = Boolean(
      duration > 0.25 ||
        frames > 1 ||
        streams.some((s) => s.codec_type === 'audio') ||
        !['png', 'mjpeg', 'bmp', 'tiff', 'webp', 'hevc', 'av1'].includes(codec)
    );
    return {
      mimeType: isVideo ? 'video/mp4' : `image/${codec === 'mjpeg' ? 'jpeg' : codec || 'png'}`,
      isVideo,
      ext: isVideo ? '.mp4' : '.png',
    };
  } catch {
    return null;
  }
}

export async function validateUploadedMediaFile(
  filePath: string,
  originalName: string,
  declaredMime: string
): Promise<ValidatedUploadMedia> {
  const fs = await import('node:fs');
  if (!fs.existsSync(filePath)) {
    throw new Error('Arquivo enviado não encontrado.');
  }
  const size = fs.statSync(filePath).size;
  if (size < 32) {
    throw new Error('O arquivo enviado está vazio ou corrompido.');
  }

  const fd = fs.openSync(filePath, 'r');
  const head = Buffer.alloc(64);
  const bytesRead = fs.readSync(fd, head, 0, 64, 0);
  fs.closeSync(fd);
  const buf = head.subarray(0, bytesRead);

  const headText = buf.toString('utf8').trimStart().toLowerCase();
  if (
    headText.startsWith('<!doctype') ||
    headText.startsWith('<html') ||
    headText.startsWith('<?xml') ||
    headText.startsWith('<svg') ||
    headText.startsWith('{"') ||
    headText.startsWith('#!') ||
    headText.startsWith('%pdf')
  ) {
    throw new Error('Tipo de arquivo bloqueado pelo filtro de segurança. Envie apenas vídeo, GIF ou imagem.');
  }
  // Reject Windows PE executables (.exe/.dll), ELF binaries, and ZIP/APK archives
  if (
    (bytesRead >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) ||
    (bytesRead >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) ||
    (bytesRead >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04)
  ) {
    throw new Error('Tipo de arquivo bloqueado pelo filtro de segurança. Envie apenas vídeo, GIF ou imagem.');
  }

  const lowerExt = path.extname(originalName || '').toLowerCase();
  const mime = (declaredMime || '').toLowerCase();

  // Reject explicit non-media audio/document/executable extensions
  if (
    mime.startsWith('audio/') ||
    /\.(?:mp3|wav|ogg|aac|flac|m4a|opus|pdf|zip|rar|7z|exe|apk|sh|js|ts|html?|json|xml|svg)$/.test(lowerExt)
  ) {
    throw new Error('Envie um vídeo, GIF ou foto — arquivos só de áudio ou documentos não são aceitos.');
  }

  // JPEG: FF D8 FF
  if (bytesRead >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mimeType: 'image/jpeg', isVideo: false, ext: '.jpg' };
  }
  // PNG: 89 50 4E 47
  if (bytesRead >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { mimeType: 'image/png', isVideo: false, ext: '.png' };
  }
  // GIF: GIF87a / GIF89a
  if (
    bytesRead >= 6 &&
    (buf.subarray(0, 6).toString('ascii') === 'GIF87a' || buf.subarray(0, 6).toString('ascii') === 'GIF89a')
  ) {
    return { mimeType: 'image/gif', isVideo: true, ext: '.gif' };
  }
  // BMP: BM
  if (bytesRead >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) {
    return { mimeType: 'image/bmp', isVideo: false, ext: '.bmp' };
  }
  // TIFF: II*\0 or MM\0*
  if (
    bytesRead >= 4 &&
    ((buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00) ||
      (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a))
  ) {
    return { mimeType: 'image/tiff', isVideo: false, ext: '.tiff' };
  }
  // RIFF container: WEBP or AVI
  if (bytesRead >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF') {
    const sub = buf.subarray(8, 12).toString('ascii');
    if (sub === 'WEBP') return { mimeType: 'image/webp', isVideo: true, ext: '.webp' };
    if (sub === 'AVI ') return { mimeType: 'video/x-msvideo', isVideo: true, ext: '.avi' };
  }
  // ISO BMFF (MP4 / MOV / M4V / 3GP / HEIC / AVIF): "ftyp" at offset 4
  if (bytesRead >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii').toLowerCase();
    if (brand === 'm4a ' || brand === 'm4b ') {
      throw new Error('Envie um vídeo ou foto — arquivos só de áudio não são aceitos.');
    }
    if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand)) {
      return { mimeType: 'image/heic', isVideo: false, ext: '.heic' };
    }
    if (['avif', 'avis'].includes(brand)) {
      return { mimeType: 'image/avif', isVideo: false, ext: '.avif' };
    }
    const isMov = brand.startsWith('qt') || lowerExt === '.mov';
    return { mimeType: isMov ? 'video/quicktime' : 'video/mp4', isVideo: true, ext: isMov ? '.mov' : '.mp4' };
  }
  // Alternative MP4/MOV top-level atoms (wide, free, skip, mdat, moov)
  if (bytesRead >= 8 && ['wide', 'free', 'skip', 'mdat', 'moov'].includes(buf.subarray(4, 8).toString('ascii'))) {
    const isMov = lowerExt === '.mov';
    return { mimeType: isMov ? 'video/quicktime' : 'video/mp4', isVideo: true, ext: isMov ? '.mov' : '.mp4' };
  }
  // Matroska / WebM EBML: 1A 45 DF A3
  if (bytesRead >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    const isWebm = lowerExt === '.webm' || mime.includes('webm');
    return { mimeType: isWebm ? 'video/webm' : 'video/x-matroska', isVideo: true, ext: isWebm ? '.webm' : '.mkv' };
  }
  // FLV: FLV\x01
  if (bytesRead >= 4 && buf.subarray(0, 3).toString('ascii') === 'FLV') {
    return { mimeType: 'video/x-flv', isVideo: true, ext: '.flv' };
  }
  // Ogg Video (.ogv): OggS
  if (bytesRead >= 4 && buf.subarray(0, 4).toString('ascii') === 'OggS') {
    return { mimeType: 'video/ogg', isVideo: true, ext: '.ogv' };
  }
  // ASF / WMV: 30 26 B2 75
  if (bytesRead >= 4 && buf[0] === 0x30 && buf[1] === 0x26 && buf[2] === 0xb2 && buf[3] === 0x75) {
    return { mimeType: 'video/x-ms-wmv', isVideo: true, ext: '.wmv' };
  }
  // MPEG-PS: 00 00 01 BA / B3
  if (bytesRead >= 4 && buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && (buf[3] === 0xba || buf[3] === 0xb3)) {
    return { mimeType: 'video/mpeg', isVideo: true, ext: '.mpg' };
  }
  // MPEG-TS: 0x47 sync byte + video extension/mime
  if (
    bytesRead >= 16 &&
    buf[0] === 0x47 &&
    (mime.includes('mp2t') || /\.(?:ts|m2ts|mts)$/.test(lowerExt))
  ) {
    return { mimeType: 'video/mp2t', isVideo: true, ext: '.ts' };
  }

  // Fallback: ask ffprobe so ANY video or image codec FFmpeg supports works
  const probed = await probeUploadViaFfprobe(filePath);
  if (probed) {
    return probed;
  }

  if (
    (mime.startsWith('video/') || /\.(?:mp4|mov|webm|mkv|avi|m4v|3gp|3g2|mpeg|mpg|flv|wmv|ogv|ts|m2ts)$/.test(lowerExt)) &&
    bytesRead >= 16
  ) {
    return { mimeType: 'video/mp4', isVideo: true, ext: '.mp4' };
  }

  if (mime.startsWith('image/') || /\.(?:jpe?g|png|gif|webp|heic|heif|avif|bmp|tiff?)$/.test(lowerExt)) {
    return { mimeType: mime || 'image/jpeg', isVideo: false, ext: lowerExt || '.jpg' };
  }

  throw new Error('Não foi possível ler esse arquivo como vídeo, GIF ou foto.');
}
