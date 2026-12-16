import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';

export interface AdminTokenPayload {
  sub: string;
  role: 'admin';
  iat: number;
  exp: number;
}

export interface AuthenticatedRequest extends Request {
  adminUser?: AdminTokenPayload;
}

// Ephemeral fallback secret for local dev if AUTH_SECRET is not set (never a hardcoded static string)
const EPHEMERAL_DEV_SECRET = crypto.randomBytes(32).toString('hex');

function getAuthSecret(): string {
  const configured = process.env.AUTH_SECRET || process.env.JWT_SECRET;
  if (configured && configured.trim().length >= 16) {
    return configured.trim();
  }
  return EPHEMERAL_DEV_SECRET;
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

function safeEqualString(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function isAdminAuthConfigured(): boolean {
  return Boolean(
    (process.env.ADMIN_PASSWORD_HASH && process.env.ADMIN_PASSWORD_HASH.includes(':')) ||
    (process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.trim().length > 0)
  );
}

export function verifyAdminCredentials(username: string, password: string): boolean {
  const expectedUser = (process.env.ADMIN_USERNAME || 'admin').trim();
  if (!safeEqualString(username.trim(), expectedUser)) {
    return false;
  }

  const passwordHash = process.env.ADMIN_PASSWORD_HASH?.trim();
  if (passwordHash && passwordHash.includes(':')) {
    const [salt, keyHex] = passwordHash.split(':');
    if (!salt || !keyHex) return false;
    const derived = crypto.scryptSync(password, salt, 64);
    const stored = Buffer.from(keyHex, 'hex');
    if (derived.length !== stored.length) return false;
    return crypto.timingSafeEqual(derived, stored);
  }

  const plainPassword = process.env.ADMIN_PASSWORD?.trim();
  if (!plainPassword) {
    return false;
  }

  return safeEqualString(password, plainPassword);
}

export function signAdminToken(username: string, ttlSeconds = 60 * 60 * 24): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: username,
      role: 'admin',
      iat: now,
      exp: now + ttlSeconds
    } satisfies AdminTokenPayload)
  );

  const signingInput = `${header}.${payload}`;
  const sig = crypto
    .createHmac('sha256', getAuthSecret())
    .update(signingInput)
    .digest();

  return `${signingInput}.${base64UrlEncode(sig)}`;
}

export function verifyAdminToken(token: string): AdminTokenPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;

    const [headerB64, payloadB64, sigB64] = parts;
    const signingInput = `${headerB64}.${payloadB64}`;
    const expectedSig = crypto
      .createHmac('sha256', getAuthSecret())
      .update(signingInput)
      .digest();
    const actualSig = base64UrlDecode(sigB64);

    if (expectedSig.length !== actualSig.length || !crypto.timingSafeEqual(expectedSig, actualSig)) {
      return null;
    }

    const payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as AdminTokenPayload;
    const now = Math.floor(Date.now() / 1000);

    if (!payload || payload.role !== 'admin' || typeof payload.exp !== 'number' || payload.exp <= now) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}

export function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = match ? match[1].trim() : '';

  if (!token) {
    res.status(401).json({ success: false, message: 'Authentication required' });
    return;
  }

  const payload = verifyAdminToken(token);
  if (!payload) {
    res.status(401).json({ success: false, message: 'Invalid or expired session token' });
    return;
  }

  if (payload.role !== 'admin') {
    res.status(403).json({ success: false, message: 'Forbidden: admin role required' });
    return;
  }

  req.adminUser = payload;
  next();
}
