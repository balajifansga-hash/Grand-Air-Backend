import { Request, Response, NextFunction } from 'express';
import { isDatabaseConnected } from '../config/db.js';

/**
 * In production, MongoDB Atlas is the single source of truth.
 * Never silently fall back to local JSON storage when MongoDB is unavailable.
 */
export function requireDatabase(_req: Request, res: Response, next: NextFunction): void {
  if (process.env.NODE_ENV === 'production' && !isDatabaseConnected()) {
    res.status(503).json({
      success: false,
      code: 'DATABASE_UNAVAILABLE',
      message: 'Primary database is temporarily unavailable. Please try again shortly.'
    });
    return;
  }
  next();
}
