import crypto from 'node:crypto';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import {
  checkLoginRateLimit,
  clearLoginFailures,
  createAdminToken,
  hashAdminPasscode,
  recordLoginFailure,
  requireAdmin,
  verifyAdminPasscode,
} from './server/adminAuth.ts';
import { configStore, type BotConfig } from './server/configStore.ts';
import { resolveSafeTempPath, validateUploadedMediaFile } from './server/security.ts';
import { stickerJobQueue } from './server/stickerEngine.ts';
import { whatsappBot } from './server/whatsappBot.ts';

dns.setDefaultResultOrder('ipv4first');
dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const TMP_DIR = path.resolve(process.cwd(), 'tmp');
const startedAt = Date.now();

if (!fs.existsSync(TMP_DIR)) {
  fs.mkdirSync(TMP_DIR, { recursive: true });
}

const ALLOWED_UPLOAD_EXT_RE = /\.(?:mp4|mov|webm|mkv|avi|m4v|3gp|3g2|mpeg|mpg|flv|wmv|ogv|ts|m2ts|gif|jpe?g|png|webp|heic|heif|avif|bmp|tiff?)$/i;
const uploadMedia = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, TMP_DIR),
    filename: (_req, file, cb) => {
      const extMatch = path.extname(file.originalname || '').toLowerCase();
      const safeExt = ALLOWED_UPLOAD_EXT_RE.test(extMatch) ? extMatch : '.bin';
      cb(null, `up_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${safeExt}`);
    },
  }),
  limits: {
    fileSize: 50 * 1024 * 1024,
    files: 1,
  },
});

function getSystemMetrics() {
  const mem = process.memoryUsage();
  return {
    rssMb: Math.round(mem.rss / 1024 / 1024),
    heapUsedMb: Math.round(mem.heapUsed / 1024 / 1024),
    uptimeSec: Math.round((Date.now() - startedAt) / 1000),
    activeJobs: stickerJobQueue.getActiveCount(),
    queuedJobs: stickerJobQueue.getQueuedCount(),
  };
}

function buildPublicStatePayload() {
  return whatsappBot.getPublicSnapshot();
}

function buildAdminStatePayload() {
  return {
    bot: whatsappBot.getSnapshot(),
    config: configStore.getSafeAdminConfig(),
    logs: whatsappBot.getLogs(),
    errors: whatsappBot.getErrors(),
    metrics: getSystemMetrics(),
  };
}

setInterval(() => {
  try {
    if (!fs.existsSync(TMP_DIR)) return;
    const cutoff = Date.now() - 10 * 60 * 1000;
    for (const file of fs.readdirSync(TMP_DIR)) {
      const fullPath = resolveSafeTempPath(TMP_DIR, file);
      const stat = fs.statSync(fullPath);
      if (stat.isFile() && stat.mtimeMs < cutoff) {
        fs.unlinkSync(fullPath);
      }
    }
  } catch {
    // Ignore cleanup errors
  }
}, 5 * 60 * 1000).unref();

