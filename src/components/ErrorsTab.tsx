import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  Search,
  Trash2,
} from 'lucide-react';
import { clearAdminErrors } from '../api';
import type { DashboardState, StickerErrorCategory, StickerErrorEntry } from '../types';

interface ErrorsTabProps {
  adminToken: string;
  data: DashboardState;
  onStateUpdate: (next: DashboardState) => void;
}

type FilterId = 'all' | 'copyright' | 'no_audio' | 'links' | 'whatsapp';

const FILTER_OPTIONS: Array<{ id: FilterId; label: string }> = [
  { id: 'all', label: 'Todos' },
  { id: 'copyright', label: 'Direitos autorais' },
  { id: 'no_audio', label: 'Sem áudio' },
  { id: 'links', label: 'Instagram / Links' },
  { id: 'whatsapp', label: 'WhatsApp / Envio' },
];

function getPlatformName(platform: StickerErrorEntry['platform']): string {
  if (platform === 'instagram') return 'Instagram';
  if (platform === 'tiktok') return 'TikTok';
  if (platform === 'x') return 'X (Twitter)';
  if (platform === 'upload') return 'Arquivo local';
  if (platform === 'whatsapp') return 'Mídia do grupo';
  return 'Link web';
}

function getCategoryTone(category: StickerErrorCategory): string {
  if (category === 'copyright_audio') return 'text-amber-300';
  if (category === 'no_audio') return 'text-amber-200';
  if (category === 'private_or_unavailable') return 'text-orange-300';
  if (category === 'download_blocked') return 'text-red-300';
  if (category === 'whatsapp_delivery') return 'text-rose-300';
  if (category === 'encode_or_timeout') return 'text-sky-300';
  return 'text-zinc-300';
}

