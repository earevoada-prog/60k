import { useEffect, useRef } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Cpu,
  LogOut,
  PauseCircle,
  Play,
  QrCode,
  RefreshCw,
  Terminal,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { exportSessionBackup, restoreSessionBackup, updateBotConfig } from '../api';
import type { DashboardState } from '../types';
import { CommandsTab } from './CommandsTab';
import {
  ConnectionTab,
  WA_BROWSER_SESSION_KEY,
  WA_MANUAL_LOGOUT_KEY,
  type BrowserSavedSession,
} from './ConnectionTab';
import { ErrorsTab } from './ErrorsTab';
import { GroupsWelcomeTab } from './GroupsWelcomeTab';
import { RenderOptTab } from './RenderOptTab';

export type AdminTabId = 'connection' | 'groups' | 'commands' | 'errors' | 'render';

const NAV_ITEMS: Array<{ id: AdminTabId; label: string; icon: typeof QrCode }> = [
  { id: 'connection', label: 'Conexão e Fila', icon: QrCode },
  { id: 'groups', label: 'Site, Grupo e Canal', icon: Users },
  { id: 'commands', label: 'Comandos e Senha', icon: Terminal },
  { id: 'errors', label: 'Erros', icon: AlertTriangle },
  { id: 'render', label: 'Anti-Ban e Render 24/7', icon: Cpu },
];

interface AdminStudioProps {
  adminToken: string;
  adminData: DashboardState;
  activeTab: AdminTabId;
  refreshing: boolean;
  onSelectTab: (tab: AdminTabId) => void;
  onBackToSite: () => void;
  onRefresh: () => void;
  onLogout: () => void;
  onStateUpdate: (next: DashboardState) => void;
}

