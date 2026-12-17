import { Router, Request, Response } from 'express';
import {
  AuthenticatedRequest,
  authenticateUserCredentials,
  isAuthConfigured,
  requireAuth,
  revokeToken,
  signAuthToken
} from '../middleware/auth.js';
import { loginRateLimiter } from '../middleware/rateLimit.js';

export const authRouter = Router();

// POST /api/auth/login (rate-limited)
authRouter.post('/login', loginRateLimiter, (req: Request, res: Response) => {
  if (!isAuthConfigured()) {
    res.status(503).json({
      success: false,
      message: 'Server authentication is not configured. Set ADMIN_PASSWORD or ADMIN_PASSWORD_HASH.'
    });
    return;
  }

  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');

  if (!username || !password || username.length > 64 || password.length > 128) {
    res.status(400).json({ success: false, message: 'Valid username and password are required.' });
    return;
  }

  const user = authenticateUserCredentials(username, password);
  if (!user) {
    res.status(401).json({ success: false, message: 'Invalid User ID or Password.' });
    return;
  }

  const token = signAuthToken(user.username, user.role);
  res.json({
    success: true,
    token,
    user
  });
});

// GET /api/auth/me - verify active session token server-side
authRouter.get('/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  res.json({
    success: true,
    user: {
      username: req.authUser?.sub || 'admin',
      role: req.authUser?.role || 'admin'
    }
  });
});

// POST /api/auth/logout - revoke active token
authRouter.post('/logout', (req: Request, res: Response) => {
  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (match?.[1]) {
    revokeToken(match[1].trim());
  }
  res.json({ success: true, message: 'Logged out and session revoked' });
});
