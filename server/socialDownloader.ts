import { execFile } from 'node:child_process';
import dns from 'node:dns';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import {
  assertSafePublicHttpsUrl,
  resolveSafeTempPath,
  validateSocialMediaUrl,
  type SupportedPlatform,
} from './security.ts';

dns.setDefaultResultOrder('ipv4first');

const execFileAsync = promisify(execFile);
const TMP_DIR = path.resolve(process.cwd(), 'tmp');
const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 10000;
const DOWNLOAD_TIMEOUT_MS = 32000;
const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const GOOGLEBOT_UA =
  'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const X_WEB_BEARER =
  'Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const reason = signal.reason;
  if (reason instanceof Error) throw reason;
  throw new Error(typeof reason === 'string' && reason ? reason : 'Download cancelado por tempo limite.');
}

function combineAbortSignals(external?: AbortSignal, timeoutMs?: number): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = timeoutMs
    ? setTimeout(() => controller.abort(new Error('Tempo limite de rede atingido.')), timeoutMs)
    : null;
  const onExternalAbort = () => {
    controller.abort(external?.reason || new Error('Download cancelado por tempo limite.'));
  };
  if (external) {
    if (external.aborted) {
      onExternalAbort();
    } else {
      external.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      external?.removeEventListener('abort', onExternalAbort);
    },
  };
}

export interface DownloadedMedia {
  filePath: string;
  audioFilePath?: string;
  platform: SupportedPlatform;
  mimeType: string;
  isVideo: boolean;
  sourceTitle?: string;
  probed?: {
    isAnimated: boolean;
    hasAudio: boolean;
    durationSec: number;
    videoCodec: string;
  };
}

interface ResolvedMediaCandidate {
  mediaUrl: string;
  audioUrl?: string;
  isVideo: boolean;
  title?: string;
  cookieFilePath?: string;
}

function ensureTmpDir(): void {
  if (!fs.existsSync(TMP_DIR)) {
    fs.mkdirSync(TMP_DIR, { recursive: true });
  }
}

function safeUnlink(filePath?: string | null): void {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // Ignore cleanup errors
  }
}

function getPlatformReferer(platform?: SupportedPlatform): string | undefined {
  if (platform === 'tiktok') return 'https://www.tiktok.com/';
  if (platform === 'x') return 'https://x.com/';
  if (platform === 'instagram') return 'https://www.instagram.com/';
  return undefined;
}

const BARE_URL_EXTRACT_RE =
  /(?:^|[\s<("'\u201C])((?:[a-z0-9-]+\.)?(?:instagram\.com|instagr\.am|ddinstagram\.com|kkinstagram\.com|uuinstagram\.com|vxinstagram\.com|tiktok\.com|vxtiktok\.com|tiktxk\.com|tnktok\.com|x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com|fixupx\.com|fixvx\.com|twittpr\.com|t\.co|twimg\.com|threads\.net|threads\.com|youtube\.com|youtu\.be|facebook\.com|fb\.watch|reddit\.com|redd\.it|v\.redd\.it|kwai\.com|pinterest\.com|pin\.it|vimeo\.com)\/[^\s<>"{}|\\^`[\]]+)/gi;

export function extractFirstSupportedUrl(text: string): string | null {
  const cleanedText = (text || '').replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF\u00AD]/g, '');
  const httpMatches = cleanedText.match(/https?:\/\/[^\s<>"{}|\\^`[\]]+/gi);
  if (httpMatches) {
    for (const rawCandidate of httpMatches) {
      const cleaned = rawCandidate.replace(/[.,;:!?)\]}"'›»]+$/, '');
      const check = validateSocialMediaUrl(cleaned);
      if (check.valid) return check.url.toString();
    }
  }
  const bareMatches = cleanedText.matchAll(BARE_URL_EXTRACT_RE);
  for (const m of bareMatches) {
    if (!m[1]) continue;
    const cleaned = m[1].replace(/[.,;:!?)\]}"'›»]+$/, '');
    const check = validateSocialMediaUrl(cleaned);
    if (check.valid) return check.url.toString();
  }
  return null;
}

function decodeHtmlAndJsonUrl(raw: string): string {
  return raw
    .replace(/\\u0026/gi, '&')
    .replace(/\\u0025/gi, '%')
    .replace(/\\u002F/gi, '/')
    .replace(/\\u003C/gi, '<')
    .replace(/\\u003E/gi, '>')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .trim();
}

function isHlsPlaylistUrl(rawUrl: string): boolean {
  return /\.m3u8(?:\?|$)/i.test(rawUrl) || /format=m3u8|playlist\.m3u8/i.test(rawUrl);
}

function isImageExtensionUrl(rawUrl: string): boolean {
  return /\.(?:jpe?g|png|webp|gif|heic|avif|bmp)(?:\?|$)|\/v\/t15\.5256-10\//i.test(rawUrl);
}

async function curlGetText(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = REQUEST_TIMEOUT_MS,
  cookieOutPath?: string,
  externalSignal?: AbortSignal
): Promise<{ status: number; text: string; location?: string }> {
  throwIfAborted(externalSignal);
  const safeUrl = (await assertSafePublicHttpsUrl(url)).toString();
  const ua = headers['User-Agent'] || headers['user-agent'] || CHROME_UA;
  const args = [
    '-4',
    '-sS',
    '--proto',
    '=https',
    '--max-redirs',
    '0',
    '--connect-timeout',
    '4',
    '--max-time',
    String(Math.max(4, Math.ceil(timeoutMs / 1000))),
    '-A',
    ua,
    '-D',
    '-',
  ];
  if (cookieOutPath) {
    args.push('-c', cookieOutPath);
  }
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === 'user-agent') continue;
    args.push('-H', `${k}: ${v}`);
  }
  args.push(safeUrl);

  const { stdout } = await execFileAsync('curl', args, {
    timeout: timeoutMs + 2000,
    maxBuffer: 10 * 1024 * 1024,
    signal: externalSignal,
  });

  let remaining = stdout;
  let lastHeaderBlock = '';
  for (let i = 0; i < 4; i++) {
    const crlfIdx = remaining.indexOf('\r\n\r\n');
    const lfIdx = remaining.indexOf('\n\n');
    const sepIdx = crlfIdx !== -1 && (lfIdx === -1 || crlfIdx < lfIdx) ? crlfIdx : lfIdx;
    if (sepIdx === -1) break;
    const candidateHeader = remaining.slice(0, sepIdx);
    if (!/^HTTP\/[\d.]+\s+\d+/i.test(candidateHeader)) break;
    lastHeaderBlock = candidateHeader;
    remaining = remaining.slice(sepIdx + (sepIdx === crlfIdx ? 4 : 2));
    if (!/^HTTP\/[\d.]+\s+\d+/i.test(remaining)) break;
  }

  if (!lastHeaderBlock) {
    return { status: 200, text: stdout };
  }
  const statusMatch = lastHeaderBlock.match(/HTTP\/[\d.]+\s+(\d+)/i);
  const locMatch = lastHeaderBlock.match(/^location:\s*(.+)$/im);
  return {
    status: statusMatch ? Number(statusMatch[1]) : 200,
    text: remaining,
    location: locMatch?.[1]?.trim(),
  };
}

async function fetchTextWithTimeout(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = REQUEST_TIMEOUT_MS,
  cookieOutPath?: string,
  externalSignal?: AbortSignal
): Promise<{ status: number; text: string }> {
  throwIfAborted(externalSignal);
  const safeUrl = (await assertSafePublicHttpsUrl(url)).toString();

  if (cookieOutPath) {
    let current = safeUrl;
    for (let hop = 0; hop < 4; hop++) {
      const res = await curlGetText(current, headers, timeoutMs, cookieOutPath, externalSignal);
      if (res.status >= 300 && res.status < 400 && res.location) {
        current = (await assertSafePublicHttpsUrl(new URL(res.location, current).toString())).toString();
        continue;
      }
      return { status: res.status, text: res.text };
    }
  }

  const fetchCapMs = Math.min(timeoutMs, 4800);
  const { signal, cleanup } = combineAbortSignals(externalSignal, fetchCapMs);
  try {
    const res = await fetch(safeUrl, {
      signal,
      redirect: 'manual',
      keepalive: false,
      headers: {
        'User-Agent': CHROME_UA,
        'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
        ...headers,
      },
    });
    const text = await res.text();
    if (text.trim().length > 0 || res.status < 500) {
      return { status: res.status, text };
    }
  } catch (err) {
    if (externalSignal?.aborted) throw err;
  } finally {
    cleanup();
  }

  const curlRes = await curlGetText(safeUrl, headers, timeoutMs, undefined, externalSignal);
  return { status: curlRes.status, text: curlRes.text };
}

async function curlPostText(
  url: string,
  formBody: string,
  headers: Record<string, string> = {},
  timeoutMs = REQUEST_TIMEOUT_MS,
  externalSignal?: AbortSignal
): Promise<{ status: number; text: string }> {
  throwIfAborted(externalSignal);
  const safeUrl = (await assertSafePublicHttpsUrl(url)).toString();
  const ua = headers['User-Agent'] || headers['user-agent'] || CHROME_UA;
  const args = [
    '-4',
    '-sS',
    '--proto',
    '=https',
    '--max-redirs',
    '3',
    '--connect-timeout',
    '4',
    '--max-time',
    String(Math.max(5, Math.ceil(timeoutMs / 1000))),
    '-A',
    ua,
    '-w',
    '\n%{http_code}',
  ];
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === 'user-agent') continue;
    args.push('-H', `${k}: ${v}`);
  }
  args.push('-d', formBody, safeUrl);

  const { stdout } = await execFileAsync('curl', args, {
    timeout: timeoutMs + 2000,
    maxBuffer: 4 * 1024 * 1024,
    signal: externalSignal,
  });

  const lastNl = stdout.lastIndexOf('\n');
  if (lastNl === -1) {
    return { status: 200, text: stdout };
  }
  const code = Number(stdout.slice(lastNl + 1).trim());
  return {
    status: Number.isFinite(code) && code >= 100 ? code : 200,
    text: stdout.slice(0, lastNl),
  };
}

async function postFormWithTimeout(
  url: string,
  fields: Record<string, string>,
  headers: Record<string, string> = {},
  timeoutMs = REQUEST_TIMEOUT_MS,
  externalSignal?: AbortSignal
): Promise<{ status: number; text: string }> {
  throwIfAborted(externalSignal);
  const safeUrl = (await assertSafePublicHttpsUrl(url)).toString();
  const formBody = new URLSearchParams(fields).toString();
  const mergedHeaders: Record<string, string> = {
    'User-Agent': CHROME_UA,
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
    ...headers,
  };

  const fetchCapMs = Math.min(timeoutMs, 4800);
  const { signal, cleanup } = combineAbortSignals(externalSignal, fetchCapMs);
  try {
    const res = await fetch(safeUrl, {
      method: 'POST',
      signal,
      redirect: 'follow',
      keepalive: false,
      headers: mergedHeaders,
      body: formBody,
    });
    const text = await res.text();
    if (text.trim().length > 0 && res.status < 500) {
      return { status: res.status, text };
    }
  } catch (err) {
    if (externalSignal?.aborted) throw err;
  } finally {
    cleanup();
  }

  return curlPostText(safeUrl, formBody, mergedHeaders, timeoutMs, externalSignal);
}

function safeParseJsonText(raw: string): unknown {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    throw new Error('A API retornou uma resposta vazia.');
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    throw new Error('A API retornou uma resposta inválida (não-JSON).');
  }
}

