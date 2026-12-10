import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, Loader2, Lock } from 'lucide-react';
import { adminLogin, ApiError, fetchAdminState, fetchPublicState } from './api';
import type { AdminTabId } from './components/AdminStudio';
import { PublicHome } from './components/PublicHome';
import type { DashboardState, PublicDashboardState } from './types';

const AdminStudio = lazy(() => import('./components/AdminStudio'));

const INITIAL_PUBLIC_STATE: PublicDashboardState = {
  siteTitle: 'Crie figurinhas direto para o grupo',
  siteDescription:
    'Cole um link do TikTok, Instagram ou X (Twitter), escolha se deseja figurinha com som ou normal e acompanhe sua posição na fila em tempo real.',
  botName: 'Neitan',
  botOnline: false,
  groupConfigured: false,
  groupName: 'Grupo de Figurinhas',
  groupInviteLink: 'https://chat.whatsapp.com/EvcrLt6kWm5CeGweZpIQKP?s=cl&p=i&iam=2',
  channelConfigured: false,
  channelName: 'Canal As Figurinhas',
  channelInviteLink: '',
  channelBroadcastEnabled: true,
  maintenanceMode: false,
  maintenanceMessage: 'O sistema entrará em atualização em instantes. Novos pedidos estão pausados temporariamente.',
  maxQueueSize: 15,
  estimatedWaitSec: 8,
  queue: [],
  recentJobs: [],
  stats: {
    totalStickers: 0,
    totalAudioStickers: 0,
    avgProcessMs: 0,
  },
};

export default function App() {
  const [publicState, setPublicState] = useState<PublicDashboardState>(INITIAL_PUBLIC_STATE);
  const [adminOpen, setAdminOpen] = useState(false);
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [adminData, setAdminData] = useState<DashboardState | null>(null);
  const [activeTab, setActiveTab] = useState<AdminTabId>('connection');
  const [passcodeInput, setPasscodeInput] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Public SSE + Initial fetch (sanitized public data only)
  useEffect(() => {
    fetchPublicState()
      .then((next) => setPublicState(next))
      .catch(() => {});

    const es = new EventSource('/api/public/events');
    es.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data) as PublicDashboardState;
        setPublicState(parsed);
      } catch {
        // Ignore malformed SSE chunk
      }
    };

    return () => {
      es.close();
    };
  }, []);

  // Live polling for Admin Studio ONLY when open & authenticated in memory
  useEffect(() => {
    if (!adminOpen || !adminToken) return;

    const refreshAdmin = () => {
      fetchAdminState(adminToken)
        .then((next) => setAdminData(next))
        .catch((err) => {
          if (err instanceof ApiError && err.status === 401) {
            setAdminToken(null);
            setAdminData(null);
            setLoginError('Sessão ADM expirada. Digite a senha novamente.');
          }
        });
    };

    refreshAdmin();
    const timer = setInterval(refreshAdmin, 2500);
    return () => clearInterval(timer);
  }, [adminOpen, adminToken]);

  function handleAdminStateUpdate(next: DashboardState) {
    setAdminData(next);
    fetchPublicState()
      .then((pub) => setPublicState(pub))
      .catch(() => {});
  }

  async function handleAdminLogin(e: FormEvent) {
    e.preventDefault();
    if (!passcodeInput.trim()) return;
    setLoginBusy(true);
    setLoginError(null);
    try {
      const res = await adminLogin(passcodeInput);
      setAdminToken(res.token);
      setAdminData(res.state);
      setPasscodeInput('');
    } catch (err) {
      setLoginError((err as Error).message);
    } finally {
      setLoginBusy(false);
    }
  }

  function handleAdminLogout() {
    setAdminToken(null);
    setAdminData(null);
    setPasscodeInput('');
    setLoginError(null);
    setAdminOpen(false);
  }

  async function handleManualRefresh() {
    if (!adminToken) return;
    setRefreshing(true);
    try {
      setAdminData(await fetchAdminState(adminToken));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAdminToken(null);
        setAdminData(null);
      }
    } finally {
      setRefreshing(false);
    }
  }

  let viewContent: React.ReactNode;

  if (!adminOpen) {
    viewContent = (
      <PublicHome
        publicState={publicState}
        onPublicStateUpdate={setPublicState}
        onOpenAdmin={() => {
          setLoginError(null);
          setAdminOpen(true);
        }}
      />
    );
  } else if (!adminToken || !adminData) {
    viewContent = (
      <div className="min-h-[100dvh] bg-[#09090B] text-zinc-100 flex items-center justify-center p-4 bg-[radial-gradient(ellipse_75%_45%_at_50%_0%,rgba(37,99,235,0.14),transparent)]">
        <div className="w-full max-w-md bg-[#121318] border border-zinc-800/90 rounded-2xl p-6 sm:p-8 shadow-[0_20px_50px_rgba(0,0,0,0.45)] space-y-6">
          <div className="flex items-center justify-between gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400">
              <Lock className="w-5 h-5" />
            </div>
            <button
              type="button"
              onClick={() => setAdminOpen(false)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Voltar ao site
            </button>
          </div>

          <div>
            <h1 className="font-display text-xl font-bold text-white">
              Acesso ao Painel ADM
            </h1>
            <p className="text-sm text-zinc-400 mt-1">
              Digite a senha de administrador para conectar o WhatsApp, configurar o grupo e editar a descrição do site.
            </p>
          </div>

          <form onSubmit={handleAdminLogin} className="space-y-4">
            <div>
              <label htmlFor="admin-passcode" className="block text-xs font-medium text-zinc-300 mb-1.5">
                Senha ADM
              </label>
              <input
                id="admin-passcode"
                type="password"
                autoFocus
                value={passcodeInput}
                onChange={(e) => setPasscodeInput(e.target.value)}
                placeholder="Digite a senha do ADM"
                className="w-full px-3.5 py-2.5 text-base sm:text-sm font-mono bg-[#09090B] border border-zinc-800 rounded-xl text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500 transition-colors"
              />
            </div>

            {loginError && (
              <div className="p-3 rounded-xl bg-red-950/60 border border-red-900/70 text-xs text-red-300">
                {loginError}
              </div>
            )}

            <button
              type="submit"
              disabled={loginBusy || !passcodeInput.trim()}
              className="w-full py-3 px-4 bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-sm font-semibold rounded-xl transition-colors whitespace-nowrap"
            >
              {loginBusy ? 'Verificando...' : 'Entrar nas configurações'}
            </button>
          </form>
        </div>
      </div>
    );
  } else {
    viewContent = (
      <Suspense
        fallback={
          <div className="min-h-screen bg-[#09090B] text-zinc-300 flex items-center justify-center gap-2.5 text-sm">
            <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
            Carregando painel ADM...
          </div>
        }
      >
        <AdminStudio
          adminToken={adminToken}
          adminData={adminData}
          activeTab={activeTab}
          refreshing={refreshing}
          onSelectTab={setActiveTab}
          onBackToSite={() => setAdminOpen(false)}
          onRefresh={handleManualRefresh}
          onLogout={handleAdminLogout}
          onStateUpdate={handleAdminStateUpdate}
        />
      </Suspense>
    );
  }

  return <>{viewContent}</>;
}
