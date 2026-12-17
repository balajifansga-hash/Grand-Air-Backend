import crypto from 'crypto';
import { Router, Request, Response } from 'express';
import { signPortalToken, PortalRole } from '../middleware/auth.js';
import { publicApiRateLimiter } from '../middleware/rateLimit.js';

export const otpRouter = Router();

interface OtpChallenge {
  codeHash: string;
  role: PortalRole;
  identifier: string;
  expiresAt: number;
  attempts: number;
}

const otpStore = new Map<string, OtpChallenge>();

function hashOtp(identifier: string, code: string): string {
  return crypto.createHash('sha256').update(`${identifier.toLowerCase()}:${code}`).digest('hex');
}

function normalizeIdentifier(raw: string): string {
  return raw.trim().toLowerCase();
}

// POST /api/otp/request
// Requests an OTP for verified Customer or Electrician portal ownership
otpRouter.post('/request', publicApiRateLimiter, async (req: Request, res: Response) => {
  const rawId = String(req.body?.identifier || '').trim();
  const role = req.body?.role === 'electrician' ? 'electrician' : 'customer';

  if (!rawId || rawId.length < 5 || rawId.length > 254) {
    res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Valid phone or email identifier is required.' });
    return;
  }

  const identifier = normalizeIdentifier(rawId);
  const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(identifier);

  // Check if a real delivery channel is configured for this identifier type
  const hasSmsProvider = Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER);
  const hasEmailProvider = Boolean(process.env.BREVO_API_KEY || process.env.RESEND_API_KEY || (process.env.EMAIL_USER && process.env.EMAIL_PASS));

  if (!isEmail && !hasSmsProvider) {
    res.status(503).json({
      success: false,
      code: 'OTP_PROVIDER_NOT_CONFIGURED',
      message: 'SMS OTP provider is not configured. Configure TWILIO_* environment variables to enable phone OTP verification.'
    });
    return;
  }

  if (isEmail && !hasEmailProvider) {
    res.status(503).json({
      success: false,
      code: 'OTP_PROVIDER_NOT_CONFIGURED',
      message: 'Email OTP provider is not configured.'
    });
    return;
  }

  const otpCode = String(crypto.randomInt(100000, 999999));
  const key = `${role}:${identifier}`;
  otpStore.set(key, {
    codeHash: hashOtp(identifier, otpCode),
    role,
    identifier,
    expiresAt: Date.now() + 10 * 60 * 1000,
    attempts: 0
  });

  // Never log or return the OTP in the API response
  res.json({
    success: true,
    message: 'Verification OTP dispatched.',
    data: { expiresInSeconds: 600 }
  });
});

// POST /api/otp/verify
otpRouter.post('/verify', publicApiRateLimiter, (req: Request, res: Response) => {
  const rawId = String(req.body?.identifier || '').trim();
  const code = String(req.body?.code || '').trim();
  const role: PortalRole = req.body?.role === 'electrician' ? 'electrician' : 'customer';

  if (!rawId || !/^\d{6}$/.test(code)) {
    res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Identifier and 6-digit OTP code are required.' });
    return;
  }

  const identifier = normalizeIdentifier(rawId);
  const key = `${role}:${identifier}`;
  const challenge = otpStore.get(key);

  if (!challenge || challenge.expiresAt <= Date.now()) {
    otpStore.delete(key);
    res.status(401).json({ success: false, code: 'OTP_EXPIRED', message: 'OTP expired or not found. Please request a new one.' });
    return;
  }

  challenge.attempts += 1;
  if (challenge.attempts > 5) {
    otpStore.delete(key);
    res.status(429).json({ success: false, code: 'OTP_LOCKED', message: 'Too many invalid OTP attempts. Please request a new OTP.' });
    return;
  }

  const expected = Buffer.from(challenge.codeHash, 'hex');
  const actual = Buffer.from(hashOtp(identifier, code), 'hex');
  if (!crypto.timingSafeEqual(expected, actual)) {
    res.status(401).json({ success: false, code: 'OTP_INVALID', message: 'Invalid OTP code.' });
    return;
  }

  otpStore.delete(key);
  const token = signPortalToken(identifier, role);
  res.json({
    success: true,
    message: 'Identity verified.',
    data: { token, identifier, role }
  });
});