async function fetchJsonWithTimeout(
  url: string,
  init?: RequestInit,
  externalSignal?: AbortSignal,
  timeoutMs = REQUEST_TIMEOUT_MS
): Promise<unknown> {
  throwIfAborted(externalSignal);
  const safeUrl = (await assertSafePublicHttpsUrl(url)).toString();
  const mergedHeaders: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (compatible; NeitanStudioBot/1.0)',
    Accept: 'application/json',
    ...(init?.headers && !(init.headers instanceof Headers) && !Array.isArray(init.headers)
      ? (init.headers as Record<string, string>)
      : {}),
  };

  let lastErr: Error | null = null;
  const fetchCapMs = !init?.method || init.method.toUpperCase() === 'GET' ? Math.min(timeoutMs, 4800) : timeoutMs;
  const { signal, cleanup } = combineAbortSignals(externalSignal, fetchCapMs);
  try {
    const res = await fetch(safeUrl, {
      ...init,
      signal,
      keepalive: false,
      headers: mergedHeaders,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const raw = await res.text();
    return safeParseJsonText(raw);
  } catch (err) {
    if (externalSignal?.aborted) throw err;
    lastErr = err instanceof Error ? err : new Error(String(err));
  } finally {
    cleanup();
  }

  if (!init?.method || init.method.toUpperCase() === 'GET') {
    const curlRes = await curlGetText(safeUrl, mergedHeaders, timeoutMs, undefined, externalSignal);
    if (curlRes.status < 200 || curlRes.status >= 300) {
      throw new Error(`HTTP ${curlRes.status}`);
    }
    return safeParseJsonText(curlRes.text);
  }

  throw lastErr || new Error('Falha de rede ao consultar API.');
}

function extractHtmlRedirectUrl(html: string, baseUrl: string): string | null {
  const patterns = [
    /<meta[^>]+http-equiv=["']refresh["'][^>]+content=["'][^"']*url=([^"';\s>]+)/i,
    /<link[^>]+rel=["']canonical["'][^>]+href=["'](https?:\/\/[^"']+)["']/i,
    /<meta[^>]+property=["']og:url["'][^>]+content=["'](https?:\/\/[^"']+)["']/i,
    /location\.replace\(\s*["'](https?:[^"']+)["']\s*\)/i,
    /window\.location(?:\.href)?\s*=\s*["'](https?:[^"']+)["']/i,
    /<title>\s*(https?:\/\/[^<\s]+)\s*<\/title>/i,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m?.[1]) {
      try {
        return new URL(decodeHtmlAndJsonUrl(m[1]), baseUrl).toString();
      } catch {
        // Ignore invalid match
      }
    }
  }
  return null;
}

async function expandSocialRedirects(
  startUrl: URL,
  expectedPlatform?: SupportedPlatform,
  externalSignal?: AbortSignal
): Promise<URL> {
  let current = startUrl;
  for (let hop = 0; hop < 5; hop++) {
    throwIfAborted(externalSignal);
    const checkedInit = validateSocialMediaUrl(current.toString());
    if (checkedInit.valid && checkedInit.url.toString() !== current.toString()) {
      current = checkedInit.url;
    }
    await assertSafePublicHttpsUrl(current.toString());
    const { signal, cleanup } = combineAbortSignals(externalSignal, 4200);
    try {
      const res = await fetch(current.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal,
        keepalive: false,
        headers: {
          'User-Agent': CHROME_UA,
        },
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) break;
        const resolved = new URL(loc, current.toString()).toString();
        const checked = validateSocialMediaUrl(resolved);
        if (!checked.valid) break;
        // Allow t.co to expand to any platform
        if (expectedPlatform && current.hostname !== 't.co' && checked.platform !== expectedPlatform) {
          break;
        }
        current = checked.url;
        continue;
      }
      if (res.ok && (current.hostname === 't.co' || current.pathname.includes('/share/'))) {
        const html = await res.text().catch(() => '');
        const extracted = extractHtmlRedirectUrl(html, current.toString());
        if (extracted) {
          const checked = validateSocialMediaUrl(extracted);
          if (
            checked.valid &&
            (!expectedPlatform || current.hostname === 't.co' || checked.platform === expectedPlatform)
          ) {
            current = checked.url;
            continue;
          }
        }
      }
      break;
    } catch (err) {
      if (externalSignal?.aborted) throw err;
      try {
        const curlRes = await curlGetText(
          current.toString(),
          { 'User-Agent': CHROME_UA },
          5500,
          undefined,
          externalSignal
        );
        if (curlRes.status >= 300 && curlRes.status < 400 && curlRes.location) {
          const resolved = new URL(curlRes.location, current.toString()).toString();
          const checked = validateSocialMediaUrl(resolved);
          if (!checked.valid) break;
          if (expectedPlatform && current.hostname !== 't.co' && checked.platform !== expectedPlatform) break;
          current = checked.url;
          continue;
        }
        if (curlRes.text && (current.hostname === 't.co' || current.pathname.includes('/share/'))) {
          const extracted = extractHtmlRedirectUrl(curlRes.text, current.toString());
          if (extracted) {
            const checked = validateSocialMediaUrl(extracted);
            if (
              checked.valid &&
              (!expectedPlatform || current.hostname === 't.co' || checked.platform === expectedPlatform)
            ) {
              current = checked.url;
              continue;
            }
          }
        }
      } catch (curlErr) {
        if (externalSignal?.aborted) throw curlErr;
      }
      break;
    } finally {
      cleanup();
    }
  }
  return current;
}

async function downloadHlsToMp4(
  hlsUrl: string,
  platform?: SupportedPlatform,
  externalSignal?: AbortSignal
): Promise<{ filePath: string; contentType: string }> {
  throwIfAborted(externalSignal);
  ensureTmpDir();
  const safeUrl = (await assertSafePublicHttpsUrl(hlsUrl)).toString();
  const outPath = resolveSafeTempPath(
    TMP_DIR,
    `hls_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.mp4`
  );
  const referer = getPlatformReferer(platform);
  const headerLines = [`User-Agent: ${CHROME_UA}`];
  if (referer) headerLines.push(`Referer: ${referer}`);
  const ffHeaders = headerLines.join('\r\n') + '\r\n';

  try {
    try {
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-headers',
          ffHeaders,
          '-i',
          safeUrl,
          '-t',
          '10.5',
          '-c',
          'copy',
          '-bsf:a',
          'aac_adtstoasc',
          outPath,
        ],
        { timeout: 24000, signal: externalSignal }
      );
    } catch {
      if (externalSignal?.aborted) throw new Error('Download cancelado.');
      safeUnlink(outPath);
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-headers',
          ffHeaders,
          '-i',
          safeUrl,
          '-t',
          '10.5',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-crf',
          '22',
          '-c:a',
          'aac',
          outPath,
        ],
        { timeout: 28000, signal: externalSignal }
      );
    }

    if (!fs.existsSync(outPath) || fs.statSync(outPath).size < 1024) {
      throw new Error('Stream de vídeo veio vazio.');
    }
    return { filePath: outPath, contentType: 'video/mp4' };
  } catch (err) {
    safeUnlink(outPath);
    throw err;
  }
}

async function curlStreamToFile(
  mediaUrl: string,
  ext: string,
  maxBytes: number,
  headers: Record<string, string>,
  cookieFilePath?: string,
  externalSignal?: AbortSignal
): Promise<{ filePath: string; contentType: string }> {
  throwIfAborted(externalSignal);
  const safeInitialUrl = (await assertSafePublicHttpsUrl(mediaUrl)).toString();
  const outPath = resolveSafeTempPath(
    TMP_DIR,
    `dl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`
  );
  const args = [
    '-4',
    '-fsSL',
    '--proto',
    '=https',
    '--max-redirs',
    '4',
    '--connect-timeout',
    '6',
    '--max-time',
    '24',
    '--max-filesize',
    String(maxBytes),
    '-A',
    headers['User-Agent'] || CHROME_UA,
    '-w',
    '%{content_type}',
    '-o',
    outPath,
  ];
  if (cookieFilePath && fs.existsSync(cookieFilePath)) {
    args.push('-b', cookieFilePath);
  }
  if (headers.Referer) {
    args.push('-e', headers.Referer);
  }
  args.push(safeInitialUrl);

  try {
    const { stdout } = await execFileAsync('curl', args, { timeout: 28000, signal: externalSignal });
    if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
      throw new Error('O arquivo baixado veio vazio.');
    }
    const contentType = (stdout || '').trim() || (ext === '.jpg' ? 'image/jpeg' : 'video/mp4');
    if (contentType.includes('mpegurl') || contentType.includes('m3u8')) {
      safeUnlink(outPath);
      return await downloadHlsToMp4(safeInitialUrl, undefined, externalSignal);
    }
    if (contentType.includes('text/html') || contentType.includes('application/json')) {
      throw new Error('O link não retornou um arquivo de vídeo ou imagem direto.');
    }
    const fd = fs.openSync(outPath, 'r');
    const headBuf = Buffer.alloc(256);
    const headBytes = fs.readSync(fd, headBuf, 0, 256, 0);
    fs.closeSync(fd);
    const headStr = headBuf.subarray(0, headBytes).toString('utf8').trimStart().toLowerCase();
    if (headStr.startsWith('#extm3u')) {
      safeUnlink(outPath);
      return await downloadHlsToMp4(safeInitialUrl, undefined, externalSignal);
    }
    if (
      headStr.startsWith('<!doctype') ||
      headStr.startsWith('<html') ||
      headStr.startsWith('{"error') ||
      headStr.startsWith('{"message') ||
      headStr.startsWith('{"code"')
    ) {
      throw new Error('O link não retornou um arquivo de vídeo ou imagem direto.');
    }
    return { filePath: outPath, contentType };
  } catch (err) {
    safeUnlink(outPath);
    if (externalSignal?.aborted) throw err;
    const rawMsg = (err as Error)?.message || '';
    const code = (err as { code?: number })?.code;
    if (code === 63 || /max-filesize|Maximum file size/i.test(rawMsg)) {
      const maxMb = Math.round(maxBytes / (1024 * 1024));
      throw new Error(`Arquivo muito grande para o limite configurado (máx ${maxMb} MB).`);
    }
    if (rawMsg.includes('Command failed: curl')) {
      throw new Error('Não foi possível baixar essa mídia do servidor de origem.');
    }
    throw err;
  }
}

async function streamMediaToFile(
  mediaUrl: string,
  ext: string,
  maxBytes = MAX_DOWNLOAD_BYTES,
  platform?: SupportedPlatform,
  cookieFilePath?: string,
  externalSignal?: AbortSignal
): Promise<{ filePath: string; contentType: string }> {
  throwIfAborted(externalSignal);
  ensureTmpDir();
  const initialValidated = (await assertSafePublicHttpsUrl(mediaUrl)).toString();

  if (isHlsPlaylistUrl(initialValidated)) {
    return downloadHlsToMp4(initialValidated, platform, externalSignal);
  }

  const platformReferer = getPlatformReferer(platform);
  const maxMb = Math.round(maxBytes / (1024 * 1024));

  if (cookieFilePath && fs.existsSync(cookieFilePath)) {
    return curlStreamToFile(
      initialValidated,
      ext,
      maxBytes,
      {
        'User-Agent': CHROME_UA,
        ...(platformReferer ? { Referer: platformReferer } : {}),
      },
      cookieFilePath,
      externalSignal
    );
  }

  const primaryHeaders: Record<string, string> = {
    'User-Agent': CHROME_UA,
    Accept: '*/*',
    ...(platformReferer ? { Referer: platformReferer } : {}),
  };

  let lastError: unknown = null;
  let currentUrl = initialValidated;
  const { signal, cleanup } = combineAbortSignals(externalSignal, DOWNLOAD_TIMEOUT_MS);
  let outPath: string | null = null;

  try {
    let res: Response | null = null;
    for (let hop = 0; hop < 4; hop++) {
      const headerCtrl = new AbortController();
      const headerTimer = setTimeout(
        () => headerCtrl.abort(new Error('Tempo limite ao aguardar resposta do servidor de mídia.')),
        6000
      );
      const onOuterAbort = () => headerCtrl.abort(signal.reason);
      signal.addEventListener('abort', onOuterAbort, { once: true });
      try {
        res = await fetch(currentUrl, {
          signal: headerCtrl.signal,
          redirect: 'manual',
          keepalive: false,
          headers: primaryHeaders,
        });
      } finally {
        clearTimeout(headerTimer);
        signal.removeEventListener('abort', onOuterAbort);
      }
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) break;
        const resolvedNext = new URL(loc, currentUrl).toString();
        currentUrl = (await assertSafePublicHttpsUrl(resolvedNext)).toString();
        continue;
      }
      break;
    }

    if (res && res.ok && res.body) {
      const contentLength = Number(res.headers.get('content-length') || 0);
      if (contentLength > maxBytes) {
        throw new Error(`Arquivo muito grande para o limite configurado (máx ${maxMb} MB).`);
      }

      const contentType = res.headers.get('content-type') || 'video/mp4';
      if (contentType.includes('mpegurl') || contentType.includes('m3u8')) {
        return await downloadHlsToMp4(currentUrl, platform, externalSignal);
      }
      if (contentType.includes('text/html') || contentType.includes('application/json')) {
        throw new Error('O link não retornou um arquivo de vídeo ou imagem direto.');
      }

      const urlExtMatch = currentUrl.split('?')[0].match(/\.(mp4|mov|webm|mkv|avi|gif|png|webp|jpe?g|heic|avif)$/i);
      const inferredExt = contentType.includes('image/gif')
        ? '.gif'
        : contentType.includes('image/png')
          ? '.png'
          : contentType.includes('image/webp')
            ? '.webp'
            : contentType.includes('image/jpeg')
              ? '.jpg'
              : contentType.includes('image/heic')
                ? '.heic'
                : contentType.includes('image/avif')
                  ? '.avif'
                  : contentType.includes('video/webm')
                    ? '.webm'
                    : urlExtMatch
                      ? `.${urlExtMatch[1].toLowerCase()}`
                      : ext;

      outPath = resolveSafeTempPath(
        TMP_DIR,
        `dl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${inferredExt}`
      );

      let total = 0;
      const bodyStream = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream);
      bodyStream.on('data', (chunk: Buffer) => {
        total += chunk.byteLength;
        if (total > maxBytes) {
          bodyStream.destroy(new Error(`Mídia excedeu o limite máximo de ${maxMb} MB.`));
        }
      });

      const fileStream = fs.createWriteStream(outPath);
      await pipeline(bodyStream, fileStream);

      if (total === 0) {
        safeUnlink(outPath);
        throw new Error('O arquivo baixado veio vazio.');
      }

      const fd = fs.openSync(outPath, 'r');
      const headBuf = Buffer.alloc(256);
      const headBytes = fs.readSync(fd, headBuf, 0, 256, 0);
      fs.closeSync(fd);
      const headStr = headBuf.subarray(0, headBytes).toString('utf8').trimStart().toLowerCase();
      if (headStr.startsWith('#extm3u')) {
        safeUnlink(outPath);
        return await downloadHlsToMp4(currentUrl, platform, externalSignal);
      }
      if (
        headStr.startsWith('<!doctype') ||
        headStr.startsWith('<html') ||
        headStr.startsWith('{"error') ||
        headStr.startsWith('{"message') ||
        headStr.startsWith('{"code"')
      ) {
        safeUnlink(outPath);
        throw new Error('O link não retornou um arquivo de vídeo ou imagem direto.');
      }

      return { filePath: outPath, contentType };
    }

    lastError = new Error(`Falha ao baixar mídia (HTTP ${res?.status ?? 0}).`);
  } catch (err) {
    safeUnlink(outPath);
    if (externalSignal?.aborted) throw err;
    lastError = err;
    const msg = (err as Error).message || '';
    if (msg.includes('limite máximo') || msg.includes('não retornou')) {
      throw err;
    }
  } finally {
    cleanup();
  }

  try {
    throwIfAborted(externalSignal);
    return await curlStreamToFile(
      currentUrl,
      ext,
      maxBytes,
      { 'User-Agent': CHROME_UA, Accept: '*/*' },
      cookieFilePath,
      externalSignal
    );
  } catch (curlErr) {
    lastError = curlErr;
  }

  throw lastError instanceof Error ? lastError : new Error('Não foi possível baixar essa mídia.');
}

