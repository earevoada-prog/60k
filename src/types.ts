export type StickerFraming = 'cover' | 'contain';
export type ConnectionState = 'disconnected' | 'connecting' | 'qr' | 'pairing' | 'connected';
export type ConnectionQuality = 'excelente' | 'estavel' | 'instavel' | 'offline';
export type SupportedPlatform = 'instagram' | 'tiktok' | 'x' | 'web';
export type WebJobStage = 'queued' | 'downloading' | 'encoding' | 'sending' | 'done' | 'error';

export interface GroupConfig {
  jid: string;
  name: string;
  enabled: boolean;
  welcomeEnabled: boolean;
  totalStickers: number;
  lastActiveAt: string;
}

export interface CommandConfig {
  audioSticker: string[];
  sticker: string[];
  menu: string[];
  activate: string[];
  ban: string[];
}

export interface OptimizationConfig {
  maxDurationSec: number;
  targetMaxKb: number;
  fps: number;
  audioBitrateKbps: number;
  maxConcurrentJobs: number;
  maxQueueSize: number;
  cooldownSec: number;
  maxDownloadMb: number;
  renderKeepAliveEnabled: boolean;
  globalLimitEnabled: boolean;
  globalMaxStickersPerMinute: number;
  globalMaxStickersPerHour: number;
  globalMinSendDelayMs: number;
}

export interface BotStats {
  totalStickers: number;
  totalAudioStickers: number;
  totalErrors: number;
  avgProcessMs: number;
  avgDownloadMs: number;
  avgEncodeMs: number;
  avgSendMs: number;
  welcomesSent: number;
  channelStickersSent: number;
}

export interface BotConfig {
  botName: string;
  siteTitle: string;
  siteDescription: string;
  packName: string;
  packAuthor: string;
  prefix: string;
  defaultFraming: StickerFraming;
  groupOnly: true;
  targetGroupJid: string | null;
  targetGroupName: string;
  targetGroupInviteLink: string;
  targetChannelJid: string | null;
  targetChannelName: string;
  targetChannelInviteLink: string;
  channelBroadcastEnabled: boolean;
  clearPrivateChatsOnMessage: boolean;
  autoRegisterGroups: boolean;
  welcomeEnabled: boolean;
  welcomeMessage: string;
  commands: CommandConfig;
  optimization: OptimizationConfig;
  groups: GroupConfig[];
  stats: BotStats;
  maintenanceMode?: boolean;
  maintenanceMessage?: string;
  customized?: boolean;
}

export interface QueueItemSnapshot {
  id: string;
  position: number;
  requesterName: string;
  groupName: string;
  command: string;
  status: 'queued' | 'processing';
  createdAt: string;
}

export interface GlobalProtectionSnapshot {
  enabled: boolean;
  sentLastMinute: number;
  maxPerMinute: number;
  sentLastHour: number;
  maxPerHour: number;
  minSendDelayMs: number;
  cooldownActiveUntil: string | null;
  blockedRequests: number;
}

export interface BotRuntimeSnapshot {
  connectionState: ConnectionState;
  connectionQuality: ConnectionQuality;
  socketLatencyMs: number | null;
  connectedAt: string | null;
  lastHealthCheckAt: string | null;
  qrDataUrl: string | null;
  pairingCode: string | null;
  connectedUser: { id: string; name: string } | null;
  lastDisconnectReason: string | null;
  reconnectAttempts: number;
  hasSavedSession: boolean;
  sessionVersion?: number;
  queue: QueueItemSnapshot[];
  maxQueueSize: number;
  globalProtection?: GlobalProtectionSnapshot;
}

export type StickerErrorCategory =
  | 'copyright_audio'
  | 'no_audio'
  | 'private_or_unavailable'
  | 'download_blocked'
  | 'whatsapp_delivery'
  | 'encode_or_timeout'
  | 'other';

export interface StickerErrorEntry {
  id: string;
  timestamp: string;
  source: 'site' | 'grupo';
  platform: SupportedPlatform | 'upload' | 'whatsapp';
  target: string;
  requesterName: string;
  command: string;
  withAudio: boolean;
  category: StickerErrorCategory;
  categoryLabel: string;
  message: string;
  rawDetail?: string;
}

export interface ActivityLog {
  id: string;
  timestamp: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
  groupName?: string;
}

export interface SystemMetrics {
  rssMb: number;
  heapUsedMb: number;
  uptimeSec: number;
  activeJobs: number;
  queuedJobs: number;
}

export interface DashboardState {
  bot: BotRuntimeSnapshot;
  config: BotConfig;
  logs: ActivityLog[];
  errors: StickerErrorEntry[];
  metrics: SystemMetrics;
}

export interface PublicWebJobStatus {
  id: string;
  requesterName: string;
  platform: SupportedPlatform | 'upload';
  withAudio: boolean;
  status: 'queued' | 'processing' | 'done' | 'error';
  stage: WebJobStage;
  position: number;
  attempt?: number;
  maxAttempts?: number;
  estimatedTotalMs?: number;
  estimatedReadyAt?: string;
  createdAt: string;
  completedAt?: string;
  processMs?: number;
  webpKb?: number;
  sentAudio?: boolean;
  error?: string;
}

export interface PublicQueueEntry {
  id: string;
  position: number;
  requesterName: string;
  platformLabel: string;
  withAudio: boolean;
  status: 'queued' | 'processing';
}

export interface PublicDashboardState {
  siteTitle: string;
  siteDescription: string;
  botName: string;
  botOnline: boolean;
  groupConfigured: boolean;
  groupName: string;
  groupInviteLink: string;
  channelConfigured: boolean;
  channelName: string;
  channelInviteLink: string;
  channelBroadcastEnabled: boolean;
  maintenanceMode?: boolean;
  maintenanceMessage?: string;
  maxQueueSize: number;
  estimatedWaitSec: number;
  queue: PublicQueueEntry[];
  recentJobs: PublicWebJobStatus[];
  stats: {
    totalStickers: number;
    totalAudioStickers: number;
    avgProcessMs: number;
  };
}

export interface GroupLookupPreview {
  jid: string;
  name: string;
  size: number;
  alreadyJoined: boolean;
  inviteLink: string;
}

export interface ChannelLookupPreview {
  jid: string;
  name: string;
  subscribers: number;
  role: string | null;
  canPost: boolean;
  inviteLink: string;
}
