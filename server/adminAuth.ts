import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export const DEFAULT_ADMIN_PASSCODE_HASH =
  'zapsticker_adm_v1:b2bd0b086342b4cd7ea1e0c88894b08ac8bdb508456b53b9faf0e6766cf431658ede215b22b3bef007177f418441c3e7add600cf27d59a6a8ccc1b14363ffa1a';

const SESSION_SECRET: Buffer = process.env.ADMIN_SESSION_SECRET?.trim()
  ? crypto.createHash('sha256').update(process.env.ADMIN_SESSION_SECRET.trim()).digest()
  : crypto.randomBytes(32);

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

interface LoginFailureBucket {
  count: number;
  resetAt: number;
}

const loginFailures = new Map<string, LoginFailureBucket>();

export function hashAdminPasscode(passcode: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyAdminPasscode(input: string, storedHash?: string): boolean {
  const candidate = (input || '').trim();
  if (!candidate) return false;

  const envOverride = process.env.ADMIN_PASSCODE?.trim();
  if (envOverride) {
    const a = crypto.createHash('sha256').update(candidate).digest();
    const b = crypto.createHash('sha256').update(envOverride).digest();
    return crypto.timingSafeEqual(a, b);
  }

  const target = storedHash && storedHash.includes(':') ? storedHash : DEFAULT_ADMIN_PASSCODE_HASH;
  const [salt, expectedHex] = target.split(':');
  if (!salt || !expectedHex) return false;

  try {
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    const actualBuf = crypto.scryptSync(candidate, salt, expectedBuf.length);
    if (actualBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(actualBuf, expectedBuf);
  } catch {
    return false;
  }
}

export function createAdminToken(): { token: string; expiresAt: string } {
  const exp = Date.now() + TOKEN_TTL_MS;
  const payloadObj = {
    role: 'admin',
    exp,
    nonce: crypto.randomBytes(8).toString('hex'),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf-8').toString('base64url');
  const sigB64 = crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
  return {
    token: `${payloadB64}.${sigB64}`,
    expiresAt: new Date(exp).toISOString(),
  };
}

export function verifyAdminToken(token: string): boolean {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return false;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');

  const a = Buffer.from(sigB64, 'utf-8');
  const b = Buffer.from(expectedSig, 'utf-8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return false;
  }

  try {
    const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8')) as {
      role?: string;
      exp?: number;
    };
    return decoded.role === 'admin' && typeof decoded.exp === 'number' && decoded.exp > Date.now();
  } catch {
    return false;
  }
}

export function checkLoginRateLimit(ip: string): { allowed: boolean; waitSec?: number } {
  const now = Date.now();
  const entry = loginFailures.get(ip);
  if (!entry) return { allowed: true };
  if (now >= entry.resetAt) {
    loginFailures.delete(ip);
    return { allowed: true };
  }
  if (entry.count >= 10) {
    return { allowed: false, waitSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
  }
  return { allowed: true };
}

export function recordLoginFailure(ip: string): void {
  const now = Date.now();
  const entry = loginFailures.get(ip);
  if (!entry || now >= entry.resetAt) {
    loginFailures.set(ip, { count: 1, resetAt: now + 5 * 60 * 1000 });
  } else {
    entry.count += 1;
  }
  if (loginFailures.size > 300) {
    for (const [k, v] of loginFailures.entries()) {
      if (now >= v.resetAt) loginFailures.delete(k);
    }
  }
}

export function clearLoginFailures(ip: string): void {
  loginFailures.delete(ip);
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const auth = req.headers.authorization || '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim() || '';
  if (!verifyAdminToken(token)) {
    res.status(401).json({ error: 'Acesso restrito. Faça login como administrador.' });
    return;
  }
  next();
}
