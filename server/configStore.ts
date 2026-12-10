import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_ADMIN_PASSCODE_HASH } from './adminAuth.ts';

export type StickerFraming = 'cover' | 'contain';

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
  maintenanceMode: boolean;
  maintenanceMessage: string;
  adminPasscodeHash?: string;
  customized?: boolean;
}

export type PublicBotConfig = Omit<BotConfig, 'adminPasscodeHash'>;

const DATA_DIR = path.resolve(process.cwd(), 'data');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');

export const DEFAULT_CONFIG: BotConfig = {
  botName: 'Neitan',
  siteTitle: 'Crie figurinhas direto para o grupo',
  siteDescription:
    'Cole um link do TikTok, Instagram ou X (Twitter), escolha se deseja figurinha com som ou normal e acompanhe sua posição na fila em tempo real.',
  packName: 'Criado por Neitan',
  packAuthor: 'natansoarex',
  prefix: '!',
  defaultFraming: 'cover',
  groupOnly: true,
  targetGroupJid: null,
  targetGroupName: '',
  targetGroupInviteLink: 'https://chat.whatsapp.com/EvcrLt6kWm5CeGweZpIQKP?s=cl&p=i&iam=2',
  targetChannelJid: null,
  targetChannelName: '',
  targetChannelInviteLink: '',
  channelBroadcastEnabled: true,
  clearPrivateChatsOnMessage: false,
  autoRegisterGroups: false,
  welcomeEnabled: false,
  welcomeMessage: '',
  commands: {
    audioSticker: ['som', 'a', 'audio'],
    sticker: ['fig', 'f', 's', 'gif'],
    menu: ['menu', 'ajuda'],
    activate: ['ativar', 'grupo'],
    ban: ['ban', 'banir', 'kick'],
  },
  optimization: {
    maxDurationSec: 10,
    targetMaxKb: 495,
    fps: 10,
    audioBitrateKbps: 48,
    maxConcurrentJobs: 2,
    maxQueueSize: 15,
    cooldownSec: 3,
    maxDownloadMb: 50,
    renderKeepAliveEnabled: true,
    globalLimitEnabled: true,
    globalMaxStickersPerMinute: 15,
    globalMaxStickersPerHour: 220,
    globalMinSendDelayMs: 800,
  },
  groups: [],
  stats: {
    totalStickers: 0,
    totalAudioStickers: 0,
    totalErrors: 0,
    avgProcessMs: 0,
    avgDownloadMs: 0,
    avgEncodeMs: 0,
    avgSendMs: 0,
    welcomesSent: 0,
    channelStickersSent: 0,
  },
  maintenanceMode: false,
  maintenanceMessage: 'O sistema entrará em atualização em instantes. Novos pedidos estão pausados temporariamente.',
  adminPasscodeHash: DEFAULT_ADMIN_PASSCODE_HASH,
  customized: false,
};

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function sanitizeGroups(rawGroups: unknown): GroupConfig[] {
  if (!Array.isArray(rawGroups)) return [];
  return rawGroups
    .filter(
      (g): g is Partial<GroupConfig> & { jid: string } =>
        Boolean(g && typeof g === 'object' && typeof (g as { jid?: unknown }).jid === 'string')
    )
    .map((g) => ({
      jid: g.jid,
      name: typeof g.name === 'string' && g.name.trim() ? g.name.trim() : g.jid.replace('@g.us', ''),
      enabled: Boolean(g.enabled ?? true),
      welcomeEnabled: false,
      totalStickers: Math.max(0, Number(g.totalStickers) || 0),
      lastActiveAt: typeof g.lastActiveAt === 'string' ? g.lastActiveAt : new Date().toISOString(),
    }));
}

export class ConfigStore {
  private config: BotConfig;

  constructor() {
    ensureDataDir();
    this.config = this.load();
  }