/**
 * Shared streaming race helper: executes all resolvers in parallel and tries downloading candidates
 * immediately as each resolver resolves. Returns the first valid DownloadedMedia.
 */
async function raceResolversAndDownload(
  resolvers: Array<Promise<ResolvedMediaCandidate[]>>,
  platform: SupportedPlatform,
  requireVideo: boolean,
  tryDownloadCandidate: (cand: ResolvedMediaCandidate, candSignal?: AbortSignal) => Promise<DownloadedMedia | null>,
  externalSignal?: AbortSignal
): Promise<{ hit: DownloadedMedia | null; sawImageOnly: boolean }> {
  const seen = new Set<string>();
  const pendingCandidates: ResolvedMediaCandidate[] = [];
  let activeDownloads = 0;
  let winner: DownloadedMedia | null = null;
  let sawImageOnly = false;
  const raceController = new AbortController();

  const onExternalAbortForRace = () => {
    raceController.abort(externalSignal?.reason || new Error('Download cancelado por tempo limite.'));
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbortForRace();
    } else {
      externalSignal.addEventListener('abort', onExternalAbortForRace, { once: true });
    }
  }

  const hit = await new Promise<DownloadedMedia | null>((resolve) => {
    let settled = false;
    let remainingResolvers = resolvers.length;

    const finish = (result: DownloadedMedia | null) => {
      if (settled) return;
      settled = true;
      externalSignal?.removeEventListener('abort', onExternalAbortForRace);
      if (result) {
        raceController.abort(new Error('Candidato vencedor já encontrado.'));
      }
      resolve(result);
    };

    const maybeFinish = () => {
      if (!settled && remainingResolvers === 0 && pendingCandidates.length === 0 && activeDownloads === 0) {
        finish(winner);
      }
    };

    const pumpDownloads = () => {
      while (!settled && !externalSignal?.aborted && activeDownloads < 2 && pendingCandidates.length > 0) {
        const cand = pendingCandidates.shift()!;
        activeDownloads += 1;
        tryDownloadCandidate(cand, raceController.signal)
          .catch(() => null)
          .then((downloaded) => {
            activeDownloads -= 1;
            if (downloaded) {
              if (!settled) {
                winner = downloaded;
                finish(downloaded);
                return;
              }
              safeUnlink(downloaded.filePath);
              safeUnlink(downloaded.audioFilePath);
              return;
            }
            pumpDownloads();
            maybeFinish();
          });
      }
    };

    if (remainingResolvers === 0) {
      finish(null);
      return;
    }

    if (externalSignal?.aborted) {
      finish(null);
      return;
    }

    for (const p of resolvers) {
      p.then((list) => {
        if (settled || !Array.isArray(list)) return;
        for (const cand of list) {
          if (!cand?.mediaUrl) continue;
          if (!cand.isVideo) {
            sawImageOnly = true;
            if (requireVideo) continue;
          }
          if (seen.has(cand.mediaUrl)) continue;
          seen.add(cand.mediaUrl);
          pendingCandidates.push(cand);
        }
        pumpDownloads();
      }).finally(() => {
        remainingResolvers -= 1;
        maybeFinish();
      });
    }
  });

  externalSignal?.removeEventListener('abort', onExternalAbortForRace);
  throwIfAborted(externalSignal);
  return { hit, sawImageOnly };
}

// ==========================================
// X / Twitter Resolver (Multi-source + Guest GraphQL)
// ==========================================

let cachedXGuestToken: { token: string; expiresAt: number } | null = null;

async function getXGuestToken(externalSignal?: AbortSignal, forceRefresh = false): Promise<string | null> {
  if (!forceRefresh && cachedXGuestToken && cachedXGuestToken.expiresAt > Date.now()) {
    return cachedXGuestToken.token;
  }
  try {
    const data = (await fetchJsonWithTimeout(
      'https://api.x.com/1.1/guest/activate.json',
      {
        method: 'POST',
        headers: {
          Authorization: X_WEB_BEARER,
          'User-Agent': CHROME_UA,
        },
      },
      externalSignal,
      5000
    )) as { guest_token?: string };
    if (data?.guest_token) {
      cachedXGuestToken = {
        token: data.guest_token,
        expiresAt: Date.now() + 20 * 60 * 1000,
      };
      return data.guest_token;
    }
  } catch {
    // Ignore guest token failure
  }
  return null;
}

interface XMediaVariant {
  content_type?: string;
  bitrate?: number;
  url?: string;
}

function pickBestXVariants(variants: XMediaVariant[] = []): string[] {
  const mp4s = variants
    .filter((v) => v.url && (v.content_type === 'video/mp4' || /\.mp4(?:\?|$)/i.test(v.url)))
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
  const preferred = mp4s.find((v) => (v.bitrate || 0) <= 2500000);
  const ordered: string[] = [];
  if (preferred?.url) ordered.push(preferred.url);
  for (const v of mp4s) {
    if (v.url && !ordered.includes(v.url)) ordered.push(v.url);
  }
  for (const v of variants) {
    if (v.url && !ordered.includes(v.url)) ordered.push(v.url);
  }
  return ordered;
}

async function resolveXGraphqlCandidates(
  tweetId: string,
  externalSignal?: AbortSignal
): Promise<ResolvedMediaCandidate[]> {
  const token = await getXGuestToken(externalSignal);
  if (!token) return [];

  const vars = encodeURIComponent(
    JSON.stringify({
      tweetId,
      withCommunity: false,
      includePromotedContent: false,
      withVoice: false,
    })
  );
  const feats = encodeURIComponent(
    JSON.stringify({
      creator_subscriptions_tweet_preview_api_enabled: true,
      tweetypie_unmention_optimization_enabled: true,
      responsive_web_edit_tweet_api_enabled: true,
      graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
      view_counts_everywhere_api_enabled: true,
      longform_notetweets_consumption_enabled: true,
      responsive_web_twitter_article_tweet_consumption_enabled: false,
      tweet_awards_web_tipping_enabled: false,
      freedom_of_speech_not_reach_fetch_enabled: true,
      standardized_nudges_misinfo: true,
      tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
      longform_notetweets_rich_text_read_enabled: true,
      longform_notetweets_inline_media_enabled: true,
      responsive_web_graphql_exclude_directive_enabled: true,
      verified_phone_label_enabled: false,
      responsive_web_media_download_video_enabled: false,
      responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
      responsive_web_graphql_timeline_navigation_enabled: true,
      responsive_web_enhance_cards_enabled: false,
    })
  );

  type XLegacyMedia = {
    type?: string;
    media_url_https?: string;
    video_info?: { variants?: XMediaVariant[] };
  };
  type XTweetObj = {
    tweet?: XTweetObj;
    legacy?: {
      full_text?: string;
      extended_entities?: { media?: XLegacyMedia[] };
    };
    quoted_status_result?: { result?: XTweetObj };
  };

  type XGqlResponse = { data?: { tweetResult?: { result?: XTweetObj } } };
  let data: XGqlResponse | null = null;
  try {
    data = (await fetchJsonWithTimeout(
      `https://api.x.com/graphql/0hWvDhmW8YQ-S_ib3azIrw/TweetResultByRestId?variables=${vars}&features=${feats}`,
      {
        headers: {
          Authorization: X_WEB_BEARER,
          'x-guest-token': token,
          'User-Agent': CHROME_UA,
        },
      },
      externalSignal,
      7000
    )) as XGqlResponse;
  } catch (err) {
    if (externalSignal?.aborted) throw err;
    if (/HTTP 403|HTTP 429/.test((err as Error)?.message || '')) {
      cachedXGuestToken = null;
    }
    return [];
  }

  const root = data?.data?.tweetResult?.result;
  const tweetNode = root?.tweet || root;
  const quoteNode = tweetNode?.quoted_status_result?.result?.tweet || tweetNode?.quoted_status_result?.result;
  const title = tweetNode?.legacy?.full_text?.slice(0, 60);

  const out: ResolvedMediaCandidate[] = [];
  const allMedia = [
    ...(tweetNode?.legacy?.extended_entities?.media || []),
    ...(quoteNode?.legacy?.extended_entities?.media || []),
  ];

  for (const m of allMedia) {
    if (m.video_info?.variants?.length) {
      for (const vUrl of pickBestXVariants(m.video_info.variants)) {
        out.push({ mediaUrl: vUrl, isVideo: true, title });
      }
    }
  }
  for (const m of allMedia) {
    if (m.media_url_https && m.type === 'photo') {
      out.push({ mediaUrl: m.media_url_https, isVideo: false, title });
    }
  }
  return out;
}