function formatDateTimePt(iso: string): string {
  try {
    const dt = new Date(iso);
    return dt.toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function ErrorsTab({ adminToken, data, onStateUpdate }: ErrorsTabProps) {
  const [filter, setFilter] = useState<FilterId>('all');
  const [query, setQuery] = useState('');
  const [clearing, setClearing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const errors = data.errors || [];

  const counts = useMemo(() => {
    let copyright = 0;
    let noAudio = 0;
    let links = 0;
    let whatsapp = 0;
    for (const item of errors) {
      if (item.category === 'copyright_audio') copyright += 1;
      else if (item.category === 'no_audio') noAudio += 1;
      else if (item.category === 'download_blocked' || item.category === 'private_or_unavailable') {
        links += 1;
      } else {
        whatsapp += 1;
      }
    }
    return { total: errors.length, copyright, noAudio, links, whatsapp };
  }, [errors]);

  const filteredErrors = useMemo(() => {
    const q = query.trim().toLowerCase();
    return errors.filter((item) => {
      if (filter === 'copyright' && item.category !== 'copyright_audio') return false;
      if (filter === 'no_audio' && item.category !== 'no_audio') return false;
      if (
        filter === 'links' &&
        item.category !== 'download_blocked' &&
        item.category !== 'private_or_unavailable'
      ) {
        return false;
      }
      if (
        filter === 'whatsapp' &&
        item.category !== 'whatsapp_delivery' &&
        item.category !== 'encode_or_timeout' &&
        item.category !== 'other'
      ) {
        return false;
      }
      if (!q) return true;
      return (
        item.target.toLowerCase().includes(q) ||
        item.message.toLowerCase().includes(q) ||
        item.requesterName.toLowerCase().includes(q) ||
        item.categoryLabel.toLowerCase().includes(q) ||
        item.platform.toLowerCase().includes(q)
      );
    });
  }, [errors, filter, query]);

  async function handleClearAll() {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setClearing(true);
    setActionError(null);
    try {
      const next = await clearAdminErrors(adminToken);
      onStateUpdate(next);
      setConfirmClear(false);
    } catch (err) {
      setActionError((err as Error).message || 'Não foi possível limpar os erros.');
    } finally {
      setClearing(false);
    }
  }

  async function handleCopyTarget(entry: StickerErrorEntry) {
    try {
      await navigator.clipboard.writeText(entry.target);
      setCopiedId(entry.id);
      setTimeout(() => {
        setCopiedId((prev) => (prev === entry.id ? null : prev));
      }, 1800);
    } catch {
      // Ignore clipboard permission failure
    }
  }

  return (
    <div className="space-y-6">
      {/* Compact Metric Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 bg-[#121318] border border-zinc-800 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-zinc-800">
        <div className="p-4">
          <p className="text-xs text-zinc-400">Erros registrados</p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-white">
            {counts.total}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-zinc-400">Direitos autorais (áudio)</p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-amber-300">
            {counts.copyright}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-zinc-400">Links / Instagram bloqueado</p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-red-300">
            {counts.links}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-zinc-400">Sem áudio / Envio / Outros</p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-zinc-200">
            {counts.noAudio + counts.whatsapp}
          </p>
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="bg-[#121318] border border-zinc-800 rounded-xl p-4 space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar por link, motivo ou usuário..."
              className="w-full pl-9 pr-3 py-2 text-sm bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {confirmClear && (
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="px-3 py-2 text-xs font-medium text-zinc-300 bg-[#09090B] hover:bg-zinc-900 border border-zinc-800 rounded-lg whitespace-nowrap"
              >
                Cancelar
              </button>
            )}
            <button
              type="button"
              onClick={handleClearAll}
              disabled={clearing || errors.length === 0}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap disabled:opacity-45 ${
                confirmClear
                  ? 'bg-red-600 hover:bg-red-500 border-red-500 text-white'
                  : 'bg-[#09090B] hover:bg-zinc-900 border-zinc-800 text-zinc-300'
              }`}
            >
              <Trash2 className="w-3.5 h-3.5" />
              {clearing
                ? 'Limpando...'
                : confirmClear
                  ? 'Confirmar limpeza'
                  : 'Limpar histórico'}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {FILTER_OPTIONS.map((opt) => {
            const active = filter === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFilter(opt.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-600/20 border-blue-500/40 text-blue-200'
                    : 'bg-[#09090B] border-zinc-800 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {actionError && (
          <div className="p-3 rounded-lg bg-red-950/60 border border-red-900/70 text-xs text-red-300">
            {actionError}
          </div>
        )}
      </div>

      {/* Errors List / Empty State */}
      {filteredErrors.length === 0 ? (
        <div className="bg-[#121318] border border-zinc-800 rounded-xl p-10 text-center space-y-2">
          <div className="w-10 h-10 rounded-xl bg-zinc-900 border border-zinc-800 flex items-center justify-center mx-auto text-zinc-400">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <p className="text-sm font-semibold text-zinc-200">
            {errors.length === 0
              ? 'Nenhum erro registrado no momento'
              : 'Nenhum erro encontrado para esse filtro'}
          </p>
          <p className="text-xs text-zinc-400 max-w-md mx-auto leading-relaxed">
            {errors.length === 0
              ? 'Quando algum link do Instagram falhar por direitos autorais de áudio, perfil privado ou problema no envio do grupo, o link exato e o motivo aparecerão aqui.'
              : 'Limpe o campo de busca ou mude o filtro acima para visualizar outros registros.'}
          </p>
        </div>
      ) : (
        <div className="bg-[#121318] border border-zinc-800 rounded-xl divide-y divide-zinc-800/80 overflow-hidden">
          {filteredErrors.map((entry) => {
            const isUrl = /^https?:\/\//i.test(entry.target);
            const isCopied = copiedId === entry.id;
            return (
              <div
                key={entry.id}
                className="p-4 hover:bg-zinc-900/40 transition-colors space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className={`font-semibold ${getCategoryTone(entry.category)}`}>
                      {entry.categoryLabel}
                    </span>
                    <span className="text-zinc-600">·</span>
                    <span className="text-zinc-300 font-medium">
                      {getPlatformName(entry.platform)}
                    </span>
                    <span className="text-zinc-600">·</span>
                    <span className="text-zinc-400">
                      {entry.source === 'site' ? 'Site' : 'Grupo'} · {entry.requesterName}
                    </span>
                    <span className="text-zinc-600">·</span>
                    <span className="text-zinc-400">
                      {entry.withAudio ? 'Com áudio' : 'Sem áudio'}
                    </span>
                  </div>
                  <span className="font-mono tabular-nums text-[11px] text-zinc-500 shrink-0">
                    {formatDateTimePt(entry.timestamp)}
                  </span>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 bg-[#09090B] border border-zinc-800/90 rounded-lg px-3 py-2">
                  <span className="font-mono text-xs text-zinc-200 break-all min-w-0 flex-1">
                    {entry.target}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleCopyTarget(entry)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-zinc-300 hover:text-white bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 rounded-md transition-colors whitespace-nowrap"
                    >
                      {isCopied ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-400" />
                          Copiado
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          Copiar
                        </>
                      )}
                    </button>
                    {isUrl && (
                      <a
                        href={entry.target}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-blue-300 hover:text-blue-200 bg-blue-950/40 hover:bg-blue-900/50 border border-blue-900/70 rounded-md transition-colors whitespace-nowrap"
                      >
                        Abrir
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                </div>

                <p className="text-xs text-zinc-200 leading-relaxed">{entry.message}</p>
                {entry.rawDetail && (
                  <p className="text-[11px] font-mono text-zinc-500 break-words">
                    Detalhe técnico: {entry.rawDetail}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
