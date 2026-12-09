import { useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, Check, Copy, Cpu, Map, Save, ShieldCheck } from 'lucide-react';
import { updateBotConfig } from '../api';
import type { DashboardState } from '../types';

interface RenderOptTabProps {
  adminToken: string;
  data: DashboardState;
  onStateUpdate: (next: DashboardState) => void;
}

const GLOBAL_PRESETS = [
  {
    id: 'conservative',
    label: 'Conservador (Número novo)',
    perMin: 8,
    perHour: 90,
    delayMs: 1800,
  },
  {
    id: 'balanced',
    label: 'Equilibrado (Recomendado)',
    perMin: 15,
    perHour: 220,
    delayMs: 800,
  },
  {
    id: 'high',
    label: 'Alto fluxo (Número antigo)',
    perMin: 25,
    perHour: 350,
    delayMs: 400,
  },
] as const;

export function RenderOptTab({ adminToken, data, onStateUpdate }: RenderOptTabProps) {
  const { config, metrics, bot } = data;
  const [maxConcurrentJobs, setMaxConcurrentJobs] = useState(config.optimization.maxConcurrentJobs);
  const [maxQueueSize, setMaxQueueSize] = useState(config.optimization.maxQueueSize ?? 15);
  const [cooldownSec, setCooldownSec] = useState(config.optimization.cooldownSec ?? 3);
  const [maxDownloadMb, setMaxDownloadMb] = useState(config.optimization.maxDownloadMb ?? 50);

  const [globalLimitEnabled, setGlobalLimitEnabled] = useState(
    config.optimization.globalLimitEnabled ?? true
  );
  const [globalMaxPerMin, setGlobalMaxPerMin] = useState(
    config.optimization.globalMaxStickersPerMinute ?? 15
  );
  const [globalMaxPerHour, setGlobalMaxPerHour] = useState(
    config.optimization.globalMaxStickersPerHour ?? 220
  );
  const [globalMinDelayMs, setGlobalMinDelayMs] = useState(
    config.optimization.globalMinSendDelayMs ?? 800
  );

  const [savingGlobal, setSavingGlobal] = useState(false);
  const [globalFeedback, setGlobalFeedback] = useState<string | null>(null);
  const [globalError, setGlobalError] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [copiedHealth, setCopiedHealth] = useState(false);

  useEffect(() => {
    setGlobalLimitEnabled(config.optimization.globalLimitEnabled ?? true);
    setGlobalMaxPerMin(config.optimization.globalMaxStickersPerMinute ?? 15);
    setGlobalMaxPerHour(config.optimization.globalMaxStickersPerHour ?? 220);
    setGlobalMinDelayMs(config.optimization.globalMinSendDelayMs ?? 800);
    setMaxConcurrentJobs(config.optimization.maxConcurrentJobs ?? 2);
    setMaxQueueSize(config.optimization.maxQueueSize ?? 15);
    setCooldownSec(config.optimization.cooldownSec ?? 3);
    setMaxDownloadMb(config.optimization.maxDownloadMb ?? 50);
  }, [config.optimization]);

  const healthUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/health` : '/health';
  const ramPercent = Math.min(100, Math.round((metrics.rssMb / 512) * 100));

  const liveGlobal = bot.globalProtection ?? {
    enabled: globalLimitEnabled,
    sentLastMinute: 0,
    maxPerMinute: globalMaxPerMin,
    sentLastHour: 0,
    maxPerHour: globalMaxPerHour,
    minSendDelayMs: globalMinDelayMs,
    cooldownActiveUntil: null,
    blockedRequests: 0,
  };

  const cooldownRemainingSec = liveGlobal.cooldownActiveUntil
    ? Math.max(0, Math.ceil((new Date(liveGlobal.cooldownActiveUntil).getTime() - Date.now()) / 1000))
    : 0;

  const architectureMap = [
    {
      node: '1. Entrada Site / Grupo',
      file: 'whatsappBot.ts',
      desc: 'Recebe links do site (TikTok, IG, X) ou comandos do grupo travado, validando SSRF e cooldown.',
      metric: `${config.stats.welcomesSent} boas-vindas`,
    },
    {
      node: '2. Fila FIFO + 3 Tentativas',
      file: 'whatsappBot.ts',
      desc: `Ordena até ${config.optimization.maxQueueSize} pedidos com até 3 tentativas automáticas se houver falha.`,
      metric: `${bot.queue.length}/${bot.maxQueueSize} na fila`,
    },
    {
      node: '3. Link ou Upload Local',
      file: 'socialDownloader.ts',
      desc: `Links IG/TikTok/X ou vídeo do aparelho com filtro de formato e limite de ${config.optimization.maxDownloadMb} MB.`,
      metric: config.stats.avgDownloadMs > 0 ? `${config.stats.avgDownloadMs} ms médio` : 'Aguardando',
    },
    {
      node: '4. Motor FFmpeg WebP+Opus',
      file: 'stickerEngine.ts',
      desc: 'Quadrado 512×512 nítido (10s fixos · 495 KB máx) + Opus sincronizado.',
      metric: config.stats.avgEncodeMs > 0 ? `${config.stats.avgEncodeMs} ms médio` : 'Aguardando',
    },
    {
      node: '5. Entrega no Grupo',
      file: 'whatsappBot.ts',
      desc: 'Upload paralelo antes do envio, entrega StickerMessage no grupo e limpa /tmp.',
      metric: config.stats.avgSendMs > 0 ? `${config.stats.avgSendMs} ms médio` : 'Aguardando',
    },
  ];

  async function handleToggleGlobalLimit() {
    setSavingGlobal(true);
    setGlobalFeedback(null);
    setGlobalError(null);
    try {
      const nextEnabled = !globalLimitEnabled;
      const next = await updateBotConfig(adminToken, {
        optimization: {
          ...config.optimization,
          globalLimitEnabled: nextEnabled,
          globalMaxStickersPerMinute: globalMaxPerMin,
          globalMaxStickersPerHour: globalMaxPerHour,
          globalMinSendDelayMs: globalMinDelayMs,
        },
      });
      setGlobalLimitEnabled(next.config.optimization.globalLimitEnabled);
      onStateUpdate(next);
      setGlobalFeedback(
        nextEnabled
          ? 'Limite global anti-ban ativado para proteger o número contra bloqueios.'
          : 'Limite global anti-ban desativado.'
      );
    } catch (err) {
      setGlobalError((err as Error).message);
    } finally {
      setSavingGlobal(false);
    }
  }

  async function handleSaveGlobalLimits(e: FormEvent) {
    e.preventDefault();
    setSavingGlobal(true);
    setGlobalFeedback(null);
    setGlobalError(null);
    try {
      const next = await updateBotConfig(adminToken, {
        optimization: {
          ...config.optimization,
          globalLimitEnabled,
          globalMaxStickersPerMinute: globalMaxPerMin,
          globalMaxStickersPerHour: globalMaxPerHour,
          globalMinSendDelayMs: globalMinDelayMs,
        },
      });
      setGlobalMaxPerMin(next.config.optimization.globalMaxStickersPerMinute);
      setGlobalMaxPerHour(next.config.optimization.globalMaxStickersPerHour);
      setGlobalMinDelayMs(next.config.optimization.globalMinSendDelayMs);
      onStateUpdate(next);
      setGlobalFeedback('Limites globais anti-ban aplicados em tempo real.');
    } catch (err) {
      setGlobalError((err as Error).message);
    } finally {
      setSavingGlobal(false);
    }
  }

  function handleApplyPreset(preset: (typeof GLOBAL_PRESETS)[number]) {
    setGlobalLimitEnabled(true);
    setGlobalMaxPerMin(preset.perMin);
    setGlobalMaxPerHour(preset.perHour);
    setGlobalMinDelayMs(preset.delayMs);
    setGlobalFeedback(null);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSavedMsg(null);
    try {
      const next = await updateBotConfig(adminToken, {
        optimization: {
          maxDurationSec: 10,
          targetMaxKb: 495,
          fps: 10,
          audioBitrateKbps: 48,
          maxConcurrentJobs,
          maxQueueSize,
          cooldownSec,
          maxDownloadMb,
          renderKeepAliveEnabled: true,
          globalLimitEnabled,
          globalMaxStickersPerMinute: globalMaxPerMin,
          globalMaxStickersPerHour: globalMaxPerHour,
          globalMinSendDelayMs: globalMinDelayMs,
        },
      });
      onStateUpdate(next);
      setSavedMsg('Proteções e parâmetros de otimização salvos.');
    } finally {
      setSaving(false);
    }
  }

  function handleCopyHealth() {
    navigator.clipboard.writeText(healthUrl);
    setCopiedHealth(true);
    setTimeout(() => setCopiedHealth(false), 1800);
  }

  return (
    <div className="space-y-6">
      {/* Architecture & Bottleneck Map */}
      <div className="bg-[#121318] border border-zinc-800 rounded-xl p-6">
        <div className="flex items-center justify-between flex-wrap gap-3 mb-4">
          <div className="flex items-center gap-2.5">
            <Map className="w-5 h-5 text-blue-400" />
            <div>
              <h2 className="text-base font-semibold text-white">
                Mapa do Sistema e Gargalos por Etapa
              </h2>
              <p className="text-xs text-zinc-400">
                Fluxo completo do pedido web ou arquivo local até a entrega no grupo com até 3 tentativas automáticas
              </p>
            </div>
          </div>
          <span className="text-xs font-mono tabular-nums text-zinc-300">
            Total médio: {config.stats.avgProcessMs > 0 ? `${config.stats.avgProcessMs} ms` : '—'}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
          {architectureMap.map((item, idx) => (
            <div key={item.node} className="relative p-3.5 rounded-xl bg-[#09090B] border border-zinc-800 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-1">
                  <p className="text-xs font-semibold text-zinc-100">{item.node}</p>
                  {idx < architectureMap.length - 1 && (
                    <ArrowRight className="hidden md:block w-3.5 h-3.5 text-zinc-500 shrink-0" />
                  )}
                </div>
                <p className="text-[11px] font-mono text-zinc-500 mt-0.5">{item.file}</p>
                <p className="mt-2 text-xs text-zinc-400 leading-relaxed">{item.desc}</p>
              </div>
              <p className="mt-3 pt-2 border-t border-zinc-800 text-xs font-mono tabular-nums font-semibold text-blue-400">
                {item.metric}
              </p>
            </div>
          ))}
        </div>
      </div>

      {/* Global Anti-Ban Rate Limit & Account Protection */}
      <section className="bg-[#121318] border border-zinc-800 rounded-xl overflow-hidden">
        <div
          className={`p-6 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-4 ${
            globalLimitEnabled ? 'bg-blue-950/20' : 'bg-[#121318]'
          }`}
        >
          <div className="flex items-start gap-3.5">
            <div
              className={`w-10 h-10 rounded-lg border flex items-center justify-center shrink-0 ${
                globalLimitEnabled
                  ? 'bg-blue-600 border-blue-500 text-white'
                  : 'bg-[#09090B] border-zinc-800 text-zinc-400'
              }`}
            >
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-white">
                  Limite Global Anti-Ban do WhatsApp
                </h2>
                <span
                  className={`text-xs font-semibold ${
                    globalLimitEnabled ? 'text-emerald-400' : 'text-zinc-500'
                  }`}
                >
                  · {globalLimitEnabled ? 'Ativado' : 'Desativado'}
                </span>
              </div>
              <p className="text-xs text-zinc-400 mt-1 max-w-2xl">
                Controla o volume total de figurinhas enviadas no grupo e espaça envios em rajada para evitar bloqueio ou queda do número.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={savingGlobal}
            onClick={handleToggleGlobalLimit}
            className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
              globalLimitEnabled
                ? 'bg-zinc-800 hover:bg-zinc-700 text-white'
                : 'bg-blue-600 hover:bg-blue-500 text-white'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            {globalLimitEnabled ? 'Desativar limite global' : 'Ativar limite global'}
          </button>
        </div>

        <div className="p-6 space-y-5">
          {/* Live sliding-window usage strip */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pb-5 border-b border-zinc-800">
            <div>
              <p className="text-xs text-zinc-400">Envios no último minuto</p>
              <p className="mt-1 text-lg font-mono tabular-nums font-semibold text-white">
                {liveGlobal.sentLastMinute}{' '}
                <span className="text-xs font-normal text-zinc-400">/ {liveGlobal.maxPerMinute} min</span>
              </p>
            </div>

            <div>
              <p className="text-xs text-zinc-400">Envios na última hora</p>
              <p className="mt-1 text-lg font-mono tabular-nums font-semibold text-white">
                {liveGlobal.sentLastHour}{' '}
                <span className="text-xs font-normal text-zinc-400">/ {liveGlobal.maxPerHour} h</span>
              </p>
            </div>

            <div>
              <p className="text-xs text-zinc-400">Pedidos barrados por segurança</p>
              <p className="mt-1 text-lg font-mono tabular-nums font-semibold text-white">
                {liveGlobal.blockedRequests}
                {cooldownRemainingSec > 0 && (
                  <span className="ml-2 text-xs font-semibold text-amber-300">
                    · Pausa {cooldownRemainingSec}s
                  </span>
                )}
              </p>
            </div>
          </div>

          {cooldownRemainingSec > 0 && (
            <div className="p-3 rounded-lg bg-amber-950/50 border border-amber-800/70 text-xs text-amber-200">
              Pausa preventiva ativa: o WhatsApp sinalizou limite temporário e os envios serão retomados em {cooldownRemainingSec}s.
            </div>
          )}

          {/* Presets */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs font-medium text-zinc-300">Perfis prontos de segurança:</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {GLOBAL_PRESETS.map((preset) => {
                const isSelected =
                  globalMaxPerMin === preset.perMin &&
                  globalMaxPerHour === preset.perHour &&
                  globalMinDelayMs === preset.delayMs;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleApplyPreset(preset)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                      isSelected
                        ? 'bg-blue-600 border-blue-500 text-white'
                        : 'bg-[#09090B] border-zinc-800 text-zinc-300 hover:bg-zinc-900'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Numeric settings */}
          <form onSubmit={handleSaveGlobalLimits} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="gl-per-min">
                  Máx. envios / minuto (1–60)
                </label>
                <input
                  id="gl-per-min"
                  type="number"
                  min={1}
                  max={60}
                  value={globalMaxPerMin}
                  onChange={(e) => setGlobalMaxPerMin(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="gl-per-hour">
                  Máx. envios / hora (10–1000)
                </label>
                <input
                  id="gl-per-hour"
                  type="number"
                  min={10}
                  max={1000}
                  value={globalMaxPerHour}
                  onChange={(e) => setGlobalMaxPerHour(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="gl-delay">
                  Pausa mínima entre envios (ms)
                </label>
                <input
                  id="gl-delay"
                  type="number"
                  min={0}
                  max={10000}
                  step={100}
                  value={globalMinDelayMs}
                  onChange={(e) => setGlobalMinDelayMs(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
                />
              </div>
            </div>

            {globalError && (
              <div className="p-3 rounded-lg bg-red-950/60 border border-red-900/70 text-xs text-red-300">
                {globalError}
              </div>
            )}

            {globalFeedback && (
              <div className="p-3 rounded-lg bg-emerald-950/50 border border-emerald-800/70 text-xs text-emerald-300">
                {globalFeedback}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-zinc-400">
                Intervalo atual entre figurinhas: {(globalMinDelayMs / 1000).toFixed(1)}s (+ variação automática anti-robô).
              </p>
              <button
                type="submit"
                disabled={savingGlobal}
                className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Save className="w-3.5 h-3.5" />
                {savingGlobal ? 'Salvando...' : 'Salvar limite global'}
              </button>
            </div>
          </form>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Optimization Form */}
        <form
          onSubmit={handleSave}
          className="lg:col-span-7 bg-[#121318] border border-zinc-800 rounded-xl p-6 space-y-5"
        >
          <div className="pb-4 border-b border-zinc-800">
            <h3 className="text-lg font-semibold text-white">
              Ajustes de Proteção e Velocidade (Render Free Tier)
            </h3>
            <p className="text-xs text-zinc-400 mt-0.5">
              Otimizado para respostas rápidas dentro dos 512 MB gratuitos do Render
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="opt-dur">
                Duração máxima do vídeo (fixo)
              </label>
              <input
                id="opt-dur"
                type="text"
                readOnly
                value="10 segundos (fixo)"
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-300 focus:outline-none cursor-default"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="opt-kb">
                Qualidade e peso máximo WebP (fixo)
              </label>
              <input
                id="opt-kb"
                type="text"
                readOnly
                value="495 KB · Alta nitidez (fixo)"
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-300 focus:outline-none cursor-default"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="opt-fps">
                Fluidez de quadros (fixo)
              </label>
              <input
                id="opt-fps"
                type="text"
                readOnly
                value="8–12 FPS · 512px (fixo)"
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-300 focus:outline-none cursor-default"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="opt-aud">
                Bitrate do áudio Opus (fixo)
              </label>
              <input
                id="opt-aud"
                type="text"
                readOnly
                value="48 kbps Opus nítido (fixo)"
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-300 focus:outline-none cursor-default"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="opt-cooldown">
                Proteção anti-flood por usuário/IP (segundos)
              </label>
              <input
                id="opt-cooldown"
                type="number"
                min={0}
                max={30}
                value={cooldownSec}
                onChange={(e) => setCooldownSec(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="opt-mb">
                Limite de download de vídeo (MB)
              </label>
              <input
                id="opt-mb"
                type="number"
                min={5}
                max={100}
                value={maxDownloadMb}
                onChange={(e) => setMaxDownloadMb(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="opt-queue">
                Limite máximo da fila (1–200 pessoas)
              </label>
              <input
                id="opt-queue"
                type="number"
                min={1}
                max={200}
                value={maxQueueSize}
                onChange={(e) => setMaxQueueSize(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="opt-jobs">
                Ordem de execução
              </label>
              <select
                id="opt-jobs"
                value={maxConcurrentJobs}
                onChange={(e) => setMaxConcurrentJobs(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
              >
                <option value={1}>1 por vez (1º → 2º → 3º mais rápido e leve)</option>
                <option value={2}>2 simultâneos (Paralelo)</option>
                <option value={3}>3 simultâneos (Alta vazão)</option>
              </select>
            </div>
          </div>

          {savedMsg && (
            <div className="p-3 rounded-lg bg-emerald-950/50 border border-emerald-800/70 text-xs text-emerald-300">
              {savedMsg}
            </div>
          )}

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap"
          >
            <Save className="w-4 h-4" />
            {saving ? 'Salvando...' : 'Aplicar proteções e otimizações'}
          </button>
        </form>

        {/* Render 24/7 Checklist & Memory Meter */}
        <div className="lg:col-span-5 bg-[#121318] border border-zinc-800 rounded-xl p-6 flex flex-col justify-between space-y-5">
          <div>
            <div className="flex items-center gap-2.5 mb-4">
              <Cpu className="w-5 h-5 text-zinc-300" />
              <h3 className="text-base font-semibold text-white">
                Monitor 24/7 no Render Grátis
              </h3>
            </div>

            <div className="p-4 rounded-xl bg-[#09090B] border border-zinc-800 space-y-2">
              <div className="flex justify-between text-xs">
                <span className="text-zinc-400">Uso atual de RAM</span>
                <span className="font-mono tabular-nums font-semibold text-white">
                  {metrics.rssMb} / 512 MB ({ramPercent}%)
                </span>
              </div>
              <div className="h-2 w-full bg-zinc-800 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all ${
                    ramPercent > 80 ? 'bg-red-500' : ramPercent > 60 ? 'bg-amber-500' : 'bg-blue-500'
                  }`}
                  style={{ width: `${ramPercent}%` }}
                />
              </div>
              <p className="text-xs text-zinc-400 font-mono tabular-nums">
                Fila: {metrics.activeJobs} ativo(s) · {metrics.queuedJobs} aguardando · Uptime {metrics.uptimeSec}s
              </p>
            </div>

            <div className="mt-5 space-y-3 text-xs text-zinc-400 leading-relaxed">
              <p className="font-semibold text-white text-sm">
                Como deixar online 24h no Render Free:
              </p>
              <p>
                1. Suba o repositório no Render usando <code className="bg-[#09090B] border border-zinc-800 text-zinc-200 px-1 rounded">render.yaml</code> + <code className="bg-[#09090B] border border-zinc-800 text-zinc-200 px-1 rounded">Dockerfile</code> (FFmpeg + yt-dlp + limite 384MB Node).
              </p>
              <p>
                2. Exporte sua sessão na aba <strong className="text-zinc-200">Conexão e Fila</strong> e cole na variável <code className="bg-[#09090B] border border-zinc-800 text-zinc-200 px-1 rounded">WHATSAPP_SESSION_B64</code> no Render.
              </p>
              <p>
                3. Cadastre um ping gratuito (UptimeRobot ou cron-job.org) a cada 5 minutos na rota abaixo:
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 pt-2 border-t border-zinc-800">
            <input
              type="text"
              readOnly
              value={healthUrl}
              className="flex-1 min-w-0 px-3 py-2 text-xs font-mono bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-300"
            />
            <button
              type="button"
              onClick={handleCopyHealth}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-white rounded-lg whitespace-nowrap shrink-0"
            >
              {copiedHealth ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedHealth ? 'Copiado' : 'Copiar /health'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