async function resolveAndDownloadX(
  targetUrl: URL,
  maxBytes: number,
  requireVideo: boolean,
  tryDownload: (cand: ResolvedMediaCandidate, plat: SupportedPlatform, candSignal?: AbortSignal) => Promise<DownloadedMedia | null>,
  externalSignal?: AbortSignal
): Promise<{ hit: DownloadedMedia | null; sawImageOnly: boolean; canonicalUrl: URL }> {
  const statusMatch = targetUrl.pathname.match(/(?:^|\/)(?:status|statuses)\/(\d+)/i);
  const tweetId = statusMatch?.[1];
  const userMatch = targetUrl.pathname.match(/^\/([^/]+)\/(?:status|statuses)\/\d+/i);
  const userSeg = userMatch?.[1] && userMatch[1] !== 'i' ? userMatch[1] : 'i';
  const canonicalPath = tweetId
    ? `${userSeg}/status/${tweetId}`
    : targetUrl.pathname.replace(/^\/+/, '');
  const canonicalUrl = new URL(`https://x.com/${canonicalPath}`);

  const resolvers: Array<Promise<ResolvedMediaCandidate[]>> = [
    // 1. FxTwitter API
    (async () => {
      const fxData = (await fetchJsonWithTimeout(
        `https://api.fxtwitter.com/${canonicalPath}`,
        undefined,
        externalSignal,
        7500
      )) as {
        tweet?: {
          text?: string;
          media?: {
            videos?: Array<{ url?: string; variants?: XMediaVariant[] }>;
            photos?: Array<{ url?: string }>;
            all?: Array<{ type?: string; url?: string; variants?: XMediaVariant[] }>;
            external?: { url?: string };
          };
          quote?: {
            media?: {
              videos?: Array<{ url?: string; variants?: XMediaVariant[] }>;
              photos?: Array<{ url?: string }>;
              all?: Array<{ type?: string; url?: string; variants?: XMediaVariant[] }>;
            };
          };
        };
      };
      const out: ResolvedMediaCandidate[] = [];
      const title = fxData.tweet?.text?.slice(0, 60);
      const sources = [fxData.tweet?.media, fxData.tweet?.quote?.media];
      for (const src of sources) {
        if (!src) continue;
        for (const v of src.videos || []) {
          if (v.variants?.length) {
            for (const u of pickBestXVariants(v.variants)) out.push({ mediaUrl: u, isVideo: true, title });
          }
          if (v.url) out.push({ mediaUrl: v.url, isVideo: true, title });
        }
        for (const a of src.all || []) {
          if (a.type === 'video' || a.type === 'gif') {
            if (a.variants?.length) {
              for (const u of pickBestXVariants(a.variants)) out.push({ mediaUrl: u, isVideo: true, title });
            }
            if (a.url) out.push({ mediaUrl: a.url, isVideo: true, title });
          }
        }
        if (src === fxData.tweet?.media && fxData.tweet?.media?.external?.url) {
          out.push({ mediaUrl: fxData.tweet.media.external.url, isVideo: true, title });
        }
      }
      for (const src of sources) {
        if (!src) continue;
        for (const p of src.photos || []) {
          if (p.url) out.push({ mediaUrl: p.url, isVideo: false, title });
        }
      }
      return out;
    })().catch(() => []),

    // 2. VxTwitter API
    (async () => {
      const data = (await fetchJsonWithTimeout(
        `https://api.vxtwitter.com/${canonicalPath}`,
        undefined,
        externalSignal,
        7500
      )) as {
        media_extended?: Array<{ type?: string; url?: string }>;
        mediaURLs?: string[];
        text?: string;
        qrt?: {
          media_extended?: Array<{ type?: string; url?: string }>;
          mediaURLs?: string[];
        };
      };
      const out: ResolvedMediaCandidate[] = [];
      const title = data.text?.slice(0, 60);
      const extList = [...(data.media_extended || []), ...(data.qrt?.media_extended || [])];
      for (const m of extList) {
        if (m.url && (m.type === 'video' || m.type === 'gif')) {
          out.push({ mediaUrl: m.url, isVideo: true, title });
        }
      }
      for (const u of [...(data.mediaURLs || []), ...(data.qrt?.mediaURLs || [])]) {
        if (u && !isImageExtensionUrl(u)) {
          out.push({ mediaUrl: u, isVideo: true, title });
        }
      }
      for (const m of extList) {
        if (m.url && m.type === 'image') {
          out.push({ mediaUrl: m.url, isVideo: false, title });
        }
      }
      return out;
    })().catch(() => []),

    // 3. FxTwitter HTML OG fallback (handles posts where JSON API is picky or external mirror links)
    (async () => {
      const { text: html } = await fetchTextWithTimeout(
        `https://fxtwitter.com/${canonicalPath}`,
        { 'User-Agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)' },
        6000,
        undefined,
        externalSignal
      );
      return extractGenericMediaFromHtml(html, `https://fxtwitter.com/${canonicalPath}`);
    })().catch(() => []),
  ];

  if (process.env.COBALT_API_URL?.trim()) {
    resolvers.push(
      resolveViaCobalt(canonicalUrl, externalSignal)
        .then((c) => (c ? [c] : []))
        .catch(() => [])
    );
  }

  if (tweetId) {
    // 4. Twitter Syndication API (try token=4 & token=a)
    for (const tok of ['4', 'a']) {
      resolvers.push(
        (async () => {
          const syn = (await fetchJsonWithTimeout(
            `https://cdn.syndication.twimg.com/tweet-result?id=${tweetId}&token=${tok}`,
            undefined,
            externalSignal,
            7500
          )) as {
            text?: string;
            mediaDetails?: Array<{
              type?: string;
              media_url_https?: string;
              video_info?: { variants?: XMediaVariant[] };
            }>;
            quoted_tweet?: {
              mediaDetails?: Array<{
                type?: string;
                media_url_https?: string;
                video_info?: { variants?: XMediaVariant[] };
              }>;
            };
          };
          const out: ResolvedMediaCandidate[] = [];
          const title = syn.text?.slice(0, 60);
          const detailsList = [
            ...(syn.mediaDetails || []),
            ...(syn.quoted_tweet?.mediaDetails || []),
          ];
          for (const d of detailsList) {
            if (d.video_info?.variants?.length) {
              for (const u of pickBestXVariants(d.video_info.variants)) {
                out.push({ mediaUrl: u, isVideo: true, title });
              }
            }
          }
          for (const d of detailsList) {
            if (d.media_url_https) {
              out.push({ mediaUrl: d.media_url_https, isVideo: false, title });
            }
          }
          return out;
        })().catch(() => [])
      );
    }

    // 5. X Official Guest Token GraphQL
    resolvers.push(resolveXGraphqlCandidates(tweetId, externalSignal).catch(() => []));
  }

  const res = await raceResolversAndDownload(
    resolvers,
    'x',
    requireVideo,
    (cand, candSignal) => tryDownload(cand, 'x', candSignal),
    externalSignal
  );
  return { ...res, canonicalUrl };
}

// ==========================================
// TikTok Resolver
// ==========================================

let tikwmChain: Promise<unknown> = Promise.resolve();
let lastTikwmRequestAt = 0;

async function withTikwmThrottle<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  throwIfAborted(signal);
  const run = tikwmChain.then(async () => {
    throwIfAborted(signal);
    const elapsed = Date.now() - lastTikwmRequestAt;
    if (elapsed < 1150) {
      await new Promise((r) => setTimeout(r, 1150 - elapsed));
    }
    throwIfAborted(signal);
    lastTikwmRequestAt = Date.now();
    return task();
  });
  tikwmChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function verifyDownloadedMediaWithFfprobe(
  filePath: string,
  externalSignal?: AbortSignal
): Promise<{
  playable: boolean;
  hasAnimation: boolean;
  hasAudio: boolean;
  durationSec: number;
  videoCodec: string;
}> {
  try {
    if (!fs.existsSync(filePath) || fs.statSync(filePath).size < 64) {
      return { playable: false, hasAnimation: false, hasAudio: false, durationSec: 0, videoCodec: '' };
    }
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { timeout: 6000, signal: externalSignal }
    );
    const parsed = JSON.parse((stdout || '').trim()) as {
      format?: { format_name?: string; duration?: string };
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        width?: number;
        height?: number;
        nb_frames?: string;
        duration?: string;
      }>;
    };
    const streams = parsed?.streams || [];
    const videoStream = streams.find((s) => s.codec_type === 'video');
    if (!videoStream) {
      return { playable: false, hasAnimation: false, hasAudio: false, durationSec: 0, videoCodec: '' };
    }
    const fmtName = (parsed.format?.format_name || '').toLowerCase();
    if (/^(mp3|flac|aac|wav|opus)$/.test(fmtName)) {
      return { playable: false, hasAnimation: false, hasAudio: false, durationSec: 0, videoCodec: '' };
    }
    const width = Number(videoStream.width || 0);
    const height = Number(videoStream.height || 0);
    if (width <= 0 || height <= 0) {
      return { playable: false, hasAnimation: false, hasAudio: false, durationSec: 0, videoCodec: '' };
    }
    const audioStream = streams.find((s) => s.codec_type === 'audio');
    const duration = Math.max(0, Number(parsed.format?.duration || videoStream.duration || 0));
    const frames = Number(videoStream.nb_frames || 0);
    const codec = (videoStream.codec_name || '').toLowerCase();
    const maybeStatic = ['png', 'mjpeg', 'bmp', 'tiff', 'webp', 'hevc', 'av1'].includes(codec);
    const hasAnimation = Boolean(
      duration > 0.25 || frames > 1 || Boolean(audioStream) || (!maybeStatic && Boolean(codec))
    );
    return {
      playable: true,
      hasAnimation,
      hasAudio: Boolean(audioStream),
      durationSec: duration,
      videoCodec: codec,
    };
  } catch (err) {
    if (externalSignal?.aborted) throw err;
    return { playable: false, hasAnimation: false, hasAudio: false, durationSec: 0, videoCodec: '' };
  }
}

async function resolveTikTokCandidates(
  url: URL,
  externalSignal?: AbortSignal,
  skipTikwm = false
): Promise<{ candidates: ResolvedMediaCandidate[]; canonicalUrl: URL }> {
  let targetUrl = url;
  if (/^(?:vxtiktok|tiktxk|tnktok|tfxktok)\.com$/i.test(url.hostname.replace(/^www\./, ''))) {
    targetUrl = new URL(`https://www.tiktok.com${url.pathname}${url.search}`);
  }
  if (
    targetUrl.hostname === 'vt.tiktok.com' ||
    targetUrl.hostname === 'vm.tiktok.com' ||
    targetUrl.hostname.startsWith('vt.') ||
    targetUrl.hostname.startsWith('vm.') ||
    targetUrl.pathname.startsWith('/t/')
  ) {
    targetUrl = await expandSocialRedirects(targetUrl, 'tiktok', externalSignal);
  }

  const endpoint = `https://www.tikwm.com/api/?url=${encodeURIComponent(targetUrl.toString())}&hd=1`;
  const candidates: ResolvedMediaCandidate[] = [];
  const seen = new Set<string>();
  const addCandidate = (cand: ResolvedMediaCandidate) => {
    if (!cand.mediaUrl || seen.has(cand.mediaUrl)) return;
    seen.add(cand.mediaUrl);
    candidates.push(cand);
  };

  if (!skipTikwm) {
    for (let attempt = 0; attempt < 2; attempt++) {
      throwIfAborted(externalSignal);
      try {
        const data = (await withTikwmThrottle(
          () => fetchJsonWithTimeout(endpoint, undefined, externalSignal, 13000),
          externalSignal
        )) as {
          code?: number;
          msg?: string;
          data?: {
            play?: string;
            wmplay?: string;
            hdplay?: string;
            images?: string[];
            title?: string;
          };
        };

        if (data.code === 0 && data.data) {
          const rawOrdered = [data.data.hdplay, data.data.play, data.data.wmplay];
          const vidUrls = rawOrdered.filter(
            (u): u is string =>
              typeof u === 'string' && u.length > 0 && !/\.(?:mp3|m4a|aac|ogg)(?:\?|$)/i.test(u)
          );
          for (const rawVideo of vidUrls) {
            if (data.data.images?.length && rawVideo.includes('/music/')) continue;
            const absoluteVideo = rawVideo.startsWith('/') ? `https://www.tikwm.com${rawVideo}` : rawVideo;
            addCandidate({ mediaUrl: absoluteVideo, isVideo: true, title: data.data.title?.slice(0, 60) });
          }
          for (const img of data.data.images || []) {
            addCandidate({ mediaUrl: img, isVideo: false, title: data.data.title?.slice(0, 60) });
          }
          if (candidates.length > 0) {
            return { candidates, canonicalUrl: targetUrl };
          }
        }

        if (attempt === 0 && data.msg?.toLowerCase().includes('limit')) {
          await new Promise((r) => setTimeout(r, 1200));
          continue;
        }
        break;
      } catch (err) {
        if (externalSignal?.aborted) throw err;
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 500));
          continue;
        }
      }
    }
  }

  if (process.env.COBALT_API_URL?.trim()) {
    try {
      const cobalt = await resolveViaCobalt(targetUrl, externalSignal);
      if (cobalt?.mediaUrl) addCandidate(cobalt);
    } catch (err) {
      if (externalSignal?.aborted) throw err;
    }
  }

  try {
    const snapSaveTt = await resolveViaSnapSaveApp(targetUrl, true, externalSignal);
    for (const c of snapSaveTt) addCandidate(c);
  } catch (err) {
    if (externalSignal?.aborted) throw err;
  }

  throwIfAborted(externalSignal);
  ensureTmpDir();
  const cookieJarPath = resolveSafeTempPath(
    TMP_DIR,
    `tt_ck_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.txt`
  );
  let usedCookieJar = false;
  try {
    const { text: html } = await fetchTextWithTimeout(
      targetUrl.toString(),
      {
        Accept: 'text/html,application/xhtml+xml,*/*',
      },
      9000,
      cookieJarPath,
      externalSignal
    );
    const matches = [
      ...html.matchAll(/"playAddr":"(https:[^"]+)"/g),
      ...html.matchAll(/"downloadAddr":"(https:[^"]+)"/g),
    ];
    for (const m of matches) {
      if (m[1]) {
        usedCookieJar = true;
        addCandidate({
          mediaUrl: decodeHtmlAndJsonUrl(m[1]),
          isVideo: true,
          cookieFilePath: cookieJarPath,
        });
      }
    }
  } catch (err) {
    if (externalSignal?.aborted) {
      safeUnlink(cookieJarPath);
      throw err;
    }
  }
  if (!usedCookieJar) {
    safeUnlink(cookieJarPath);
  }

  return { candidates, canonicalUrl: targetUrl };
}

