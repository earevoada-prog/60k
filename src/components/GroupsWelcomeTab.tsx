import { useEffect, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Globe,
  Link2,
  Lock,
  Megaphone,
  MessageSquareOff,
  RefreshCw,
  Save,
  Search,
  Trash2,
  Unlink,
  Users,
} from 'lucide-react';
import {
  clearTargetChannel,
  clearTargetGroup,
  deleteGroup,
  lookupChannelByLink,
  lookupGroupByLink,
  selectParticipatingGroup,
  syncChannelByLink,
  syncGroupByLink,
  syncWhatsAppGroups,
  updateBotConfig,
  updateGroup,
  verifyTargetChannel,
  verifyTargetGroup,
} from '../api';
import type { ChannelLookupPreview, DashboardState, GroupLookupPreview } from '../types';

interface GroupsWelcomeTabProps {
  adminToken: string;
  data: DashboardState;
  onStateUpdate: (next: DashboardState) => void;
}

export function GroupsWelcomeTab({
  adminToken,
  data,
  onStateUpdate,
}: GroupsWelcomeTabProps) {
  const { config, bot } = data;
  const [siteTitle, setSiteTitle] = useState(config.siteTitle || '');
  const [siteDescription, setSiteDescription] = useState(config.siteDescription || '');
  const [savingSite, setSavingSite] = useState(false);

  const [inviteLink, setInviteLink] = useState(config.targetGroupInviteLink || '');
  const [publicInviteInput, setPublicInviteInput] = useState(config.targetGroupInviteLink || '');
  const [savingInviteLink, setSavingInviteLink] = useState(false);
  const [lookupPreview, setLookupPreview] = useState<GroupLookupPreview | null>(null);
  const [searchingLink, setSearchingLink] = useState(false);
  const [syncingLink, setSyncingLink] = useState(false);
  const [searchingAccountGroups, setSearchingAccountGroups] = useState(false);
  const [verifyingGroup, setVerifyingGroup] = useState(false);
  const [groupFilter, setGroupFilter] = useState('');

  const [clearPrivate, setClearPrivate] = useState(config.clearPrivateChatsOnMessage ?? false);
  const [savingPrivate, setSavingPrivate] = useState(false);

  const [channelInput, setChannelInput] = useState(
    config.targetChannelInviteLink || config.targetChannelJid || ''
  );
  const [channelPreview, setChannelPreview] = useState<ChannelLookupPreview | null>(null);
  const [searchingChannel, setSearchingChannel] = useState(false);
  const [syncingChannel, setSyncingChannel] = useState(false);
  const [verifyingChannel, setVerifyingChannel] = useState(false);
  const [togglingChannel, setTogglingChannel] = useState(false);

  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setClearPrivate(config.clearPrivateChatsOnMessage ?? false);
  }, [config.clearPrivateChatsOnMessage]);

  useEffect(() => {
    setPublicInviteInput(config.targetGroupInviteLink || '');
    if (config.targetGroupInviteLink) {
      setInviteLink(config.targetGroupInviteLink);
    }
  }, [config.targetGroupInviteLink]);

  useEffect(() => {
    if (config.targetChannelInviteLink || config.targetChannelJid) {
      setChannelInput(config.targetChannelInviteLink || config.targetChannelJid || '');
    }
  }, [config.targetChannelInviteLink, config.targetChannelJid]);

  useEffect(() => {
    setSiteTitle(config.siteTitle || '');
    setSiteDescription(config.siteDescription || '');
  }, [config.siteTitle, config.siteDescription]);

  const isConnected = bot.connectionState === 'connected';
  const lockedGroup = config.targetGroupJid
    ? config.groups.find((g) => g.jid === config.targetGroupJid)
    : undefined;

  async function handleSaveSiteConfig(e: FormEvent) {
    e.preventDefault();
    setSavingSite(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const next = await updateBotConfig(adminToken, {
        siteTitle: siteTitle.trim() || 'Crie figurinhas direto para o grupo',
        siteDescription: siteDescription.trim(),
      });
      onStateUpdate(next);
      setFeedback('Título e descrição do site público atualizados.');
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSavingSite(false);
    }
  }

  async function handleLookupGroup() {
    if (!inviteLink.trim()) return;
    setSearchingLink(true);
    setFeedback(null);
    setErrorMsg(null);
    setLookupPreview(null);
    try {
      const res = await lookupGroupByLink(adminToken, inviteLink);
      setLookupPreview(res.group);
      onStateUpdate(res.state);
      setFeedback(`Grupo encontrado: "${res.group.name}" (${res.group.size} membros). Clique em "Usar e travar este grupo" para confirmar.`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSearchingLink(false);
    }
  }

  async function handleSyncByLink(e: FormEvent) {
    e.preventDefault();
    if (!inviteLink.trim()) return;
    setSyncingLink(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const next = await syncGroupByLink(adminToken, inviteLink);
      setLookupPreview(null);
      onStateUpdate(next);
      setFeedback(
        `Grupo "${next.config.targetGroupName}" sincronizado! Todas as figurinhas do site e comandos irão somente para ele.`
      );
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSyncingLink(false);
    }
  }

  async function handleFetchAccountGroups() {
    setSearchingAccountGroups(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const next = await syncWhatsAppGroups(adminToken);
      onStateUpdate(next);
      setFeedback(`Lista atualizada: ${next.config.groups.length} grupo(s) encontrado(s) nesta conta.`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSearchingAccountGroups(false);
    }
  }

  async function handleSelectAccountGroup(jid: string) {
    setFeedback(null);
    setErrorMsg(null);
    try {
      const next = await selectParticipatingGroup(adminToken, jid);
      setLookupPreview(null);
      setInviteLink(next.config.targetGroupInviteLink || '');
      onStateUpdate(next);
      setFeedback(`Grupo "${next.config.targetGroupName}" selecionado para receber todas as figurinhas.`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  }

  async function handleSavePublicInviteLink(e: FormEvent) {
    e.preventDefault();
    setSavingInviteLink(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const next = await updateBotConfig(adminToken, {
        targetGroupInviteLink: publicInviteInput.trim(),
      });
      onStateUpdate(next);
      setFeedback(
        next.config.targetGroupInviteLink
          ? 'Link público do grupo salvo para o botão "Entrar no grupo" do site.'
          : 'Link público do grupo removido.'
      );
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSavingInviteLink(false);
    }
  }

  async function handleUnlinkTarget() {
    setFeedback(null);
    setErrorMsg(null);
    try {
      const next = await clearTargetGroup(adminToken);
      onStateUpdate(next);
      setInviteLink('');
      setLookupPreview(null);
      setFeedback('Grupo desvinculado. Cole outro link ou busque um grupo acima.');
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  }

  async function handleVerifyTargetGroup() {
    setVerifyingGroup(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const res = await verifyTargetGroup(adminToken);
      onStateUpdate(res.state);
      const v = res.verification;
      if (v.isAdminOnly && !v.isAdmin) {
        setErrorMsg(
          `Grupo "${v.name}" encontrado (${v.participantCount} membros), mas está fechado só para administradores e o bot não é admin.`
        );
      } else {
        setFeedback(
          `Filtro confirmado: o bot está ativo dentro de "${v.name}" (${v.participantCount} membros) e pronto para entregar figurinhas.`
        );
      }
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setVerifyingGroup(false);
    }
  }

  async function handleTogglePrivateClear() {
    setSavingPrivate(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const nextValue = !clearPrivate;
      const next = await updateBotConfig(adminToken, {
        clearPrivateChatsOnMessage: nextValue,
      });
      setClearPrivate(next.config.clearPrivateChatsOnMessage);
      onStateUpdate(next);
      setFeedback(
        nextValue
          ? 'Limpeza automática de conversas no privado ativada (roda em segundo plano sem atrasar o grupo).'
          : 'Limpeza automática de conversas no privado desativada.'
      );
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSavingPrivate(false);
    }
  }

  async function handleToggleGroup(jid: string, val: boolean) {
    try {
      onStateUpdate(await updateGroup(adminToken, jid, { enabled: val }));
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  }

  async function handleDeleteGroup(jid: string) {
    try {
      onStateUpdate(await deleteGroup(adminToken, jid));
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  }

  async function handleLookupChannel() {
    if (!channelInput.trim()) return;
    setSearchingChannel(true);
    setFeedback(null);
    setErrorMsg(null);
    setChannelPreview(null);
    try {
      const res = await lookupChannelByLink(adminToken, channelInput);
      setChannelPreview(res.channel);
      onStateUpdate(res.state);
      if (res.channel.canPost) {
        setFeedback(`Canal encontrado: "${res.channel.name}" (${res.channel.subscribers} seguidor(es)). Clique em "Usar este canal" para confirmar.`);
      } else {
        setErrorMsg(`Canal "${res.channel.name}" encontrado, mas o WhatsApp conectado não é ADM nem dono dele.`);
      }
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSearchingChannel(false);
    }
  }

  async function handleSyncChannel(e: FormEvent) {
    e.preventDefault();
    if (!channelInput.trim()) return;
    setSyncingChannel(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const next = await syncChannelByLink(adminToken, channelInput);
      setChannelPreview(null);
      onStateUpdate(next);
      setFeedback(
        `Canal "${next.config.targetChannelName}" sincronizado! As figurinhas serão divulgadas automaticamente nele.`
      );
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSyncingChannel(false);
    }
  }

  async function handleToggleChannelBroadcast() {
    setTogglingChannel(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const nextValue = !(config.channelBroadcastEnabled ?? true);
      const next = await updateBotConfig(adminToken, {
        channelBroadcastEnabled: nextValue,
      });
      onStateUpdate(next);
      setFeedback(
        nextValue
          ? 'Divulgação automática no canal ativada.'
          : 'Divulgação automática no canal pausada.'
      );
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setTogglingChannel(false);
    }
  }

  async function handleVerifyTargetChannel() {
    setVerifyingChannel(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const res = await verifyTargetChannel(adminToken);
      onStateUpdate(res.state);
      if (!res.verification.canPost) {
        setErrorMsg(
          `Canal "${res.verification.name}" localizado, mas esta conta do WhatsApp não tem permissão de ADM/dono para publicar.`
        );
      } else {
        setFeedback(
          `Canal confirmado: autorizado para publicar em "${res.verification.name}" (${res.verification.subscribers} seguidor(es)).`
        );
      }
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setVerifyingChannel(false);
    }
  }

  async function handleUnlinkChannel() {
    setFeedback(null);
    setErrorMsg(null);
    try {
      const next = await clearTargetChannel(adminToken);
      onStateUpdate(next);
      setChannelInput('');
      setChannelPreview(null);
      setFeedback('Canal desvinculado.');
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  }

  const filteredGroups = config.groups.filter((g) => {
    const q = groupFilter.trim().toLowerCase();
    if (!q) return true;
    return g.name.toLowerCase().includes(q) || g.jid.toLowerCase().includes(q);
  });

  return (
    <div className="space-y-6">
      {errorMsg && (
        <div className="p-3 rounded-lg bg-red-950/60 border border-red-900/70 text-xs text-red-300">
          {errorMsg}
        </div>
      )}

      {feedback && (
        <div className="p-3 rounded-lg bg-emerald-950/50 border border-emerald-800/70 text-xs text-emerald-300">
          {feedback}
        </div>
      )}

      {/* Public Site Description & Title Editor */}
      <section className="bg-[#121318] border border-zinc-800 rounded-xl overflow-hidden">
        <div className="p-6 border-b border-zinc-800 flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-lg bg-[#09090B] border border-zinc-800 flex items-center justify-center text-zinc-300 shrink-0">
            <Globe className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-white">
              Descrição e Título do Site Público
            </h2>
            <p className="text-xs text-zinc-400 mt-1">
              Edite o título e a descrição exibidos logo na primeira tela quando as pessoas abrem o site.
            </p>
          </div>
        </div>

        <form onSubmit={handleSaveSiteConfig} className="p-6 space-y-4">
          <div>
            <label htmlFor="site-title" className="block text-xs font-medium text-zinc-300 mb-1.5">
              Título principal do site
            </label>
            <input
              id="site-title"
              type="text"
              maxLength={120}
              value={siteTitle}
              onChange={(e) => setSiteTitle(e.target.value)}
              placeholder="Crie figurinhas direto para o grupo"
              className="w-full px-3.5 py-2.5 text-sm bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
          </div>

          <div>
            <label htmlFor="site-desc" className="block text-xs font-medium text-zinc-300 mb-1.5">
              Descrição do site (texto abaixo do título)
            </label>
            <textarea
              id="site-desc"
              rows={3}
              maxLength={360}
              value={siteDescription}
              onChange={(e) => setSiteDescription(e.target.value)}
              placeholder="Cole um link do TikTok, Instagram ou X..."
              className="w-full p-3 text-sm bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
          </div>

          <button
            type="submit"
            disabled={savingSite}
            className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap"
          >
            <Save className="w-4 h-4" />
            {savingSite ? 'Salvando...' : 'Salvar descrição do site'}
          </button>
        </form>
      </section>

      {/* Exclusive Group Link + Search Group */}
      <section className="bg-[#121318] border border-zinc-800 rounded-xl overflow-hidden">
        <div className="p-6 border-b border-zinc-800 flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-lg bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400 shrink-0">
            <Link2 className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-white">
              Link do Grupo e Buscar Grupo
            </h2>
            <p className="text-xs text-zinc-400 mt-1">
              Cole o link de convite do grupo do WhatsApp para <strong className="text-zinc-200">buscar</strong> os dados do grupo ou <strong className="text-zinc-200">sincronizar</strong> na hora. Todas as figurinhas criadas no site vão direto para esse grupo.
            </p>
          </div>
        </div>

        <div className="p-6 space-y-5">
          <form onSubmit={handleSyncByLink} className="flex flex-col md:flex-row gap-3">
            <input
              type="text"
              value={inviteLink}
              onChange={(e) => setInviteLink(e.target.value)}
              placeholder="https://chat.whatsapp.com/SeuLinkDoGrupoAqui"
              className="flex-1 min-w-0 px-3.5 py-2.5 text-sm font-mono bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
            <button
              type="button"
              onClick={handleLookupGroup}
              disabled={!isConnected || searchingLink || !inviteLink.trim()}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#09090B] hover:bg-zinc-900 disabled:opacity-50 border border-zinc-800 text-zinc-200 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Search className={`w-4 h-4 ${searchingLink ? 'animate-pulse' : ''}`} />
              {searchingLink ? 'Buscando...' : 'Buscar grupo'}
            </button>
            <button
              type="submit"
              disabled={!isConnected || syncingLink || !inviteLink.trim()}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-4 h-4 ${syncingLink ? 'animate-spin' : ''}`} />
              {syncingLink ? 'Sincronizando...' : 'Sincronizar grupo'}
            </button>
          </form>

          {!isConnected && (
            <p className="text-xs text-amber-300">
              Conecte o WhatsApp na aba <strong className="text-amber-200">Conexão e Fila</strong> para buscar ou sincronizar grupos.
            </p>
          )}

          {lookupPreview && (
            <div className="p-4 rounded-xl bg-[#09090B] border border-zinc-800 flex flex-wrap items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-zinc-400">
                  Grupo encontrado pelo link
                </p>
                <p className="text-sm font-semibold text-white mt-0.5 truncate">
                  {lookupPreview.name}
                </p>
                <p className="text-xs text-zinc-400 font-mono mt-0.5">
                  {lookupPreview.size} membro(s) ·{' '}
                  {lookupPreview.alreadyJoined
                    ? 'Bot já está no grupo'
                    : 'Entra no grupo ao sincronizar'}
                </p>
              </div>
              <button
                type="button"
                disabled={syncingLink}
                onClick={() => {
                  const fakeEvt = { preventDefault() {} } as FormEvent;
                  handleSyncByLink(fakeEvt);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-lg whitespace-nowrap"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Usar e travar este grupo
              </button>
            </div>
          )}

          {config.targetGroupJid ? (
            <div className="p-4 rounded-xl bg-emerald-950/30 border border-emerald-800/60 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-start gap-3 min-w-0">
                  <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-white truncate">
                        {config.targetGroupName || lockedGroup?.name || 'Grupo Sincronizado'}
                      </span>
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-300">
                        <Lock className="w-3 h-3" />
                        Exclusivo neste grupo
                      </span>
                    </div>
                    <p className="text-xs font-mono text-zinc-400 mt-0.5 truncate">
                      {config.targetGroupJid}
                      {lockedGroup ? ` · ${lockedGroup.totalStickers} figurinha(s)` : ''}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {lockedGroup && (
                    <button
                      type="button"
                      onClick={() => handleToggleGroup(lockedGroup.jid, !lockedGroup.enabled)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-lg border whitespace-nowrap transition-colors ${
                        lockedGroup.enabled
                          ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                          : 'bg-[#09090B] border-zinc-800 text-zinc-400'
                      }`}
                    >
                      {lockedGroup.enabled ? 'Bot Ativo' : 'Bot Pausado'}
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={!isConnected || verifyingGroup}
                    onClick={handleVerifyTargetGroup}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-emerald-950/60 hover:bg-emerald-900/60 disabled:opacity-50 border border-emerald-700/70 text-emerald-200 rounded-lg whitespace-nowrap"
                  >
                    <CheckCircle2 className={`w-3.5 h-3.5 ${verifyingGroup ? 'animate-pulse' : ''}`} />
                    {verifyingGroup ? 'Verificando...' : 'Verificar grupo'}
                  </button>

                  <button
                    type="button"
                    onClick={handleUnlinkTarget}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-red-950/40 hover:bg-red-900/50 border border-red-900/70 text-red-300 rounded-lg whitespace-nowrap"
                  >
                    <Unlink className="w-3.5 h-3.5" />
                    Desvincular
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="p-4 rounded-xl bg-[#09090B] border border-zinc-800 text-xs text-zinc-400">
              Nenhum grupo travado no momento. Cole o link acima e clique em <strong className="text-zinc-200">Buscar grupo</strong> ou <strong className="text-zinc-200">Sincronizar grupo</strong>, ou busque nos grupos já conectados abaixo.
            </div>
          )}

          {/* Always-available public group invite link setting */}
          <form onSubmit={handleSavePublicInviteLink} className="p-4 rounded-xl bg-[#09090B] border border-zinc-800 space-y-2">
            <label htmlFor="public-invite-link" className="block text-xs font-medium text-zinc-300">
              Link público de convite do grupo (ativa o link azul "aqui" no site)
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                id="public-invite-link"
                type="text"
                value={publicInviteInput}
                onChange={(e) => setPublicInviteInput(e.target.value)}
                placeholder="https://chat.whatsapp.com/..."
                className="flex-1 min-w-0 px-3 py-2 text-xs font-mono bg-[#121318] border border-zinc-800 rounded-lg text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-blue-500"
              />
              <button
                type="submit"
                disabled={savingInviteLink}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg whitespace-nowrap shrink-0"
              >
                <Save className="w-3.5 h-3.5" />
                {savingInviteLink ? 'Salvando...' : 'Salvar link público'}
              </button>
            </div>
          </form>

          {/* Search participating groups from connected WhatsApp account */}
          <div className="pt-3 border-t border-zinc-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-zinc-200">
                  Buscar grupos da conta conectada
                </p>
                <p className="text-xs text-zinc-400">
                  Liste os grupos em que seu WhatsApp já participa e selecione com 1 clique.
                </p>
              </div>
              <button
                type="button"
                disabled={!isConnected || searchingAccountGroups}
                onClick={handleFetchAccountGroups}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-white rounded-lg whitespace-nowrap shrink-0"
              >
                <Users className="w-3.5 h-3.5" />
                {searchingAccountGroups ? 'Buscando grupos...' : 'Buscar grupos da conta'}
              </button>
            </div>

            {config.groups.length > 0 && (
              <div className="space-y-2">
                <input
                  type="search"
                  value={groupFilter}
                  onChange={(e) => setGroupFilter(e.target.value)}
                  placeholder="Filtrar grupo pelo nome..."
                  className="w-full px-3 py-2 text-xs bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-blue-500"
                />
                <div className="divide-y divide-zinc-800 border border-zinc-800 rounded-lg overflow-hidden max-h-60 overflow-y-auto">
                  {filteredGroups.length === 0 ? (
                    <p className="px-4 py-3 text-xs text-zinc-400 bg-[#09090B]">
                      Nenhum grupo encontrado para &ldquo;{groupFilter}&rdquo;.
                    </p>
                  ) : (
                    filteredGroups.map((grp) => {
                      const isCurrent = config.targetGroupJid === grp.jid;
                      return (
                        <div
                          key={grp.jid}
                          className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs bg-[#09090B]"
                        >
                          <div className="min-w-0">
                            <span className="font-medium text-zinc-100">{grp.name}</span>
                            <span className="ml-2 font-mono text-zinc-500">{grp.jid}</span>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            {isCurrent ? (
                              <span className="text-xs font-semibold text-emerald-400">
                                Selecionado
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleSelectAccountGroup(grp.jid)}
                                className="px-2.5 py-1 text-xs font-semibold bg-blue-500/15 hover:bg-blue-500/25 text-blue-300 border border-blue-500/30 rounded-md whitespace-nowrap"
                              >
                                Selecionar
                              </button>
                            )}
                            <button
                              type="button"
                              aria-label={`Remover ${grp.name}`}
                              onClick={() => handleDeleteGroup(grp.jid)}
                              className="p-1 text-zinc-500 hover:text-red-400"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* WhatsApp Channel (Newsletter) Broadcast Card */}
      <section className="bg-[#121318] border border-zinc-800 rounded-xl overflow-hidden">
        <div className="p-6 border-b border-zinc-800 flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-lg bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400 shrink-0">
            <Megaphone className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-white">
              Canal do WhatsApp (Divulgar Figurinhas)
            </h2>
            <p className="text-xs text-zinc-400 mt-1">
              Cole o link do seu canal (ex: <span className="font-mono text-zinc-300">https://whatsapp.com/channel/...</span>) ou o ID <span className="font-mono text-zinc-300">@newsletter</span>. O WhatsApp conectado precisa ser o dono ou administrador do canal.
            </p>
          </div>
        </div>

        <div className="p-6 space-y-5">
          <form onSubmit={handleSyncChannel} className="flex flex-col md:flex-row gap-3">
            <input
              type="text"
              value={channelInput}
              onChange={(e) => setChannelInput(e.target.value)}
              placeholder="https://whatsapp.com/channel/SeuCanalAqui"
              className="flex-1 min-w-0 px-3.5 py-2.5 text-sm font-mono bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
            <button
              type="button"
              onClick={handleLookupChannel}
              disabled={!isConnected || searchingChannel || !channelInput.trim()}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#09090B] hover:bg-zinc-900 disabled:opacity-50 border border-zinc-800 text-zinc-200 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Search className={`w-4 h-4 ${searchingChannel ? 'animate-pulse' : ''}`} />
              {searchingChannel ? 'Buscando...' : 'Buscar canal'}
            </button>
            <button
              type="submit"
              disabled={!isConnected || syncingChannel || !channelInput.trim()}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-4 h-4 ${syncingChannel ? 'animate-spin' : ''}`} />
              {syncingChannel ? 'Sincronizando...' : 'Sincronizar canal'}
            </button>
          </form>

          {channelPreview && (
            <div className="p-4 rounded-xl bg-[#09090B] border border-zinc-800 flex flex-wrap items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-zinc-400">
                  Canal encontrado
                </p>
                <p className="text-sm font-semibold text-white mt-0.5 truncate">
                  {channelPreview.name}
                </p>
                <p className="text-xs text-zinc-400 font-mono mt-0.5">
                  {channelPreview.subscribers} seguidor(es) ·{' '}
                  {channelPreview.canPost
                    ? channelPreview.role === 'OWNER'
                      ? 'Conta é dona do canal'
                      : 'Conta é ADM do canal'
                    : 'Sem permissão de ADM para publicar'}
                </p>
              </div>
              <button
                type="button"
                disabled={syncingChannel || !channelPreview.canPost}
                onClick={() => {
                  const fakeEvt = { preventDefault() {} } as FormEvent;
                  handleSyncChannel(fakeEvt);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-semibold rounded-lg whitespace-nowrap"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Usar este canal
              </button>
            </div>
          )}

          {config.targetChannelJid ? (
            <div className="p-4 rounded-xl bg-emerald-950/30 border border-emerald-800/60 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-start gap-3 min-w-0">
                  <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-white truncate">
                        {config.targetChannelName || 'Canal Sincronizado'}
                      </span>
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-300">
                        <Megaphone className="w-3 h-3" />
                        {(config.channelBroadcastEnabled ?? true) ? 'Divulgação ativa' : 'Divulgação pausada'}
                      </span>
                    </div>
                    <p className="text-xs font-mono text-zinc-400 mt-0.5 truncate">
                      {config.targetChannelJid} · {config.stats.channelStickersSent || 0} figurinha(s) divulgada(s)
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={togglingChannel}
                    onClick={handleToggleChannelBroadcast}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg border whitespace-nowrap transition-colors ${
                      (config.channelBroadcastEnabled ?? true)
                        ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                        : 'bg-[#09090B] border-zinc-800 text-zinc-400'
                    }`}
                  >
                    {(config.channelBroadcastEnabled ?? true) ? 'Divulgação: Ativa' : 'Divulgação: Pausada'}
                  </button>

                  <button
                    type="button"
                    disabled={!isConnected || verifyingChannel}
                    onClick={handleVerifyTargetChannel}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-emerald-950/60 hover:bg-emerald-900/60 disabled:opacity-50 border border-emerald-700/70 text-emerald-200 rounded-lg whitespace-nowrap"
                  >
                    <CheckCircle2 className={`w-3.5 h-3.5 ${verifyingChannel ? 'animate-pulse' : ''}`} />
                    {verifyingChannel ? 'Verificando...' : 'Verificar canal'}
                  </button>

                  <button
                    type="button"
                    onClick={handleUnlinkChannel}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-red-950/40 hover:bg-red-900/50 border border-red-900/70 text-red-300 rounded-lg whitespace-nowrap"
                  >
                    <Unlink className="w-3.5 h-3.5" />
                    Desvincular
                  </button>
                </div>
              </div>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Sempre que uma figurinha for enviada, ela também é publicada automaticamente neste canal (canais do WhatsApp aceitam figurinhas animadas e estáticas sem áudio).
              </p>
            </div>
          ) : (
            <div className="p-4 rounded-xl bg-[#09090B] border border-zinc-800 text-xs text-zinc-400">
              Nenhum canal vinculado ainda. Cole o link do seu canal acima e clique em <strong className="text-zinc-200">Sincronizar canal</strong> para divulgar as figurinhas lá também.
            </div>
          )}
        </div>
      </section>

      {/* Optional Private DM Auto-Clear Toggle */}
      <section className="bg-[#121318] border border-zinc-800 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div
            className={`w-10 h-10 rounded-lg border flex items-center justify-center shrink-0 ${
              clearPrivate
                ? 'bg-blue-600 border-blue-500 text-white'
                : 'bg-[#09090B] border-zinc-800 text-zinc-400'
            }`}
          >
            <MessageSquareOff className="w-5 h-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold text-white">
                Apagar conversas recebidas no privado (Opcional)
              </h3>
              <span
                className={`text-xs font-semibold ${
                  clearPrivate ? 'text-emerald-400' : 'text-zinc-500'
                }`}
              >
                · {clearPrivate ? 'Ativado' : 'Desativado'}
              </span>
            </div>
            <p className="text-xs text-zinc-400 mt-1 max-w-2xl">
              O bot nunca responde mensagens no privado. Quando ativado, qualquer conversa de quem chamar no privado é apagada automaticamente em segundo plano sem deixar as figurinhas lentas.
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={savingPrivate}
          onClick={handleTogglePrivateClear}
          className={`px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
            clearPrivate
              ? 'bg-zinc-800 hover:bg-zinc-700 text-white'
              : 'bg-blue-600 hover:bg-blue-500 text-white'
          }`}
        >
          {savingPrivate
            ? 'Salvando...'
            : clearPrivate
              ? 'Desativar limpeza de PV'
              : 'Ativar limpeza de PV'}
        </button>
      </section>
    </div>
  );
}
