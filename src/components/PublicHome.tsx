import { useEffect, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from 'react';
import {
  CheckCircle2,
  ClipboardPaste,
  Clock,
  FileImage,
  FileVideo,
  Info,
  Link2,
  Loader2,
  PauseCircle,
  Send,
  Settings,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { fetchPublicJob, submitPublicSticker, submitUploadedSticker } from '../api';
import type { PublicDashboardState, PublicWebJobStatus } from '../types';

interface PublicHomeProps {
  publicState: PublicDashboardState;
  onPublicStateUpdate: (next: PublicDashboardState) => void;
  onOpenAdmin: () => void;
}

type LocalMediaKind = 'video' | 'gif' | 'photo';

const TRACKED_JOB_STORAGE_KEY = 'zapsticker_last_web_job_id';
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const ALLOWED_EXT_RE = /\.(?:mp4|mov|webm|mkv|avi|m4v|3gp|3g2|mpeg|mpg|flv|wmv|ogv|ts|m2ts|gif|jpe?g|png|webp|heic|heif|avif|bmp|tiff?)$/i;
const BLOCKED_AUDIO_ONLY_EXT_RE = /\.(?:mp3|wav|ogg|aac|flac|m4a|opus|pdf|zip|rar|7z|exe|apk|sh|js|ts|html?|json|xml|svg)$/i;
const ALLOWED_MIME_PREFIXES = ['video/', 'image/'];

function validateClientMediaFile(
  file: File
): { valid: true; mediaKind: LocalMediaKind } | { valid: false; reason: string } {
  if (file.size < 32) {
    return { valid: false, reason: 'O arquivo selecionado está vazio ou corrompido.' };
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return { valid: false, reason: 'O arquivo ultrapassa o limite máximo de 50 MB.' };
  }

  const name = (file.name || '').toLowerCase();
  const mime = (file.type || '').toLowerCase();

  if (mime.startsWith('audio/') || mime === 'image/svg+xml' || BLOCKED_AUDIO_ONLY_EXT_RE.test(name)) {
    return {
      valid: false,
      reason: 'Formato não permitido. Escolha um vídeo, GIF ou foto.',
    };
  }

  const hasValidMime = ALLOWED_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix));
  const hasValidExt = ALLOWED_EXT_RE.test(name);
  const isGenericMobileFile = !mime || mime === 'application/octet-stream';

  if (!hasValidMime && !hasValidExt && !isGenericMobileFile) {
    return {
      valid: false,
      reason: 'Selecione um vídeo, GIF ou foto válido.',
    };
  }

  if (mime === 'image/gif' || /\.gif$/i.test(name)) {
    return { valid: true, mediaKind: 'gif' };
  }
  if (
    (mime.startsWith('image/') && !mime.startsWith('video/')) ||
    /\.(?:jpe?g|png|webp|heic|heif|avif|bmp|tiff?)$/i.test(name)
  ) {
    return { valid: true, mediaKind: 'photo' };
  }
  return { valid: true, mediaKind: 'video' };
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getJobProgressPercent(job: PublicWebJobStatus): number {
  if (job.status === 'done') return 100;
  if (job.status === 'error') return 100;
  if (job.status === 'queued') return 15;
  if (job.stage === 'downloading') return 38;
  if (job.stage === 'encoding') return 72;
  if (job.stage === 'sending') return 92;
  return 50;
}

function formatCompactStatus(job: PublicWebJobStatus, channelOnly = false): string {
  const destLabel = channelOnly ? 'canal' : 'grupo';
  if (job.status === 'queued') {
    return `${Math.max(1, job.position)}º na fila — aguardando vez...`;
  }
  if (job.status === 'processing') {
    const retryPrefix =
      job.attempt && job.attempt > 1
        ? `Tentando novamente (${job.attempt}/${job.maxAttempts || 3}) — `
        : '';
    if (job.stage === 'downloading') return `${retryPrefix}Baixando vídeo em alta qualidade...`;
    if (job.stage === 'encoding') {
      return `${retryPrefix}${job.withAudio ? 'Gerando figurinha com áudio...' : 'Gerando figurinha sem áudio...'}`;
    }
    if (job.stage === 'sending') return `${retryPrefix}Enviando no ${destLabel}...`;
    return `${retryPrefix}Processando...`;
  }
  if (job.status === 'done') {
    if (job.processMs && job.processMs > 0) {
      return `Figurinha enviada no ${destLabel} em ${(job.processMs / 1000).toFixed(1)}s!`;
    }
    return `Figurinha enviada no ${destLabel}!`;
  }
  return job.error || 'Não foi possível criar a figurinha.';
}

function formatEtaLabel(job: PublicWebJobStatus, nowMs: number, fallbackWaitSec: number): string | null {
  if (job.status !== 'queued' && job.status !== 'processing') return null;

  let remainingSec = fallbackWaitSec;
  if (job.estimatedReadyAt) {
    const targetMs = new Date(job.estimatedReadyAt).getTime();
    if (!Number.isNaN(targetMs)) {
      remainingSec = Math.ceil((targetMs - nowMs) / 1000);
    }
  } else if (job.estimatedTotalMs) {
    const startedMs = new Date(job.createdAt).getTime();
    if (!Number.isNaN(startedMs)) {
      remainingSec = Math.ceil((startedMs + job.estimatedTotalMs - nowMs) / 1000);
    }
  }

  if (remainingSec <= 2) {
    return 'Quase pronto, finalizando em instantes...';
  }
  return `Vai ficar pronto em ~${remainingSec} segundo${remainingSec === 1 ? '' : 's'}`;
}

export function PublicHome({
  publicState,
  onPublicStateUpdate,
  onOpenAdmin,
}: PublicHomeProps) {
  const [inputMode, setInputMode] = useState<'link' | 'file'>('link');
  const [url, setUrl] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [selectedMediaKind, setSelectedMediaKind] = useState<LocalMediaKind | null>(null);
  const [audioRestrictionNote, setAudioRestrictionNote] = useState<string | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [withAudio, setWithAudio] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [trackedJobId, setTrackedJobId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(TRACKED_JOB_STORAGE_KEY);
    } catch {
      return null;
    }
  });
  const [trackedJob, setTrackedJob] = useState<PublicWebJobStatus | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const submittingRef = useRef(false);
  const recentSubmissionsRef = useRef<Map<string, number>>(new Map());
  const trackedJobSignatureRef = useRef<string | null>(null);
  const autoDisabledAudioRef = useRef(false);

  const selectedHasNoAudio = selectedMediaKind === 'photo' || selectedMediaKind === 'gif';

  useEffect(() => {
    if (!trackedJobId) {
      setTrackedJob(null);
      return;
    }
    const found = publicState.recentJobs.find((j) => j.id === trackedJobId);
    if (found) {
      setTrackedJob(found);
      return;
    }
    fetchPublicJob(trackedJobId)
      .then((job) => setTrackedJob(job))
      .catch(() => {
        setTrackedJob(null);
        setTrackedJobId(null);
        try {
          localStorage.removeItem(TRACKED_JOB_STORAGE_KEY);
        } catch {
          // Ignore
        }
      });
  }, [trackedJobId, publicState.recentJobs]);

  useEffect(() => {
    if (!trackedJobId || !trackedJob) return;
    if (trackedJob.status === 'done' || trackedJob.status === 'error') return;

    const timer = setInterval(() => {
      fetchPublicJob(trackedJobId)
        .then((job) => setTrackedJob(job))
        .catch(() => {});
    }, 650);
    return () => clearInterval(timer);
  }, [trackedJobId, trackedJob?.status]);

  useEffect(() => {
    if (!trackedJob || (trackedJob.status !== 'queued' && trackedJob.status !== 'processing')) {
      return;
    }
    setNowMs(Date.now());
    const ticker = setInterval(() => setNowMs(Date.now()), 500);
    return () => clearInterval(ticker);
  }, [trackedJob?.id, trackedJob?.status]);

  useEffect(() => {
    if (trackedJob?.status === 'error' && trackedJobSignatureRef.current) {
      recentSubmissionsRef.current.delete(trackedJobSignatureRef.current);
    }
  }, [trackedJob?.id, trackedJob?.status]);

  function extractCleanUrl(rawText: string): string {
    const cleaned = rawText.replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF\u00AD]/g, '').trim();
    const urlMatch = cleaned.match(/https?:\/\/[^\s<>"{}|\\^`[\]]+/i);
    if (urlMatch) {
      return urlMatch[0].replace(/[.,;:!?)\]}"'›»]+$/, '');
    }
    const bareMatch = cleaned.match(
      /(?:^|[\s<("'\u201C])((?:[a-z0-9-]+\.)?(?:instagram\.com|instagr\.am|ddinstagram\.com|kkinstagram\.com|uuinstagram\.com|tiktok\.com|vxtiktok\.com|x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com|fixupx\.com|fixvx\.com|t\.co|threads\.net|threads\.com|youtube\.com|youtu\.be|facebook\.com|fb\.watch|reddit\.com|kwai\.com)\/[^\s<>"{}|\\^`[\]]+)/i
    );
    if (bareMatch?.[1]) {
      return `https://${bareMatch[1].replace(/[.,;:!?)\]}"'›»]+$/, '')}`;
    }
    return cleaned;
  }

  function canonicalizeClientUrl(rawUrl: string): string {
    try {
      const parsed = new URL(rawUrl.trim());
      parsed.protocol = 'https:';
      const host = parsed.hostname.toLowerCase().replace(/^(?:www|m|mobile)\./, '');
      parsed.hostname = host;
      parsed.hash = '';

      if (
        /^(?:[a-z0-9-]+\.)?(?:instagram\.com|instagr\.am|ddinstagram\.com|kkinstagram\.com|uuinstagram\.com|vxinstagram\.com|eeinstagram\.com|instagramez\.com)$/i.test(
          host
        )
      ) {
        const igMatch = parsed.pathname.match(/(?:^|\/)(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);
        if (igMatch?.[1]) return `ig:shortcode:${igMatch[1]}`;
      }

      if (
        /^(?:[a-z0-9-]+\.)?(?:x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com|fixupx\.com|fixvx\.com|twittpr\.com|girlcockx\.com|cunnyx\.com|xtwitter\.com)$/i.test(
          host
        )
      ) {
        const xMatch = parsed.pathname.match(/\/status(?:es)?\/(\d+)/i);
        if (xMatch?.[1]) return `x:status:${xMatch[1]}`;
      }

      if (
        /^(?:[a-z0-9-]+\.)?(?:tiktok\.com|vxtiktok\.com|tiktxk\.com|tnktok\.com|tfxktok\.com)$/i.test(
          host
        )
      ) {
        const ttMatch = parsed.pathname.match(/\/(?:video|photo)\/(\d+)/i);
        if (ttMatch?.[1]) return `tt:item:${ttMatch[1]}`;
      }

      if (host === 'youtu.be') {
        const ytShort = parsed.pathname.split('/').filter(Boolean)[0];
        if (ytShort) return `yt:video:${ytShort}`;
      } else if (/^(?:[a-z0-9-]+\.)?youtube\.com$/i.test(host)) {
        const ytPathMatch = parsed.pathname.match(/\/(?:shorts|live|embed|v)\/([A-Za-z0-9_-]{6,})/i);
        if (ytPathMatch?.[1]) return `yt:video:${ytPathMatch[1]}`;
        const vParam = parsed.searchParams.get('v');
        if (vParam) return `yt:video:${vParam}`;
      }

      const dropParams = new Set([
        'igsh',
        'igshid',
        'fbclid',
        'si',
        'feature',
        'is_from_webapp',
        'sender_device',
        'web_id',
        '_t',
        '_r',
        's',
        't',
        'ref',
        'ref_src',
        'ref_url',
      ]);
      for (const key of Array.from(parsed.searchParams.keys())) {
        const lower = key.toLowerCase();
        if (lower.startsWith('utm_') || dropParams.has(lower)) {
          parsed.searchParams.delete(key);
        }
      }
      parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/';
      return parsed.toString();
    } catch {
      return rawUrl.trim();
    }
  }

  async function handlePasteClick() {
    setPasteNotice(null);
    setSubmitError(null);

    const isEmbeddedIframe = (() => {
      try {
        return window.self !== window.top;
      } catch {
        return true;
      }
    })();

    try {
      if (navigator.clipboard?.readText) {
        const rawText = (await navigator.clipboard.readText()).trim();
        if (rawText) {
          setUrl(extractCleanUrl(rawText));
          urlInputRef.current?.focus();
          return;
        }
        setPasteNotice('Sua área de transferência está vazia. Copie um link primeiro.');
        urlInputRef.current?.focus();
        return;
      }
    } catch {
      // Fallback below when Clipboard API is blocked (e.g., iframe permissions policy)
    }

    const inputEl = urlInputRef.current;
    if (inputEl) {
      const beforeVal = inputEl.value;
      inputEl.focus();
      try {
        const ok = document.execCommand('paste');
        if (ok && inputEl.value && inputEl.value !== beforeVal) {
          setUrl(extractCleanUrl(inputEl.value));
          return;
        }
      } catch {
        // execCommand('paste') is blocked in modern browser contexts
      }
    }

    if (isEmbeddedIframe) {
      setPasteNotice(
        'Nesta janela de prévia o navegador bloqueia o botão Colar por segurança. Abra o link do site em uma aba normal para usar o Colar com 1 toque, ou cole direto no campo (toque e segure → Colar / Ctrl+V).'
      );
    } else {
      setPasteNotice(
        'O navegador bloqueou a leitura automática. Toque e segure dentro do campo e escolha "Colar" (ou use Ctrl+V).'
      );
    }
    urlInputRef.current?.focus();
  }

  function applyChosenFile(file: File | null) {
    setSubmitError(null);
    setPasteNotice(null);
    setAudioRestrictionNote(null);

    if (!file) {
      setSelectedFile(null);
      setSelectedMediaKind(null);
      return;
    }

    const check = validateClientMediaFile(file);
    if (!check.valid) {
      setSelectedFile(null);
      setSelectedMediaKind(null);
      setSubmitError(check.reason);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    setSelectedFile(file);
    setSelectedMediaKind(check.mediaKind);

    if (check.mediaKind === 'photo') {
      autoDisabledAudioRef.current = true;
      setWithAudio(false);
      setAudioRestrictionNote(
        'Foto detectada — fotos não têm som, então só dá para fazer figurinha sem áudio.'
      );
    } else if (check.mediaKind === 'gif') {
      autoDisabledAudioRef.current = true;
      setWithAudio(false);
      setAudioRestrictionNote(
        'GIF detectado — GIFs não têm som, então só dá para fazer figurinha sem áudio.'
      );
    } else if (autoDisabledAudioRef.current) {
      autoDisabledAudioRef.current = false;
      setWithAudio(true);
    }
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] || null;
    applyChosenFile(file);
  }

  function handleFileDrop(e: DragEvent<HTMLButtonElement>) {
    e.preventDefault();
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0] || null;
    applyChosenFile(file);
  }

  function clearSelectedFile() {
    setSelectedFile(null);
    setSelectedMediaKind(null);
    setAudioRestrictionNote(null);
    setUploadProgress(0);
    if (autoDisabledAudioRef.current) {
      autoDisabledAudioRef.current = false;
      setWithAudio(true);
    }
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }

  function handleSelectWithAudio() {
    if (inputMode === 'file' && selectedHasNoAudio) {
      setWithAudio(false);
      setAudioRestrictionNote(
        selectedMediaKind === 'gif'
          ? 'GIFs não possuem áudio — esta figurinha só pode ser feita sem áudio.'
          : 'Fotos não possuem áudio — esta figurinha só pode ser feita sem áudio.'
      );
      return;
    }
    autoDisabledAudioRef.current = false;
    setAudioRestrictionNote(null);
    if (submitError) setSubmitError(null);
    setWithAudio(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (submittingRef.current) return;
    setPasteNotice(null);
    setSubmitError(null);

    if (publicState.maintenanceMode) {
      setSubmitError(
        publicState.maintenanceMessage ||
          'O sistema entrará em atualização em instantes. Novos pedidos estão pausados temporariamente.'
      );
      return;
    }

    const now = Date.now();
    for (const [sig, exp] of recentSubmissionsRef.current.entries()) {
      if (exp <= now) {
        recentSubmissionsRef.current.delete(sig);
      }
    }

    if (inputMode === 'file') {
      if (!selectedFile) {
        setSubmitError('Escolha um vídeo, GIF ou foto do seu aparelho primeiro.');
        fileInputRef.current?.click();
        return;
      }
      if (selectedHasNoAudio && withAudio) {
        setWithAudio(false);
        setAudioRestrictionNote('Fotos e GIFs só podem virar figurinha sem áudio.');
        return;
      }

      const fileSig = `file:${selectedFile.name}|${selectedFile.size}|${selectedFile.lastModified}`;
      if (
        trackedJob &&
        (trackedJob.status === 'queued' || trackedJob.status === 'processing') &&
        trackedJobSignatureRef.current === fileSig
      ) {
        setSubmitError('Essa mesma figurinha já está na fila sendo feita. Aguarde a entrega no grupo.');
        return;
      }
      const recentExp = recentSubmissionsRef.current.get(fileSig);
      if (recentExp && recentExp > now) {
        setSubmitError('Você já enviou essa mesma figurinha há pouco. Escolha outro arquivo ou aguarde alguns minutos.');
        return;
      }

      submittingRef.current = true;
      setSubmitting(true);
      setUploadProgress(1);
      try {
        const res = await submitUploadedSticker(selectedFile, withAudio, undefined, (pct) => {
          setUploadProgress(pct);
        });
        recentSubmissionsRef.current.set(fileSig, Date.now() + 5 * 60 * 1000);
        trackedJobSignatureRef.current = fileSig;
        setTrackedJobId(res.job.id);
        setTrackedJob(res.job);
        try {
          localStorage.setItem(TRACKED_JOB_STORAGE_KEY, res.job.id);
        } catch {
          // Ignore
        }
        onPublicStateUpdate(res.state);
        clearSelectedFile();
      } catch (err) {
        setSubmitError((err as Error).message);
      } finally {
        submittingRef.current = false;
        setSubmitting(false);
        setUploadProgress(0);
      }
      return;
    }

    const trimmedUrl = url.trim();
    if (!trimmedUrl) {
      setSubmitError('Cole um link do TikTok, Instagram ou X.');
      urlInputRef.current?.focus();
      return;
    }

    const linkSig = `link:${canonicalizeClientUrl(trimmedUrl)}`;
    if (
      trackedJob &&
      (trackedJob.status === 'queued' || trackedJob.status === 'processing') &&
      trackedJobSignatureRef.current === linkSig
    ) {
      setSubmitError('Essa mesma figurinha já está na fila sendo feita. Aguarde a entrega no grupo.');
      return;
    }
    const recentLinkExp = recentSubmissionsRef.current.get(linkSig);
    if (recentLinkExp && recentLinkExp > now) {
      setSubmitError('Você já enviou essa mesma figurinha há pouco. Escolha outro link ou aguarde alguns minutos.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const res = await submitPublicSticker({
        url: trimmedUrl,
        withAudio,
      });
      recentSubmissionsRef.current.set(linkSig, Date.now() + 5 * 60 * 1000);
      trackedJobSignatureRef.current = linkSig;
      setTrackedJobId(res.job.id);
      setTrackedJob(res.job);
      try {
        localStorage.setItem(TRACKED_JOB_STORAGE_KEY, res.job.id);
      } catch {
        // Ignore
      }
      onPublicStateUpdate(res.state);
      setUrl('');
    } catch (err) {
      setSubmitError((err as Error).message);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  function handleClearTracked() {
    setTrackedJobId(null);
    setTrackedJob(null);
    setSubmitError(null);
    try {
      localStorage.removeItem(TRACKED_JOB_STORAGE_KEY);
    } catch {
      // Ignore
    }
    if (inputMode === 'link') {
      urlInputRef.current?.focus();
    }
  }

  const etaLabel = trackedJob
    ? formatEtaLabel(trackedJob, nowMs, publicState.estimatedWaitSec || 8)
    : null;
  const activeBarPercent = trackedJob ? getJobProgressPercent(trackedJob) : 0;
  const isMaintenancePaused = Boolean(publicState.maintenanceMode);
  const maintenanceNotice =
    publicState.maintenanceMessage ||
    'O sistema entrará em atualização em instantes. Novos pedidos estão pausados temporariamente.';

  return (
    <div className="min-h-[100dvh] bg-[#09090B] text-zinc-100 flex flex-col bg-[radial-gradient(ellipse_75%_45%_at_50%_0%,rgba(37,99,235,0.14),transparent)]">
      {/* Minimal Top Bar: Brand + ADM Gear only */}
      <header className="h-14 sm:h-16 px-5 sm:px-8 flex items-center justify-between max-w-5xl w-full mx-auto shrink-0">
        <span className="font-display text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0">
          {publicState.botName || 'Neitan'}
        </span>

        <button
          type="button"
          onClick={onOpenAdmin}
          aria-label="Abrir ADM"
          title="Painel ADM"
          className="inline-flex items-center justify-center w-10 h-10 text-zinc-400 hover:text-white hover:bg-zinc-900 border border-transparent hover:border-zinc-800 rounded-xl transition-colors shrink-0"
        >
          <Settings className="w-[18px] h-[18px]" />
        </button>
      </header>

      {/* Centered Single-Focus Dark Creator */}
      <main className="flex-1 flex items-center justify-center px-4 py-3 sm:py-6">
        <div className="w-full max-w-lg space-y-4">
          <div className="text-center space-y-2.5">
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white text-balance">
              {publicState.siteTitle || 'Criar figurinha'}
            </h1>
            <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
              {publicState.siteDescription ||
                'TikTok · Instagram · X · ou qualquer link/arquivo de vídeo e foto'}
            </p>
            {!publicState.groupConfigured && publicState.channelConfigured && publicState.channelBroadcastEnabled ? (
              <p className="pt-0.5 text-xs sm:text-sm font-medium text-zinc-200 leading-relaxed">
                Acompanhe o canal {publicState.channelName || 'As Figurinhas'}{' '}
                {publicState.channelInviteLink ? (
                  <a
                    href={publicState.channelInviteLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-semibold text-blue-400 hover:text-blue-300 underline decoration-blue-400/70 underline-offset-4 transition-colors"
                  >
                    aqui
                  </a>
                ) : (
                  'para receber as figurinhas'
                )}
                .
              </p>
            ) : publicState.groupInviteLink ? (
              <p className="pt-0.5 text-xs sm:text-sm font-medium text-zinc-200 leading-relaxed">
                Entre antes no grupo para receber a figurinha{' '}
                <a
                  href={publicState.groupInviteLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-semibold text-blue-400 hover:text-blue-300 underline decoration-blue-400/70 underline-offset-4 transition-colors"
                >
                  aqui
                </a>
                {publicState.channelConfigured &&
                publicState.channelBroadcastEnabled &&
                publicState.channelInviteLink ? (
                  <>
                    {' '}ou siga o canal{' '}
                    <a
                      href={publicState.channelInviteLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-semibold text-blue-400 hover:text-blue-300 underline decoration-blue-400/70 underline-offset-4 transition-colors"
                    >
                      aqui
                    </a>
                  </>
                ) : null}
                .
              </p>
            ) : (
              <p className="pt-0.5 text-xs sm:text-sm font-medium text-zinc-300 leading-relaxed">
                Entre antes no grupo para receber a figurinha
                {publicState.groupConfigured && publicState.groupName
                  ? ` (${publicState.groupName})`
                  : ''}
                .
              </p>
            )}
          </div>

          <form
            onSubmit={handleSubmit}
            className="bg-[#121318] border border-zinc-800/90 rounded-2xl p-5 sm:p-6 space-y-4 shadow-[0_20px_50px_rgba(0,0,0,0.45)]"
          >
            {isMaintenancePaused && (
              <div className="flex items-start gap-2.5 px-3.5 py-3 rounded-xl bg-amber-950/55 border border-amber-700/70 text-xs text-amber-100 leading-relaxed">
                <PauseCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="font-semibold text-amber-200">
                    Sistema em atualização · Novos pedidos pausados
                  </p>
                  <p className="mt-0.5 text-amber-100/90">
                    {maintenanceNotice}
                  </p>
                  {publicState.queue.length > 0 && (
                    <p className="mt-1 text-[11px] text-amber-300/90 font-medium">
                      Finalizando {publicState.queue.length}{' '}
                      {publicState.queue.length === 1 ? 'pedido pendente na fila' : 'pedidos pendentes na fila'} antes da atualização...
                    </p>
                  )}
                </div>
              </div>
            )}
            {/* Source Mode Switcher: Link vs Device Storage */}
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#09090B] border border-zinc-800/90">
              <button
                type="button"
                onClick={() => {
                  setInputMode('link');
                  setSubmitError(null);
                  setPasteNotice(null);
                  setAudioRestrictionNote(null);
                  if (autoDisabledAudioRef.current) {
                    autoDisabledAudioRef.current = false;
                    setWithAudio(true);
                  }
                }}
                className={`py-2 px-3 rounded-lg text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap ${
                  inputMode === 'link'
                    ? 'bg-zinc-800 text-white shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Link2 className="w-3.5 h-3.5 shrink-0" />
                Por link
              </button>

              <button
                type="button"
                onClick={() => {
                  setInputMode('file');
                  setSubmitError(null);
                  setPasteNotice(null);
                }}
                className={`py-2 px-3 rounded-lg text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap ${
                  inputMode === 'file'
                    ? 'bg-zinc-800 text-white shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Upload className="w-3.5 h-3.5 shrink-0" />
                Do aparelho
              </button>
            </div>

            {/* Link Bar OR Device File Picker */}
            {inputMode === 'link' ? (
              <div>
                <div className="flex items-center gap-1.5 bg-[#09090B] border border-zinc-800 rounded-xl pl-4 pr-2 py-1.5 focus-within:ring-2 focus-within:ring-blue-500/30 focus-within:border-blue-500 transition-colors">
                  <input
                    ref={urlInputRef}
                    id="sticker-url"
                    type="text"
                    inputMode="url"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    aria-label="Link do vídeo"
                    value={url}
                    onChange={(e) => {
                      setUrl(e.target.value);
                      if (submitError) setSubmitError(null);
                      if (pasteNotice) setPasteNotice(null);
                    }}
                    onPaste={(e) => {
                      const pasted = e.clipboardData?.getData('text');
                      if (pasted) {
                        const cleaned = extractCleanUrl(pasted);
                        if (cleaned && cleaned !== pasted.trim()) {
                          e.preventDefault();
                          setUrl(cleaned);
                          if (submitError) setSubmitError(null);
                          if (pasteNotice) setPasteNotice(null);
                        }
                      }
                    }}
                    placeholder="Cole o link aqui..."
                    className="flex-1 min-w-0 py-2 text-base sm:text-sm bg-transparent text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
                  />
                  <div className="flex items-center gap-1 shrink-0">
                    {url && (
                      <button
                        type="button"
                        aria-label="Limpar link"
                        onClick={() => {
                          setUrl('');
                          urlInputRef.current?.focus();
                        }}
                        className="p-1.5 text-zinc-500 hover:text-zinc-200 rounded-lg transition-colors cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handlePasteClick}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-blue-300 bg-blue-500/15 hover:bg-blue-500/25 border border-blue-500/30 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <ClipboardPaste className="w-3.5 h-3.5 shrink-0" />
                      Colar
                    </button>
                  </div>
                </div>
                {pasteNotice && (
                  <p className="mt-2.5 px-3 py-2 rounded-lg bg-amber-950/50 border border-amber-800/70 text-xs text-amber-200 leading-relaxed">
                    {pasteNotice}
                  </p>
                )}
              </div>
            ) : (
              <div>
                <input
                  ref={fileInputRef}
                  id="sticker-file"
                  type="file"
                  accept="video/*,image/*,.mp4,.mov,.webm,.mkv,.avi,.m4v,.3gp,.3g2,.flv,.wmv,.ogv,.ts,.gif,.jpg,.jpeg,.png,.webp,.heic,.heif,.avif,.bmp,.tiff"
                  onChange={handleFileChange}
                  className="hidden"
                />

                {!selectedFile ? (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDraggingFile(true);
                    }}
                    onDragLeave={() => setIsDraggingFile(false)}
                    onDrop={handleFileDrop}
                    className={`w-full px-4 py-4 rounded-xl border border-dashed text-left transition-colors flex items-center gap-3.5 cursor-pointer ${
                      isDraggingFile
                        ? 'bg-blue-950/30 border-blue-400 text-white'
                        : 'bg-[#09090B] border-zinc-700/80 hover:border-blue-500/70 text-zinc-200'
                    }`}
                  >
                    <div className="w-10 h-10 rounded-lg bg-blue-500/15 border border-blue-500/30 flex items-center justify-center shrink-0 text-blue-300">
                      <FileVideo className="w-5 h-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-zinc-100 truncate">
                        Escolher vídeo, GIF ou foto do aparelho
                      </p>
                      <p className="text-xs text-zinc-400 mt-0.5 truncate">
                        Qualquer vídeo, GIF ou foto · até 50 MB
                      </p>
                    </div>
                  </button>
                ) : (
                  <div className="flex items-center justify-between gap-3 bg-[#09090B] border border-zinc-800 rounded-xl px-4 py-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-9 h-9 rounded-lg bg-blue-500/15 border border-blue-500/30 flex items-center justify-center shrink-0 text-blue-300">
                        {selectedMediaKind === 'photo' ? (
                          <FileImage className="w-4 h-4" />
                        ) : (
                          <FileVideo className="w-4 h-4" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-zinc-100 truncate">
                          {selectedFile.name}
                        </p>
                        <p className="text-xs text-zinc-400">
                          {formatFileSize(selectedFile.size)} ·{' '}
                          {selectedMediaKind === 'photo'
                            ? 'Foto (sem áudio)'
                            : selectedMediaKind === 'gif'
                              ? 'GIF (sem áudio)'
                              : 'Vídeo'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={clearSelectedFile}
                      aria-label="Remover arquivo"
                      className="p-1.5 text-zinc-500 hover:text-zinc-200 rounded-lg transition-colors shrink-0 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Type Selector: With Audio vs Without Audio */}
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                aria-disabled={inputMode === 'file' && selectedHasNoAudio}
                onClick={handleSelectWithAudio}
                className={`py-3 px-4 rounded-xl border text-xs sm:text-sm font-semibold transition-all duration-150 inline-flex items-center justify-center gap-2 whitespace-nowrap ${
                  inputMode === 'file' && selectedHasNoAudio
                    ? 'bg-[#09090B] border-zinc-800/70 text-zinc-600 cursor-not-allowed'
                    : withAudio
                      ? 'bg-blue-600 border-blue-500 text-white shadow-sm'
                      : 'bg-[#09090B] border-zinc-800 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700'
                }`}
              >
                <Volume2 className="w-4 h-4 shrink-0" />
                Com áudio
              </button>

              <button
                type="button"
                onClick={() => {
                  autoDisabledAudioRef.current = false;
                  setWithAudio(false);
                  if (submitError) setSubmitError(null);
                }}
                className={`py-3 px-4 rounded-xl border text-xs sm:text-sm font-semibold transition-all duration-150 inline-flex items-center justify-center gap-2 whitespace-nowrap ${
                  !withAudio
                    ? 'bg-blue-600 border-blue-500 text-white shadow-sm'
                    : 'bg-[#09090B] border-zinc-800 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700'
                }`}
              >
                <VolumeX className="w-4 h-4 shrink-0" />
                Sem áudio
              </button>
            </div>

            {audioRestrictionNote && (
              <div className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-blue-950/40 border border-blue-800/60 text-xs text-blue-200 leading-relaxed">
                <Info className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
                <span>{audioRestrictionNote}</span>
              </div>
            )}

            {submitError && (
              <div className="p-3 rounded-xl bg-red-950/60 border border-red-900/70 text-xs text-red-300">
                {submitError}
              </div>
            )}

            {/* Submit Button */}
            <button
              type="submit"
              disabled={submitting || isMaintenancePaused}
              className={`w-full py-3.5 px-6 text-white text-sm font-semibold rounded-xl shadow-sm transition-all duration-150 inline-flex items-center justify-center gap-2 whitespace-nowrap ${
                isMaintenancePaused
                  ? 'bg-zinc-800 border border-zinc-700 text-zinc-400 cursor-not-allowed'
                  : 'bg-blue-600 hover:bg-blue-500 active:scale-[0.99] disabled:opacity-70'
              }`}
            >
              {submitting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : isMaintenancePaused ? (
                <PauseCircle className="w-4 h-4 text-amber-400" />
              ) : (
                <Send className="w-4 h-4" />
              )}
              {isMaintenancePaused
                ? 'Sistema em atualização'
                : submitting
                  ? inputMode === 'file'
                    ? `Enviando arquivo... ${uploadProgress}%`
                    : 'Enviando pedido...'
                  : 'Fazer figurinha'}
            </button>

            {/* Upload Progress Bar while sending local file */}
            {submitting && inputMode === 'file' && (
              <div className="space-y-1.5 pt-1">
                <div className="h-1.5 w-full bg-[#09090B] border border-zinc-800 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-blue-500 transition-all duration-150 rounded-full"
                    style={{ width: `${Math.max(4, uploadProgress)}%` }}
                  />
                </div>
                <p className="text-[11px] text-zinc-400 text-center">
                  Carregando mídia do aparelho ({uploadProgress}%) · estimativa ~{publicState.estimatedWaitSec || 6}s após envio
                </p>
              </div>
            )}

            {/* Compact Live Progress & ETA Feedback */}
            {trackedJob && (
              <div className="pt-3 border-t border-zinc-800/80 space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    {trackedJob.status === 'done' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : trackedJob.status === 'error' ? (
                      <X className="w-4 h-4 text-red-400 shrink-0" />
                    ) : (
                      <Loader2 className="w-4 h-4 text-blue-400 animate-spin shrink-0" />
                    )}
                    <span
                      className={`truncate font-medium ${
                        trackedJob.status === 'done'
                          ? 'text-emerald-300'
                          : trackedJob.status === 'error'
                            ? 'text-red-300'
                            : 'text-zinc-100'
                      }`}
                    >
                      {formatCompactStatus(
                        trackedJob,
                        !publicState.groupConfigured &&
                          Boolean(publicState.channelConfigured && publicState.channelBroadcastEnabled)
                      )}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleClearTracked}
                    className="text-zinc-500 hover:text-zinc-200 shrink-0"
                  >
                    Fechar
                  </button>
                </div>

                {(trackedJob.status === 'queued' || trackedJob.status === 'processing') && (
                  <div className="space-y-1.5">
                    <div className="h-1.5 w-full bg-[#09090B] border border-zinc-800 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-blue-500 transition-all duration-500 rounded-full"
                        style={{ width: `${activeBarPercent}%` }}
                      />
                    </div>
                    {etaLabel && (
                      <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                        <Clock className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                        <span>{etaLabel}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </form>
        </div>
      </main>

      <footer className="py-3 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-center shrink-0">
        <p className="text-[11px] text-zinc-500 tracking-wide">
          © {new Date().getFullYear()} {publicState.botName || 'Neitan'} · Todos os direitos reservados
        </p>
      </footer>
    </div>
  );
}