// ==========================================
// Shared Cobalt, yt-dlp & Generic HTML Resolvers
// ==========================================

async function resolveViaCobalt(
  url: URL,
  externalSignal?: AbortSignal
): Promise<ResolvedMediaCandidate | null> {
  const cobaltBase = process.env.COBALT_API_URL?.trim();
  if (!cobaltBase) return null;

  const endpoint = `${cobaltBase.replace(/\/+$/, '')}/`;
  const data = (await fetchJsonWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        url: url.toString(),
        videoQuality: '720',
        filenameStyle: 'basic',
      }),
    },
    externalSignal,
    9000
  )) as { status?: string; url?: string; picker?: Array<{ type: string; url: string }> };

  if (data.url) {
    return { mediaUrl: data.url, isVideo: true };
  }
  if (data.picker?.[0]?.url) {
    return { mediaUrl: data.picker[0].url, isVideo: data.picker[0].type !== 'photo' };
  }
  return null;
}

function isBlockedAdOrWrapperUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    return (
      host === 'kkclip.com' ||
      host.endsWith('.kkclip.com') ||
      host === 'effectivegatecpm.com' ||
      host.endsWith('.effectivegatecpm.com') ||
      host === 'play.google.com' ||
      host === 'i.ibb.co' ||
      host === 'ibb.co' ||
      host === 'snapinsta.im' ||
      host === 'snapsave.app'
    );
  } catch {
    return true;
  }
}

function decodeSnapSaveObfuscation(body: string): string | null {
  const m = body.match(/\("([^"]+)",\s*\d+,\s*"([^"]+)",\s*(\d+),\s*(\d+),\s*\d+\)/);
  if (!m) return null;
  const [, h, n, tStr, eStr] = m;
  const t = Number(tStr);
  const e = Number(eStr);
  if (!Number.isFinite(t) || !Number.isFinite(e) || e < 2 || e > 64 || n.length <= e) {
    return null;
  }
  const delimiter = n[e];
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ+/'.slice(0, e);
  let rawLatin1 = '';
  for (let i = 0; i < h.length; i++) {
    let segment = '';
    while (i < h.length && h[i] !== delimiter) {
      segment += h[i];
      i += 1;
    }
    if (!segment) continue;
    for (let j = 0; j < n.length; j++) {
      segment = segment.split(n[j]).join(String(j));
    }
    let val = 0;
    for (let k = 0; k < segment.length; k++) {
      const idx = alphabet.indexOf(segment[segment.length - 1 - k]);
      if (idx !== -1) {
        val += idx * Math.pow(e, k);
      }
    }
    const charCode = val - t;
    if (charCode >= 0 && charCode <= 255) {
      rawLatin1 += String.fromCharCode(charCode);
    }
  }
  return Buffer.from(rawLatin1, 'latin1').toString('utf8');
}

function parseRapidCdnTokenMeta(rawUrl: string): { isVideo?: boolean } {
  try {
    const u = new URL(rawUrl);
    const token = u.searchParams.get('token');
    if (!token) return {};
    const parts = token.split('.');
    if (parts.length < 2) return {};
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      filename?: string;
      url?: string;
    };
    const hint = `${payload.filename || ''} ${payload.url || ''}`.toLowerCase();
    if (/\.mp4\b|\/o1\/v\/|video/.test(hint)) return { isVideo: true };
    if (/\.(?:jpe?g|png|webp)\b/.test(hint)) return { isVideo: false };
  } catch {
    // Ignore malformed JWT token
  }
  return {};
}