export async function createExpressApp(options?: { enableVite?: boolean }) {
  const app = express();
  const httpServer = http.createServer(app);
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('X-DNS-Prefetch-Control', 'off');

    let decodedPath = req.path;
    try {
      decodedPath = decodeURIComponent(req.path);
    } catch {
      res.status(400).end();
      return;
    }

    const normalized = decodedPath.replace(/\\/g, '/').toLowerCase();
    const isBlockedPath =
      normalized === '/server.ts' ||
      normalized === '/server.js' ||
      normalized.startsWith('/server/') ||
      normalized.startsWith('/data/') ||
      normalized.startsWith('/tmp/') ||
      normalized.startsWith('/auth_info') ||
      normalized.includes('/.env') ||
      normalized.endsWith('.map') ||
      normalized === '/package.json' ||
      normalized === '/package-lock.json' ||
      normalized === '/bun.lock' ||
      normalized === '/tsconfig.json' ||
      normalized === '/vite.config.ts' ||
      normalized === '/render.yaml' ||
      normalized === '/dockerfile' ||
      normalized === '/metadata.json';

    if (isBlockedPath) {
      res.status(404).end();
      return;
    }

    if (normalized.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });

  app.get('/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'zapsticker-bot',
      connectionState: whatsappBot.getSnapshot().connectionState,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    });
  });

  app.get('/api/ping', (_req, res) => {
    res.json({ pong: true, timestamp: Date.now() });
  });

  // ==========================================
  // Public Sticker Creator Endpoints (Sanitized)
  // ==========================================

  app.get('/api/public/state', (_req, res) => {
    res.json(buildPublicStatePayload());
  });

  app.get('/api/public/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const sendSnapshot = () => {
      res.write(`data: ${JSON.stringify(buildPublicStatePayload())}\n\n`);
    };

    sendSnapshot();
    whatsappBot.on('update', sendSnapshot);
    const heartbeat = setInterval(() => {
      res.write(`: keepalive\n\n`);
    }, 20000);

    req.on('close', () => {
      whatsappBot.off('update', sendSnapshot);
      clearInterval(heartbeat);
    });
  });

  app.get('/api/public/jobs/:id', (req, res) => {
    const id = String(req.params.id || '').trim();
    const job = whatsappBot.getWebJobStatus(id);
    if (!job) {
      res.status(404).json({ error: 'Pedido não encontrado ou expirado.' });
      return;
    }
    res.json(job);
  });

  app.post('/api/public/stickers', (req, res) => {
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const withAudio = Boolean(req.body?.withAudio);
    const requesterName =
      typeof req.body?.requesterName === 'string' ? req.body.requesterName.trim() : undefined;

    if (!url) {
      res.status(400).json({ error: 'Cole o link do Instagram, TikTok ou X (Twitter).' });
      return;
    }

    try {
      const job = whatsappBot.submitWebStickerJob({
        url,
        withAudio,
        requesterName,
        clientIp: req.ip || 'public',
      });
      res.status(202).json({
        job,
        state: buildPublicStatePayload(),
      });
    } catch (err) {
      const message = (err as Error).message || 'Não foi possível criar a figurinha.';
      const statusCode = /Aguarde|Fila cheia|Proteção anti-ban/i.test(message)
        ? 429
        : /já está na fila|já enviou essa mesma figurinha|duplicad/i.test(message)
          ? 409
          : /desconectado|Nenhum grupo|pausados|indisponível|não está disponível|atualização|manutenção/i.test(message)
            ? 503
            : 400;
      res.status(statusCode).json({ error: message });
    }
  });

  async function computeFileSha256(filePath: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(filePath);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', reject);
    });
  }

  app.post('/api/public/stickers/upload', (req, res) => {
    uploadMedia.single('media')(req, res, async (uploadErr: unknown) => {
      if (uploadErr) {
        if (uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({ error: 'O arquivo ultrapassa o limite máximo de 50 MB.' });
          return;
        }
        res.status(400).json({ error: 'Não foi possível receber o arquivo enviado.' });
        return;
      }

      const uploadedFile = req.file;
      if (!uploadedFile) {
        res.status(400).json({ error: 'Selecione um vídeo, GIF ou imagem do seu aparelho.' });
        return;
      }

      let handoffSucceeded = false;
      try {
        const [validated, fileHash] = await Promise.all([
          validateUploadedMediaFile(
            uploadedFile.path,
            uploadedFile.originalname || '',
            uploadedFile.mimetype || ''
          ),
          computeFileSha256(uploadedFile.path),
        ]);

        const withAudioRaw = req.body?.withAudio;
        const withAudio = withAudioRaw === true || withAudioRaw === 'true' || withAudioRaw === '1';

        const hasNoAudioTrack =
          !validated.isVideo ||
          validated.mimeType === 'image/gif' ||
          validated.mimeType === 'image/webp';
        if (withAudio && hasNoAudioTrack) {
          throw new Error(
            'Proteção de áudio: fotos e GIFs não têm som. Escolha um vídeo ou marque "Sem áudio".'
          );
        }

        const requesterName =
          typeof req.body?.requesterName === 'string' ? req.body.requesterName.trim() : undefined;

        const job = whatsappBot.submitUploadedStickerJob({
          filePath: uploadedFile.path,
          fileHash,
          originalName: uploadedFile.originalname || `arquivo${validated.ext}`,
          mimeType: validated.mimeType,
          isVideo: validated.isVideo,
          withAudio,
          requesterName,
          clientIp: req.ip || 'public',
        });
        handoffSucceeded = true;

        res.status(202).json({
          job,
          state: buildPublicStatePayload(),
        });
      } catch (err) {
        const message = (err as Error).message || 'Não foi possível processar o arquivo enviado.';
        const statusCode = /Aguarde|Fila cheia|Proteção anti-ban/i.test(message)
          ? 429
          : /já está na fila|já enviou essa mesma figurinha|duplicad/i.test(message)
            ? 409
            : /desconectado|Nenhum grupo|pausados|indisponível|não está disponível|atualização|manutenção/i.test(message)
              ? 503
              : 400;
        res.status(statusCode).json({ error: message });
      } finally {
        if (!handoffSucceeded && uploadedFile.path && fs.existsSync(uploadedFile.path)) {
          try {
            fs.unlinkSync(uploadedFile.path);
          } catch {
            // Ignore cleanup failure
          }
        }
      }
    });
  });

  // ==========================================
  // Admin Authentication & Protected Studio Routes
  // ==========================================

  app.post('/api/admin/login', (req, res) => {
    const clientIp = req.ip || 'admin';
    const limit = checkLoginRateLimit(clientIp);
    if (!limit.allowed) {
      res.status(429).json({
        error: `Muitas tentativas incorretas. Aguarde ${limit.waitSec || 60}s para tentar novamente.`,
      });
      return;
    }

    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    if (!verifyAdminPasscode(passcode, configStore.getAdminPasscodeHash())) {
      recordLoginFailure(clientIp);
      res.status(401).json({ error: 'Senha de administrador incorreta.' });
      return;
    }

    clearLoginFailures(clientIp);
    const { token, expiresAt } = createAdminToken();
    res.json({
      token,
      expiresAt,
      state: buildAdminStatePayload(),
    });
  });

  app.put('/api/admin/passcode', requireAdmin, (req, res) => {
    const currentPasscode =
      typeof req.body?.currentPasscode === 'string' ? req.body.currentPasscode : '';
    const newPasscode = typeof req.body?.newPasscode === 'string' ? req.body.newPasscode.trim() : '';

    if (!verifyAdminPasscode(currentPasscode, configStore.getAdminPasscodeHash())) {
      res.status(401).json({ error: 'A senha atual informada está incorreta.' });
      return;
    }
    if (newPasscode.length < 4 || newPasscode.length > 64) {
      res.status(400).json({ error: 'A nova senha deve ter entre 4 e 64 caracteres.' });
      return;
    }

    configStore.updateAdminPasscodeHash(hashAdminPasscode(newPasscode));
    whatsappBot.addLog('info', 'Senha de acesso ao painel ADM alterada.');
    res.json({ ok: true, state: buildAdminStatePayload() });
  });

  app.get('/api/admin/state', requireAdmin, (_req, res) => {
    res.json(buildAdminStatePayload());
  });

  app.delete('/api/admin/errors', requireAdmin, (_req, res) => {
    whatsappBot.clearErrors();
    res.json(buildAdminStatePayload());
  });

  app.put('/api/admin/config', requireAdmin, (req, res) => {
    const body = (req.body && typeof req.body === 'object' ? { ...req.body } : {}) as Partial<BotConfig>;
    delete body.adminPasscodeHash;
    if (typeof body.targetGroupInviteLink === 'string') {
      const rawLink = body.targetGroupInviteLink.trim();
      if (rawLink) {
        const normalized = /^https?:\/\//i.test(rawLink) ? rawLink : `https://${rawLink}`;
        let parsed: URL;
        try {
          parsed = new URL(normalized);
        } catch {
          res.status(400).json({ error: 'Link de convite do grupo inválido.' });
          return;
        }
        const host = parsed.hostname.toLowerCase();
        if (
          (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
          (host !== 'chat.whatsapp.com' && !host.endsWith('.whatsapp.com'))
        ) {
          res.status(400).json({ error: 'Informe um link oficial do WhatsApp (https://chat.whatsapp.com/...).' });
          return;
        }
        parsed.protocol = 'https:';
        body.targetGroupInviteLink = parsed.toString();
      } else {
        body.targetGroupInviteLink = '';
      }
    }
    if (typeof body.targetChannelInviteLink === 'string') {
      const rawChannelLink = body.targetChannelInviteLink.trim();
      if (rawChannelLink) {
        const normalized = /^https?:\/\//i.test(rawChannelLink)
          ? rawChannelLink
          : `https://${rawChannelLink}`;
        let parsed: URL;
        try {
          parsed = new URL(normalized);
        } catch {
          res.status(400).json({ error: 'Link do canal inválido.' });
          return;
        }
        const host = parsed.hostname.toLowerCase();
        if (
          (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
          (host !== 'whatsapp.com' && !host.endsWith('.whatsapp.com')) ||
          !parsed.pathname.toLowerCase().includes('/channel/')
        ) {
          res.status(400).json({ error: 'Informe um link oficial de canal do WhatsApp (https://whatsapp.com/channel/...).' });
          return;
        }
        parsed.protocol = 'https:';
        body.targetChannelInviteLink = parsed.toString();
      } else {
        body.targetChannelInviteLink = '';
      }
    }
    const prevMaint = configStore.get().maintenanceMode;
    configStore.update(body);
    if (typeof body.maintenanceMode === 'boolean' && body.maintenanceMode !== prevMaint) {
      whatsappBot.addLog(
        body.maintenanceMode ? 'warn' : 'success',
        body.maintenanceMode
          ? 'Modo atualização ativado: novos pedidos pausados até o fim da fila.'
          : 'Modo atualização desativado: novos pedidos liberados no site e no grupo.'
      );
    }
    whatsappBot.emit('update', whatsappBot.getSnapshot());
    res.json(buildAdminStatePayload());
  });

  app.post('/api/admin/bot/connect', requireAdmin, async (req, res) => {
    const phone = typeof req.body?.phoneNumber === 'string' ? req.body.phoneNumber.trim() : undefined;
    try {
      await whatsappBot.connect(phone);
      res.json(buildAdminStatePayload());
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/admin/bot/disconnect', requireAdmin, async (_req, res) => {
    await whatsappBot.disconnect();
    res.json(buildAdminStatePayload());
  });

  app.post('/api/admin/bot/logout', requireAdmin, async (_req, res) => {
    await whatsappBot.logout();
    res.json(buildAdminStatePayload());
  });

  app.post('/api/admin/bot/ping-health', requireAdmin, async (_req, res) => {
    await whatsappBot.measureConnectionHealth();
    res.json(buildAdminStatePayload());
  });

  app.post('/api/admin/bot/sync-groups', requireAdmin, async (_req, res) => {
    await whatsappBot.syncParticipatingGroups();
    res.json(buildAdminStatePayload());
  });

  app.post('/api/admin/bot/lookup-group-link', requireAdmin, async (req, res) => {
    const inviteLink = typeof req.body?.inviteLink === 'string' ? req.body.inviteLink.trim() : '';
    if (!inviteLink) {
      res.status(400).json({ error: 'Cole o link de convite do grupo do WhatsApp.' });
      return;
    }
    try {
      const group = await whatsappBot.lookupGroupByInviteLink(inviteLink);
      res.json({ group, state: buildAdminStatePayload() });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/admin/bot/sync-group-link', requireAdmin, async (req, res) => {
    const inviteLink = typeof req.body?.inviteLink === 'string' ? req.body.inviteLink.trim() : '';
    if (!inviteLink) {
      res.status(400).json({ error: 'Cole o link de convite do grupo do WhatsApp.' });
      return;
    }
    try {
      await whatsappBot.syncGroupByInviteLink(inviteLink);
      res.json(buildAdminStatePayload());
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/admin/bot/select-group', requireAdmin, async (req, res) => {
    const jid = typeof req.body?.jid === 'string' ? req.body.jid.trim() : '';
    const inviteLink = typeof req.body?.inviteLink === 'string' ? req.body.inviteLink.trim() : undefined;
    if (!jid || !jid.endsWith('@g.us')) {
      res.status(400).json({ error: 'Selecione um grupo válido.' });
      return;
    }
    try {
      await whatsappBot.selectParticipatingGroup(jid, inviteLink);
      res.json(buildAdminStatePayload());
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/admin/bot/target-group', requireAdmin, (_req, res) => {
    configStore.clearTargetGroup();
    whatsappBot.addLog('info', 'Trava de grupo único removida. Bot pronto para sincronizar novo grupo.');
    whatsappBot.emit('update', whatsappBot.getSnapshot());
    res.json(buildAdminStatePayload());
  });

  app.post('/api/admin/bot/verify-target-group', requireAdmin, async (_req, res) => {
    try {
      const verification = await whatsappBot.verifyConfiguredTargetGroup();
      res.json({ verification, state: buildAdminStatePayload() });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/admin/bot/lookup-channel-link', requireAdmin, async (req, res) => {
    const channelInput =
      typeof req.body?.channelInput === 'string'
        ? req.body.channelInput.trim()
        : typeof req.body?.inviteLink === 'string'
          ? req.body.inviteLink.trim()
          : '';
    if (!channelInput) {
      res.status(400).json({ error: 'Cole o link do canal do WhatsApp ou o ID @newsletter.' });
      return;
    }
    try {
      const channel = await whatsappBot.lookupChannelByInput(channelInput);
      res.json({ channel, state: buildAdminStatePayload() });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/admin/bot/sync-channel-link', requireAdmin, async (req, res) => {
    const channelInput =
      typeof req.body?.channelInput === 'string'
        ? req.body.channelInput.trim()
        : typeof req.body?.inviteLink === 'string'
          ? req.body.inviteLink.trim()
          : '';
    if (!channelInput) {
      res.status(400).json({ error: 'Cole o link do canal do WhatsApp ou o ID @newsletter.' });
      return;
    }
    try {
      await whatsappBot.syncChannelByInput(channelInput);
      res.json(buildAdminStatePayload());
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/admin/bot/verify-target-channel', requireAdmin, async (_req, res) => {
    try {
      const verification = await whatsappBot.verifyConfiguredTargetChannel();
      res.json({ verification, state: buildAdminStatePayload() });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/admin/bot/target-channel', requireAdmin, (_req, res) => {
    configStore.clearTargetChannel();
    whatsappBot.addLog('info', 'Canal do WhatsApp desvinculado da divulgação automática.');
    whatsappBot.emit('update', whatsappBot.getSnapshot());
    res.json(buildAdminStatePayload());
  });

  app.get('/api/admin/bot/session-backup', requireAdmin, async (_req, res) => {
    if (!whatsappBot.hasSavedSession()) {
      res.status(404).json({ error: 'Nenhuma sessão WhatsApp conectada para exportar.' });
      return;
    }
    await whatsappBot.flushAuthKeys();
    res.json({ sessionB64: whatsappBot.exportSessionBase64() });
  });

  app.post('/api/admin/bot/session-restore', requireAdmin, async (req, res) => {
    const sessionB64 = typeof req.body?.sessionB64 === 'string' ? req.body.sessionB64.trim() : '';
    if (!sessionB64) {
      res.status(400).json({ error: 'Cole o código Base64 da sessão.' });
      return;
    }
    try {
      whatsappBot.importSessionBase64(sessionB64);
      await whatsappBot.connect();
      res.json(buildAdminStatePayload());
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/admin/groups/:jid', requireAdmin, (req, res) => {
    const jid = decodeURIComponent(req.params.jid);
    if (!jid.endsWith('@g.us')) {
      res.status(400).json({ error: 'JID de grupo inválido.' });
      return;
    }
    const current = configStore.get().groups.find((g) => g.jid === jid);
    if (!current) {
      res.status(404).json({ error: 'Grupo não encontrado.' });
      return;
    }
    const patch: { enabled?: boolean; welcomeEnabled?: boolean; name?: string } = {};
    if (typeof req.body?.enabled === 'boolean') patch.enabled = req.body.enabled;
    if (typeof req.body?.welcomeEnabled === 'boolean') patch.welcomeEnabled = req.body.welcomeEnabled;
    if (typeof req.body?.name === 'string' && req.body.name.trim()) patch.name = req.body.name.trim();
    const updated = configStore.upsertGroup(jid, patch.name || current.name, patch);
    if (configStore.get().targetGroupJid === jid && patch.name) {
      configStore.update({ targetGroupName: updated.name });
    }
    whatsappBot.emit('update', whatsappBot.getSnapshot());
    res.json(buildAdminStatePayload());
  });

  app.delete('/api/admin/groups/:jid', requireAdmin, (req, res) => {
    const jid = decodeURIComponent(req.params.jid);
    configStore.removeGroup(jid);
    whatsappBot.emit('update', whatsappBot.getSnapshot());
    res.json(buildAdminStatePayload());
  });

  if (options?.enableVite !== false) {
    if (process.env.NODE_ENV !== 'production') {
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          allowedHosts: true,
          ws: { server: httpServer },
          watch: null,
        },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      const distDir = path.resolve(process.cwd(), 'dist');
      app.use(express.static(distDir, { dotfiles: 'deny', etag: false, lastModified: false }));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  httpServer.keepAliveTimeout = 65000;
  httpServer.headersTimeout = 66000;

  return { app, httpServer };
}

async function bootstrap() {
  process.on('unhandledRejection', (reason) => {
    const msg = reason instanceof Error ? reason.message : String(reason || 'Erro assíncrono');
    console.error('[server] unhandledRejection:', reason);
    whatsappBot.addLog('warn', `Aviso interno recuperado: ${msg.slice(0, 140)}`);
  });

  process.on('uncaughtException', (err: NodeJS.ErrnoException) => {
    console.error('[server] uncaughtException:', err);
    if (err.code === 'EADDRINUSE' || err.code === 'EACCES') {
      process.exit(1);
    }
    whatsappBot.addLog('error', `Exceção recuperada no servidor: ${err.message.slice(0, 140)}`);
  });

  const { httpServer } = await createExpressApp({ enableVite: true });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`ZapSticker Server listening on http://0.0.0.0:${PORT}`);
    whatsappBot.autoStartIfSessionExists().catch(() => {});

    // Lightweight anti-sleep guard for Render Free when RENDER_EXTERNAL_URL is set
    const externalUrl = process.env.RENDER_EXTERNAL_URL?.trim();
    if (process.env.NODE_ENV === 'production' && externalUrl && externalUrl.startsWith('https://')) {
      setInterval(() => {
        if (!configStore.get().optimization.renderKeepAliveEnabled) return;
        const controller = new AbortController();
        const t = setTimeout(() => controller.abort(), 5000);
        fetch(`${externalUrl.replace(/\/+$/, '')}/health`, { signal: controller.signal })
          .catch(() => {})
          .finally(() => clearTimeout(t));
      }, 9 * 60 * 1000).unref();
    }
  });

  const handleShutdown = () => {
    whatsappBot.gracefulShutdown().finally(() => process.exit(0));
  };
  process.once('SIGINT', handleShutdown);
  process.once('SIGTERM', handleShutdown);
}

if (process.env.SKIP_SERVER_LISTEN !== '1') {
  bootstrap();
}
