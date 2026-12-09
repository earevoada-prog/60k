import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  LogOut,
  PauseCircle,
  Play,
  Power,
  QrCode,
  RefreshCw,
  Save,
  Smartphone,
  Upload,
  WifiOff,
} from 'lucide-react';
import {
  connectWhatsApp,
  disconnectWhatsApp,
  exportSessionBackup,
  logoutWhatsApp,
  pingWhatsAppHealth,
  restoreSessionBackup,
  updateBotConfig,
} from '../api';
import type { ConnectionQuality, DashboardState } from '../types';

export const WA_BROWSER_SESSION_KEY = 'zapsticker_wa_session_v1';
export const WA_MANUAL_LOGOUT_KEY = 'zapsticker_manual_logout_v1';

export interface BrowserSavedSession {
  sessionB64: string;
  savedAt: string;
  userName: string;
}

interface ConnectionTabProps {
  adminToken: string;
  data: DashboardState;
  onStateUpdate: (next: DashboardState) => void;
}

const QUALITY_META: Record<
  ConnectionQuality,
  { title: string; detail: string; textTone: string; boxTone: string; iconBg: string }
> = {
  excelente: {
    title: 'Conexão Excelente',
    detail: 'Socket WhatsApp respondendo rápido e estável.',
    textTone: 'text-emerald-300',
    boxTone: 'bg-emerald-950/35 border-emerald-800/60',
    iconBg: 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400',
  },
  estavel: {
    title: 'Conexão Estável',
    detail: 'Operando normalmente com latência moderada.',
    textTone: 'text-emerald-300',
    boxTone: 'bg-emerald-950/25 border-emerald-800/50',
    iconBg: 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400',
  },
  instavel: {
    title: 'Conexão Instável',
    detail: 'Latência alta ou reconectando automaticamente.',
    textTone: 'text-amber-300',
    boxTone: 'bg-amber-950/35 border-amber-800/60',
    iconBg: 'bg-amber-500/15 border-amber-500/30 text-amber-400',
  },
  offline: {
    title: 'Desconectado',
    detail: 'Faça login via QR Code ou Código por Número para iniciar.',
    textTone: 'text-zinc-200',
    boxTone: 'bg-[#121318] border-zinc-800',
    iconBg: 'bg-[#09090B] border-zinc-800 text-zinc-400',
  },
};