async function resolveViaSnapSaveApp(
  targetUrl: URL,
  allowImageFallback: boolean,
  externalSignal?: AbortSignal
): Promise<ResolvedMediaCandidate[]> {
  throwIfAborted(externalSignal);
  try {
    const { status, text } = await postFormWithTimeout(
      'https://snapsave.app/action.php?lang=en',
      { url: targetUrl.toString() },
      {
        Origin: 'https://snapsave.app',
        Referer: 'https://snapsave.app/',
      },
      8500,
      externalSignal
    );
    if (status < 200 || status >= 400 || !text) return [];
    const decoded = decodeSnapSaveObfuscation(text);
    if (!decoded) return [];

    const outScored: Array<{ cand: ResolvedMediaCandidate; score: number }> = [];
    const seen = new Set<string>();
    const items = decoded.split(/class=\\?"download-items\\?"/i).slice(1);
    const blocks = items.length > 0 ? items : [decoded];

    for (const block of blocks) {
      const cleanBlock = block.replace(/\\"/g, '"').replace(/\\\//g, '/').replace(/&amp;/g, '&');
      const blockHasVideoIcon = /icon-dlvideo|Download video/i.test(cleanBlock);
      for (const m of cleanBlock.matchAll(/<a[^>]+href=["'](https:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
        const href = (m[1] || '').trim();
        const label = (m[2] || '').replace(/<[^>]+>/g, '').trim();
        if (!href || seen.has(href) || isBlockedAdOrWrapperUrl(href)) continue;
        if (/Download Audio|mp3/i.test(label)) continue;
        try {
          await assertSafePublicHttpsUrl(href);
        } catch {
          continue;
        }
        const tokenMeta = parseRapidCdnTokenMeta(href);
        const isVideo =
          tokenMeta.isVideo !== undefined
            ? tokenMeta.isVideo
            : blockHasVideoIcon || /video|HD|SD/i.test(label)
              ? !/Download Photo/i.test(label)
              : !isImageExtensionUrl(href);
        if (!isVideo && !allowImageFallback) continue;
        seen.add(href);
        let score = 10;
        if (/\b(?:1080p?|full\s*hd)\b/i.test(label)) score = 40;
        else if (/\b(?:720p?|hd)\b/i.test(label)) score = 30;
        else if (/\bsd\b/i.test(label)) score = 5;
        outScored.push({ cand: { mediaUrl: href, isVideo }, score });
      }
    }
    outScored.sort((a, b) => b.score - a.score);
    return outScored.map((entry) => entry.cand);
  } catch (err) {
    if (externalSignal?.aborted) throw err;
    return [];
  }
}

async function resolveViaSnapInstaIm(
  targetUrl: URL,
  allowImageFallback: boolean,
  externalSignal?: AbortSignal
): Promise<ResolvedMediaCandidate[]> {
  throwIfAborted(externalSignal);
  try {
    const { status, text: html } = await postFormWithTimeout(
      'https://snapinsta.im/process',
      {
        url: targetUrl.toString(),
        scope: 'home',
        locale: 'en',
      },
      {
        Origin: 'https://snapinsta.im',
        Referer: 'https://snapinsta.im/',
      },
      9000,
      externalSignal
    );
    if (status < 200 || status >= 400 || !html) return [];

    const titleMatch = html.match(/<div[^>]+class=["'][^"']*snap-result-summary[^"']*["'][^>]*>\s*<h2[^>]*>([^<]+)<\/h2>/i);
    const title = titleMatch?.[1]?.trim().slice(0, 60);
    const out: ResolvedMediaCandidate[] = [];
    const seen = new Set<string>();

    const pushCandidate = async (raw: string | undefined, isVideo: boolean) => {
      if (!raw) return;
      const clean = decodeHtmlAndJsonUrl(raw);
      if (!clean || !clean.startsWith('https://') || seen.has(clean) || isBlockedAdOrWrapperUrl(clean)) return;
      try {
        await assertSafePublicHttpsUrl(clean);
      } catch {
        return;
      }
      seen.add(clean);
      out.push({ mediaUrl: clean, isVideo, title });
    };

    // 1. Direct progressive MP4 URL (video + audio directly from Meta CDN)
    for (const m of html.matchAll(/data-playback-url=["'](https:\/\/[^"']+)["']/gi)) {
      await pushCandidate(m[1], true);
    }

    // 2. Proxied download buttons (handles cases where direct Meta CDN blocks server IP)
    for (const m of html.matchAll(/<a[^>]+href=["'](https:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      const href = (m[1] || '').trim();
      const label = (m[2] || '').replace(/<[^>]+>/g, '').trim();
      if (/MP3|Audio/i.test(label)) continue;
      if (!/download-media/i.test(m[0]) && !/snapinsta-download/i.test(href)) continue;
      const isImg = isImageExtensionUrl(href) || /Photo|Image|JPG/i.test(label);
      if (isImg && !allowImageFallback) continue;
      await pushCandidate(href, !isImg);
    }

    // 3. Decoded base64 image URLs for photo posts when allowed
    if (allowImageFallback) {
      for (const m of html.matchAll(/https:\/\/instacdn\.beubagah\.com\/\?u=([A-Za-z0-9_-]+)/gi)) {
        try {
          const decoded = Buffer.from(m[1], 'base64url').toString('utf8');
          if (decoded.startsWith('https://')) {
            await pushCandidate(decoded, false);
          }
        } catch {
          // Ignore invalid base64 payload
        }
      }
    }

    return out;
  } catch (err) {
    if (externalSignal?.aborted) throw err;
    return [];
  }
}

let ytDlpAvailableCache: boolean | null = null;

async function hasYtDlpBinary(): Promise<boolean> {
  if (ytDlpAvailableCache !== null) return ytDlpAvailableCache;
  try {
    await execFileAsync('which', ['yt-dlp'], { timeout: 1500 });
    ytDlpAvailableCache = true;
  } catch {
    ytDlpAvailableCache = false;
  }
  return ytDlpAvailableCache;
}

async function resolveViaYtDlp(
  url: URL,
  platform: SupportedPlatform,
  maxMb = 35,
  externalSignal?: AbortSignal,
  requireAudio = false
): Promise<DownloadedMedia | null> {
  throwIfAborted(externalSignal);
  if (!(await hasYtDlpBinary())) {
    return null;
  }
  ensureTmpDir();
  const outTemplate = resolveSafeTempPath(
    TMP_DIR,
    `yt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.mp4`
  );
  try {
    await execFileAsync(
      'yt-dlp',
      [
        '--no-playlist',
        '--no-warnings',
        '--socket-timeout',
        '8',
        '--concurrent-fragments',
        '4',
        '--retries',
        '2',
        '--fragment-retries',
        '2',
        '--max-filesize',
        `${maxMb}M`,
        '-S',
        'res:540,ext:mp4:m4a',
        '-f',
        'best[ext=mp4][acodec!=none][vcodec!=none][height<=720]/best[acodec!=none][vcodec!=none]/bestvideo[height<=720]+bestaudio/best',
        '--merge-output-format',
        'mp4',
        '-o',
        outTemplate,
        url.toString(),
      ],
      { timeout: 30000, signal: externalSignal }
    );
    if (fs.existsSync(outTemplate) && fs.statSync(outTemplate).size > 0) {
      const verified = await verifyDownloadedMediaWithFfprobe(outTemplate, externalSignal);
      if (!verified.playable || (requireAudio && (!verified.hasAnimation || !verified.hasAudio))) {
        safeUnlink(outTemplate);
        return null;
      }
      return {
        filePath: outTemplate,
        platform,
        mimeType: 'video/mp4',
        isVideo: true,
        probed: {
          isAnimated: verified.hasAnimation,
          hasAudio: verified.hasAudio,
          durationSec: verified.durationSec,
          videoCodec: verified.videoCodec,
        },
      };
    }
  } catch (err) {
    safeUnlink(outTemplate);
    if (externalSignal?.aborted) throw err;
  }
  return null;
}

function extractGenericMediaFromHtml(html: string, baseUrl: string): ResolvedMediaCandidate[] {
  const out: ResolvedMediaCandidate[] = [];
  const seen = new Set<string>();
  const add = (raw: string | undefined, isVideo: boolean) => {
    if (!raw) return;
    const decoded = decodeHtmlAndJsonUrl(raw);
    if (!decoded || decoded.startsWith('data:')) return;
    let abs: string;
    try {
      abs = decoded.startsWith('http') ? decoded : new URL(decoded, baseUrl).toString();
    } catch {
      return;
    }
    if (seen.has(abs)) return;
    seen.add(abs);
    out.push({ mediaUrl: abs, isVideo });
  };

  const vidRes = [
    /<meta[^>]+property=["']og:video:secure_url["'][^>]+content=["']([^"']+)["']/gi,
    /<meta[^>]+property=["']og:video:url["'][^>]+content=["']([^"']+)["']/gi,
    /<meta[^>]+property=["']og:video["'][^>]+content=["']([^"']+)["']/gi,
    /<meta[^>]+name=["']twitter:player:stream["'][^>]+content=["']([^"']+)["']/gi,
    /<video[^>]+src=["']([^"']+)["']/gi,
    /<source[^>]+src=["']([^"']+\.(?:mp4|webm|mov|m3u8)[^"']*)["']/gi,
  ];
  for (const re of vidRes) {
    for (const m of html.matchAll(re)) {
      if (m[1] && !isImageExtensionUrl(m[1])) add(m[1], true);
    }
  }

  const imgRes = [
    /<meta[^>]+property=["']og:image:secure_url["'][^>]+content=["']([^"']+)["']/gi,
    /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/gi,
    /<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/gi,
  ];
  for (const re of imgRes) {
    for (const m of html.matchAll(re)) {
      add(m[1], false);
    }
  }
  return out;
}

// ==========================================
// Instagram Resolver (All patterns + Multi-doc_id + Mirrors)
// ==========================================

function extractInstagramMediaFromHtml(
  html: string,
  allowImageFallback: boolean,
  baseUrl = 'https://www.instagram.com'
): ResolvedMediaCandidate[] {
  const decodedDoc = html
    .replace(/\\+"/g, '"')
    .replace(/\\+\//g, '/')
    .replace(/\\+u0026/gi, '&')
    .replace(/\\+u0025/gi, '%')
    .replace(/\\+u002F/gi, '/')
    .replace(/\\+u003C/gi, '<')
    .replace(/\\+u003E/gi, '>')
    .replace(/&amp;/g, '&');

  const out: ResolvedMediaCandidate[] = [];
  const seen = new Set<string>();
  const addCandidate = (cand: ResolvedMediaCandidate) => {
    if (!cand.mediaUrl || seen.has(cand.mediaUrl)) return;
    seen.add(cand.mediaUrl);
    out.push(cand);
  };

  // 1. Parse DASH manifests (<AdaptationSet> aware + <Representation> fallback) preferring highest HD quality
  const parseRepMetric = (attrs: string, name: string): number => {
    const m = attrs.match(new RegExp(`${name}=["'](\\d+)["']`, 'i'));
    return m ? Number(m[1]) || 0 : 0;
  };
  const dashVideoReps: Array<{ url: string; width: number; bandwidth: number }> = [];
  const dashAudioReps: Array<{ url: string; bandwidth: number }> = [];
  const adaptationSets = Array.from(
    decodedDoc.matchAll(/<AdaptationSet([^>]*)>([\s\S]*?)<\/AdaptationSet>/gi)
  );
  for (const setMatch of adaptationSets) {
    const setAttrs = setMatch[1] || '';
    const setBody = setMatch[2] || '';
    const setIsAudio =
      /mimeType=["']audio\//i.test(setAttrs) || /contentType=["']audio["']/i.test(setAttrs);
    const setIsVideo =
      /mimeType=["']video\//i.test(setAttrs) || /contentType=["']video["']/i.test(setAttrs);
    for (const repMatch of setBody.matchAll(
      /<Representation([^>]*)>[\s\S]*?<BaseURL>(https:[^<]+)<\/BaseURL>/gi
    )) {
      const repAttrs = repMatch[1] || '';
      const base = (repMatch[2] || '').trim();
      if (!base) continue;
      const isAudio =
        setIsAudio ||
        /mimeType=["']audio\//i.test(repAttrs) ||
        /codecs=["']mp4a/i.test(repAttrs) ||
        /audioSamplingRate=/i.test(repAttrs);
      const isVideo =
        !isAudio &&
        (setIsVideo ||
          /mimeType=["']video\//i.test(repAttrs) ||
          /codecs=["'](?:avc|hvc|hev|vp0?9|av01)/i.test(repAttrs));
      const bw = parseRepMetric(repAttrs, 'bandwidth');
      const w = parseRepMetric(repAttrs, 'width');
      if (isVideo) {
        dashVideoReps.push({ url: base, width: w, bandwidth: bw });
      } else if (isAudio) {
        dashAudioReps.push({ url: base, bandwidth: bw });
      }
    }
  }

  if (dashVideoReps.length === 0 || dashAudioReps.length === 0) {
    const repMatches = decodedDoc.matchAll(
      /<Representation([^>]*)>[\s\S]*?<BaseURL>(https:[^<]+)<\/BaseURL>/gi
    );
    for (const m of repMatches) {
      const attrs = m[1] || '';
      const base = (m[2] || '').trim();
      if (!base) continue;
      const bw = parseRepMetric(attrs, 'bandwidth');
      const w = parseRepMetric(attrs, 'width');
      const isAudioRep =
        /mimeType=["']audio\//i.test(attrs) ||
        /codecs=["']mp4a/i.test(attrs) ||
        /audioSamplingRate=/i.test(attrs);
      if (!isAudioRep && /mimeType=["']video\//i.test(attrs)) {
        dashVideoReps.push({ url: base, width: w, bandwidth: bw });
      } else if (isAudioRep) {
        dashAudioReps.push({ url: base, bandwidth: bw });
      }
    }
  }

  // Prefer crisp 720p-1080p HD (highest width <= 1280, then highest bandwidth) over low-res 360p previews
  dashVideoReps.sort((a, b) => {
    const aCap = a.width > 0 && a.width <= 1280 ? 1 : 0;
    const bCap = b.width > 0 && b.width <= 1280 ? 1 : 0;
    if (aCap !== bCap) return bCap - aCap;
    if (a.width !== b.width) return b.width - a.width;
    return b.bandwidth - a.bandwidth;
  });
  dashAudioReps.sort((a, b) => b.bandwidth - a.bandwidth);

  const dashVideo = dashVideoReps[0]?.url;
  const dashAudio = dashAudioReps[0]?.url;

  // Prefer DASH paired video+audio before plain video_url when video_url might omit audio
  if (dashVideo && dashAudio) {
    addCandidate({ mediaUrl: dashVideo, audioUrl: dashAudio, isVideo: true });
  }

  const videoPatterns = [
    /"playable_url_quality_hd":"(https:[^"]+)"/g,
    /"video_url":"(https:[^"]+)"/g,
    /"playable_url":"(https:[^"]+)"/g,
    /"video_versions":\[\{[^}]*"url":"(https:[^"]+)"/g,
    /"contentUrl":"(https:[^"]+\.mp4[^"]*)"/g,
    /<meta[^>]+property=["']og:video:secure_url["'][^>]+content=["']([^"']+)["']/gi,
    /<meta[^>]+property=["']og:video["'][^>]+content=["']([^"']+)["']/gi,
    /<meta[^>]+name=["']twitter:player:stream["'][^>]+content=["']([^"']+)["']/gi,
    /<video[^>]+src=["']([^"']+)["']/gi,
  ];

  for (const re of videoPatterns) {
    for (const match of decodedDoc.matchAll(re)) {
      if (!match[1]) continue;
      const decoded = decodeHtmlAndJsonUrl(match[1]);
      if (!decoded || decoded.startsWith('data:')) continue;
      try {
        const abs = decoded.startsWith('http') ? decoded : new URL(decoded, baseUrl).toString();
        if (!isImageExtensionUrl(abs)) {
          addCandidate({ mediaUrl: abs, audioUrl: dashAudio, isVideo: true });
        }
      } catch {
        // Ignore invalid URL match
      }
    }
  }

  if (dashVideo && !dashAudio) {
    addCandidate({ mediaUrl: dashVideo, isVideo: true });
  }

  if (allowImageFallback || out.length === 0) {
    const imgPatterns = [
      /class=["']EmbeddedMediaImage["'][^>]+src=["'](https:[^"']+)["']/gi,
      /"display_url":"(https:[^"]+)"/gi,
      /<meta[^>]+property=["']og:image["'][^>]+content=["'](https:[^"']+)["']/gi,
    ];
    for (const re of imgPatterns) {
      for (const match of decodedDoc.matchAll(re)) {
        if (!match[1]) continue;
        addCandidate({ mediaUrl: decodeHtmlAndJsonUrl(match[1]), isVideo: false });
      }
    }
  }

  return out;
}

function isInstagramWebPageUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    if (
      host === 'instagram.com' ||
      host === 'www.instagram.com' ||
      host === 'm.instagram.com' ||
      host === 'instagr.am'
    ) {
      return true;
    }
    return /\/accounts\/login/i.test(u.pathname);
  } catch {
    return true;
  }
}

async function resolveViaInstagramMirror(
  mirrorHost: string,
  kindPath: 'reel' | 'p',
  shortcode: string,
  isReel: boolean,
  externalSignal?: AbortSignal
): Promise<ResolvedMediaCandidate[]> {
  throwIfAborted(externalSignal);
  const target = `https://${mirrorHost}/${kindPath}/${shortcode}/`;
  await assertSafePublicHttpsUrl(target);
  const { signal, cleanup } = combineAbortSignals(externalSignal, 4500);
  try {
    const res = await fetch(target, {
      redirect: 'manual',
      signal,
      keepalive: false,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
        Accept: 'text/html,application/xhtml+xml,*/*',
      },
    });

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (loc) {
        const resolved = new URL(loc, target).toString();
        if (isInstagramWebPageUrl(resolved) || isBlockedAdOrWrapperUrl(resolved)) return [];
        await assertSafePublicHttpsUrl(resolved);
        if (isReel && isImageExtensionUrl(resolved)) return [];
        const looksLikeVideo =
          !isImageExtensionUrl(resolved) && (isReel || /\.mp4|\/o1\/v\/|video/i.test(resolved));
        return [{ mediaUrl: resolved, isVideo: looksLikeVideo }];
      }
      return [];
    }

    if (!res.ok) return [];
    const ct = res.headers.get('content-type') || '';
    if (ct.startsWith('video/')) {
      return [{ mediaUrl: target, isVideo: true }];
    }
    if (ct.startsWith('image/')) {
      return isReel ? [] : [{ mediaUrl: target, isVideo: false }];
    }

    const html = await res.text();
    const extractedList = extractInstagramMediaFromHtml(html, !isReel, `https://${mirrorHost}`).filter(
      (c) => !isInstagramWebPageUrl(c.mediaUrl) && !isBlockedAdOrWrapperUrl(c.mediaUrl)
    );
    const out: ResolvedMediaCandidate[] = [];
    for (const extracted of extractedList) {
      if (extracted.mediaUrl.includes(mirrorHost)) {
        await assertSafePublicHttpsUrl(extracted.mediaUrl);
        const probe = await fetch(extracted.mediaUrl, {
          redirect: 'manual',
          signal,
          keepalive: false,
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)' },
        }).catch(() => null);
        const redir = probe?.headers.get('location');
        const probeCt = probe?.headers.get('content-type') || '';
        if (isReel && (probeCt.startsWith('image/') || (redir && isImageExtensionUrl(redir)))) {
          continue;
        }
        if (redir) {
          const absRedir = new URL(redir, extracted.mediaUrl).toString();
          if (isInstagramWebPageUrl(absRedir) || isBlockedAdOrWrapperUrl(absRedir)) continue;
          await assertSafePublicHttpsUrl(absRedir);
          out.push({ mediaUrl: absRedir, isVideo: !isImageExtensionUrl(absRedir) });
          continue;
        }
      }
      out.push(extracted);
    }
    return out;
  } catch (err) {
    if (externalSignal?.aborted) throw err;
    return [];
  } finally {
    cleanup();
  }
}

async function resolveAndDownloadInstagramFast(
  targetUrl: URL,
  shortcode: string,
  kindPath: 'reel' | 'p',
  isReel: boolean,
  requireVideo: boolean,
  tryDownloadCandidate: (cand: ResolvedMediaCandidate, candSignal?: AbortSignal) => Promise<DownloadedMedia | null>,
  externalSignal?: AbortSignal
): Promise<{
  hit: DownloadedMedia | null;
  brokenEmbed: boolean;
  sawImageOnly: boolean;
  copyrightMutedAudio: boolean;
  loginBlocked: boolean;
}> {
  let brokenEmbed = false;
  const copyrightMutedAudio = false;
  let loginBlocked = false;

  const inspectIgHtml = (html: string, status: number) => {
    if (status === 401 || status === 403 || status === 429) {
      loginBlocked = true;
    }
    if (/EmbedBrokenMedia|The link to this photo or video may be broken/i.test(html)) {
      brokenEmbed = true;
    }
    if (
      /accounts\/login|login_required|Please wait a few minutes before you try again/i.test(html)
    ) {
      loginBlocked = true;
    }
  };

  const resolvers: Array<Promise<ResolvedMediaCandidate[]>> = [
    resolveViaSnapInstaIm(targetUrl, !isReel, externalSignal).catch(() => []),
    resolveViaSnapSaveApp(targetUrl, !isReel, externalSignal).catch(() => []),
    resolveViaCobalt(targetUrl, externalSignal)
      .then((c) => (c ? [c] : []))
      .catch(() => []),
    (async () => {
      const { status, text: html } = await fetchTextWithTimeout(
        `https://www.instagram.com/p/${shortcode}/embed/captioned/`,
        { 'User-Agent': GOOGLEBOT_UA, Accept: 'text/html' },
        6500,
        undefined,
        externalSignal
      );
      inspectIgHtml(html, status);
      return extractInstagramMediaFromHtml(html, !isReel);
    })().catch(() => []),
    (async () => {
      if (kindPath === 'p') return [];
      const { status, text: html } = await fetchTextWithTimeout(
        `https://www.instagram.com/${kindPath}/${shortcode}/embed/captioned/`,
        { 'User-Agent': CHROME_UA, Accept: 'text/html' },
        6500,
        undefined,
        externalSignal
      );
      inspectIgHtml(html, status);
      return extractInstagramMediaFromHtml(html, !isReel);
    })().catch(() => []),
    resolveViaInstagramMirror('www.kkinstagram.com', kindPath, shortcode, isReel, externalSignal).catch(() => []),
    resolveViaInstagramMirror('www.ddinstagram.com', kindPath, shortcode, isReel, externalSignal).catch(() => []),
    resolveViaInstagramMirror('www.uuinstagram.com', kindPath, shortcode, isReel, externalSignal).catch(() => []),
  ];

  const res = await raceResolversAndDownload(
    resolvers,
    'instagram',
    requireVideo,
    tryDownloadCandidate,
    externalSignal
  );
  return {
    hit: res.hit,
    brokenEmbed,
    sawImageOnly: res.sawImageOnly,
    copyrightMutedAudio,
    loginBlocked,
  };
}

async function resolveAndDownloadInstagramFallbacks(
  shortcode: string,
  kindPath: 'reel' | 'p',
  isReel: boolean,
  requireVideo: boolean,
  tryDownloadCandidate: (cand: ResolvedMediaCandidate, candSignal?: AbortSignal) => Promise<DownloadedMedia | null>,
  externalSignal?: AbortSignal
): Promise<{
  hit: DownloadedMedia | null;
  isPrivateProfile: boolean;
  sawImageOnly: boolean;
  copyrightMutedAudio: boolean;
  loginBlocked: boolean;
}> {
  let isPrivateProfile = false;
  let copyrightMutedAudio = false;
  let loginBlocked = false;
  const gqlVars = encodeURIComponent(JSON.stringify({ shortcode }));
  const gqlUrl = `https://www.instagram.com/graphql/query/?query_hash=b3055c01b4b222b1a47dcaa1b638006e&variables=${gqlVars}`;

  const queryPostGraphql = async (docId: string): Promise<ResolvedMediaCandidate[]> => {
    const formBody = new URLSearchParams({
      variables: JSON.stringify({ shortcode }),
      doc_id: docId,
      lsd: 'AVqbxe3J_YA',
    }).toString();
    const postData = (await fetchJsonWithTimeout(
      'https://www.instagram.com/api/graphql',
      {
        method: 'POST',
        headers: {
          'User-Agent': CHROME_UA,
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-IG-App-ID': '936619743392459',
          'X-FB-LSD': 'AVqbxe3J_YA',
          'X-ASBD-ID': '129477',
          'Sec-Fetch-Site': 'same-origin',
          Referer: `https://www.instagram.com/${kindPath}/${shortcode}/`,
        },
        body: formBody,
      },
      externalSignal,
      7000
    ).catch((err) => {
      if (/HTTP (?:401|403|429)/.test((err as Error)?.message || '')) {
        loginBlocked = true;
      }
      throw err;
    })) as {
      data?: {
        xdt_shortcode_media?: {
          is_video?: boolean;
          has_audio?: boolean;
          video_url?: string;
          video_dash_manifest?: string;
          video_versions?: Array<{ url?: string }>;
          display_url?: string;
          clips_metadata?: {
            music_info?: {
              music_consumption_info?: {
                should_mute_audio?: boolean;
                should_mute_audio_reason?: string;
              };
            };
          };
          owner?: { is_private?: boolean };
          edge_sidecar_to_children?: {
            edges?: Array<{
              node?: {
                is_video?: boolean;
                has_audio?: boolean;
                video_url?: string;
                video_dash_manifest?: string;
                video_versions?: Array<{ url?: string }>;
                display_url?: string;
              };
            }>;
          };
        };
      };
    };

    const found: ResolvedMediaCandidate[] = [];
    const xdt = postData.data?.xdt_shortcode_media;
    if (xdt?.owner?.is_private) {
      isPrivateProfile = true;
    } else if (xdt) {
      if (
        xdt.has_audio === false ||
        xdt.clips_metadata?.music_info?.music_consumption_info?.should_mute_audio === true
      ) {
        copyrightMutedAudio = true;
      }
      if (xdt.video_dash_manifest) {
        found.push(...extractInstagramMediaFromHtml(xdt.video_dash_manifest, false));
      }
      if (xdt.video_url) found.push({ mediaUrl: xdt.video_url, isVideo: true });
      for (const ver of xdt.video_versions || []) {
        if (ver.url) found.push({ mediaUrl: ver.url, isVideo: true });
      }
      for (const edge of xdt.edge_sidecar_to_children?.edges || []) {
        if (edge.node?.has_audio === false) {
          copyrightMutedAudio = true;
        }
        if (edge.node?.video_dash_manifest) {
          found.push(...extractInstagramMediaFromHtml(edge.node.video_dash_manifest, false));
        }
        if (edge.node?.video_url) found.push({ mediaUrl: edge.node.video_url, isVideo: true });
        for (const ver of edge.node?.video_versions || []) {
          if (ver.url) found.push({ mediaUrl: ver.url, isVideo: true });
        }
      }
      if (!isReel) {
        if (xdt.display_url) found.push({ mediaUrl: xdt.display_url, isVideo: false });
        for (const edge of xdt.edge_sidecar_to_children?.edges || []) {
          if (edge.node?.display_url) found.push({ mediaUrl: edge.node.display_url, isVideo: false });
        }
      }
    }
    return found;
  };

  const resolvers: Array<Promise<ResolvedMediaCandidate[]>> = [
    (async () => {
      const { status, text: html } = await fetchTextWithTimeout(
        `https://www.instagram.com/p/${shortcode}/embed/`,
        { 'User-Agent': GOOGLEBOT_UA, Accept: 'text/html' },
        6500,
        undefined,
        externalSignal
      );
      if (status === 401 || status === 403 || status === 429) loginBlocked = true;
      return extractInstagramMediaFromHtml(html, !isReel);
    })().catch(() => []),
    (async () => {
      const { status, text: html } = await fetchTextWithTimeout(
        `https://www.instagram.com/${kindPath}/${shortcode}/`,
        {
          'User-Agent': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
          Accept: 'text/html',
        },
        6500,
        undefined,
        externalSignal
      );
      if (status === 401 || status === 403 || status === 429 || /accounts\/login/i.test(html)) {
        loginBlocked = true;
      }
      return extractInstagramMediaFromHtml(html, !isReel);
    })().catch(() => []),
    (async () => {
      const gqlData = (await fetchJsonWithTimeout(
        gqlUrl,
        {
          headers: {
            'X-IG-App-ID': '936619743392459',
            Referer: `https://www.instagram.com/p/${shortcode}/`,
          },
        },
        externalSignal,
        7000
      ).catch((err) => {
        if (/HTTP (?:401|403|429)/.test((err as Error)?.message || '')) {
          loginBlocked = true;
        }
        throw err;
      })) as {
        data?: {
          shortcode_media?: {
            is_video?: boolean;
            has_audio?: boolean;
            video_url?: string;
            video_dash_manifest?: string;
            display_url?: string;
            owner?: { is_private?: boolean };
            edge_sidecar_to_children?: {
              edges?: Array<{
                node?: {
                  is_video?: boolean;
                  has_audio?: boolean;
                  video_url?: string;
                  video_dash_manifest?: string;
                  display_url?: string;
                };
              }>;
            };
          };
        };
      };

      const found: ResolvedMediaCandidate[] = [];
      const media = gqlData.data?.shortcode_media;
      if (media?.owner?.is_private) {
        isPrivateProfile = true;
      } else if (media) {
        if (media.has_audio === false) {
          copyrightMutedAudio = true;
        }
        if (media.video_dash_manifest) {
          found.push(...extractInstagramMediaFromHtml(media.video_dash_manifest, false));
        }
        if (media.video_url) found.push({ mediaUrl: media.video_url, isVideo: true });
        for (const edge of media.edge_sidecar_to_children?.edges || []) {
          if (edge.node?.has_audio === false) copyrightMutedAudio = true;
          if (edge.node?.video_dash_manifest) {
            found.push(...extractInstagramMediaFromHtml(edge.node.video_dash_manifest, false));
          }
          if (edge.node?.video_url) found.push({ mediaUrl: edge.node.video_url, isVideo: true });
        }
        if (!isReel) {
          if (media.display_url) found.push({ mediaUrl: media.display_url, isVideo: false });
          for (const edge of media.edge_sidecar_to_children?.edges || []) {
            if (edge.node?.display_url) found.push({ mediaUrl: edge.node.display_url, isVideo: false });
          }
        }
      }
      return found;
    })().catch(() => []),
    queryPostGraphql('10015901848480474').catch(() => []),
    queryPostGraphql('8845758582119845').catch(() => []),
  ];

  const res = await raceResolversAndDownload(
    resolvers,
    'instagram',
    requireVideo,
    tryDownloadCandidate,
    externalSignal
  );
  if (isPrivateProfile && !res.hit) {
    throw new Error('Este perfil do Instagram é privado.');
  }
  return {
    hit: res.hit,
    isPrivateProfile,
    sawImageOnly: res.sawImageOnly,
    copyrightMutedAudio,
    loginBlocked,
  };
}

// ==========================================
// Main Unified Entry Point
// ==========================================

export async function downloadSocialMedia(
  rawUrl: string,
  maxDownloadMb = 50,
  requireVideo = false,
  externalSignal?: AbortSignal,
  redirectDepth = 0,
  requireAudio = requireVideo
): Promise<DownloadedMedia> {
  throwIfAborted(externalSignal);
  const check = validateSocialMediaUrl(rawUrl);
  if (!check.valid) {
    throw new Error(check.reason);
  }

  const safeMaxMb = Math.max(5, Math.min(100, Number(maxDownloadMb) || 50));
  const maxBytes = safeMaxMb * 1024 * 1024;
  const { url, platform } = check;
  let sawSilentVideo = false;

  const tryDownloadCandidate = async (
    candidate: ResolvedMediaCandidate,
    candPlatform: SupportedPlatform,
    candSignal?: AbortSignal
  ): Promise<DownloadedMedia | null> => {
    const activeSignal = candSignal || externalSignal;
    throwIfAborted(activeSignal);
    let saved: { filePath: string; contentType: string } | null = null;
    let savedAudio: { filePath: string; contentType: string } | null = null;
    try {
      const [vidRes, audRes] = await Promise.all([
        streamMediaToFile(
          candidate.mediaUrl,
          candidate.isVideo ? '.mp4' : '.jpg',
          maxBytes,
          candPlatform,
          candidate.cookieFilePath,
          activeSignal
        ),
        candidate.audioUrl
          ? streamMediaToFile(
              candidate.audioUrl,
              '.m4a',
              Math.min(maxBytes, 8 * 1024 * 1024),
              candPlatform,
              undefined,
              activeSignal
            ).catch(() => null)
          : Promise.resolve(null),
      ]);
      saved = vidRes;
      savedAudio = audRes;

      const verified = await verifyDownloadedMediaWithFfprobe(saved.filePath, activeSignal);
      if (!verified.playable) {
        safeUnlink(saved.filePath);
        safeUnlink(savedAudio?.filePath);
        return null;
      }

      const downloadedIsImage =
        !verified.hasAnimation && saved.contentType.startsWith('image/') && !saved.contentType.includes('gif');
      if (requireVideo && (!verified.hasAnimation || downloadedIsImage)) {
        safeUnlink(saved.filePath);
        safeUnlink(savedAudio?.filePath);
        return null;
      }

      const candidateHasAudio = verified.hasAudio || Boolean(savedAudio?.filePath);
      if (requireAudio && !candidateHasAudio) {
        sawSilentVideo = true;
        safeUnlink(saved.filePath);
        safeUnlink(savedAudio?.filePath);
        return null;
      }

      return {
        filePath: saved.filePath,
        audioFilePath: savedAudio?.filePath,
        platform: candPlatform,
        mimeType: saved.contentType,
        isVideo: verified.hasAnimation || candidate.isVideo || saved.contentType.startsWith('video/'),
        sourceTitle: candidate.title,
        probed: {
          isAnimated: verified.hasAnimation,
          hasAudio: candidateHasAudio,
          durationSec: verified.durationSec,
          videoCodec: verified.videoCodec,
        },
      };
    } catch (err) {
      safeUnlink(saved?.filePath);
      safeUnlink(savedAudio?.filePath);
      if (externalSignal?.aborted) throw err;
      return null;
    } finally {
      safeUnlink(candidate.cookieFilePath);
    }
  };

  // 1. X / Twitter
  if (platform === 'x') {
    let targetUrl = url;
    if (url.hostname === 't.co' && redirectDepth < 2) {
      targetUrl = await expandSocialRedirects(url, 'x', externalSignal);
      if (targetUrl.hostname === 't.co') {
        throw new Error('Não foi possível abrir esse link encurtado do X.');
      }
      const recheck = validateSocialMediaUrl(targetUrl.toString());
      if (recheck.valid && recheck.platform !== 'x') {
        return downloadSocialMedia(
          targetUrl.toString(),
          maxDownloadMb,
          requireVideo,
          externalSignal,
          redirectDepth + 1,
          requireAudio
        );
      }
    }

    // Direct twimg CDN media URL (video.twimg.com / pbs.twimg.com)
    if (targetUrl.hostname.endsWith('twimg.com')) {
      const isImg = isImageExtensionUrl(targetUrl.toString());
      const hit = await tryDownloadCandidate(
        { mediaUrl: targetUrl.toString(), isVideo: !isImg },
        'x'
      );
      if (hit) return hit;
      if (requireAudio && sawSilentVideo) {
        throw new Error('Proteção de áudio: esse vídeo do X está sem som. Marque "Sem áudio".');
      }
      throw new Error('Não foi possível baixar essa mídia direta do X.');
    }

    const { hit, sawImageOnly, canonicalUrl } = await resolveAndDownloadX(
      targetUrl,
      maxBytes,
      requireVideo,
      tryDownloadCandidate,
      externalSignal
    );
    if (hit) return hit;

    const yt = await resolveViaYtDlp(canonicalUrl, 'x', safeMaxMb, externalSignal, requireAudio);
    if (yt) return yt;

    if (requireVideo && sawImageOnly) {
      throw new Error('Proteção de áudio: esse post do X contém apenas imagem (sem som). Marque "Sem áudio".');
    }
    if (requireAudio && sawSilentVideo) {
      throw new Error('Proteção de áudio: esse vídeo do X não possui áudio (GIF ou mudo). Marque "Sem áudio".');
    }
    throw new Error('Não foi possível baixar essa mídia do X no momento.');
  }

  // 2. TikTok
  if (platform === 'tiktok') {
    if (url.hostname.includes('tiktokcdn') || url.hostname.includes('tiktokv.com')) {
      const isImg = isImageExtensionUrl(url.toString());
      const hit = await tryDownloadCandidate(
        { mediaUrl: url.toString(), isVideo: !isImg },
        'tiktok'
      );
      if (hit) return hit;
      if (requireAudio && sawSilentVideo) {
        throw new Error('Proteção de áudio: esse vídeo do TikTok está sem som. Marque "Sem áudio".');
      }
      throw new Error('Não foi possível baixar essa mídia direta do TikTok.');
    }

    const { candidates, canonicalUrl: canonicalTtUrl } = await resolveTikTokCandidates(url, externalSignal);
    for (const cand of candidates) {
      if (requireVideo && !cand.isVideo) continue;
      const hit = await tryDownloadCandidate(cand, 'tiktok');
      if (hit) return hit;
    }

    // If tikwm CDN URLs failed validation/download, also try Cobalt + TikTok HTML mirrors
    const { candidates: fallbackCandidates } = await resolveTikTokCandidates(canonicalTtUrl, externalSignal, true);
    for (const cand of fallbackCandidates) {
      if (requireVideo && !cand.isVideo) continue;
      const hit = await tryDownloadCandidate(cand, 'tiktok');
      if (hit) return hit;
    }

    const yt = await resolveViaYtDlp(canonicalTtUrl, 'tiktok', safeMaxMb, externalSignal, requireAudio);
    if (yt) return yt;

    if (requireAudio && sawSilentVideo) {
      throw new Error('Proteção de áudio: esse vídeo do TikTok está sem som. Marque "Sem áudio".');
    }
    throw new Error('Não foi possível baixar esse vídeo do TikTok no momento.');
  }

  // 3. Instagram
  if (platform === 'instagram') {
    if (url.hostname.includes('cdninstagram.com')) {
      const isImg = isImageExtensionUrl(url.toString());
      const hit = await tryDownloadCandidate(
        { mediaUrl: url.toString(), isVideo: !isImg },
        'instagram'
      );
      if (hit) return hit;
      if (requireAudio && sawSilentVideo) {
        throw new Error('Proteção de áudio: esse vídeo do Instagram está sem som. Marque "Sem áudio".');
      }
      throw new Error('Não foi possível baixar essa mídia direta do Instagram.');
    }

    let targetUrl = url;
    if (
      url.hostname === 'instagr.am' ||
      url.hostname.endsWith('.instagr.am') ||
      url.pathname.includes('/share/') ||
      url.pathname.startsWith('/accounts/login')
    ) {
      targetUrl = await expandSocialRedirects(url, 'instagram', externalSignal);
    }

    const cleanPath = targetUrl.pathname.replace(/\/+$/, '');
    const shortcodeMatch = cleanPath.match(/\/(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);
    const rawKind = shortcodeMatch?.[1]?.toLowerCase() || 'reel';
    const shortcode = shortcodeMatch?.[2] || '';
    const isReelPath = rawKind === 'reel' || rawKind === 'reels' || rawKind === 'tv';
    const mustBeVideo = requireVideo || isReelPath;
    const kindPath: 'reel' | 'p' = rawKind === 'p' ? 'p' : 'reel';
    const canonicalIgUrl = shortcode
      ? new URL(`https://www.instagram.com/${kindPath}/${shortcode}/`)
      : new URL(`https://www.instagram.com${targetUrl.pathname}${targetUrl.search}`);

    let brokenEmbedDetected = false;
    let sawImageOnly = false;
    let copyrightMutedAudio = false;
    let loginBlocked = false;

    try {
      if (shortcode) {
        const fastResult = await resolveAndDownloadInstagramFast(
          canonicalIgUrl,
          shortcode,
          kindPath,
          mustBeVideo,
          mustBeVideo,
          (cand, candSignal) => tryDownloadCandidate(cand, 'instagram', candSignal),
          externalSignal
        );
        brokenEmbedDetected = fastResult.brokenEmbed;
        if (fastResult.sawImageOnly) sawImageOnly = true;
        if (fastResult.copyrightMutedAudio) copyrightMutedAudio = true;
        if (fastResult.loginBlocked) loginBlocked = true;
        if (fastResult.hit) return fastResult.hit;

        const fallbackResult = await resolveAndDownloadInstagramFallbacks(
          shortcode,
          kindPath,
          mustBeVideo,
          mustBeVideo,
          (cand, candSignal) => tryDownloadCandidate(cand, 'instagram', candSignal),
          externalSignal
        );
        if (fallbackResult.sawImageOnly) sawImageOnly = true;
        if (fallbackResult.copyrightMutedAudio) copyrightMutedAudio = true;
        if (fallbackResult.loginBlocked) loginBlocked = true;
        if (fallbackResult.hit) return fallbackResult.hit;
      } else {
        const webIgRace = await raceResolversAndDownload(
          [
            resolveViaSnapInstaIm(canonicalIgUrl, !mustBeVideo, externalSignal).catch(() => []),
            resolveViaSnapSaveApp(canonicalIgUrl, !mustBeVideo, externalSignal).catch(() => []),
            resolveViaCobalt(canonicalIgUrl, externalSignal)
              .then((c) => (c ? [c] : []))
              .catch(() => []),
          ],
          'instagram',
          mustBeVideo,
          (cand, candSignal) => tryDownloadCandidate(cand, 'instagram', candSignal),
          externalSignal
        );
        if (webIgRace.hit) return webIgRace.hit;
      }
    } catch (err) {
      if (externalSignal?.aborted) throw err;
      const yt = await resolveViaYtDlp(canonicalIgUrl, 'instagram', safeMaxMb, externalSignal, requireAudio);
      if (yt) return yt;
      throw err;
    }

    const yt = await resolveViaYtDlp(canonicalIgUrl, 'instagram', safeMaxMb, externalSignal, requireAudio);
    if (yt) return yt;

    if (requireVideo && sawImageOnly && !sawSilentVideo && !copyrightMutedAudio) {
      throw new Error('Proteção de áudio: esse post do Instagram contém apenas foto (sem som). Marque "Sem áudio".');
    }
    if (requireAudio && (copyrightMutedAudio || sawSilentVideo)) {
      throw new Error(
        'Proteção de áudio (direitos autorais ou vídeo mudo): o Instagram removeu ou silenciou o áudio deste vídeo. Marque "Sem áudio" para gerar a figurinha.'
      );
    }
    if (brokenEmbedDetected) {
      throw new Error('Esse vídeo ou post do Instagram foi removido, é privado ou o link está indisponível.');
    }
    if (loginBlocked) {
      throw new Error(
        'O Instagram bloqueou temporariamente a coleta deste link (exige login ou limite de acesso). Baixe o vídeo e envie pela aba "Do aparelho".'
      );
    }
    throw new Error('Não foi possível baixar essa mídia do Instagram no momento.');
  }

  // 4. General Web / Other Platforms (Direct media URLs, Threads, YouTube, Facebook, Reddit, Kwai, Pinterest, etc.)
  // 4a. Try direct media/HLS stream if the URL itself points to a media file
  const looksDirectMedia =
    isHlsPlaylistUrl(url.toString()) ||
    /\.(?:mp4|mov|webm|mkv|avi|m4v|gif|jpe?g|png|webp|heic|avif)(?:\?|$)/i.test(url.pathname);
  if (looksDirectMedia) {
    let savedDirect: { filePath: string; contentType: string } | null = null;
    try {
      const isImg = isImageExtensionUrl(url.toString());
      savedDirect = await streamMediaToFile(
        url.toString(),
        isImg ? '.jpg' : '.mp4',
        maxBytes,
        'web',
        undefined,
        externalSignal
      );
      const verifiedDirect = await verifyDownloadedMediaWithFfprobe(savedDirect.filePath, externalSignal);
      if (!verifiedDirect.playable) {
        safeUnlink(savedDirect.filePath);
      } else if (requireAudio && (!verifiedDirect.hasAnimation || !verifiedDirect.hasAudio)) {
        sawSilentVideo = verifiedDirect.hasAnimation;
        safeUnlink(savedDirect.filePath);
      } else {
        return {
          filePath: savedDirect.filePath,
          platform: 'web',
          mimeType: savedDirect.contentType,
          isVideo:
            verifiedDirect.hasAnimation ||
            !isImg ||
            savedDirect.contentType.startsWith('video/') ||
            savedDirect.contentType.includes('gif'),
          probed: {
            isAnimated: verifiedDirect.hasAnimation,
            hasAudio: verifiedDirect.hasAudio,
            durationSec: verifiedDirect.durationSec,
            videoCodec: verifiedDirect.videoCodec,
          },
        };
      }
    } catch (err) {
      safeUnlink(savedDirect?.filePath);
      if (externalSignal?.aborted) throw err;
    }
  }

  // 4b. Try Cobalt, SnapSave & OpenGraph/HTML video/image tags in parallel
  const webResolvers: Array<Promise<ResolvedMediaCandidate[]>> = [
    resolveViaSnapSaveApp(url, !requireVideo, externalSignal).catch(() => []),
    resolveViaCobalt(url, externalSignal)
      .then((c) => (c ? [c] : []))
      .catch(() => []),
    (async () => {
      const { text: html } = await fetchTextWithTimeout(
        url.toString(),
        { Accept: 'text/html,application/xhtml+xml,*/*' },
        6500,
        undefined,
        externalSignal
      );
      return extractGenericMediaFromHtml(html, url.toString());
    })().catch(() => []),
  ];

  const webRace = await raceResolversAndDownload(
    webResolvers,
    'web',
    requireVideo,
    (cand, candSignal) => tryDownloadCandidate(cand, 'web', candSignal),
    externalSignal
  );
  if (webRace.hit) return webRace.hit;

  // 4c. Try yt-dlp (handles YouTube/Shorts, Facebook, Reddit, Kwai, Pinterest, Threads, Vimeo, etc.)
  const ytWeb = await resolveViaYtDlp(url, 'web', safeMaxMb, externalSignal, requireAudio);
  if (ytWeb) return ytWeb;

  if (requireVideo && webRace.sawImageOnly) {
    throw new Error('Proteção de áudio: esse link contém apenas imagem (sem som). Marque "Sem áudio".');
  }
  if (requireAudio && sawSilentVideo) {
    throw new Error('Proteção de áudio: esse vídeo está sem faixa de áudio. Marque "Sem áudio".');
  }
  throw new Error('Não foi possível baixar o vídeo ou imagem desse link.');
}
