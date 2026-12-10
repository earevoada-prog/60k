import type {
  BotConfig,
  ChannelLookupPreview,
  DashboardState,
  GroupLookupPreview,
  PublicDashboardState,
  PublicWebJobStatus,
} from './types';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function apiFetch<T>(path: string, options: RequestInit = {}, token?: string): Promise<T> {
  const headers = new Headers(options.headers);
  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(data.error || `Erro na requisição (${res.status})`, res.status);
  }
  return data as T;
}

// ==========================================
// Public Website APIs
// ==========================================

export async function fetchPublicState() {
  return apiFetch<PublicDashboardState>('/api/public/state');
}

export async function submitPublicSticker(payload: {
  url: string;
  withAudio: boolean;
  requesterName?: string;
}) {
  return apiFetch<{ job: PublicWebJobStatus; state: PublicDashboardState }>('/api/public/stickers', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function submitUploadedSticker(
  file: File,
  withAudio: boolean,
  requesterName?: string,
  onUploadProgress?: (percent: number) => void
): Promise<{ job: PublicWebJobStatus; state: PublicDashboardState }> {
  const form = new FormData();
  form.append('media', file);
  form.append('withAudio', withAudio ? 'true' : 'false');
  if (requesterName) {
    form.append('requesterName', requesterName);
  }

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/public/stickers/upload');
    xhr.timeout = 90000;

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0 && onUploadProgress) {
        const pct = Math.min(99, Math.max(1, Math.round((ev.loaded / ev.total) * 100)));
        onUploadProgress(pct);
      }
    };

    xhr.onload = () => {
      let data: { error?: string; job?: PublicWebJobStatus; state?: PublicDashboardState } = {};
      try {
        data = JSON.parse(xhr.responseText || '{}');
      } catch {
        data = {};
      }
      if (xhr.status >= 200 && xhr.status < 300 && data.job && data.state) {
        onUploadProgress?.(100);
        resolve({ job: data.job, state: data.state });
      } else {
        reject(new ApiError(data.error || `Erro no envio (${xhr.status})`, xhr.status || 400));
      }
    };

    xhr.onerror = () => {
      reject(new ApiError('Falha de conexão ao enviar o arquivo. Verifique sua internet e tente de novo.', 0));
    };

    xhr.ontimeout = () => {
      reject(new ApiError('O envio demorou muito e expirou. Tente com um vídeo menor ou tente novamente.', 408));
    };

    xhr.send(form);
  });
}

export async function fetchPublicJob(id: string) {
  return apiFetch<PublicWebJobStatus>(`/api/public/jobs/${encodeURIComponent(id)}`);
}

// ==========================================
// Protected Admin APIs (Bearer Token in Memory)
// ==========================================

export async function adminLogin(passcode: string) {
  return apiFetch<{ token: string; expiresAt: string; state: DashboardState }>('/api/admin/login', {
    method: 'POST',
    body: JSON.stringify({ passcode }),
  });
}

export async function updateAdminPasscode(
  token: string,
  currentPasscode: string,
  newPasscode: string
) {
  return apiFetch<{ ok: boolean; state: DashboardState }>(
    '/api/admin/passcode',
    {
      method: 'PUT',
      body: JSON.stringify({ currentPasscode, newPasscode }),
    },
    token
  );
}

export async function fetchAdminState(token: string) {
  return apiFetch<DashboardState>('/api/admin/state', {}, token);
}

export async function connectWhatsApp(token: string, phoneNumber?: string) {
  return apiFetch<DashboardState>(
    '/api/admin/bot/connect',
    {
      method: 'POST',
      body: JSON.stringify({ phoneNumber: phoneNumber || undefined }),
    },
    token
  );
}

export async function disconnectWhatsApp(token: string) {
  return apiFetch<DashboardState>('/api/admin/bot/disconnect', { method: 'POST' }, token);
}

export async function logoutWhatsApp(token: string) {
  return apiFetch<DashboardState>('/api/admin/bot/logout', { method: 'POST' }, token);
}