export function ConnectionTab({ adminToken, data, onStateUpdate }: ConnectionTabProps) {
  const { bot, config, logs, metrics } = data;
  const [loginMode, setLoginMode] = useState<'qr' | 'pairing'>('qr');
  const [phoneInput, setPhoneInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [pinging, setPinging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [backupB64, setBackupB64] = useState('');
  const [restoreInput, setRestoreInput] = useState('');
  const [copied, setCopied] = useState(false);
  const [queueLimitInput, setQueueLimitInput] = useState<number>(
    config.optimization.maxQueueSize ?? 15
  );
  const [savingQueueLimit, setSavingQueueLimit] = useState(false);
  const [queueLimitMsg, setQueueLimitMsg] = useState<string | null>(null);
  const [maintenanceMessageInput, setMaintenanceMessageInput] = useState<string>(
    config.maintenanceMessage ??
      'O sistema entrará em atualização em instantes. Novos pedidos estão pausados temporariamente.'
  );
  const [savingMaintenance, setSavingMaintenance] = useState(false);
  const [maintenanceFeedback, setMaintenanceFeedback] = useState<string | null>(null);

  useEffect(() => {
    setQueueLimitInput(config.optimization.maxQueueSize ?? 15);
  }, [config.optimization.maxQueueSize]);

  useEffect(() => {
    if (typeof config.maintenanceMessage === 'string' && config.maintenanceMessage.trim()) {
      setMaintenanceMessageInput(config.maintenanceMessage);
    }
  }, [config.maintenanceMessage]);

  const isConnected = bot.connectionState === 'connected';
  const isBusyConnecting = bot.connectionState === 'connecting';
  const quality = QUALITY_META[bot.connectionQuality];

  async function handleSwitchLoginMode(nextMode: 'qr' | 'pairing') {
    if (nextMode === loginMode) return;
    setError(null);
    setLoginMode(nextMode);
    if (
      !isConnected &&
      (bot.connectionState === 'qr' ||
        bot.connectionState === 'pairing' ||
        bot.connectionState === 'connecting')
    ) {
      setBusy(true);
      try {
        onStateUpdate(await disconnectWhatsApp(adminToken));
      } catch {
        // Ignore disconnect error when switching mode
      } finally {
        setBusy(false);
      }
    }
  }

  async function handleConnect() {
    setError(null);
    setBusy(true);
    try {
      try {
        localStorage.removeItem(WA_MANUAL_LOGOUT_KEY);
      } catch {
        // Ignore
      }
      const next = await connectWhatsApp(
        adminToken,
        loginMode === 'pairing' ? phoneInput : undefined
      );
      onStateUpdate(next);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDisconnect() {
    setError(null);
    setBusy(true);
    try {
      onStateUpdate(await disconnectWhatsApp(adminToken));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    setError(null);
    setBusy(true);
    try {
      try {
        localStorage.removeItem(WA_BROWSER_SESSION_KEY);
        localStorage.setItem(WA_MANUAL_LOGOUT_KEY, '1');
      } catch {
        // Ignore
      }
      onStateUpdate(await logoutWhatsApp(adminToken));
      setBackupB64('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleReconnectBrowserSession() {
    if (!browserSaved?.sessionB64) return;
    setError(null);
    setBusy(true);
    try {
      try {
        localStorage.removeItem(WA_MANUAL_LOGOUT_KEY);
      } catch {
        // Ignore
      }
      const next = await restoreSessionBackup(adminToken, browserSaved.sessionB64);
      onStateUpdate(next);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleTestHealth() {
    setPinging(true);
    try {
      onStateUpdate(await pingWhatsAppHealth(adminToken));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPinging(false);
    }
  }

  async function handleExportSession() {
    setError(null);
    try {
      const res = await exportSessionBackup(adminToken);
      setBackupB64(res.sessionB64);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handleRestoreSession() {
    if (!restoreInput.trim()) return;
    setError(null);
    setBusy(true);
    try {
      const next = await restoreSessionBackup(adminToken, restoreInput);
      onStateUpdate(next);
      setRestoreInput('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function handleCopyBackup() {
    if (!backupB64) return;
    navigator.clipboard.writeText(backupB64);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  async function handleSaveQueueLimit(overrideLimit?: number) {
    const rawVal = overrideLimit ?? queueLimitInput;
    const clamped = Math.max(1, Math.min(200, Math.round(Number(rawVal) || 15)));
    setQueueLimitInput(clamped);
    setError(null);
    setQueueLimitMsg(null);
    setSavingQueueLimit(true);
    try {
      const next = await updateBotConfig(adminToken, {
        optimization: {
          ...config.optimization,
          maxQueueSize: clamped,
        },
      });
      onStateUpdate(next);
      setQueueLimitMsg(`Limite da fila atualizado para ${next.config.optimization.maxQueueSize} pessoas.`);
      setTimeout(() => setQueueLimitMsg(null), 3500);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSavingQueueLimit(false);
    }
  }

  async function handleToggleMaintenance(nextPaused: boolean) {
    setError(null);
    setMaintenanceFeedback(null);
    setSavingMaintenance(true);
    try {
      const next = await updateBotConfig(adminToken, {
        maintenanceMode: nextPaused,
        maintenanceMessage:
          maintenanceMessageInput.trim() ||
          'O sistema entrará em atualização em instantes. Novos pedidos estão pausados temporariamente.',
      });
      onStateUpdate(next);
      setMaintenanceFeedback(
        nextPaused
          ? 'Novos pedidos pausados! A fila atual continuará sendo entregue até zerar.'
          : 'Pedidos reativados no site e no grupo.'
      );
      setTimeout(() => setMaintenanceFeedback(null), 4000);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSavingMaintenance(false);
    }
  }

  async function handleSaveMaintenanceMessage() {
    setError(null);
    setMaintenanceFeedback(null);
    setSavingMaintenance(true);
    try {
      const next = await updateBotConfig(adminToken, {
        maintenanceMessage:
          maintenanceMessageInput.trim() ||
          'O sistema entrará em atualização em instantes. Novos pedidos estão pausados temporariamente.',
      });
      onStateUpdate(next);
      setMaintenanceFeedback('Mensagem de atualização salva.');
      setTimeout(() => setMaintenanceFeedback(null), 3500);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSavingMaintenance(false);
    }
  }

  const formattedPairingCode = bot.pairingCode
    ? bot.pairingCode.length === 8 && !bot.pairingCode.includes('-')
      ? `${bot.pairingCode.slice(0, 4)}-${bot.pairingCode.slice(4)}`
      : bot.pairingCode
    : null;

  let browserSaved: BrowserSavedSession | null = null;
  try {
    const raw = localStorage.getItem(WA_BROWSER_SESSION_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as BrowserSavedSession;
      if (parsed?.sessionB64) browserSaved = parsed;
    }
  } catch {
    browserSaved = null;
  }

  return (
    <div className="space-y-6">
      {/* Connection Quality & Health Sector */}
      <section className={`border rounded-xl p-5 ${quality.boxTone}`}>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className={`w-10 h-10 rounded-lg border flex items-center justify-center shrink-0 ${quality.iconBg}`}>
              {bot.connectionQuality === 'excelente' || bot.connectionQuality === 'estavel' ? (
                <CheckCircle2 className="w-5 h-5" />
              ) : bot.connectionQuality === 'instavel' ? (
                <AlertTriangle className="w-5 h-5" />
              ) : (
                <WifiOff className="w-5 h-5" />
              )}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className={`text-base font-semibold ${quality.textTone}`}>
                  Saúde da Conexão: {quality.title}
                </h2>
                <span className="text-xs text-zinc-400">· {quality.detail}</span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-zinc-400 font-mono tabular-nums">
                <span>
                  Latência WhatsApp:{' '}
                  {bot.socketLatencyMs !== null ? `${bot.socketLatencyMs} ms` : '—'}
                </span>
                <span aria-hidden="true">·</span>
                <span>Reconexões: {bot.reconnectAttempts}</span>
                <span aria-hidden="true">·</span>
                <span>
                  Última checagem:{' '}
                  {bot.lastHealthCheckAt
                    ? new Date(bot.lastHealthCheckAt).toLocaleTimeString('pt-BR')
                    : '—'}
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            disabled={!isConnected || pinging}
            onClick={handleTestHealth}
            className="inline-flex items-center gap-2 px-3.5 py-2 bg-[#09090B] hover:bg-zinc-900 disabled:opacity-50 border border-zinc-800 text-zinc-200 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Activity className="w-3.5 h-3.5" />
            {pinging ? 'Testando sinal...' : 'Testar conexão agora'}
          </button>
        </div>
      </section>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#121318] border border-zinc-800 rounded-xl p-4">
          <p className="text-xs font-medium text-zinc-400">Figurinhas geradas</p>
          <p className="mt-1 text-2xl font-bold text-white font-mono tabular-nums">
            {config.stats.totalStickers}
          </p>
          <p className="mt-1 text-xs text-zinc-400 font-mono tabular-nums">
            {config.stats.totalAudioStickers} com áudio
          </p>
        </div>
        <div className="bg-[#121318] border border-zinc-800 rounded-xl p-4">
          <p className="text-xs font-medium text-zinc-400">Velocidade média</p>
          <p className="mt-1 text-2xl font-bold text-white font-mono tabular-nums">
            {config.stats.avgProcessMs > 0 ? `${config.stats.avgProcessMs} ms` : '—'}
          </p>
          <p className="mt-1 text-xs text-zinc-400">Site + grupo em tempo real</p>
        </div>
        <div className="bg-[#121318] border border-zinc-800 rounded-xl p-4">
          <p className="text-xs font-medium text-zinc-400">Boas-vindas enviadas</p>
          <p className="mt-1 text-2xl font-bold text-white font-mono tabular-nums">
            {config.stats.welcomesSent}
          </p>
          <p className="mt-1 text-xs text-zinc-400 truncate">
            {config.targetGroupName ? config.targetGroupName : 'Somente grupo ativo'}
          </p>
        </div>
        <div className="bg-[#121318] border border-zinc-800 rounded-xl p-4">
          <p className="text-xs font-medium text-zinc-400">Memória Render</p>
          <p className="mt-1 text-2xl font-bold text-white font-mono tabular-nums">
            {metrics.rssMb} MB
          </p>
          <p className="mt-1 text-xs text-zinc-400 font-mono tabular-nums">
            Limite Free Tier: 512 MB
          </p>
        </div>
      </div>

      {/* Main Connection Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-7 bg-[#121318] border border-zinc-800 rounded-xl p-6 flex flex-col justify-between">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-zinc-800">
              <div>
                <h3 className="text-lg font-semibold text-white">
                  Login e Sessão WhatsApp
                </h3>
                <p className="text-xs text-zinc-400 mt-0.5">
                  Conecte via QR Code ou código numérico com reconexão automática
                </p>
              </div>

              {!isConnected && (
                <div className="flex items-center gap-1 p-1 bg-[#09090B] border border-zinc-800 rounded-lg">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleSwitchLoginMode('qr')}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      loginMode === 'qr'
                        ? 'bg-blue-600 text-white'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    QR Code
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleSwitchLoginMode('pairing')}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      loginMode === 'pairing'
                        ? 'bg-blue-600 text-white'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Código por Número
                  </button>
                </div>
              )}
            </div>

            {error && (
              <div className="mt-4 p-3 rounded-lg bg-red-950/60 border border-red-900/70 text-xs text-red-300">
                {error}
              </div>
            )}

            {bot.lastDisconnectReason && !isConnected && (
              <div className="mt-4 p-3 rounded-lg bg-amber-950/50 border border-amber-800/70 text-xs text-amber-200">
                {bot.lastDisconnectReason}
              </div>
            )}

            {isConnected && bot.connectedUser && (
              <div className="mt-6 space-y-4">
                <div className="p-4 rounded-lg bg-[#09090B] border border-zinc-800 flex items-center justify-between gap-4">
                  <div>
                    <p className="text-xs font-medium text-zinc-400">Aparelho conectado</p>
                    <p className="text-base font-semibold text-white mt-0.5">
                      {bot.connectedUser.name}
                    </p>
                    <p className="text-xs text-zinc-400 font-mono mt-0.5">
                      {bot.connectedUser.id}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-xs text-zinc-400">Conectado desde</p>
                    <p className="text-xs font-semibold font-mono tabular-nums text-zinc-100 mt-0.5">
                      {bot.connectedAt
                        ? new Date(bot.connectedAt).toLocaleTimeString('pt-BR')
                        : 'Agora'}
                    </p>
                  </div>
                </div>

                <div className="text-sm text-zinc-400 leading-relaxed">
                  Sessão ativa com proteção anti-queda e reconexão automática caso a conexão oscile.
                </div>
              </div>
            )}

            {!isConnected && loginMode === 'qr' && (
              bot.qrDataUrl ? (
                <div className="mt-6 flex flex-col sm:flex-row items-center gap-6">
                  <div className="p-3 bg-white border border-zinc-700 rounded-xl shrink-0">
                    <img
                      src={bot.qrDataUrl}
                      alt="QR Code para conectar WhatsApp"
                      className="w-52 h-52 object-contain"
                    />
                  </div>
                  <div className="space-y-2 text-sm text-zinc-300">
                    <p className="font-semibold text-white">Como escanear:</p>
                    <p>1. Abra o WhatsApp no celular do bot.</p>
                    <p>2. Toque em Aparelhos conectados.</p>
                    <p>3. Toque em Conectar aparelho e aponte para o QR Code.</p>
                  </div>
                </div>
              ) : isBusyConnecting ? (
                <div className="mt-6 p-4 rounded-lg bg-blue-950/40 border border-blue-800/70 text-sm text-blue-200 flex items-center gap-3">
                  <RefreshCw className="w-5 h-5 text-blue-400 animate-spin shrink-0" />
                  <span>
                    Conectando e sincronizando sessão com o WhatsApp... Aguarde alguns segundos.
                  </span>
                </div>
              ) : (
                <div className="mt-6 p-4 rounded-lg bg-[#09090B] border border-zinc-800 text-sm text-zinc-300 flex items-center gap-3">
                  <QrCode className="w-5 h-5 text-zinc-400 shrink-0" />
                  <span>
                    Clique em <strong className="text-white">Gerar QR Code</strong> abaixo ou alterne para <strong className="text-white">Código por Número</strong> acima.
                  </span>
                </div>
              )
            )}

            {!isConnected && loginMode === 'pairing' && (
              <div className="mt-6 space-y-4">
                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="wa-phone">
                    Número do WhatsApp (com DDI e DDD, ex: 5511999998888)
                  </label>
                  <input
                    id="wa-phone"
                    type="tel"
                    value={phoneInput}
                    onChange={(e) => setPhoneInput(e.target.value)}
                    placeholder="5511999998888"
                    className="w-full px-3.5 py-2.5 text-sm font-mono bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
                  />
                </div>

                {formattedPairingCode && (
                  <div className="p-5 bg-[#09090B] border border-zinc-800 rounded-xl text-center">
                    <p className="text-xs font-medium text-zinc-400">
                      Digite este código no seu WhatsApp
                    </p>
                    <p className="mt-2 text-3xl font-bold tracking-[0.2em] text-white font-mono">
                      {formattedPairingCode}
                    </p>
                    <p className="mt-2 text-xs text-zinc-400">
                      Aparelhos conectados → Conectar aparelho → Conectar com número de telefone
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="mt-6 pt-4 border-t border-zinc-800 flex flex-wrap items-center gap-3">
            {!isConnected ? (
              <>
                <button
                  type="button"
                  disabled={
                    busy ||
                    isBusyConnecting ||
                    (loginMode === 'pairing' && phoneInput.replace(/\D/g, '').length < 10)
                  }
                  onClick={handleConnect}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  {loginMode === 'pairing' ? <Smartphone className="w-4 h-4" /> : <Power className="w-4 h-4" />}
                  {busy || isBusyConnecting
                    ? 'Conectando...'
                    : loginMode === 'pairing'
                      ? 'Gerar código no número'
                      : bot.qrDataUrl
                        ? 'Gerar novo QR Code'
                        : 'Gerar QR Code'}
                </button>

                {(bot.connectionState === 'qr' ||
                  bot.connectionState === 'pairing' ||
                  bot.connectionState === 'connecting') && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleDisconnect}
                    className="inline-flex items-center gap-2 px-4 py-2 bg-[#09090B] hover:bg-zinc-900 border border-zinc-800 text-zinc-300 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    Cancelar
                  </button>
                )}
              </>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={handleDisconnect}
                className="inline-flex items-center gap-2 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <RefreshCw className="w-4 h-4" />
                Reiniciar socket
              </button>
            )}

            {(isConnected || bot.hasSavedSession) && (
              <button
                type="button"
                disabled={busy}
                onClick={handleLogout}
                className="inline-flex items-center gap-2 px-4 py-2 bg-red-950/40 hover:bg-red-900/50 border border-red-900/70 text-red-300 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <LogOut className="w-4 h-4" />
                Deslogar aparelho
              </button>
            )}
          </div>
        </div>

        {/* Render & Browser Session Persistence Card */}
        <div className="lg:col-span-5 bg-[#121318] border border-zinc-800 rounded-xl p-6 flex flex-col justify-between">
          <div>
            <h3 className="text-base font-semibold text-white">
              Backup de Sessão WhatsApp
            </h3>
            <p className="text-sm text-zinc-400 mt-1.5 leading-relaxed">
              Exporte sua sessão conectada em Base64 para usar em <code className="text-xs bg-[#09090B] border border-zinc-800 text-zinc-200 px-1.5 py-0.5 rounded">WHATSAPP_SESSION_B64</code> ou restaurar manualmente aqui no painel ADM.
            </p>

            {browserSaved && (
              <div className="mt-4 p-3.5 rounded-lg bg-emerald-950/35 border border-emerald-800/60 space-y-2.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-emerald-200">
                    Sessão guardada: {browserSaved.userName}
                  </span>
                  <span className="font-mono tabular-nums text-emerald-300">
                    {new Date(browserSaved.savedAt).toLocaleTimeString('pt-BR')}
                  </span>
                </div>
                {!isConnected && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleReconnectBrowserSession}
                    className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Reconectar com sessão salva
                  </button>
                )}
              </div>
            )}

            <div className="mt-4 space-y-3">
              <button
                type="button"
                disabled={!bot.hasSavedSession}
                onClick={handleExportSession}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap"
              >
                <Download className="w-4 h-4" />
                Exportar sessão (WHATSAPP_SESSION_B64)
              </button>

              {backupB64 && (
                <div className="space-y-2">
                  <textarea
                    readOnly
                    rows={3}
                    value={backupB64}
                    className="w-full p-2.5 text-xs font-mono bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-300"
                  />
                  <button
                    type="button"
                    onClick={handleCopyBackup}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-blue-500/15 text-blue-300 border border-blue-500/30 rounded-lg hover:bg-blue-500/25 whitespace-nowrap"
                  >
                    {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copied ? 'Copiado!' : 'Copiar variável Base64'}
                  </button>
                </div>
              )}
            </div>

            <div className="mt-6 pt-4 border-t border-zinc-800 space-y-2">
              <label className="block text-xs font-medium text-zinc-300" htmlFor="restore-b64">
                Restaurar sessão manualmente
              </label>
              <div className="flex gap-2">
                <input
                  id="restore-b64"
                  type="text"
                  value={restoreInput}
                  onChange={(e) => setRestoreInput(e.target.value)}
                  placeholder="Cole o código Base64 aqui"
                  className="flex-1 min-w-0 px-3 py-2 text-xs font-mono bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  disabled={!restoreInput.trim() || busy}
                  onClick={handleRestoreSession}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-[#09090B] border border-zinc-800 hover:bg-zinc-900 disabled:opacity-50 text-zinc-200 rounded-lg whitespace-nowrap shrink-0"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Restaurar
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Pause New Orders for System Update */}
      <section
        className={`border rounded-xl p-5 space-y-4 ${
          config.maintenanceMode
            ? 'bg-amber-950/35 border-amber-700/70'
            : 'bg-[#121318] border-zinc-800'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div
              className={`w-10 h-10 rounded-lg border flex items-center justify-center shrink-0 ${
                config.maintenanceMode
                  ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                  : 'bg-[#09090B] border-zinc-800 text-zinc-400'
              }`}
            >
              <PauseCircle className="w-5 h-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-semibold text-white">
                  Pausar Novos Pedidos (Modo Atualização)
                </h3>
                <span
                  className={`text-xs font-semibold ${
                    config.maintenanceMode ? 'text-amber-300' : 'text-emerald-400'
                  }`}
                >
                  ·{' '}
                  {config.maintenanceMode
                    ? bot.queue.length === 0
                      ? 'Pausado · Fila zerada, pode atualizar!'
                      : `Pausado · Finalizando ${bot.queue.length} na fila`
                    : 'Recebendo pedidos normalmente'}
                </span>
              </div>
              <p className="text-xs text-zinc-400 mt-1 max-w-2xl">
                Bloqueia novos pedidos no site e no grupo avisando que o sistema entrará em atualização, enquanto termina de entregar quem já estava na fila.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={savingMaintenance}
            onClick={() => handleToggleMaintenance(!config.maintenanceMode)}
            className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
              config.maintenanceMode
                ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                : 'bg-amber-500 hover:bg-amber-400 text-zinc-950'
            }`}
          >
            {config.maintenanceMode ? (
              <>
                <Play className="w-3.5 h-3.5" />
                {savingMaintenance ? 'Salvando...' : 'Liberar pedidos novamente'}
              </>
            ) : (
              <>
                <PauseCircle className="w-3.5 h-3.5" />
                {savingMaintenance ? 'Pausando...' : 'Pausar novos pedidos'}
              </>
            )}
          </button>
        </div>

        <div className="flex flex-col sm:flex-row gap-2 pt-2 border-t border-zinc-800/80">
          <input
            type="text"
            maxLength={240}
            value={maintenanceMessageInput}
            onChange={(e) => setMaintenanceMessageInput(e.target.value)}
            placeholder="Mensagem exibida quando os pedidos estiverem pausados..."
            aria-label="Mensagem de aviso de atualização"
            className="flex-1 min-w-0 px-3 py-2 text-xs bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
          />
          <button
            type="button"
            disabled={savingMaintenance}
            onClick={handleSaveMaintenanceMessage}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-zinc-800 hover:bg-zinc-700 disabled:opacity-60 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Save className="w-3.5 h-3.5" />
            Salvar mensagem
          </button>
        </div>

        {maintenanceFeedback && (
          <div className="p-2.5 rounded-lg bg-emerald-950/45 border border-emerald-800/60 text-xs text-emerald-300">
            {maintenanceFeedback}
          </div>
        )}
      </section>

      {/* Live Request Queue */}
      <div className="bg-[#121318] border border-zinc-800 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-white">
              Fila de Pedidos em Tempo Real
            </h3>
            <p className="text-xs text-zinc-400">
              Pedidos feitos pelo site e comandos enviados direto no grupo. Limite atual de {bot.maxQueueSize} pessoas na fila.
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-zinc-300 font-semibold shrink-0">
            {bot.queue.length} / {bot.maxQueueSize}
          </span>
        </div>

        {/* Queue Capacity Control */}
        <div className="px-6 py-3.5 bg-[#09090B]/70 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="conn-queue-limit" className="text-xs font-medium text-zinc-300">
              Capacidade da fila (1–200):
            </label>
            <div className="flex items-center gap-1.5">
              {[15, 30, 50, 100].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  disabled={savingQueueLimit}
                  onClick={() => handleSaveQueueLimit(preset)}
                  className={`px-2.5 py-1 text-xs font-mono rounded-md border transition-colors whitespace-nowrap ${
                    bot.maxQueueSize === preset
                      ? 'bg-blue-600 border-blue-500 text-white'
                      : 'bg-[#121318] border-zinc-800 text-zinc-300 hover:bg-zinc-900'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <input
              id="conn-queue-limit"
              type="number"
              min={1}
              max={200}
              value={queueLimitInput}
              onChange={(e) => setQueueLimitInput(Number(e.target.value))}
              className="w-24 px-2.5 py-1.5 text-xs font-mono tabular-nums bg-[#121318] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
            <button
              type="button"
              disabled={savingQueueLimit}
              onClick={() => handleSaveQueueLimit()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Save className="w-3.5 h-3.5" />
              {savingQueueLimit ? 'Salvando...' : 'Salvar limite'}
            </button>
          </div>
        </div>

        {queueLimitMsg && (
          <div className="px-6 py-2.5 bg-emerald-950/40 border-b border-emerald-800/50 text-xs text-emerald-300">
            {queueLimitMsg}
          </div>
        )}

        {bot.queue.length === 0 ? (
          <div className="p-6 text-center text-sm text-zinc-500">
            Fila livre no momento.
          </div>
        ) : (
          <div className="divide-y divide-zinc-800">
            {bot.queue.map((item) => (
              <div
                key={item.id}
                className="px-6 py-3 flex items-center justify-between gap-4 text-sm"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="font-mono tabular-nums text-xs font-semibold text-zinc-400 shrink-0">
                    #{item.position}
                  </span>
                  <span className="font-medium text-zinc-100 truncate">
                    {item.requesterName}
                  </span>
                  <span className="text-xs text-zinc-400 truncate">
                    · {item.groupName} · <code className="font-mono text-zinc-300">{item.command}</code>
                  </span>
                </div>
                <span
                  className={`text-xs font-medium shrink-0 ${
                    item.status === 'processing' ? 'text-emerald-400' : 'text-amber-300'
                  }`}
                >
                  {item.status === 'processing' ? 'Fazendo agora' : 'Na fila'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Live Activity Feed */}
      <div className="bg-[#121318] border border-zinc-800 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-zinc-800 flex items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-white">Atividade em Tempo Real</h3>
            <p className="text-xs text-zinc-400">
              Pedidos do site, comandos de grupo, downloads e entregas de figurinhas
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-zinc-400 shrink-0">
            {logs.length} evento(s)
          </span>
        </div>

        {logs.length === 0 ? (
          <div className="p-8 text-center text-sm text-zinc-500">
            Nenhum evento registrado ainda.
          </div>
        ) : (
          <div className="divide-y divide-zinc-800 max-h-72 overflow-y-auto">
            {logs.slice(0, 25).map((log) => (
              <div key={log.id} className="px-6 py-2.5 flex items-center justify-between gap-4 text-sm">
                <div className="min-w-0 flex items-center gap-3">
                  <span
                    className={`text-xs font-mono uppercase shrink-0 ${
                      log.level === 'error'
                        ? 'text-red-400'
                        : log.level === 'warn'
                          ? 'text-amber-300'
                          : log.level === 'success'
                            ? 'text-emerald-400'
                            : 'text-zinc-400'
                    }`}
                  >
                    {log.level === 'error'
                      ? 'ERRO'
                      : log.level === 'warn'
                        ? 'AVISO'
                        : log.level === 'success'
                          ? 'OK'
                          : 'INFO'}
                  </span>
                  <span className="text-zinc-200 truncate">{log.message}</span>
                  {log.groupName && (
                    <span className="text-xs text-zinc-400 shrink-0">· {log.groupName}</span>
                  )}
                </div>
                <span className="text-xs font-mono tabular-nums text-zinc-500 shrink-0">
                  {new Date(log.timestamp).toLocaleTimeString('pt-BR')}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
