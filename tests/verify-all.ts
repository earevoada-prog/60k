import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { generateWAMessageFromContent, proto, type GroupMetadata, type WASocket } from '@whiskeysockets/baileys';

process.env.SKIP_SERVER_LISTEN = '1';

const execFileAsync = promisify(execFile);
const DATA_DIR = path.resolve(process.cwd(), 'data');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const ERRORS_PATH = path.join(DATA_DIR, 'errors.json');
const TMP_DIR = path.resolve(process.cwd(), 'tmp');

async function generateSyntheticMp4WithAudio(outPath: string, durationSec = 2): Promise<void> {
  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    `testsrc=size=640x480:rate=15:duration=${durationSec}`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=520:sample_rate=44100:duration=${durationSec}`,
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    '-shortest',
    outPath,
  ]);
}

async function generateSilentMp4(outPath: string, durationSec = 2): Promise<void> {
  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    `color=c=blue:size=480x480:rate=12:duration=${durationSec}`,
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-an',
    outPath,
  ]);
}

async function generateStaticPng(outPath: string): Promise<void> {
  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=crimson:size=480x360',
    '-frames:v',
    '1',
    outPath,
  ]);
}

function extractExifJson(webpBuf: Buffer): Record<string, unknown> {
  let offset = 12;
  while (offset + 8 <= webpBuf.length) {
    const id = webpBuf.subarray(offset, offset + 4).toString('ascii');
    const size = webpBuf.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = Math.min(start + size, webpBuf.length);
    if (id === 'EXIF') {
      const data = webpBuf.subarray(start, end);
      const jsonStr = data.subarray(22).toString('utf-8');
      return JSON.parse(jsonStr) as Record<string, unknown>;
    }
    offset = start + size + (size % 2);
  }
  throw new Error('EXIF chunk missing from WebP');
}

function createFakeSocket(options: {
  userId?: string;
  userLid?: string;
  groups: Record<string, GroupMetadata>;
  inviteGroups?: Record<string, GroupMetadata>;
  newsletters?: Record<string, Record<string, unknown>>;
  onAcceptInvite?: (code: string) => Promise<string>;
  onParticipantsUpdate?: (
    jid: string,
    participants: string[],
    action: string
  ) => Promise<Array<{ status: string; jid: string }>>;
  onSendMessage?: (jid: string, content: { text?: string; mentions?: string[] }) => Promise<void>;
  onWaUpload?: (opts: Record<string, unknown>) => void;
  onRelay: (
    jid: string,
    message: proto.IMessage,
    opts: { messageId?: string; useCachedGroupMetadata?: boolean; useUserDevicesCache?: boolean }
  ) => Promise<void>;
}): WASocket {
  const userId = options.userId || '5511999990000:1@s.whatsapp.net';
  const userLid = options.userLid || '100200300400:1@lid';
  const fakeSock = {
    user: {
      id: userId,
      lid: userLid,
      name: 'Bot Teste',
    },
    ws: {
      isOpen: true,
      on: () => {},
      off: () => {},
    },
    ev: {
      on: () => {},
      off: () => {},
    },
    groupMetadata: async (jid: string) => {
      const g = options.groups[jid];
      if (!g) throw new Error('item-not-found (404)');
      return g;
    },
    groupFetchAllParticipating: async () => ({ ...options.groups }),
    groupGetInviteInfo: async (code: string) => {
      const g = options.inviteGroups?.[code];
      if (!g) throw new Error('invite-not-found');
      return g;
    },
    groupAcceptInvite: async (code: string) => {
      if (options.onAcceptInvite) {
        return options.onAcceptInvite(code);
      }
      throw new Error('approval-required');
    },
    groupInviteCode: async () => 'TESTCODE123456',
    groupParticipantsUpdate: async (jid: string, participants: string[], action: string) => {
      if (options.onParticipantsUpdate) {
        return options.onParticipantsUpdate(jid, participants, action);
      }
      return participants.map((p) => ({ status: '200', jid: p }));
    },
    newsletterMetadata: async (type: 'invite' | 'jid', key: string) => {
      const entries = Object.values(options.newsletters || {});
      if (type === 'jid') {
        return options.newsletters?.[key] || null;
      }
      return (
        entries.find((item) => {
          const thread = item.thread_metadata as { invite?: string } | undefined;
          return item.invite === key || thread?.invite === key;
        }) || null
      );
    },
    sendMessage: async (jid: string, content: { text?: string; mentions?: string[] }) => {
      if (options.onSendMessage) {
        await options.onSendMessage(jid, content);
      }
      return { key: { remoteJid: jid, id: `BOT_SENT_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, fromMe: true } };
    },
    waUploadToServer: async (
      _stream: unknown,
      opts: Record<string, unknown>
    ): Promise<{ mediaUrl: string; directPath: string; handle?: string }> => {
      options.onWaUpload?.(opts || {});
      const isNewsletter = Boolean(opts?.newsletter);
      return {
        mediaUrl: 'https://mmg.whatsapp.net/v/t62.15575-24/fake-media-path',
        directPath: '/v/t62.15575-24/fake-media-path',
        ...(isNewsletter ? { handle: 'newsletter_handle_test_123' } : {}),
      };
    },
    relayMessage: async (
      jid: string,
      message: proto.IMessage,
      opts: { messageId?: string; useCachedGroupMetadata?: boolean; useUserDevicesCache?: boolean }
    ) => {
      await options.onRelay(jid, message, opts);
      return opts.messageId || `MSG_${Date.now()}`;
    },
  };
  return fakeSock as unknown as WASocket;
}