export async function pingWhatsAppHealth(token: string) {
  return apiFetch<DashboardState>('/api/admin/bot/ping-health', { method: 'POST' }, token);
}

export async function syncWhatsAppGroups(token: string) {
  return apiFetch<DashboardState>('/api/admin/bot/sync-groups', { method: 'POST' }, token);
}

export async function lookupGroupByLink(token: string, inviteLink: string) {
  return apiFetch<{ group: GroupLookupPreview; state: DashboardState }>(
    '/api/admin/bot/lookup-group-link',
    {
      method: 'POST',
      body: JSON.stringify({ inviteLink }),
    },
    token
  );
}

export async function syncGroupByLink(token: string, inviteLink: string) {
  return apiFetch<DashboardState>(
    '/api/admin/bot/sync-group-link',
    {
      method: 'POST',
      body: JSON.stringify({ inviteLink }),
    },
    token
  );
}

export async function selectParticipatingGroup(token: string, jid: string, inviteLink?: string) {
  return apiFetch<DashboardState>(
    '/api/admin/bot/select-group',
    {
      method: 'POST',
      body: JSON.stringify({ jid, inviteLink }),
    },
    token
  );
}

export async function clearTargetGroup(token: string) {
  return apiFetch<DashboardState>(
    '/api/admin/bot/target-group',
    {
      method: 'DELETE',
    },
    token
  );
}

export async function verifyTargetGroup(token: string) {
  return apiFetch<{
    verification: {
      jid: string;
      name: string;
      isMember: boolean;
      isAdmin: boolean;
      isAdminOnly: boolean;
      participantCount: number;
    };
    state: DashboardState;
  }>(
    '/api/admin/bot/verify-target-group',
    {
      method: 'POST',
    },
    token
  );
}

export async function lookupChannelByLink(token: string, channelInput: string) {
  return apiFetch<{ channel: ChannelLookupPreview; state: DashboardState }>(
    '/api/admin/bot/lookup-channel-link',
    {
      method: 'POST',
      body: JSON.stringify({ channelInput }),
    },
    token
  );
}

export async function syncChannelByLink(token: string, channelInput: string) {
  return apiFetch<DashboardState>(
    '/api/admin/bot/sync-channel-link',
    {
      method: 'POST',
      body: JSON.stringify({ channelInput }),
    },
    token
  );
}

export async function verifyTargetChannel(token: string) {
  return apiFetch<{ verification: ChannelLookupPreview; state: DashboardState }>(
    '/api/admin/bot/verify-target-channel',
    {
      method: 'POST',
    },
    token
  );
}

export async function clearTargetChannel(token: string) {
  return apiFetch<DashboardState>(
    '/api/admin/bot/target-channel',
    {
      method: 'DELETE',
    },
    token
  );
}

export async function exportSessionBackup(token: string) {
  return apiFetch<{ sessionB64: string }>('/api/admin/bot/session-backup', {}, token);
}

export async function restoreSessionBackup(token: string, sessionB64: string) {
  return apiFetch<DashboardState>(
    '/api/admin/bot/session-restore',
    {
      method: 'POST',
      body: JSON.stringify({ sessionB64 }),
    },
    token
  );
}

export async function updateBotConfig(token: string, patch: Partial<BotConfig>) {
  return apiFetch<DashboardState>(
    '/api/admin/config',
    {
      method: 'PUT',
      body: JSON.stringify(patch),
    },
    token
  );
}

export async function updateGroup(
  token: string,
  jid: string,
  patch: { enabled?: boolean; welcomeEnabled?: boolean; name?: string }
) {
  return apiFetch<DashboardState>(
    `/api/admin/groups/${encodeURIComponent(jid)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(patch),
    },
    token
  );
}

export async function deleteGroup(token: string, jid: string) {
  return apiFetch<DashboardState>(
    `/api/admin/groups/${encodeURIComponent(jid)}`,
    {
      method: 'DELETE',
    },
    token
  );
}

export async function clearAdminErrors(token: string) {
  return apiFetch<DashboardState>(
    '/api/admin/errors',
    {
      method: 'DELETE',
    },
    token
  );
}
