import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';

export type UserRole = 'admin' | 'management' | 'production' | 'quality_control';
export type PortalRole = 'customer' | 'electrician';

export interface AuthTokenPayload {
  sub: string;
  role: UserRole | PortalRole;
  iss?: string;
  aud?: string;
  jti?: string;
  iat: number;
  exp: number;
}

export interface AuthenticatedRequest extends Request {
  authUser?: AuthTokenPayload;
}

interface ConfiguredUser {
  username: string;
  role: UserRole;
  passwordHash?: string;
  passwordPlain?: string;
}

const VALID_ROLES: Array<UserRole | PortalRole> = ['admin', 'management', 'production', 'quality_control'];
const TOKEN_ISSUER = 'grand-air-api';
const TOKEN_AUDIENCE = 'grand-air-portal';
const revokedTokenIds = new Map<string, number>();

export function revokeToken(token: string): void {
  const payload = verifyAuthToken(token, { allowPortalRoles: true });
  if (payload?.jti) {
    revokedTokenIds.set(payload.jti, payload.exp);
  }
}

// Ephemeral fallback secret for local dev if AUTH_SECRET is not set (never a hardcoded static string)
const EPHEMERAL_DEV_SECRET = crypto.randomBytes(32).toString('hex');

function getAuthSecret(): string {
  const configured = process.env.AUTH_SECRET || process.env.JWT_SECRET;
  if (configured && configured.trim().length >= 16) {
    return configured.trim();
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('AUTH_SECRET (or JWT_SECRET) >= 16 chars is required in production.');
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

function getConfiguredUsers(): ConfiguredUser[] {
  const users: ConfiguredUser[] = [];

  const adminPass = process.env.ADMIN_PASSWORD?.trim();
  const adminHash = process.env.ADMIN_PASSWORD_HASH?.trim();
  if (adminPass || adminHash) {
    users.push({
      username: (process.env.ADMIN_USERNAME || 'admin').trim(),
      role: 'admin',
      passwordPlain: adminPass,
      passwordHash: adminHash
    });
  }

  const roleConfigs: Array<{ role: UserRole; userEnv: string; passEnv: string; hashEnv: string; defaultUser: string }> = [
    { role: 'management', userEnv: 'MANAGEMENT_USERNAME', passEnv: 'MANAGEMENT_PASSWORD', hashEnv: 'MANAGEMENT_PASSWORD_HASH', defaultUser: 'management' },
    { role: 'production', userEnv: 'PRODUCTION_USERNAME', passEnv: 'PRODUCTION_PASSWORD', hashEnv: 'PRODUCTION_PASSWORD_HASH', defaultUser: 'production' },
    { role: 'quality_control', userEnv: 'QC_USERNAME', passEnv: 'QC_PASSWORD', hashEnv: 'QC_PASSWORD_HASH', defaultUser: 'qc' }
  ];

  for (const cfg of roleConfigs) {
    const pass = process.env[cfg.passEnv]?.trim();
    const hash = process.env[cfg.hashEnv]?.trim();
    if (pass || hash) {
      users.push({
        username: (process.env[cfg.userEnv] || cfg.defaultUser).trim(),
        role: cfg.role,
        passwordPlain: pass,
        passwordHash: hash
      });
    }
  }

  return users;
}

export function isAuthConfigured(): boolean {
  return getConfiguredUsers().length > 0;
}

export function authenticateUserCredentials(
  username: string,
  password: string
): { username: string; role: UserRole } | null {
  const cleanUser = username.trim();
  const users = getConfiguredUsers();

  for (const u of users) {
    if (!safeEqualString(cleanUser, u.username)) continue;

    if (u.passwordHash && u.passwordHash.includes(':')) {
      const [salt, keyHex] = u.passwordHash.split(':');
      if (!salt || !keyHex) continue;
      const derived = crypto.scryptSync(password, salt, 64);
      const stored = Buffer.from(keyHex, 'hex');
      if (derived.length === stored.length && crypto.timingSafeEqual(derived, stored)) {
        return { username: u.username, role: u.role };
      }
    }

    if (u.passwordPlain && safeEqualString(password, u.passwordPlain)) {
      return { username: u.username, role: u.role };
    }
  }

  return null;
}

export function signAuthToken(username: string, role: UserRole, ttlSeconds = 60 * 60 * 24): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: username,
      role,
      iss: TOKEN_ISSUER,
      aud: TOKEN_AUDIENCE,
      jti: crypto.randomUUID(),
      iat: now,
      exp: now + ttlSeconds
    } satisfies AuthTokenPayload)
  );

  const signingInput = `${header}.${payload}`;
  const sig = crypto
    .createHmac('sha256', getAuthSecret())
    .update(signingInput)
    .digest();

  return `${signingInput}.${base64UrlEncode(sig)}`;
}

export function signPortalToken(identifier: string, role: PortalRole, ttlSeconds = 60 * 60 * 12): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: identifier.toLowerCase(),
      role,
      iss: TOKEN_ISSUER,
      aud: TOKEN_AUDIENCE,
      jti: crypto.randomUUID(),
      iat: now,
      exp: now + ttlSeconds
    } satisfies AuthTokenPayload)
  );

  const signingInput = `${header}.${payload}`;
  const sig = crypto
    .createHmac('sha256', getAuthSecret())
    .update(signingInput)
    .digest();

  return `${signingInput}.${base64UrlEncode(sig)}`;
}

export function verifyAuthToken(
  token: string,
  options: { allowPortalRoles?: boolean } = {}
): AuthTokenPayload | null {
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

    const payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as AuthTokenPayload;
    const now = Math.floor(Date.now() / 1000);

    const allowedRoles = options.allowPortalRoles
      ? [...VALID_ROLES, 'customer', 'electrician']
      : VALID_ROLES;

    if (
      !payload ||
      !allowedRoles.includes(payload.role) ||
      (payload.iss && payload.iss !== TOKEN_ISSUER) ||
      (payload.aud && payload.aud !== TOKEN_AUDIENCE) ||
      (payload.jti && revokedTokenIds.has(payload.jti)) ||
      typeof payload.exp !== 'number' ||
      payload.exp <= now
    ) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = match ? match[1].trim() : '';

  if (!token) {
    res.status(401).json({ success: false, message: 'Authentication required' });
    return;
  }

  const payload = verifyAuthToken(token);
  if (!payload) {
    res.status(401).json({ success: false, message: 'Invalid or expired session token' });
    return;
  }

  req.authUser = payload;
  next();
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    requireAuth(req, res, () => {
      const role = req.authUser?.role as UserRole | undefined;
      if (!role || !allowedRoles.includes(role)) {
        res.status(403).json({
          success: false,
          message: `Forbidden: requires one of [${allowedRoles.join(', ')}]`
        });
        return;
      }
      next();
    });
  };
}

export const requireAdmin = requireRole('admin');
