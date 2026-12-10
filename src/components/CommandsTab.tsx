import { useState, type FormEvent } from 'react';
import { KeyRound, Save } from 'lucide-react';
import { updateAdminPasscode, updateBotConfig } from '../api';
import type { DashboardState, StickerFraming } from '../types';

interface CommandsTabProps {
  adminToken: string;
  data: DashboardState;
  onStateUpdate: (next: DashboardState) => void;
}

export function CommandsTab({ adminToken, data, onStateUpdate }: CommandsTabProps) {
  const { config } = data;
  const [botName, setBotName] = useState(config.botName);
  const [packName, setPackName] = useState(config.packName);
  const [packAuthor, setPackAuthor] = useState(config.packAuthor);
  const [prefix, setPrefix] = useState(config.prefix);
  const [defaultFraming, setDefaultFraming] = useState<StickerFraming>(config.defaultFraming);
  const [audioCmds, setAudioCmds] = useState(config.commands.audioSticker.join(', '));
  const [stickerCmds, setStickerCmds] = useState(config.commands.sticker.join(', '));
  const [menuCmds, setMenuCmds] = useState(config.commands.menu.join(', '));
  const [activateCmds, setActivateCmds] = useState(config.commands.activate.join(', '));
  const [banCmds, setBanCmds] = useState((config.commands.ban || ['ban', 'banir', 'kick']).join(', '));
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Admin passcode change state
  const [currentPasscode, setCurrentPasscode] = useState('');
  const [newPasscode, setNewPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [savingPasscode, setSavingPasscode] = useState(false);
  const [passcodeMsg, setPasscodeMsg] = useState<string | null>(null);
  const [passcodeErr, setPasscodeErr] = useState<string | null>(null);

  const parseList = (str: string) =>
    str
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSavedMsg(null);
    setErrorMsg(null);
    try {
      const next = await updateBotConfig(adminToken, {
        botName: botName.trim() || 'Neitan Studio',
        packName: packName.trim() || 'Neitan Studio',
        packAuthor: packAuthor.trim() || 'Criado no Site',
        prefix: prefix.trim() || '!',
        defaultFraming,
        commands: {
          audioSticker: parseList(audioCmds),
          sticker: parseList(stickerCmds),
          menu: parseList(menuCmds),
          activate: parseList(activateCmds),
          ban: parseList(banCmds),
        },
      });
      onStateUpdate(next);
      setSavedMsg('Comandos e metadados EXIF salvos.');
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function handleChangePasscode(e: FormEvent) {
    e.preventDefault();
    setPasscodeMsg(null);
    setPasscodeErr(null);

    if (newPasscode.trim().length < 4) {
      setPasscodeErr('A nova senha precisa ter pelo menos 4 caracteres.');
      return;
    }
    if (newPasscode.trim() !== confirmPasscode.trim()) {
      setPasscodeErr('A confirmação da nova senha não confere.');
      return;
    }

    setSavingPasscode(true);
    try {
      const res = await updateAdminPasscode(adminToken, currentPasscode, newPasscode.trim());
      onStateUpdate(res.state);
      setCurrentPasscode('');
      setNewPasscode('');
      setConfirmPasscode('');
      setPasscodeMsg('Senha do painel ADM atualizada com sucesso.');
    } catch (err) {
      setPasscodeErr((err as Error).message);
    } finally {
      setSavingPasscode(false);
    }
  }

  return (
    <div className="space-y-6">
      <form onSubmit={handleSubmit} className="bg-[#121318] border border-zinc-800 rounded-xl p-6 space-y-6">
        <div className="pb-4 border-b border-zinc-800">
          <h2 className="text-lg font-semibold text-white">
            Comandos do Grupo e Metadados EXIF
          </h2>
          <p className="text-xs text-zinc-400 mt-0.5">
            Funciona no grupo com o prefixo configurado ou com / (ex: !som ou /som) e define o nome do pacote nas figurinhas geradas pelo site e pelo grupo.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="cmd-botname">
              Nome do Bot / Marca
            </label>
            <input
              id="cmd-botname"
              type="text"
              value={botName}
              onChange={(e) => setBotName(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="cmd-pack">
              Nome do Pacote (EXIF)
            </label>
            <input
              id="cmd-pack"
              type="text"
              value={packName}
              onChange={(e) => setPackName(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="cmd-author">
              Autor do Pacote (EXIF)
            </label>
            <input
              id="cmd-author"
              type="text"
              value={packAuthor}
              onChange={(e) => setPackAuthor(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="cmd-prefix">
              Prefixo
            </label>
            <input
              id="cmd-prefix"
              type="text"
              maxLength={3}
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="cmd-audio">
              1. !som — Figurinha de vídeo com áudio
            </label>
            <input
              id="cmd-audio"
              type="text"
              value={audioCmds}
              onChange={(e) => setAudioCmds(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="cmd-sticker">
              2. !fig — Figurinha normal, GIF ou foto
            </label>
            <input
              id="cmd-sticker"
              type="text"
              value={stickerCmds}
              onChange={(e) => setStickerCmds(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="cmd-menu">
              3. Comando de Ajuda
            </label>
            <input
              id="cmd-menu"
              type="text"
              value={menuCmds}
              onChange={(e) => setMenuCmds(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="cmd-activate">
              Ativar / Pausar Grupo
            </label>
            <input
              id="cmd-activate"
              type="text"
              value={activateCmds}
              onChange={(e) => setActivateCmds(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
          </div>

          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="cmd-ban">
              4. !ban — Remover membro do grupo (somente ADM, funciona em qualquer grupo)
            </label>
            <input
              id="cmd-ban"
              type="text"
              value={banCmds}
              onChange={(e) => setBanCmds(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
          </div>

          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="cmd-framing">
              Enquadramento Quadrado (512 × 512 px)
            </label>
            <select
              id="cmd-framing"
              value={defaultFraming}
              onChange={(e) => setDefaultFraming(e.target.value as StickerFraming)}
              className="w-full px-3 py-2 text-sm bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            >
              <option value="cover">Quadrado completo sem faixas nas bordas (Padrão)</option>
              <option value="contain">Manter vídeo inteiro dentro do quadrado</option>
            </select>
          </div>
        </div>

        {errorMsg && (
          <div className="p-3 rounded-lg bg-red-950/60 border border-red-900/70 text-xs text-red-300">
            {errorMsg}
          </div>
        )}

        {savedMsg && (
          <div className="p-3 rounded-lg bg-emerald-950/50 border border-emerald-800/70 text-xs text-emerald-300">
            {savedMsg}
          </div>
        )}

        <div className="pt-2">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap"
          >
            <Save className="w-4 h-4" />
            {saving ? 'Salvando...' : 'Salvar comandos e EXIF'}
          </button>
        </div>
      </form>

      {/* Admin Passcode Settings */}
      <form onSubmit={handleChangePasscode} className="bg-[#121318] border border-zinc-800 rounded-xl p-6 space-y-4">
        <div className="flex items-start gap-3 pb-3 border-b border-zinc-800">
          <div className="w-9 h-9 rounded-lg bg-[#09090B] border border-zinc-800 flex items-center justify-center text-zinc-300 shrink-0">
            <KeyRound className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-white">
              Alterar Senha de Acesso ADM
            </h3>
            <p className="text-xs text-zinc-400 mt-0.5">
              Troque a senha usada para abrir o painel pela engrenagem lá em cima.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="adm-cur-pass">
              Senha atual
            </label>
            <input
              id="adm-cur-pass"
              type="password"
              value={currentPasscode}
              onChange={(e) => setCurrentPasscode(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="adm-new-pass">
              Nova senha (mín. 4 caracteres)
            </label>
            <input
              id="adm-new-pass"
              type="password"
              value={newPasscode}
              onChange={(e) => setNewPasscode(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5" htmlFor="adm-cnf-pass">
              Confirmar nova senha
            </label>
            <input
              id="adm-cnf-pass"
              type="password"
              value={confirmPasscode}
              onChange={(e) => setConfirmPasscode(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
          </div>
        </div>

        {passcodeErr && (
          <div className="p-3 rounded-lg bg-red-950/60 border border-red-900/70 text-xs text-red-300">
            {passcodeErr}
          </div>
        )}

        {passcodeMsg && (
          <div className="p-3 rounded-lg bg-emerald-950/50 border border-emerald-800/70 text-xs text-emerald-300">
            {passcodeMsg}
          </div>
        )}

        <button
          type="submit"
          disabled={savingPasscode}
          className="inline-flex items-center gap-2 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-60 text-white text-xs font-semibold rounded-lg transition-colors whitespace-nowrap"
        >
          <KeyRound className="w-3.5 h-3.5" />
          {savingPasscode ? 'Atualizando...' : 'Atualizar senha ADM'}
        </button>
      </form>
    </div>
  );
}