export default function AdminStudio({
  adminToken,
  adminData,
  activeTab,
  refreshing,
  onSelectTab,
  onBackToSite,
  onRefresh,
  onLogout,
  onStateUpdate,
}: AdminStudioProps) {
  const lastBackedUpVersionRef = useRef<number>(-1);
  const autoRestoreAttemptedRef = useRef<boolean>(false);

  useEffect(() => {
    if (autoRestoreAttemptedRef.current) return;
    if (
      adminData.bot.connectionState === 'disconnected' &&
      !adminData.bot.hasSavedSession &&
      !adminData.bot.lastDisconnectReason
    ) {
      let manualLogout = false;
      let savedSessionB64 = '';
      try {
        manualLogout = localStorage.getItem(WA_MANUAL_LOGOUT_KEY) === '1';
        const raw = localStorage.getItem(WA_BROWSER_SESSION_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as BrowserSavedSession;
          savedSessionB64 = parsed?.sessionB64 || '';
        }
      } catch {
        // Ignore storage read errors
      }
      if (!manualLogout && savedSessionB64) {
        autoRestoreAttemptedRef.current = true;
        restoreSessionBackup(adminToken, savedSessionB64)
          .then((next) => onStateUpdate(next))
          .catch(() => {});
      }
    }
  }, [
    adminToken,
    adminData.bot.connectionState,
    adminData.bot.hasSavedSession,
    adminData.bot.lastDisconnectReason,
    onStateUpdate,
  ]);

  useEffect(() => {
    const version = adminData.bot.sessionVersion ?? 0;
    if (
      adminData.bot.connectionState === 'connected' &&
      adminData.bot.hasSavedSession &&
      version !== lastBackedUpVersionRef.current
    ) {
      lastBackedUpVersionRef.current = version;
      try {
        localStorage.removeItem(WA_MANUAL_LOGOUT_KEY);
      } catch {
        // Ignore
      }
      exportSessionBackup(adminToken)
        .then((res) => {
          if (!res.sessionB64) return;
          const payload: BrowserSavedSession = {
            sessionB64: res.sessionB64,
            savedAt: new Date().toISOString(),
            userName: adminData.bot.connectedUser?.name || 'WhatsApp Bot',
          };
          try {
            localStorage.setItem(WA_BROWSER_SESSION_KEY, JSON.stringify(payload));
          } catch {
            // Ignore quota errors
          }
        })
        .catch(() => {});
    }
  }, [
    adminToken,
    adminData.bot.connectionState,
    adminData.bot.hasSavedSession,
    adminData.bot.sessionVersion,
    adminData.bot.connectedUser?.name,
  ]);

  const currentNav = NAV_ITEMS.find((n) => n.id === activeTab) || NAV_ITEMS[0];
  const isConnected = adminData.bot.connectionState === 'connected';

  return (
    <div className="min-h-[100dvh] bg-[#09090B] text-zinc-100 flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col bg-[#121318] border-r border-zinc-800 shrink-0">
        <div className="h-16 px-6 flex items-center justify-between border-b border-zinc-800">
          <span className="font-display text-base font-bold tracking-tight text-white whitespace-nowrap truncate">
            {adminData.config.botName || 'Neitan'}
          </span>
        </div>

        <nav className="flex-1 p-4 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            const errorCount = item.id === 'errors' ? (adminData.errors?.length || 0) : 0;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-xl transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-600/15 text-blue-300 border border-blue-500/25'
                    : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 border border-transparent'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-blue-400' : 'text-zinc-500'}`} />
                <span className="truncate">{item.label}</span>
                {errorCount > 0 && (
                  <span className="ml-auto font-mono tabular-nums text-[11px] text-amber-300">
                    {errorCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-zinc-800 space-y-3">
          <div className="flex items-center justify-between gap-2 text-xs text-zinc-400">
            <div className="flex items-center gap-2 min-w-0">
              {isConnected ? (
                <Wifi className="w-4 h-4 text-emerald-400 shrink-0" />
              ) : (
                <WifiOff className="w-4 h-4 text-zinc-500 shrink-0" />
              )}
              <span className="truncate font-medium text-zinc-300">
                {adminData.bot.connectionQuality === 'excelente'
                  ? 'Conexão Excelente'
                  : adminData.bot.connectionQuality === 'estavel'
                    ? 'Conexão Estável'
                    : adminData.bot.connectionQuality === 'instavel'
                      ? 'Conexão Instável'
                      : 'WhatsApp Offline'}
              </span>
            </div>
            {adminData.bot.socketLatencyMs !== null && adminData.bot.socketLatencyMs !== undefined && (
              <span className="font-mono tabular-nums text-[11px] text-zinc-500 shrink-0">
                {adminData.bot.socketLatencyMs}ms
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={onLogout}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-red-300 bg-red-950/40 hover:bg-red-900/50 border border-red-900/70 rounded-xl transition-colors whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sair do ADM
          </button>
        </div>
      </aside>

      {/* Main Admin Shell */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar */}
        <header className="h-16 bg-[#121318] border-b border-zinc-800 px-4 sm:px-8 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2.5 text-sm min-w-0">
            <button
              type="button"
              onClick={onBackToSite}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-zinc-200 bg-zinc-900 hover:bg-zinc-800 border border-zinc-700/80 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Voltar ao site
            </button>
            <span className="hidden sm:inline text-zinc-700" aria-hidden="true">/</span>
            <h1 className="font-semibold text-white truncate">{currentNav.label}</h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-zinc-200 bg-[#09090B] border border-zinc-800 hover:bg-zinc-900 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              Atualizar
            </button>
            <button
              type="button"
              onClick={onLogout}
              className="lg:hidden inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-300 bg-red-950/40 border border-red-900/70 rounded-lg whitespace-nowrap shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sair
            </button>
          </div>
        </header>

        {/* Mobile Nav Bar */}
        <div className="lg:hidden bg-[#121318] border-b border-zinc-800 px-4 py-2 overflow-x-auto flex items-center gap-1.5">
          {NAV_ITEMS.map((item) => {
            const active = activeTab === item.id;
            const errorCount = item.id === 'errors' ? (adminData.errors?.length || 0) : 0;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'bg-blue-600 text-white'
                    : 'bg-[#09090B] border border-zinc-800 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <span>{item.label}</span>
                {errorCount > 0 && (
                  <span className={`font-mono tabular-nums text-[11px] ${active ? 'text-blue-100' : 'text-amber-300'}`}>
                    {errorCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Admin Viewport */}
        <main className="flex-1 p-4 sm:p-8 max-w-6xl w-full mx-auto space-y-6">
          {adminData.config.maintenanceMode && (
            <div className="p-4 rounded-xl bg-amber-950/50 border border-amber-700/80 text-xs text-amber-100 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <PauseCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-amber-200">
                    Modo Atualização ativado · Novos pedidos pausados
                    {adminData.bot.queue.length === 0
                      ? ' (Fila zerada e pronta para atualizar)'
                      : ` (${adminData.bot.queue.length} restante(s) na fila)`}
                  </p>
                  <p className="mt-0.5 text-amber-200/85">
                    {adminData.config.maintenanceMessage}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={async () => {
                  try {
                    onStateUpdate(await updateBotConfig(adminToken, { maintenanceMode: false }));
                  } catch {
                    // Ignore inline toggle error
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Play className="w-3.5 h-3.5" />
                Liberar pedidos
              </button>
            </div>
          )}

          {(!isConnected || (!adminData.config.targetGroupJid && !adminData.config.targetChannelJid)) && (
            <div className="p-4 rounded-xl bg-amber-950/40 border border-amber-800/70 text-xs text-amber-200 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-amber-100">
                    {!isConnected
                      ? 'WhatsApp do bot desconectado no momento'
                      : 'Nenhum grupo ou canal vinculado ainda'}
                  </p>
                  <p className="mt-0.5 text-amber-300/90">
                    {!isConnected
                      ? 'Conecte o WhatsApp na aba Conexão e Fila para receber e enviar figurinhas.'
                      : 'Vincule um grupo ou canal pelo link na aba Site, Grupo e Canal.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onSelectTab(!isConnected ? 'connection' : 'groups')}
                className="px-3.5 py-1.5 bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                {!isConnected ? 'Ir para Conexão' : 'Configurar destino'}
              </button>
            </div>
          )}

          {activeTab === 'connection' && (
            <ConnectionTab
              adminToken={adminToken}
              data={adminData}
              onStateUpdate={onStateUpdate}
            />
          )}
          {activeTab === 'groups' && (
            <GroupsWelcomeTab
              adminToken={adminToken}
              data={adminData}
              onStateUpdate={onStateUpdate}
            />
          )}
          {activeTab === 'commands' && (
            <CommandsTab
              adminToken={adminToken}
              data={adminData}
              onStateUpdate={onStateUpdate}
            />
          )}
          {activeTab === 'errors' && (
            <ErrorsTab
              adminToken={adminToken}
              data={adminData}
              onStateUpdate={onStateUpdate}
            />
          )}
          {activeTab === 'render' && (
            <RenderOptTab
              adminToken={adminToken}
              data={adminData}
              onStateUpdate={onStateUpdate}
            />
          )}
        </main>
      </div>
    </div>
  );
}
