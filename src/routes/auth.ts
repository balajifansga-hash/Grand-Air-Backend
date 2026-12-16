import { Router, Request, Response } from 'express';
import {
  AuthenticatedRequest,
  isAdminAuthConfigured,
  requireAdmin,
  signAdminToken,
  verifyAdminCredentials
} from '../middleware/auth.js';

export const authRouter = Router();

// POST /api/auth/login
authRouter.post('/login', (req: Request, res: Response) => {
  if (!isAdminAuthConfigured()) {
    res.status(503).json({
      success: false,
      message: 'Server admin credentials are not configured. Set ADMIN_PASSWORD or ADMIN_PASSWORD_HASH.'
    });
    return;
  }

  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');

  if (!username || !password) {
    res.status(400).json({ success: false, message: 'Username and password are required.' });
    return;
  }

  if (!verifyAdminCredentials(username, password)) {
    res.status(401).json({ success: false, message: 'Invalid User ID or Password.' });
    return;
  }

  const token = signAdminToken(username);
  res.json({
    success: true,
    token,
    user: {
      username,
      role: 'admin'
    }
  });
});

// GET /api/auth/me - verify active session token server-side
authRouter.get('/me', requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  res.json({
    success: true,
    user: {
      username: req.adminUser?.sub || 'admin',
      role: req.adminUser?.role || 'admin'
    }
  });
});

// POST /api/auth/logout
authRouter.post('/logout', (_req: Request, res: Response) => {
  res.json({ success: true, message: 'Logged out' });
});