  private load(): BotConfig {
    try {
      if (fs.existsSync(CONFIG_PATH)) {
        const raw = fs.readFileSync(CONFIG_PATH, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<BotConfig> & { defaultFraming?: string };
        const normalized = this.normalizeLoaded(parsed);
        this.persist(normalized);
        return normalized;
      }
      const envConfigB64 = process.env.ZAPSTICKER_CONFIG_B64?.trim();
      if (envConfigB64) {
        const decoded = Buffer.from(envConfigB64, 'base64').toString('utf-8');
        const parsed = JSON.parse(decoded) as Partial<BotConfig> & { defaultFraming?: string };
        const loaded = this.normalizeLoaded({ ...parsed, customized: true });
        this.persist(loaded);
        return loaded;
      }
    } catch {
      // Fallback to default on corrupt file
    }
    this.persist(DEFAULT_CONFIG);
    return structuredClone(DEFAULT_CONFIG);
  }

  private normalizeLoaded(parsed: Partial<BotConfig> & { defaultFraming?: string }): BotConfig {
    const framing: StickerFraming = parsed.defaultFraming === 'contain' ? 'contain' : 'cover';
    const groups = sanitizeGroups(parsed.groups);
    const rawOpt = parsed.optimization || ({} as Partial<OptimizationConfig>);
    const rawStats = parsed.stats || ({} as Partial<BotStats>);

    const isCustomized = Boolean(parsed.customized || groups.length > 0);
    return {
      botName:
        isCustomized && typeof parsed.botName === 'string' && parsed.botName.trim()
          ? parsed.botName.trim()
          : DEFAULT_CONFIG.botName,
      siteTitle:
        typeof parsed.siteTitle === 'string' && parsed.siteTitle.trim()
          ? parsed.siteTitle.trim()
          : DEFAULT_CONFIG.siteTitle,
      siteDescription:
        typeof parsed.siteDescription === 'string' && parsed.siteDescription.trim()
          ? parsed.siteDescription.trim()
          : DEFAULT_CONFIG.siteDescription,
      packName:
        isCustomized && typeof parsed.packName === 'string' && parsed.packName.trim()
          ? parsed.packName.trim()
          : DEFAULT_CONFIG.packName,
      packAuthor:
        isCustomized && typeof parsed.packAuthor === 'string' && parsed.packAuthor.trim()
          ? parsed.packAuthor.trim()
          : DEFAULT_CONFIG.packAuthor,
      prefix:
        typeof parsed.prefix === 'string' && parsed.prefix.trim()
          ? parsed.prefix.trim().slice(0, 3)
          : DEFAULT_CONFIG.prefix,
      defaultFraming: framing,
      groupOnly: true,
      targetGroupJid:
        typeof parsed.targetGroupJid === 'string' && parsed.targetGroupJid.endsWith('@g.us')
          ? parsed.targetGroupJid
          : null,
      targetGroupName: typeof parsed.targetGroupName === 'string' ? parsed.targetGroupName.trim() : '',
      targetGroupInviteLink:
        typeof parsed.targetGroupInviteLink === 'string' && parsed.targetGroupInviteLink.trim()
          ? parsed.targetGroupInviteLink.trim()
          : parsed.customized
            ? ''
            : DEFAULT_CONFIG.targetGroupInviteLink,
      targetChannelJid:
        typeof parsed.targetChannelJid === 'string' && parsed.targetChannelJid.endsWith('@newsletter')
          ? parsed.targetChannelJid
          : null,
      targetChannelName: typeof parsed.targetChannelName === 'string' ? parsed.targetChannelName.trim() : '',
      targetChannelInviteLink:
        typeof parsed.targetChannelInviteLink === 'string' ? parsed.targetChannelInviteLink.trim() : '',
      channelBroadcastEnabled:
        typeof parsed.channelBroadcastEnabled === 'boolean' ? parsed.channelBroadcastEnabled : true,
      clearPrivateChatsOnMessage: Boolean(parsed.clearPrivateChatsOnMessage ?? false),
      autoRegisterGroups: parsed.autoRegisterGroups ?? DEFAULT_CONFIG.autoRegisterGroups,
      welcomeEnabled: false,
      welcomeMessage: '',
      commands: {
        audioSticker: parsed.commands?.audioSticker?.length
          ? parsed.commands.audioSticker
          : DEFAULT_CONFIG.commands.audioSticker,
        sticker: parsed.commands?.sticker?.length ? parsed.commands.sticker : DEFAULT_CONFIG.commands.sticker,
        menu: parsed.commands?.menu?.length ? parsed.commands.menu : DEFAULT_CONFIG.commands.menu,
        activate: parsed.commands?.activate?.length
          ? parsed.commands.activate
          : DEFAULT_CONFIG.commands.activate,
        ban: parsed.commands?.ban?.length ? parsed.commands.ban : DEFAULT_CONFIG.commands.ban,
      },
      optimization: (() => {
        return {
          maxDurationSec: 10,
          targetMaxKb: 495,
          fps: 10,
          audioBitrateKbps: 48,
          maxConcurrentJobs: Math.min(3, Math.max(1, Number(rawOpt.maxConcurrentJobs) || 2)),
        maxQueueSize: Math.min(
          200,
          Math.max(1, Number(rawOpt.maxQueueSize) || DEFAULT_CONFIG.optimization.maxQueueSize)
        ),
        cooldownSec: Math.min(
          30,
          Math.max(0, Number(rawOpt.cooldownSec ?? DEFAULT_CONFIG.optimization.cooldownSec))
        ),
        maxDownloadMb: Math.min(
          100,
          Math.max(5, Number(rawOpt.maxDownloadMb) || DEFAULT_CONFIG.optimization.maxDownloadMb)
        ),
        renderKeepAliveEnabled: rawOpt.renderKeepAliveEnabled ?? true,
        globalLimitEnabled: rawOpt.globalLimitEnabled ?? true,
        globalMaxStickersPerMinute: Math.min(
          60,
          Math.max(
            1,
            Number(rawOpt.globalMaxStickersPerMinute) ||
              DEFAULT_CONFIG.optimization.globalMaxStickersPerMinute
          )
        ),
        globalMaxStickersPerHour: Math.min(
          1000,
          Math.max(
            10,
            Number(rawOpt.globalMaxStickersPerHour) ||
              DEFAULT_CONFIG.optimization.globalMaxStickersPerHour
          )
        ),
        globalMinSendDelayMs: Math.min(
          10000,
          Math.max(0, Number(rawOpt.globalMinSendDelayMs ?? DEFAULT_CONFIG.optimization.globalMinSendDelayMs))
        ),
        };
      })(),
      groups,
      stats: {
        totalStickers: Math.max(0, Number(rawStats.totalStickers) || 0),
        totalAudioStickers: Math.max(0, Number(rawStats.totalAudioStickers) || 0),
        totalErrors: Math.max(0, Number(rawStats.totalErrors) || 0),
        avgProcessMs: Math.max(0, Number(rawStats.avgProcessMs) || 0),
        avgDownloadMs: Math.max(0, Number(rawStats.avgDownloadMs) || 0),
        avgEncodeMs: Math.max(0, Number(rawStats.avgEncodeMs) || 0),
        avgSendMs: Math.max(0, Number(rawStats.avgSendMs) || 0),
        welcomesSent: Math.max(0, Number(rawStats.welcomesSent) || 0),
        channelStickersSent: Math.max(0, Number(rawStats.channelStickersSent) || 0),
      },
      adminPasscodeHash:
        typeof parsed.adminPasscodeHash === 'string' && parsed.adminPasscodeHash.includes(':')
          ? parsed.adminPasscodeHash
          : DEFAULT_ADMIN_PASSCODE_HASH,
      maintenanceMode: Boolean(parsed.maintenanceMode ?? false),
      maintenanceMessage:
        typeof parsed.maintenanceMessage === 'string' && parsed.maintenanceMessage.trim()
          ? parsed.maintenanceMessage.trim().slice(0, 240)
          : DEFAULT_CONFIG.maintenanceMessage,
      customized: Boolean(parsed.customized || groups.length > 0),
    };
  }

  private persist(next: BotConfig): void {
    ensureDataDir();
    const tmpPath = path.join(
      DATA_DIR,
      `config.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}.tmp.json`
    );
    fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), 'utf-8');
    fs.renameSync(tmpPath, CONFIG_PATH);
  }

  get(): BotConfig {
    return this.config;
  }

  getSafeAdminConfig(): PublicBotConfig {
    const { adminPasscodeHash: _hash, ...rest } = this.config;
    return rest;
  }

  getAdminPasscodeHash(): string {
    return this.config.adminPasscodeHash || DEFAULT_ADMIN_PASSCODE_HASH;
  }

  updateAdminPasscodeHash(nextHash: string): void {
    this.config.adminPasscodeHash = nextHash;
    this.config.customized = true;
    this.persist(this.config);
  }

  update(patch: Partial<BotConfig>): BotConfig {
    const nextFraming: StickerFraming =
      patch.defaultFraming === 'contain'
        ? 'contain'
        : patch.defaultFraming === 'cover'
          ? 'cover'
          : this.config.defaultFraming;

    const merged: BotConfig = {
      botName:
        typeof patch.botName === 'string' && patch.botName.trim()
          ? patch.botName.trim().slice(0, 40)
          : this.config.botName,
      siteTitle:
        typeof patch.siteTitle === 'string' && patch.siteTitle.trim()
          ? patch.siteTitle.trim().slice(0, 120)
          : this.config.siteTitle,
      siteDescription:
        typeof patch.siteDescription === 'string' && patch.siteDescription.trim()
          ? patch.siteDescription.trim().slice(0, 360)
          : this.config.siteDescription,
      packName:
        typeof patch.packName === 'string' && patch.packName.trim()
          ? patch.packName.trim()
          : this.config.packName,
      packAuthor:
        typeof patch.packAuthor === 'string' && patch.packAuthor.trim()
          ? patch.packAuthor.trim()
          : this.config.packAuthor,
      prefix:
        typeof patch.prefix === 'string' && patch.prefix.trim()
          ? patch.prefix.trim().slice(0, 3)
          : this.config.prefix,
      defaultFraming: nextFraming,
      groupOnly: true,
      targetGroupJid:
        patch.targetGroupJid === null
          ? null
          : typeof patch.targetGroupJid === 'string' && patch.targetGroupJid.endsWith('@g.us')
            ? patch.targetGroupJid
            : this.config.targetGroupJid,
      targetGroupName:
        patch.targetGroupJid === null
          ? ''
          : typeof patch.targetGroupName === 'string'
            ? patch.targetGroupName.trim()
            : this.config.targetGroupName,
      targetGroupInviteLink:
        patch.targetGroupJid === null
          ? ''
          : typeof patch.targetGroupInviteLink === 'string'
            ? patch.targetGroupInviteLink.trim()
            : this.config.targetGroupInviteLink,
      targetChannelJid:
        patch.targetChannelJid === null
          ? null
          : typeof patch.targetChannelJid === 'string' && patch.targetChannelJid.endsWith('@newsletter')
            ? patch.targetChannelJid
            : this.config.targetChannelJid,
      targetChannelName:
        patch.targetChannelJid === null
          ? ''
          : typeof patch.targetChannelName === 'string'
            ? patch.targetChannelName.trim()
            : this.config.targetChannelName,
      targetChannelInviteLink:
        patch.targetChannelJid === null
          ? ''
          : typeof patch.targetChannelInviteLink === 'string'
            ? patch.targetChannelInviteLink.trim()
            : this.config.targetChannelInviteLink,
      channelBroadcastEnabled:
        typeof patch.channelBroadcastEnabled === 'boolean'
          ? patch.channelBroadcastEnabled
          : this.config.channelBroadcastEnabled,
      clearPrivateChatsOnMessage:
        typeof patch.clearPrivateChatsOnMessage === 'boolean'
          ? patch.clearPrivateChatsOnMessage
          : this.config.clearPrivateChatsOnMessage,
      autoRegisterGroups: patch.autoRegisterGroups ?? this.config.autoRegisterGroups,
      welcomeEnabled: false,
      welcomeMessage: '',
      commands: {
        audioSticker: patch.commands?.audioSticker?.length
          ? patch.commands.audioSticker
          : this.config.commands.audioSticker,
        sticker: patch.commands?.sticker?.length ? patch.commands.sticker : this.config.commands.sticker,
        menu: patch.commands?.menu?.length ? patch.commands.menu : this.config.commands.menu,
        activate: patch.commands?.activate?.length
          ? patch.commands.activate
          : this.config.commands.activate,
        ban: patch.commands?.ban?.length ? patch.commands.ban : this.config.commands.ban,
      },
      optimization: {
        ...this.config.optimization,
        ...(patch.optimization || {}),
      },
      stats: {
        ...this.config.stats,
        ...(patch.stats || {}),
      },
      groups: Array.isArray(patch.groups) ? sanitizeGroups(patch.groups) : this.config.groups,
      maintenanceMode:
        typeof patch.maintenanceMode === 'boolean' ? patch.maintenanceMode : this.config.maintenanceMode,
      maintenanceMessage:
        typeof patch.maintenanceMessage === 'string' && patch.maintenanceMessage.trim()
          ? patch.maintenanceMessage.trim().slice(0, 240)
          : this.config.maintenanceMessage,
      adminPasscodeHash: this.config.adminPasscodeHash || DEFAULT_ADMIN_PASSCODE_HASH,
      customized: true,
    };

    merged.optimization.maxDurationSec = 10;
    merged.optimization.targetMaxKb = 495;
    merged.optimization.fps = 10;
    merged.optimization.audioBitrateKbps = 48;
    merged.optimization.maxConcurrentJobs = Math.max(
      1,
      Math.min(3, Number(merged.optimization.maxConcurrentJobs) || 2)
    );
    merged.optimization.maxQueueSize = Math.max(
      1,
      Math.min(200, Number(merged.optimization.maxQueueSize) || 15)
    );
    merged.optimization.cooldownSec = Math.max(
      0,
      Math.min(30, Number(merged.optimization.cooldownSec ?? 3))
    );
    merged.optimization.maxDownloadMb = Math.max(
      5,
      Math.min(100, Number(merged.optimization.maxDownloadMb) || 50)
    );
    merged.optimization.globalLimitEnabled =
      patch.optimization?.globalLimitEnabled ?? this.config.optimization.globalLimitEnabled ?? true;
    merged.optimization.globalMaxStickersPerMinute = Math.max(
      1,
      Math.min(60, Number(merged.optimization.globalMaxStickersPerMinute) || 15)
    );
    merged.optimization.globalMaxStickersPerHour = Math.max(
      10,
      Math.min(1000, Number(merged.optimization.globalMaxStickersPerHour) || 220)
    );
    merged.optimization.globalMinSendDelayMs = Math.max(
      0,
      Math.min(10000, Number(merged.optimization.globalMinSendDelayMs ?? 800))
    );

    this.config = merged;
    this.persist(merged);
    return merged;
  }

  upsertGroup(jid: string, name: string, partial?: Partial<GroupConfig>): GroupConfig {
    const existing = this.config.groups.find((g) => g.jid === jid);
    const now = new Date().toISOString();
    if (existing) {
      if (name && name !== existing.name) existing.name = name;
      existing.lastActiveAt = now;
      if (partial) {
        if (typeof partial.enabled === 'boolean') existing.enabled = partial.enabled;
        existing.welcomeEnabled = false;
        if (typeof partial.name === 'string' && partial.name.trim()) existing.name = partial.name.trim();
      }
      this.config.customized = true;
      this.persist(this.config);
      return existing;
    }

    const created: GroupConfig = {
      jid,
      name: name || jid.replace('@g.us', ''),
      enabled: partial?.enabled ?? this.config.autoRegisterGroups,
      welcomeEnabled: false,
      totalStickers: 0,
      lastActiveAt: now,
    };
    this.config.groups = [created, ...this.config.groups];
    this.config.customized = true;
    this.persist(this.config);
    return created;
  }

  setTargetGroup(jid: string, name: string, inviteLink?: string): GroupConfig {
    const cleanName = (name || '').trim() || jid.replace('@g.us', '');
    const previousJid = this.config.targetGroupJid;
    const group = this.upsertGroup(jid, cleanName, {
      enabled: true,
      welcomeEnabled: false,
    });
    this.config.targetGroupJid = jid;
    this.config.targetGroupName = group.name;
    if (typeof inviteLink === 'string' && inviteLink.trim()) {
      this.config.targetGroupInviteLink = inviteLink.trim();
    } else if (previousJid && previousJid !== jid) {
      this.config.targetGroupInviteLink = '';
    }
    this.config.customized = true;
    this.persist(this.config);
    return group;
  }

  clearTargetGroup(): void {
    this.config.targetGroupJid = null;
    this.config.targetGroupName = '';
    this.config.targetGroupInviteLink = '';
    this.config.customized = true;
    this.persist(this.config);
  }

  setTargetChannel(jid: string, name: string, inviteLink?: string): void {
    const cleanName = (name || '').trim() || jid.replace('@newsletter', '');
    const previousJid = this.config.targetChannelJid;
    this.config.targetChannelJid = jid;
    this.config.targetChannelName = cleanName;
    if (typeof inviteLink === 'string' && inviteLink.trim()) {
      this.config.targetChannelInviteLink = inviteLink.trim();
    } else if (previousJid && previousJid !== jid) {
      this.config.targetChannelInviteLink = '';
    }
    this.config.customized = true;
    this.persist(this.config);
  }

  clearTargetChannel(): void {
    this.config.targetChannelJid = null;
    this.config.targetChannelName = '';
    this.config.targetChannelInviteLink = '';
    this.config.customized = true;
    this.persist(this.config);
  }

  removeGroup(jid: string): boolean {
    const before = this.config.groups.length;
    this.config.groups = this.config.groups.filter((g) => g.jid !== jid);
    let changed = this.config.groups.length !== before;
    if (this.config.targetGroupJid === jid) {
      this.config.targetGroupJid = null;
      this.config.targetGroupName = '';
      this.config.targetGroupInviteLink = '';
      changed = true;
    }
    if (changed) {
      this.config.customized = true;
      this.persist(this.config);
      return true;
    }
    return false;
  }

  recordStickerSuccess(
    jid: string | null,
    withAudio: boolean,
    timings: { downloadMs: number; encodeMs: number; sendMs: number; totalMs: number }
  ): void {
    const prevTotal = this.config.stats.totalStickers;
    const nextTotal = prevTotal + 1;
    this.config.stats.totalStickers = nextTotal;
    if (withAudio) {
      this.config.stats.totalAudioStickers += 1;
    }
    const effectiveSamples = Math.min(12, prevTotal);
    const avg = (prevAvg: number, sample: number) =>
      Math.round((prevAvg * effectiveSamples + sample) / (effectiveSamples + 1));

    this.config.stats.avgProcessMs = avg(this.config.stats.avgProcessMs, timings.totalMs);
    this.config.stats.avgDownloadMs = avg(this.config.stats.avgDownloadMs, timings.downloadMs);
    this.config.stats.avgEncodeMs = avg(this.config.stats.avgEncodeMs, timings.encodeMs);
    this.config.stats.avgSendMs = avg(this.config.stats.avgSendMs, timings.sendMs);

    if (jid) {
      const grp = this.config.groups.find((g) => g.jid === jid);
      if (grp) {
        grp.totalStickers += 1;
        grp.lastActiveAt = new Date().toISOString();
      }
    }
    this.persist(this.config);
  }

  recordError(): void {
    this.config.stats.totalErrors += 1;
    this.persist(this.config);
  }

  recordWelcome(): void {
    this.config.stats.welcomesSent += 1;
    this.persist(this.config);
  }

  recordChannelSticker(): void {
    this.config.stats.channelStickersSent = (this.config.stats.channelStickersSent || 0) + 1;
    this.persist(this.config);
  }
}

export const configStore = new ConfigStore();