async function main() {
  if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true });
  const hadConfigBefore = fs.existsSync(CONFIG_PATH);
  const originalConfigRaw = hadConfigBefore ? fs.readFileSync(CONFIG_PATH, 'utf-8') : null;
  const hadErrorsBefore = fs.existsSync(ERRORS_PATH);
  const originalErrorsRaw = hadErrorsBefore ? fs.readFileSync(ERRORS_PATH, 'utf-8') : null;

  const { buildSticker } = await import('../server/stickerEngine.ts');
  const { configStore } = await import('../server/configStore.ts');
  const {
    canonicalizeSocialUrlForDedup,
    classifyJobError,
    computeWhatsAppAudioSidecar,
    installAudioStickerProtoHook,
    whatsappBot,
  } = await import('../server/whatsappBot.ts');
  const { createExpressApp } = await import('../server.ts');

  const testFiles: string[] = [];
  const trackTmp = (name: string) => {
    const full = path.join(TMP_DIR, name);
    testFiles.push(full);
    return full;
  };

  try {
    // =========================================================================
    // TEST 1: Audio Sticker Protobuf + Sidecar + Baileys Roundtrip
    // =========================================================================
    console.log('Running Test 1: Audio sticker protobuf & sidecar roundtrip...');
    installAudioStickerProtoHook();
    const fakeOgg = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(128, 7), Buffer.from('OpusHead'), Buffer.alloc(2048, 3)]);
    const mediaKey = crypto.randomBytes(32);
    const sidecar = await computeWhatsAppAudioSidecar(fakeOgg, mediaKey);
    assert.ok(sidecar instanceof Uint8Array && sidecar.length >= 10, 'Sidecar must have >= 10 bytes');

    const builtWa = generateWAMessageFromContent(
      '120363000000000001@g.us',
      {
        stickerMessage: {
          url: 'https://mmg.whatsapp.net/v/t62.15575-24/stk',
          directPath: '/v/t62.15575-24/stk',
          mediaKey: crypto.randomBytes(32),
          fileSha256: crypto.randomBytes(32),
          fileEncSha256: crypto.randomBytes(32),
          fileLength: 12345,
          mimetype: 'image/webp',
          isAnimated: true,
          width: 512,
          height: 512,
          audioMessage: {
            url: 'https://mmg.whatsapp.net/v/t62.15575-24/aud',
            directPath: '/v/t62.15575-24/aud',
            mediaKey,
            fileSha256: crypto.randomBytes(32),
            fileEncSha256: crypto.randomBytes(32),
            fileLength: fakeOgg.length,
            mimetype: 'audio/ogg; codecs=opus',
            seconds: 2,
            ptt: false,
            streamingSidecar: sidecar,
          },
        },
      },
      { userJid: '5511999990000@s.whatsapp.net', ephemeralExpiration: 86400 }
    );
    const encoded = proto.Message.encode(builtWa.message!).finish();
    const decoded = proto.Message.decode(encoded);
    assert.ok(decoded.audioStickerMessage?.message?.stickerMessage, 'Must encode as audioStickerMessage');
    assert.ok(
      decoded.audioStickerMessage.message.stickerMessage.audioMessage?.streamingSidecar?.length,
      'Decoded stickerMessage.audioMessage must preserve streamingSidecar'
    );
    assert.equal(
      decoded.audioStickerMessage.message.stickerMessage.contextInfo?.expiration,
      86400,
      'Must preserve ephemeral expiration'
    );
    console.log('PASS Test 1');

    // =========================================================================
    // TEST 2: Real FFmpeg Video-WITH-Audio -> Animated WebP + Playable Ogg Opus
    // =========================================================================
    console.log('Running Test 2: Real FFmpeg video-with-audio sticker generation (cover + contain)...');
    const avInput = trackTmp(`test_av_${Date.now()}.mp4`);
    await generateSyntheticMp4WithAudio(avInput, 2);

    for (const framing of ['cover', 'contain'] as const) {
      const res = await buildSticker({
        inputPath: avInput,
        framing,
        withAudio: true,
        packName: 'Teste Pack',
        packAuthor: 'Neitan',
        optimization: configStore.get().optimization,
      });

      assert.equal(res.isAnimated, true, `Framing ${framing} must produce animated WebP`);
      assert.equal(res.hasAudio, true, `Framing ${framing} must include audio`);
      assert.ok(res.webpBuffer.length <= 495 * 1024, 'WebP must fit <= 495KB');
      assert.ok(
        res.webpBuffer.includes(Buffer.from('ANIM')) && res.webpBuffer.includes(Buffer.from('ANMF')),
        'Animated WebP must contain ANIM and ANMF chunks'
      );
      assert.ok(res.audioBuffer && res.audioBuffer.subarray(0, 4).toString('ascii') === 'OggS', 'Audio must be Ogg');
      assert.ok(res.audioBuffer.includes(Buffer.from('OpusHead')), 'Audio must be Opus');

      const expectedSha = crypto.createHash('sha256').update(res.audioBuffer).digest('base64');
      const exif = extractExifJson(res.webpBuffer);
      assert.equal(exif['sound-sha256'], expectedSha, 'EXIF sound-sha256 must match audio buffer sha256');

      const tmpAudioCheck = trackTmp(`check_aud_${framing}_${Date.now()}.ogg`);
      fs.writeFileSync(tmpAudioCheck, res.audioBuffer);
      const { stdout: probeOut } = await execFileAsync('ffprobe', [
        '-v',
        'quiet',
        '-print_format',
        'json',
        '-show_streams',
        tmpAudioCheck,
      ]);
      const probed = JSON.parse(probeOut) as { streams?: Array<{ codec_name?: string; codec_type?: string }> };
      assert.ok(
        probed.streams?.some((s) => s.codec_type === 'audio' && s.codec_name === 'opus'),
        'ffprobe must verify valid playable Opus audio stream'
      );
    }
    console.log('PASS Test 2');

    // =========================================================================
    // TEST 3: Silent Video & Static PNG + Audio Protection Enforcement
    // =========================================================================
    console.log('Running Test 3: Silent video & static PNG + audio protection...');
    const silentMp4 = trackTmp(`test_silent_${Date.now()}.mp4`);
    const staticPng = trackTmp(`test_static_${Date.now()}.png`);
    await Promise.all([generateSilentMp4(silentMp4, 2), generateStaticPng(staticPng)]);

    const silentSticker = await buildSticker({
      inputPath: silentMp4,
      framing: 'cover',
      withAudio: false,
      packName: 'Teste Pack',
      packAuthor: 'Neitan',
      optimization: configStore.get().optimization,
    });
    assert.equal(silentSticker.isAnimated, true);
    assert.equal(silentSticker.hasAudio, false);
    assert.equal(silentSticker.audioBuffer, null);

    const staticSticker = await buildSticker({
      inputPath: staticPng,
      knownIsStaticImage: true,
      framing: 'contain',
      withAudio: false,
      packName: 'Teste Pack',
      packAuthor: 'Neitan',
      optimization: configStore.get().optimization,
    });
    assert.equal(staticSticker.isAnimated, false);
    assert.equal(staticSticker.hasAudio, false);

    await assert.rejects(
      () =>
        buildSticker({
          inputPath: silentMp4,
          framing: 'cover',
          withAudio: true,
          packName: 'Teste Pack',
          packAuthor: 'Neitan',
          optimization: configStore.get().optimization,
        }),
      /Proteção de áudio/i,
      'Silent video with withAudio=true must reject'
    );

    await assert.rejects(
      () =>
        buildSticker({
          inputPath: staticPng,
          knownIsStaticImage: true,
          framing: 'cover',
          withAudio: true,
          packName: 'Teste Pack',
          packAuthor: 'Neitan',
          optimization: configStore.get().optimization,
        }),
      /Proteção de áudio/i,
      'Static image with withAudio=true must reject'
    );
    console.log('PASS Test 3');

    // =========================================================================
    // TEST 4: Group Verification Filter, Sync Verification & Zero-False-Positive ACK
    // =========================================================================
    console.log('Running Test 4: Group verification filter & anti-false-positive ACK tests...');
    const validGroupJid = '120363000000111222@g.us';
    const otherGroupJid = '120363000000999888@g.us';
    const botInternal = whatsappBot as unknown as {
      sock: WASocket | null;
      state: string;
      connectedUser: { id: string; name: string } | null;
      groupMetadataCache: Map<string, unknown>;
      createServerAckWaiter: (msgId: string, expectedJid?: string, timeoutMs?: number) => {
        promise: Promise<void>;
        cancel: () => void;
      };
    };

    const groupsMap: Record<string, GroupMetadata> = {
      [validGroupJid]: {
        id: validGroupJid,
        subject: 'Grupo Oficial Teste',
        participants: [
          { id: '5511999990000@s.whatsapp.net', admin: null },
          { id: '5511888887777@s.whatsapp.net', admin: 'superadmin' },
        ],
        size: 2,
        announce: false,
      } as GroupMetadata,
    };

    let relayMode: 'ack_ok' | 'ack_403' | 'ack_479_then_ok' | 'no_ack' = 'ack_ok';
    let relayCount = 0;

    const fakeSock = createFakeSocket({
      groups: groupsMap,
      inviteGroups: {
        UNJOINEDCODE123: {
          id: '120363000000333444@g.us',
          subject: 'Grupo Pendente Aprovacao',
          participants: [{ id: '5511777776666@s.whatsapp.net', admin: 'superadmin' }],
          size: 1,
        } as GroupMetadata,
        JOINEDCODE12345: groupsMap[validGroupJid],
      },
      onRelay: async (jid, _msg, opts) => {
        relayCount += 1;
        const msgId = opts.messageId!;
        if (relayMode === 'ack_ok') {
          setImmediate(() => whatsappBot.handleServerMessageAck({ attrs: { id: msgId, from: jid } }));
        } else if (relayMode === 'ack_403') {
          setImmediate(() =>
            whatsappBot.handleServerMessageAck({ attrs: { id: msgId, from: jid, error: '403' } })
          );
        } else if (relayMode === 'ack_479_then_ok') {
          const isFirst = relayCount === 1;
          setImmediate(() =>
            whatsappBot.handleServerMessageAck({
              attrs: isFirst ? { id: msgId, from: jid, error: '479' } : { id: msgId, from: jid },
            })
          );
        }
      },
    });

    botInternal.sock = fakeSock;
    botInternal.state = 'connected';
    botInternal.connectedUser = { id: '5511999990000:1@s.whatsapp.net', name: 'Bot Teste' };
    botInternal.groupMetadataCache.clear();
    configStore.clearTargetGroup();
    configStore.update({
      optimization: {
        ...configStore.get().optimization,
        globalLimitEnabled: false,
        cooldownSec: 0,
      },
    });

    // 4a. Unjoined invite link MUST NOT lock/save group (both accept failure and pending-approval return)
    await assert.rejects(
      () => whatsappBot.syncGroupByInviteLink('https://chat.whatsapp.com/UNJOINEDCODE123'),
      /Não foi possível entrar automaticamente|ainda não entrou neste grupo/i,
      'syncGroupByInviteLink must refuse unjoined/approval-pending group'
    );
    assert.equal(configStore.get().targetGroupJid, null, 'Unjoined group must NOT be saved');

    const pendingApprovalSock = createFakeSocket({
      groups: groupsMap,
      inviteGroups: {
        PENDINGCODE1234: {
          id: '120363000000333444@g.us',
          subject: 'Grupo Pendente Aprovacao',
          participants: [{ id: '5511777776666@s.whatsapp.net', admin: 'superadmin' }],
          size: 1,
        } as GroupMetadata,
      },
      onAcceptInvite: async () => '120363000000333444@g.us',
      onRelay: async () => {},
    });
    botInternal.sock = pendingApprovalSock;
    await assert.rejects(
      () => whatsappBot.syncGroupByInviteLink('https://chat.whatsapp.com/PENDINGCODE1234'),
      /ainda não entrou neste grupo/i,
      'syncGroupByInviteLink must refuse when bot is not listed in participants after accept'
    );
    assert.equal(configStore.get().targetGroupJid, null, 'Pending-approval group must NOT be saved');
    botInternal.sock = fakeSock;

    // 4b. Joined invite link MUST verify membership and lock target group
    await whatsappBot.syncGroupByInviteLink('https://chat.whatsapp.com/JOINEDCODE12345');
    assert.equal(configStore.get().targetGroupJid, validGroupJid);

    // 4c. Wrong group JID blocked by filter
    await assert.rejects(
      () =>
        whatsappBot.sendStickerToGroup(
          otherGroupJid,
          silentSticker.webpBuffer,
          null,
          undefined,
          false,
          2,
          undefined,
          true,
          'job_wrong_group'
        ),
      /Filtro de grupo/i
    );

    // 4d. Bot removed from group blocked by filter
    groupsMap[validGroupJid].participants = [{ id: '5511888887777@s.whatsapp.net', admin: 'superadmin' }];
    botInternal.groupMetadataCache.clear();
    await assert.rejects(
      () =>
        whatsappBot.sendStickerToGroup(
          validGroupJid,
          silentSticker.webpBuffer,
          null,
          undefined,
          false,
          2,
          undefined,
          true,
          'job_not_member'
        ),
      /não faz parte do grupo/i
    );

    // 4e. Admin-only group (`announce: true`) when bot is NOT admin blocked by filter
    groupsMap[validGroupJid].participants = [
      { id: '5511999990000@s.whatsapp.net', admin: null },
      { id: '5511888887777@s.whatsapp.net', admin: 'superadmin' },
    ];
    groupsMap[validGroupJid].announce = true;
    botInternal.groupMetadataCache.clear();
    await assert.rejects(
      () =>
        whatsappBot.sendStickerToGroup(
          validGroupJid,
          silentSticker.webpBuffer,
          null,
          undefined,
          false,
          2,
          undefined,
          true,
          'job_announce_blocked'
        ),
      /apenas para administradores/i
    );

    // Restore open group
    groupsMap[validGroupJid].announce = false;
    botInternal.groupMetadataCache.clear();

    // 4f. ACK timeout MUST REJECT (never falsely resolve!)
    const fastTimeoutWaiter = botInternal.createServerAckWaiter('MSG_TIMEOUT_CHECK', validGroupJid, 120);
    await assert.rejects(() => fastTimeoutWaiter.promise, /sem ACK do servidor/i);

    // 4g. ACK error 403 MUST REJECT (never mark delivered!)
    relayMode = 'ack_403';
    let callbackCalled = false;
    await assert.rejects(
      () =>
        whatsappBot.sendStickerToGroup(
          validGroupJid,
          staticSticker.webpBuffer,
          null,
          undefined,
          false,
          0,
          undefined,
          false,
          'job_ack_403',
          () => {
            callbackCalled = true;
          }
        ),
      /erro 403/i
    );
    assert.equal(callbackCalled, false, 'onBeforeRelay must NOT fire on failed ACK');

    // 4h. ACK 479 followed by cache clear + retry succeeds ONLY after real ACK!
    relayMode = 'ack_479_then_ok';
    relayCount = 0;
    const retryRes = await whatsappBot.sendStickerToGroup(
      validGroupJid,
      staticSticker.webpBuffer,
      null,
      undefined,
      false,
      0,
      undefined,
      false,
      'job_ack_479_retry',
      () => {
        callbackCalled = true;
      }
    );
    assert.equal(relayCount, 2, 'Should retry once after 479');
    assert.equal(callbackCalled, true, 'onBeforeRelay should fire after verified retry ACK');
    assert.equal(retryRes.sentAudio, false);
    console.log('PASS Test 4');

    // =========================================================================
    // TEST 5: Full Express HTTP + Upload + Audio Sticker Queue End-to-End
    // =========================================================================
    console.log('Running Test 5: Express HTTP + upload + queue + audio delivery end-to-end...');
    relayMode = 'ack_ok';
    let lastRelayedAudioMsg: proto.IMessage | null = null;
    const e2eSock = createFakeSocket({
      groups: groupsMap,
      onRelay: async (jid, message, opts) => {
        lastRelayedAudioMsg = message;
        setImmediate(() => whatsappBot.handleServerMessageAck({ attrs: { id: opts.messageId!, from: jid } }));
      },
    });
    botInternal.sock = e2eSock;
    botInternal.state = 'connected';
    botInternal.groupMetadataCache.clear();

    const { app, httpServer } = await createExpressApp({ enableVite: false });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const port = (httpServer.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const prevAdminPasscode = process.env.ADMIN_PASSCODE;
    process.env.ADMIN_PASSCODE = 'test_adm_pass_2026';

    try {
      const healthRes = await fetch(`${baseUrl}/health`);
      assert.equal(healthRes.status, 200);
      const healthJson = (await healthRes.json()) as { ok: boolean; connectionState: string };
      assert.equal(healthJson.ok, true);
      assert.equal(healthJson.connectionState, 'connected');

      const pubRes = await fetch(`${baseUrl}/api/public/state`);
      assert.equal(pubRes.status, 200);
      const pubJson = (await pubRes.json()) as { groupConfigured: boolean; botOnline: boolean };
      assert.equal(pubJson.groupConfigured, true);
      assert.equal(pubJson.botOnline, true);

      const loginRes = await fetch(`${baseUrl}/api/admin/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'test_adm_pass_2026' }),
      });
      assert.equal(loginRes.status, 200);
      const loginJson = (await loginRes.json()) as { token: string };
      assert.ok(loginJson.token);

      const verifyRes = await fetch(`${baseUrl}/api/admin/bot/verify-target-group`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${loginJson.token}` },
      });
      assert.equal(verifyRes.status, 200);
      const verifyJson = (await verifyRes.json()) as {
        verification: { isMember: boolean; jid: string };
      };
      assert.equal(verifyJson.verification.isMember, true);
      assert.equal(verifyJson.verification.jid, validGroupJid);

      const form = new FormData();
      const mp4Bytes = fs.readFileSync(avInput);
      form.append('media', new Blob([mp4Bytes], { type: 'video/mp4' }), 'clip_com_som.mp4');
      form.append('withAudio', 'true');
      form.append('requesterName', 'TesterE2E');

      const uploadRes = await fetch(`${baseUrl}/api/public/stickers/upload`, {
        method: 'POST',
        body: form,
      });
      assert.equal(uploadRes.status, 202);
      const uploadJson = (await uploadRes.json()) as { job: { id: string } };
      assert.ok(uploadJson.job.id);

      let finalJob: { status: string; sentAudio?: boolean; error?: string; webpKb?: number } | null = null;
      const pollDeadline = Date.now() + 30000;
      while (Date.now() < pollDeadline) {
        const jobRes = await fetch(`${baseUrl}/api/public/jobs/${encodeURIComponent(uploadJson.job.id)}`);
        const jobJson = (await jobRes.json()) as {
          status: string;
          sentAudio?: boolean;
          error?: string;
          webpKb?: number;
        };
        if (jobJson.status === 'done' || jobJson.status === 'error') {
          finalJob = jobJson;
          break;
        }
        await new Promise((r) => setTimeout(r, 150));
      }

      assert.ok(finalJob, 'Job must complete within timeout');
      assert.equal(finalJob.status, 'done', `Expected done, got error: ${finalJob.error}`);
      assert.equal(finalJob.sentAudio, true, 'Audio sticker job must confirm sentAudio=true');
      assert.ok((finalJob.webpKb || 0) > 0 && (finalJob.webpKb || 0) <= 495);
      assert.ok(lastRelayedAudioMsg, 'Socket relayMessage must have received audio sticker message');
      const encodedRelayed = proto.Message.encode(lastRelayedAudioMsg).finish();
      const decodedRelayed = proto.Message.decode(encodedRelayed);
      assert.ok(
        decodedRelayed.audioStickerMessage?.message?.stickerMessage?.audioMessage?.streamingSidecar?.length,
        'Relayed message wire bytes must contain audioStickerMessage with audioMessage + streamingSidecar'
      );

      // Also verify that when WhatsApp refuses delivery (403 ACK), HTTP job transitions to error (NEVER false 'done')
      const countBeforeFail = configStore.get().stats.totalStickers;
      const e2eFailSock = createFakeSocket({
        groups: groupsMap,
        onRelay: async (jid, _message, opts) => {
          setImmediate(() =>
            whatsappBot.handleServerMessageAck({ attrs: { id: opts.messageId!, from: jid, error: '403' } })
          );
        },
      });
      botInternal.sock = e2eFailSock;
      const failForm = new FormData();
      failForm.append('media', new Blob([fs.readFileSync(staticPng)], { type: 'image/png' }), 'fail_check.png');
      failForm.append('withAudio', 'false');
      failForm.append('requesterName', 'TesterFail');

      const failUploadRes = await fetch(`${baseUrl}/api/public/stickers/upload`, {
        method: 'POST',
        body: failForm,
      });
      assert.equal(failUploadRes.status, 202);
      const failUploadJson = (await failUploadRes.json()) as { job: { id: string } };
      let failFinalJob: { status: string; error?: string } | null = null;
      const failDeadline = Date.now() + 20000;
      while (Date.now() < failDeadline) {
        const jr = await fetch(`${baseUrl}/api/public/jobs/${encodeURIComponent(failUploadJson.job.id)}`);
        const jj = (await jr.json()) as { status: string; error?: string };
        if (jj.status === 'done' || jj.status === 'error') {
          failFinalJob = jj;
          break;
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.ok(failFinalJob, 'Fail check job must settle');
      assert.equal(failFinalJob.status, 'error', 'Refused ACK must NEVER report done');
      assert.match(failFinalJob.error || '', /erro 403/i);
      assert.equal(configStore.get().stats.totalStickers, countBeforeFail, 'Failed delivery must NOT increment totalStickers');

      // Verify structured error history was captured & can be fetched + cleared via Admin Errors API
      const stateAfterErrRes = await fetch(`${baseUrl}/api/admin/state`, {
        headers: { Authorization: `Bearer ${loginJson.token}` },
      });
      assert.equal(stateAfterErrRes.status, 200);
      const stateAfterErr = (await stateAfterErrRes.json()) as {
        errors: Array<{ id: string; category: string; target: string; message: string }>;
      };
      const recordedFail = stateAfterErr.errors.find((e) => e.id === failUploadJson.job.id);
      assert.ok(recordedFail, 'Failed job must be recorded in admin errors list');
      assert.equal(recordedFail.category, 'whatsapp_delivery');
      assert.equal(recordedFail.target, 'fail_check.png');

      const clearErrRes = await fetch(`${baseUrl}/api/admin/errors`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${loginJson.token}` },
      });
      assert.equal(clearErrRes.status, 200);
      const clearedState = (await clearErrRes.json()) as { errors: unknown[] };
      assert.equal(clearedState.errors.length, 0, 'DELETE /api/admin/errors must clear error history');
      console.log('PASS Test 5');
    } finally {
      if (prevAdminPasscode === undefined) {
        delete process.env.ADMIN_PASSCODE;
      } else {
        process.env.ADMIN_PASSCODE = prevAdminPasscode;
      }
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }

    // =========================================================================
    // TEST 6: FastUserDevicesCache NEVER negative-caches [] on misses
    // =========================================================================
    console.log('Running Test 6: userDevicesCache never negative-caches empty arrays...');
    const { createFastSignalKeyStore, createFastUserDevicesCache } = await import('../server/fastSignalStore.ts');
    const tmpDevicesCachePath = trackTmp(`devices_cache_${Date.now()}.json`);
    const devCache = createFastUserDevicesCache(tmpDevicesCachePath);
    const cacheMget = devCache.mget;
    const cacheMset = devCache.mset;
    if (!cacheMget || !cacheMset) {
      throw new Error('userDevicesCache must implement mget and mset');
    }
    for (let i = 0; i < 6; i++) {
      const mgetMiss: Record<string, unknown> = await cacheMget(['551100001111@s.whatsapp.net', '999888777@lid']);
      assert.equal(
        mgetMiss['551100001111@s.whatsapp.net'],
        undefined,
        `Miss #${i + 1} must return undefined (never []) so Baileys performs USync`
      );
      assert.equal(
        mgetMiss['999888777@lid'],
        undefined,
        `LID miss #${i + 1} must return undefined (never [])`
      );
    }
    devCache.set('empty_key', []);
    assert.equal(devCache.get('empty_key'), undefined, 'Empty array set must never be stored');
    cacheMset([{ key: 'empty_mset', value: [] }]);
    assert.equal((await cacheMget(['empty_mset']))['empty_mset'], undefined, 'Empty mset must not stick');
    const realDevices = [{ user: '551100001111', device: 0, jid: '551100001111:0@s.whatsapp.net' }];
    cacheMset([{ key: '551100001111@s.whatsapp.net', value: realDevices }]);
    const hitMap = await cacheMget<typeof realDevices>(['551100001111@s.whatsapp.net']);
    assert.deepEqual(hitMap['551100001111@s.whatsapp.net'], realDevices);
    devCache.flushAll();
    console.log('PASS Test 6');

    // =========================================================================
    // TEST 7: Auth creds validation + w:p ping stanza + KeyStore listIds cleanup
    // =========================================================================
    console.log('Running Test 7: Auth creds validation, w:p ping IQ, and sender-key purge...');
    const { isCredsAuthenticated } = await import('../server/whatsappBot.ts');
    assert.equal(isCredsAuthenticated(null), false);
    assert.equal(
      isCredsAuthenticated({ registered: false, me: { id: '5511999990000@s.whatsapp.net' } }),
      false,
      'Unfinished pairing-code creds (no account, registered=false) must NOT be treated as authenticated'
    );
    assert.equal(
      isCredsAuthenticated({
        registered: false,
        me: { id: '5511999990000:1@s.whatsapp.net' },
        account: { details: 'abc' },
      }),
      true,
      'QR pair-success creds (me.id + account) must be treated as authenticated during 515 restart'
    );
    assert.equal(isCredsAuthenticated({ registered: true }), true);

    let capturedPingNode: { tag?: string; attrs?: Record<string, string>; content?: unknown[] } | null = null;
    const pingSock = {
      ...fakeSock,
      query: async (node: { tag?: string; attrs?: Record<string, string>; content?: unknown[] }) => {
        capturedPingNode = node;
        return { tag: 'iq', attrs: { type: 'result' } };
      },
      refreshMediaConn: async () => ({}),
    } as unknown as WASocket;
    botInternal.sock = pingSock;
    botInternal.state = 'connected';
    const healthSnap = await whatsappBot.measureConnectionHealth();
    assert.equal(healthSnap.connectionState, 'connected');
    assert.ok(capturedPingNode, 'measureConnectionHealth must send w:p query');
    assert.equal((capturedPingNode as { attrs?: Record<string, string> }).attrs?.xmlns, 'w:p');
    assert.ok(
      Array.isArray((capturedPingNode as { content?: unknown[] }).content) &&
        ((capturedPingNode as { content?: Array<{ tag?: string }> }).content?.[0]?.tag === 'ping'),
      'w:p IQ must include <ping/> child stanza'
    );
    console.log('PASS Test 7');

    // =========================================================================
    // TEST 8: LID Group Addressing Mode + 479 SenderKey/Device Purge + Delivery
    // =========================================================================
    console.log('Running Test 8: LID group addressing mode + sender-key purge on 479 retry...');
    const lidGroupJid = '120363000000777888@g.us';
    const lidGroupsMap: Record<string, GroupMetadata> = {
      [lidGroupJid]: {
        id: lidGroupJid,
        subject: 'Grupo LID Oficial',
        addressingMode: 'lid',
        participants: [
          { id: '100200300400@lid', admin: null },
          { id: '900800700600@lid', admin: 'superadmin' },
        ],
        size: 2,
        announce: false,
      } as unknown as GroupMetadata,
    };

    const backingSenderKeys = new Map<string, unknown>([
      [`${lidGroupJid}::100200300400::1`, { stale: true }],
      ['unrelated_group@g.us::100200300400::1', { keep: true }],
    ]);
    const backingSenderMemory = new Map<string, unknown>([
      [lidGroupJid, { '900800700600:0@lid': true }],
    ]);
    const fastKeysHandle = createFastSignalKeyStore({
      get: async (type, ids) => {
        const out: Record<string, unknown> = {};
        const src = type === 'sender-key' ? backingSenderKeys : type === 'sender-key-memory' ? backingSenderMemory : null;
        if (src) {
          for (const id of ids) {
            if (src.has(id)) out[id] = src.get(id);
          }
        }
        return out as never;
      },
      set: async (data) => {
        for (const [k, v] of Object.entries(data['sender-key'] || {})) {
          if (v === null || v === undefined) backingSenderKeys.delete(k);
          else backingSenderKeys.set(k, v);
        }
        for (const [k, v] of Object.entries(data['sender-key-memory'] || {})) {
          if (v === null || v === undefined) backingSenderMemory.delete(k);
          else backingSenderMemory.set(k, v);
        }
      },
      listIds: async function* (type) {
        if (type === 'sender-key') {
          for (const k of backingSenderKeys.keys()) yield k;
        }
      },
    });

    let lidRelayAttempts = 0;
    const lidSock = createFakeSocket({
      userId: '5511999990000:1@s.whatsapp.net',
      userLid: '100200300400:1@lid',
      groups: lidGroupsMap,
      onRelay: async (jid, _msg, opts) => {
        lidRelayAttempts += 1;
        assert.equal(opts.useUserDevicesCache, lidRelayAttempts === 1, 'Retry must bypass userDevicesCache');
        assert.equal(opts.useCachedGroupMetadata, lidRelayAttempts === 1, 'Retry must refresh group metadata');
        const msgId = opts.messageId!;
        setImmediate(() =>
          whatsappBot.handleServerMessageAck({
            attrs: lidRelayAttempts === 1 ? { id: msgId, from: jid, error: '479' } : { id: msgId, from: jid },
          })
        );
      },
    });

    const botPriv = whatsappBot as unknown as {
      sock: WASocket | null;
      state: string;
      connectedUser: { id: string; name: string } | null;
      activeKeyStore: ReturnType<typeof createFastSignalKeyStore> | null;
      groupMetadataCache: Map<string, unknown>;
    };
    botPriv.sock = lidSock;
    botPriv.state = 'connected';
    botPriv.connectedUser = { id: '5511999990000:1@s.whatsapp.net', name: 'Bot LID' };
    botPriv.activeKeyStore = fastKeysHandle;
    botPriv.groupMetadataCache.clear();
    configStore.setTargetGroup(lidGroupJid, 'Grupo LID Oficial');

    let lidConfirmed = false;
    await whatsappBot.sendStickerToGroup(
      lidGroupJid,
      staticSticker.webpBuffer,
      null,
      undefined,
      false,
      0,
      undefined,
      false,
      'job_lid_479_retry',
      () => {
        lidConfirmed = true;
      }
    );
    assert.equal(lidRelayAttempts, 2, 'LID group 479 must clear keys and retry');
    assert.equal(lidConfirmed, true, 'LID group delivery must confirm after ACK');
    assert.equal(
      backingSenderKeys.has(`${lidGroupJid}::100200300400::1`),
      false,
      'Stale group sender-key must be purged on retry'
    );
    assert.equal(
      backingSenderKeys.has('unrelated_group@g.us::100200300400::1'),
      true,
      'Other groups sender-keys must remain intact'
    );
    assert.equal(backingSenderMemory.has(lidGroupJid), false, 'Group sender-key-memory must be purged on retry');
    fastKeysHandle.destroy();
    botPriv.activeKeyStore = null;
    console.log('PASS Test 8');

    // =========================================================================
    // TEST 9: Transient Reconnect Resilience (In-Flight Job Survives & Uses New Live Socket)
    // =========================================================================
    console.log('Running Test 9: In-flight job survives transient reconnect and delivers via new socket...');
    let deadSockRelayed = false;
    let freshSockRelayed = false;
    const deadSock = createFakeSocket({
      groups: groupsMap,
      onRelay: async () => {
        deadSockRelayed = true;
      },
    });
    const freshSock = createFakeSocket({
      groups: groupsMap,
      onRelay: async (jid, _msg, opts) => {
        freshSockRelayed = true;
        setImmediate(() => whatsappBot.handleServerMessageAck({ attrs: { id: opts.messageId!, from: jid } }));
      },
    });

    const botReconnectPriv = whatsappBot as unknown as {
      sock: WASocket | null;
      state: string;
      manualDisconnect: boolean;
      connectedUser: { id: string; name: string } | null;
      groupMetadataCache: Map<string, unknown>;
    };
    configStore.setTargetGroup(validGroupJid, 'Grupo Oficial Teste');
    botReconnectPriv.manualDisconnect = false;
    botReconnectPriv.sock = null;
    botReconnectPriv.state = 'connecting';
    botReconnectPriv.connectedUser = null;
    botReconnectPriv.groupMetadataCache.clear();

    const swapTimerPng = trackTmp(`test_swap_${Date.now()}.png`);
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=green:size=480x360',
      '-frames:v',
      '1',
      swapTimerPng,
    ]);
    const swapSticker = await buildSticker({
      inputPath: swapTimerPng,
      knownIsStaticImage: true,
      framing: 'contain',
      withAudio: false,
      packName: 'Teste Pack',
      packAuthor: 'Neitan',
      optimization: configStore.get().optimization,
    });

    const reconnectSwapTimer = setTimeout(() => {
      botReconnectPriv.sock = freshSock;
      botReconnectPriv.state = 'connected';
      botReconnectPriv.connectedUser = { id: '5511999990000:1@s.whatsapp.net', name: 'Bot Reconectado' };
    }, 650);

    const swapSendRes = await whatsappBot.sendStickerToGroup(
      validGroupJid,
      swapSticker.webpBuffer,
      null,
      undefined,
      false,
      0,
      undefined,
      false,
      'job_survives_reconnect'
    );
    clearTimeout(reconnectSwapTimer);
    assert.equal(deadSockRelayed, false, 'Dead socket must never receive relay');
    assert.equal(freshSockRelayed, true, 'Newly reconnected socket must receive relay');
    assert.equal(swapSendRes.sentAudio, false);
    assert.ok(deadSock, 'Dead socket reference unused');

    // Graceful shutdown must keep config/session intact and stop health timers
    await whatsappBot.gracefulShutdown();
    botReconnectPriv.manualDisconnect = false;
    console.log('PASS Test 9');

    // =========================================================================
    // TEST 10: Error Classification (Instagram Copyright Audio, Blocks, WhatsApp)
    // =========================================================================
    console.log('Running Test 10: Error classification for Instagram copyright audio & blocks...');
    const igCopyright = classifyJobError(
      new Error('Proteção de áudio (direitos autorais ou vídeo mudo): o Instagram removeu ou silenciou o áudio deste vídeo.'),
      { platform: 'instagram', withAudio: true }
    );
    assert.equal(igCopyright.category, 'copyright_audio');

    const regularNoAudio = classifyJobError(
      new Error('Proteção de áudio: esse vídeo do TikTok está sem som. Marque "Sem áudio".'),
      { platform: 'tiktok', withAudio: true }
    );
    assert.equal(regularNoAudio.category, 'no_audio');

    const igPrivate = classifyJobError(new Error('Este perfil do Instagram é privado.'), {
      platform: 'instagram',
      withAudio: false,
    });
    assert.equal(igPrivate.category, 'private_or_unavailable');

    const igLoginBlock = classifyJobError(
      new Error('O Instagram bloqueou temporariamente a coleta deste link (exige login ou limite de acesso).'),
      { platform: 'instagram', withAudio: true }
    );
    assert.equal(igLoginBlock.category, 'download_blocked');
    console.log('PASS Test 10');

    // =========================================================================
    // TEST 11: Canonical Link Dedup, Silent-Audio Rejection & Wire No-ACK Anti-Dup
    // =========================================================================
    console.log('Running Test 11: Canonical URL dedup, silent-AAC rejection & anti-duplicate wire protection...');
    assert.equal(
      canonicalizeSocialUrlForDedup('https://www.instagram.com/reel/ABC123xyz/?igsh=foo'),
      'ig:shortcode:ABC123xyz'
    );
    assert.equal(
      canonicalizeSocialUrlForDedup('https://kkinstagram.com/p/ABC123xyz/'),
      'ig:shortcode:ABC123xyz'
    );
    assert.equal(
      canonicalizeSocialUrlForDedup('https://ddinstagram.com/reels/ABC123xyz?utm_source=ig'),
      'ig:shortcode:ABC123xyz'
    );
    assert.equal(
      canonicalizeSocialUrlForDedup('https://vxtwitter.com/someone/status/190000123456/?s=20'),
      'x:status:190000123456'
    );
    assert.equal(
      canonicalizeSocialUrlForDedup('https://vxtiktok.com/@user/video/7400123456789?is_from_webapp=1'),
      'tt:item:7400123456789'
    );
    assert.equal(
      canonicalizeSocialUrlForDedup('https://youtu.be/dQw4w9WgXcQ?si=test'),
      canonicalizeSocialUrlForDedup('https://www.youtube.com/shorts/dQw4w9WgXcQ')
    );

    // 11b: Video with a pure-silence AAC track (anullsrc) must be rejected when withAudio=true
    const mutedTrackMp4 = trackTmp(`test_muted_aac_${Date.now()}.mp4`);
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=purple:size=320x240:rate=12:duration=2',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=channel_layout=stereo:sample_rate=44100:duration=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '64k',
      '-shortest',
      mutedTrackMp4,
    ]);
    await assert.rejects(
      () =>
        buildSticker({
          inputPath: mutedTrackMp4,
          framing: 'contain',
          withAudio: true,
          packName: 'Teste Pack',
          packAuthor: 'Neitan',
          optimization: configStore.get().optimization,
        }),
      /Proteção de áudio/i,
      'Video with pure digital silence audio track must be rejected when withAudio=true'
    );
    const mutedNoAudioRes = await buildSticker({
      inputPath: mutedTrackMp4,
      framing: 'contain',
      withAudio: false,
      packName: 'Teste Pack',
      packAuthor: 'Neitan',
      optimization: configStore.get().optimization,
    });
    assert.equal(mutedNoAudioRes.hasAudio, false);

    // 11c: Wire-transmitted ACK timeout must NOT re-relay a second msgId and must block immediate duplicate WebP
    const origCreateAckWaiter = botInternal.createServerAckWaiter.bind(whatsappBot);
    let noAckRelayCount = 0;
    const noAckSock = createFakeSocket({
      groups: groupsMap,
      onRelay: async () => {
        noAckRelayCount += 1;
        // Intentionally never send server ACK
      },
    });
    const dedupPng = trackTmp(`test_dedup_wire_${Date.now()}.png`);
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=orange:size=400x400',
      '-frames:v',
      '1',
      dedupPng,
    ]);
    const dedupSticker = await buildSticker({
      inputPath: dedupPng,
      knownIsStaticImage: true,
      framing: 'contain',
      withAudio: false,
      packName: 'Teste Pack',
      packAuthor: 'Neitan',
      optimization: configStore.get().optimization,
    });

    const botDedupPriv = whatsappBot as unknown as {
      manualDisconnect: boolean;
      connectedUser: { id: string; name: string } | null;
      recentSentOutputHashes: Map<string, number>;
    };
    botDedupPriv.manualDisconnect = false;
    botInternal.sock = noAckSock;
    botInternal.state = 'connected';
    botDedupPriv.connectedUser = { id: '5511999990000:1@s.whatsapp.net', name: 'Bot Dedup' };
    botInternal.groupMetadataCache.clear();
    configStore.setTargetGroup(validGroupJid, 'Grupo Oficial Teste');

    (botInternal as unknown as {
      createServerAckWaiter: (
        msgId: string,
        expectedJid?: string,
        timeoutMs?: number,
        deferTimer?: boolean
      ) => { promise: Promise<void>; startAckTimer: () => void; cancel: () => void };
    }).createServerAckWaiter = (msgId: string, expectedJid?: string, _timeoutMs?: number, deferTimer?: boolean) =>
      (origCreateAckWaiter as unknown as (
        msgId: string,
        expectedJid?: string,
        timeoutMs?: number,
        deferTimer?: boolean
      ) => { promise: Promise<void>; startAckTimer: () => void; cancel: () => void })(
        msgId,
        expectedJid,
        120,
        deferTimer
      );
    try {
      let wireBeforeRelayCalled = false;
      await assert.rejects(
        () =>
          whatsappBot.sendStickerToGroup(
            validGroupJid,
            dedupSticker.webpBuffer,
            null,
            undefined,
            false,
            0,
            undefined,
            false,
            'job_wire_timeout_1',
            () => {
              wireBeforeRelayCalled = true;
            }
          ),
        /evitar figurinha duplicada/i
      );
      assert.equal(noAckRelayCount, 1, 'Wire-transmitted stanza must never trigger a second relay');
      assert.equal(wireBeforeRelayCalled, true, 'Wire-transmitted stanza must mark job dispatched');

      // Second attempt with identical WebP output must be stopped immediately before relay
      await assert.rejects(
        () =>
          whatsappBot.sendStickerToGroup(
            validGroupJid,
            dedupSticker.webpBuffer,
            null,
            undefined,
            false,
            0,
            undefined,
            false,
            'job_wire_timeout_2_dup'
          ),
        /anti-duplicidade/i
      );
      assert.equal(noAckRelayCount, 1, 'Duplicate output hash must prevent second relay');
    } finally {
      botInternal.createServerAckWaiter = origCreateAckWaiter;
      botDedupPriv.recentSentOutputHashes.clear();
    }
    console.log('PASS Test 11');

    // =========================================================================
    // TEST 12: Admin-Only !ban Command Across Any Group (Including Unregistered & LID)
    // =========================================================================
    console.log('Running Test 12: Admin-only !ban across any group (mention, reply, fromMe, LID, safety guards)...');
    const banGroup2Jid = '120363000000555999@g.us';
    const creatorLid = '700100200300@lid';
    const adminLid = '800100200300@lid';
    const memberLid = '300100200300@lid';
    const target1Lid = '400100200300@lid';
    const target2Lid = '500100200300@lid';
    const target3Lid = '600100200300@lid';

    const banGroupsMap: Record<string, GroupMetadata> = {
      [validGroupJid]: groupsMap[validGroupJid],
      [banGroup2Jid]: {
        id: banGroup2Jid,
        subject: 'Grupo Secundário 2',
        addressingMode: 'lid',
        participants: [
          { id: creatorLid, admin: 'superadmin' },
          { id: adminLid, admin: 'admin' },
          { id: '100200300400@lid', admin: null }, // Bot initially NOT admin
          { id: memberLid, admin: null },
          { id: target1Lid, admin: null },
          { id: target2Lid, admin: null },
          { id: target3Lid, admin: null },
        ],
        size: 7,
        announce: false,
      } as unknown as GroupMetadata,
    };

    const banRemovedCalls: Array<{ jid: string; participants: string[]; action: string }> = [];
    const banReplies: Array<{ jid: string; text: string; mentions?: string[] }> = [];

    const banSock = createFakeSocket({
      userId: '5511999990000:1@s.whatsapp.net',
      userLid: '100200300400:1@lid',
      groups: banGroupsMap,
      onParticipantsUpdate: async (jid, participants, action) => {
        banRemovedCalls.push({ jid, participants: [...participants], action });
        return participants.map((p) => ({ status: '200', jid: p }));
      },
      onSendMessage: async (jid, content) => {
        banReplies.push({ jid, text: content.text || '', mentions: content.mentions });
      },
      onRelay: async () => {},
    });

    const botBanPriv = whatsappBot as unknown as {
      sock: WASocket | null;
      state: string;
      manualDisconnect: boolean;
      connectedUser: { id: string; name: string } | null;
      groupMetadataCache: Map<string, unknown>;
      handleIncomingMessage: (sock: WASocket, msg: proto.IWebMessageInfo) => Promise<void>;
    };

    botBanPriv.manualDisconnect = false;
    botBanPriv.sock = banSock;
    botBanPriv.state = 'connected';
    botBanPriv.connectedUser = { id: '5511999990000:1@s.whatsapp.net', name: 'Bot Ban' };
    botBanPriv.groupMetadataCache.clear();
    // Lock config to Group 1 only, and make sure Group 2 is NOT in cfg.groups!
    configStore.setTargetGroup(validGroupJid, 'Grupo Oficial Teste');
    configStore.update({
      groups: configStore.get().groups.filter((g) => g.jid !== banGroup2Jid),
    });

    // 12a. Non-admin member cannot run !ban
    await botBanPriv.handleIncomingMessage(banSock, {
      key: { remoteJid: banGroup2Jid, fromMe: false, id: 'BAN_TEST_1', participant: memberLid },
      message: {
        extendedTextMessage: {
          text: '!ban @alvo1',
          contextInfo: { mentionedJid: [target1Lid] },
        },
      },
    });
    assert.equal(banRemovedCalls.length, 0, 'Non-admin must NOT be allowed to ban');
    assert.match(banReplies[banReplies.length - 1]?.text || '', /Apenas administradores/i);

    // 12b. Admin runs !ban in Group 2 when bot is NOT admin yet -> blocked with clear notice
    await botBanPriv.handleIncomingMessage(banSock, {
      key: { remoteJid: banGroup2Jid, fromMe: false, id: 'BAN_TEST_2', participant: adminLid },
      message: {
        extendedTextMessage: {
          text: '!ban @alvo1',
          contextInfo: { mentionedJid: [target1Lid] },
        },
      },
    });
    assert.equal(banRemovedCalls.length, 0, 'Must not attempt ban when bot is not group admin');
    assert.match(banReplies[banReplies.length - 1]?.text || '', /não sou ADM/i);

    // 12c. Promote bot to admin in Group 2 -> Admin uses !ban @target1 (even though Group 2 is NOT targetGroupJid!)
    const botParticipantEntry = banGroupsMap[banGroup2Jid].participants.find((p) => p.id === '100200300400@lid');
    if (botParticipantEntry) botParticipantEntry.admin = 'admin';

    await botBanPriv.handleIncomingMessage(banSock, {
      key: { remoteJid: banGroup2Jid, fromMe: false, id: 'BAN_TEST_3', participant: adminLid },
      message: {
        extendedTextMessage: {
          text: '!ban @alvo1',
          contextInfo: { mentionedJid: [target1Lid] },
        },
      },
    });
    assert.equal(banRemovedCalls.length, 1, 'Admin !ban in unregistered Group 2 must execute removal');
    assert.equal(banRemovedCalls[0].jid, banGroup2Jid);
    assert.deepEqual(banRemovedCalls[0].participants, [target1Lid]);
    assert.equal(banRemovedCalls[0].action, 'remove');
    assert.match(banReplies[banReplies.length - 1]?.text || '', /removido/i);

    // 12d. Admin replies to a message with /ban (without @mention)
    await botBanPriv.handleIncomingMessage(banSock, {
      key: { remoteJid: banGroup2Jid, fromMe: false, id: 'BAN_TEST_4', participant: adminLid },
      message: {
        extendedTextMessage: {
          text: '/ban',
          contextInfo: {
            participant: target2Lid,
            quotedMessage: { conversation: 'spam link' },
          },
        },
      },
    });
    assert.equal(banRemovedCalls.length, 2, 'Reply /ban must remove quoted message author');
    assert.deepEqual(banRemovedCalls[1].participants, [target2Lid]);

    // 12e. Owner sending !ban from the bot's own WhatsApp account (fromMe: true) while bot is admin
    await botBanPriv.handleIncomingMessage(banSock, {
      key: { remoteJid: banGroup2Jid, fromMe: true, id: 'BAN_TEST_5' },
      message: {
        extendedTextMessage: {
          text: '!ban @alvo3',
          contextInfo: { mentionedJid: [target3Lid] },
        },
      },
    });
    assert.equal(banRemovedCalls.length, 3, 'fromMe owner !ban must remove target when bot is admin');
    assert.deepEqual(banRemovedCalls[2].participants, [target3Lid]);

    // 12f. Safety guards: cannot ban the bot itself or group creator (superadmin)
    await botBanPriv.handleIncomingMessage(banSock, {
      key: { remoteJid: banGroup2Jid, fromMe: false, id: 'BAN_TEST_6', participant: adminLid },
      message: {
        extendedTextMessage: {
          text: '!ban @bot',
          contextInfo: { mentionedJid: ['100200300400@lid'] },
        },
      },
    });
    await botBanPriv.handleIncomingMessage(banSock, {
      key: { remoteJid: banGroup2Jid, fromMe: false, id: 'BAN_TEST_7', participant: adminLid },
      message: {
        extendedTextMessage: {
          text: '!ban @dono',
          contextInfo: { mentionedJid: [creatorLid] },
        },
      },
    });
    assert.equal(banRemovedCalls.length, 3, 'Must never call remove for bot itself or group creator');
    console.log('PASS Test 12');

    // =========================================================================
    // TEST 13: WhatsApp Channel (@newsletter) Sync, Permissions & Dual/Direct Delivery
    // =========================================================================
    console.log('Running Test 13: WhatsApp Channel lookup, admin check, dual group+channel & channel-only delivery...');
    const ownerChannelJid = '120363999000111222@newsletter';
    const subscriberChannelJid = '120363999000333444@newsletter';
    const channelUploadOpts: Array<Record<string, unknown>> = [];
    const channelRelays: Array<{ jid: string; message: proto.IMessage }> = [];

    const channelSock = createFakeSocket({
      groups: groupsMap,
      newsletters: {
        [ownerChannelJid]: {
          id: ownerChannelJid,
          thread_metadata: {
            name: { text: 'As Figurinhas' },
            subscribers_count: '1540',
            invite: '0029VaOWNERCH123',
          },
          viewer_metadata: {
            role: 'OWNER',
          },
        },
        [subscriberChannelJid]: {
          id: subscriberChannelJid,
          name: 'Canal Terceiro',
          subscribers: 200,
          invite: '0029VaSUBCH456',
          viewer_metadata: {
            role: 'SUBSCRIBER',
          },
        },
      },
      onWaUpload: (opts) => {
        channelUploadOpts.push(opts);
      },
      onRelay: async (jid, message, opts) => {
        channelRelays.push({ jid, message });
        setImmediate(() =>
          whatsappBot.handleServerMessageAck({ attrs: { id: opts.messageId!, from: jid } })
        );
      },
    });

    const botChannelPriv = whatsappBot as unknown as {
      sock: WASocket | null;
      state: string;
      manualDisconnect: boolean;
      connectedUser: { id: string; name: string } | null;
      recentSentOutputHashes: Map<string, number>;
      recentGroupSources: Map<string, number>;
      recentRequesterStickers: Map<string, number>;
      webIpCooldowns: Map<string, number>;
    };

    botChannelPriv.manualDisconnect = false;
    botChannelPriv.sock = channelSock;
    botChannelPriv.state = 'connected';
    botChannelPriv.connectedUser = { id: '5511999990000:1@s.whatsapp.net', name: 'Neitan' };
    botChannelPriv.recentSentOutputHashes.clear();
    botChannelPriv.recentGroupSources.clear();
    botChannelPriv.recentRequesterStickers.clear();
    botChannelPriv.webIpCooldowns.clear();

    const prevChannelAdminPass = process.env.ADMIN_PASSCODE;
    process.env.ADMIN_PASSCODE = 'test_channel_pass_2026';
    const { httpServer: chServer } = await createExpressApp({ enableVite: false });
    await new Promise<void>((resolve) => chServer.listen(0, '127.0.0.1', resolve));
    const chPort = (chServer.address() as AddressInfo).port;
    const chBaseUrl = `http://127.0.0.1:${chPort}`;

    try {
      const chLoginRes = await fetch(`${chBaseUrl}/api/admin/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'test_channel_pass_2026' }),
      });
      assert.equal(chLoginRes.status, 200);
      const { token: chToken } = (await chLoginRes.json()) as { token: string };

      // 13a. Reject syncing a channel where bot is only SUBSCRIBER
      const subSyncRes = await fetch(`${chBaseUrl}/api/admin/bot/sync-channel-link`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${chToken}`,
        },
        body: JSON.stringify({ channelInput: 'https://whatsapp.com/channel/0029VaSUBCH456' }),
      });
      assert.equal(subSyncRes.status, 400, 'Non-admin/subscriber channel must be rejected');

      // 13b. Lookup & sync OWNER channel ("As Figurinhas") via invite URL
      const chLookupRes = await fetch(`${chBaseUrl}/api/admin/bot/lookup-channel-link`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${chToken}`,
        },
        body: JSON.stringify({ channelInput: 'https://whatsapp.com/channel/0029VaOWNERCH123' }),
      });
      assert.equal(chLookupRes.status, 200);
      const chLookupJson = (await chLookupRes.json()) as {
        channel: { jid: string; name: string; canPost: boolean; subscribers: number };
      };
      assert.equal(chLookupJson.channel.jid, ownerChannelJid);
      assert.equal(chLookupJson.channel.name, 'As Figurinhas');
      assert.equal(chLookupJson.channel.canPost, true);
      assert.equal(chLookupJson.channel.subscribers, 1540);

      const chSyncRes = await fetch(`${chBaseUrl}/api/admin/bot/sync-channel-link`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${chToken}`,
        },
        body: JSON.stringify({ channelInput: 'https://whatsapp.com/channel/0029VaOWNERCH123' }),
      });
      assert.equal(chSyncRes.status, 200);

      const chVerifyRes = await fetch(`${chBaseUrl}/api/admin/bot/verify-target-channel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${chToken}` },
      });
      assert.equal(chVerifyRes.status, 200);

      // 13c. Dual-mode delivery: Group + Channel active -> audioStickerMessage to BOTH Group and Channel (plaintext newsletter upload for sticker + audio)
      configStore.setTargetGroup(validGroupJid, 'Grupo Oficial Teste');
      configStore.update({
        channelBroadcastEnabled: true,
        optimization: { ...configStore.get().optimization, cooldownSec: 0 },
      });

      const pubChRes = await fetch(`${chBaseUrl}/api/public/state`);
      assert.equal(pubChRes.status, 200);
      const pubChJson = (await pubChRes.json()) as {
        channelConfigured: boolean;
        channelName: string;
        channelBroadcastEnabled: boolean;
      };
      assert.equal(pubChJson.channelConfigured, true);
      assert.equal(pubChJson.channelName, 'As Figurinhas');
      assert.equal(pubChJson.channelBroadcastEnabled, true);

      const dualForm = new FormData();
      dualForm.append('media', new Blob([fs.readFileSync(avInput)], { type: 'video/mp4' }), 'dual_channel_test.mp4');
      dualForm.append('withAudio', 'true');
      dualForm.append('requesterName', 'CanalTester');

      const dualSubmitRes = await fetch(`${chBaseUrl}/api/public/stickers/upload`, {
        method: 'POST',
        body: dualForm,
      });
      assert.equal(dualSubmitRes.status, 202);
      const { job: dualJob } = (await dualSubmitRes.json()) as { job: { id: string } };

      const waitForJobDone = async (jobId: string) => {
        const dl = Date.now() + 30000;
        while (Date.now() < dl) {
          const r = await fetch(`${chBaseUrl}/api/public/jobs/${encodeURIComponent(jobId)}`);
          const j = (await r.json()) as { status: string; sentAudio?: boolean; error?: string };
          if (j.status === 'done' || j.status === 'error') return j;
          await new Promise((res) => setTimeout(res, 120));
        }
        throw new Error('Job timeout');
      };

      const dualDone = await waitForJobDone(dualJob.id);
      assert.equal(dualDone.status, 'done', `Dual job failed: ${dualDone.error}`);
      assert.equal(dualDone.sentAudio, true);

      // Give brief moment for sequential channel broadcast after job completion
      await new Promise((res) => setTimeout(res, 250));
      const groupRelay = channelRelays.find((r) => r.jid === validGroupJid);
      const newsletterRelay = channelRelays.find((r) => r.jid === ownerChannelJid);
      assert.ok(groupRelay, 'Group must receive the sticker');
      assert.ok(newsletterRelay, 'Channel (@newsletter) must receive the broadcast sticker');

      const groupWire = proto.Message.decode(proto.Message.encode(groupRelay.message).finish());
      assert.ok(
        groupWire.audioStickerMessage?.message?.stickerMessage?.audioMessage,
        'Group relay must preserve audioStickerMessage'
      );

      const channelWire = proto.Message.decode(proto.Message.encode(newsletterRelay.message).finish());
      assert.ok(
        channelWire.audioStickerMessage?.message?.stickerMessage?.audioMessage,
        'Channel relay must preserve audioStickerMessage when withAudio=true'
      );
      assert.ok(
        channelUploadOpts.some((o) => o.newsletter === true && o.mediaType === 'sticker'),
        'Channel upload must request plaintext newsletter=true sticker upload'
      );
      assert.ok(
        channelUploadOpts.some((o) => o.newsletter === true && o.mediaType === 'audio'),
        'Channel upload must request plaintext newsletter=true audio upload'
      );
      assert.ok(
        (configStore.get().stats.channelStickersSent || 0) >= 1,
        'channelStickersSent counter must increment'
      );

      // 13d. Channel-only mode (no targetGroupJid): verify both audio sticker and static silent sticker
      channelRelays.length = 0;
      channelUploadOpts.length = 0;
      botChannelPriv.recentSentOutputHashes.clear();
      botChannelPriv.recentGroupSources.clear();
      botChannelPriv.recentRequesterStickers.clear();
      configStore.clearTargetGroup();

      const chOnlyAudioForm = new FormData();
      chOnlyAudioForm.append('media', new Blob([fs.readFileSync(avInput)], { type: 'video/mp4' }), 'ch_only_audio.mp4');
      chOnlyAudioForm.append('withAudio', 'true');
      const chOnlyAudioRes = await fetch(`${chBaseUrl}/api/public/stickers/upload`, {
        method: 'POST',
        body: chOnlyAudioForm,
      });
      assert.equal(chOnlyAudioRes.status, 202, 'Channel-only mode must accept audio upload even when targetGroupJid is null');
      const { job: chOnlyAudioJob } = (await chOnlyAudioRes.json()) as { job: { id: string } };
      const chOnlyAudioDone = await waitForJobDone(chOnlyAudioJob.id);
      assert.equal(chOnlyAudioDone.status, 'done', `Channel-only audio job failed: ${chOnlyAudioDone.error}`);
      assert.equal(chOnlyAudioDone.sentAudio, true, 'Channel-only audio job must report sentAudio=true');
      assert.equal(channelRelays.length, 1);
      assert.equal(channelRelays[0].jid, ownerChannelJid);
      const chOnlyAudioWire = proto.Message.decode(proto.Message.encode(channelRelays[0].message).finish());
      assert.ok(
        chOnlyAudioWire.audioStickerMessage?.message?.stickerMessage?.audioMessage,
        'Channel-only audio job must encode audioStickerMessage'
      );

      channelRelays.length = 0;
      botChannelPriv.webIpCooldowns.clear();
      const chOnlyForm = new FormData();
      chOnlyForm.append('media', new Blob([fs.readFileSync(staticPng)], { type: 'image/png' }), 'ch_only_static.png');
      chOnlyForm.append('withAudio', 'false');
      const chOnlyRes = await fetch(`${chBaseUrl}/api/public/stickers/upload`, {
        method: 'POST',
        body: chOnlyForm,
      });
      assert.equal(chOnlyRes.status, 202, 'Channel-only mode must accept static upload when targetGroupJid is null');
      const { job: chOnlyJob } = (await chOnlyRes.json()) as { job: { id: string } };
      const chOnlyDone = await waitForJobDone(chOnlyJob.id);
      assert.equal(chOnlyDone.status, 'done', `Channel-only static job failed: ${chOnlyDone.error}`);
      assert.equal(chOnlyDone.sentAudio, false);
      assert.equal(channelRelays.length, 1);
      assert.equal(channelRelays[0].jid, ownerChannelJid);
      const chOnlyStaticWire = proto.Message.decode(proto.Message.encode(channelRelays[0].message).finish());
      assert.ok(chOnlyStaticWire.stickerMessage, 'Static channel sticker must encode as plain stickerMessage');
      assert.equal(Boolean(chOnlyStaticWire.audioStickerMessage), false);

      // 13e. Unlink channel endpoint
      const chDeleteRes = await fetch(`${chBaseUrl}/api/admin/bot/target-channel`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${chToken}` },
      });
      assert.equal(chDeleteRes.status, 200);
      assert.equal(configStore.get().targetChannelJid, null);
    } finally {
      if (prevChannelAdminPass === undefined) {
        delete process.env.ADMIN_PASSCODE;
      } else {
        process.env.ADMIN_PASSCODE = prevChannelAdminPass;
      }
      await new Promise<void>((resolve) => chServer.close(() => resolve()));
    }
    console.log('PASS Test 13');

    console.log('\nALL 13 TESTS PASSED SUCCESSFULLY!');
  } finally {
    const botCleanup = whatsappBot as unknown as { sock: WASocket | null; state: string; connectedUser: unknown };
    botCleanup.sock = null;
    botCleanup.state = 'disconnected';
    botCleanup.connectedUser = null;

    for (const f of testFiles) {
      if (fs.existsSync(f)) {
        try {
          fs.unlinkSync(f);
        } catch {
          // Ignore cleanup
        }
      }
    }
    if (originalConfigRaw !== null) {
      fs.writeFileSync(CONFIG_PATH, originalConfigRaw, 'utf-8');
    } else if (fs.existsSync(CONFIG_PATH)) {
      fs.unlinkSync(CONFIG_PATH);
    }
    if (originalErrorsRaw !== null) {
      fs.writeFileSync(ERRORS_PATH, originalErrorsRaw, 'utf-8');
    } else if (fs.existsSync(ERRORS_PATH)) {
      fs.unlinkSync(ERRORS_PATH);
    }
  }
}

main().catch((err) => {
  console.error('TEST SUITE FAILED:', err);
  process.exit(1);
});
