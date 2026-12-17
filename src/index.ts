import express from 'express';
import crypto from 'crypto';
import cors from 'cors';
import helmet from 'helmet';
import { db } from './data/db.js';
import { connectMongoDB, disconnectMongoDB, isDatabaseConnected } from './config/db.js';
import { productsRouter } from './routes/products.js';
import { batchesRouter } from './routes/batches.js';
import { unitsRouter } from './routes/units.js';
import { verifyRouter } from './routes/verify.js';
import { analyticsRouter } from './routes/analytics.js';
import { authRouter } from './routes/auth.js';
import { otpRouter } from './routes/otp.js';
import { requireAdmin, requireRole } from './middleware/auth.js';
import { requireDatabase } from './middleware/requireDb.js';
import { ProductModel } from './models/Product.js';
import { BatchModel } from './models/Batch.js';
import { UnitModel } from './models/Unit.js';
import { emailService } from './services/email.js';

const app = express();
const PORT = process.env.PORT || 5000;
const isProduction = process.env.NODE_ENV === 'production';

// Trust Render's reverse proxy for accurate client IP in rate limiting
app.set('trust proxy', 1);

// Security headers
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' }
}));

const defaultAllowedOrigins = [
  'https://grand-air-frontend.vercel.app',
  'https://grand-air-frontend-fegl.vercel.app',
  'https://grand-air-electrician.vercel.app',
  ...(isProduction
    ? []
    : [
        'http://localhost:5173',
        'http://localhost:5174',
        'http://localhost:5175',
        'http://127.0.0.1:5173',
        'http://127.0.0.1:5174',
        'http://127.0.0.1:5175'
      ])
];

const configuredOrigins = [
  ...(process.env.FRONTEND_URL ? process.env.FRONTEND_URL.split(',') : []),
  ...(process.env.CORS_ALLOWED_ORIGINS ? process.env.CORS_ALLOWED_ORIGINS.split(',') : [])
]
  .map((o) => o.trim().replace(/\/$/, ''))
  .filter(Boolean);

const allowedOrigins = new Set([...defaultAllowedOrigins, ...configuredOrigins]);

// Middleware
app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    const normalized = origin.replace(/\/$/, '');
    if (allowedOrigins.has(normalized)) {
      return callback(null, true);
    }
    return callback(new Error('Origin not allowed by CORS'));
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ limit: '2mb', extended: true }));

// Request ID + structured logger (never logs credentials or sensitive bodies)
app.use((req, res, next) => {
  const reqId = crypto.randomUUID().slice(0, 8);
  res.setHeader('X-Request-Id', reqId);
  const time = new Date().toISOString();
  console.log(`[${time}] [${reqId}] ${req.method} ${req.path}`);
  next();
});

// Root & API Info Handlers
const apiInfoHandler = (_req: express.Request, res: express.Response) => {
  res.json({
    message: 'Grand Air Electronics Manufacturing API is running',
    status: 'online',
    database: isDatabaseConnected() ? 'MongoDB Atlas (Cloud)' : 'Local File Storage',
    adminPortal: 'http://localhost:5173',
    endpoints: {
      health: '/api/health',
      products: '/api/products',
      batches: '/api/batches',
      units: '/api/units',
      analytics: '/api/analytics',
      verify: '/api/verify/:serialNumber'
    }
  });
};

app.get('/', apiInfoHandler);
app.get('/api', apiInfoHandler);

// Health & readiness checks
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'online',
    service: 'Grand Air Electronics Manufacturing API',
    database: isDatabaseConnected() ? 'MongoDB Atlas (Cloud)' : 'Local File Storage',
    version: '2.0.0',
    timestamp: new Date().toISOString()
  });
});

app.get('/api/health/ready', (_req, res) => {
  const dbReady = isDatabaseConnected();
  if (isProduction && !dbReady) {
    res.status(503).json({
      success: false,
      ready: false,
      database: 'disconnected',
      timestamp: new Date().toISOString()
    });
    return;
  }
  res.json({
    success: true,
    ready: true,
    database: dbReady ? 'connected' : 'dev-local',
    timestamp: new Date().toISOString()
  });
});

// 1-Click Database Reset (Wipes all QR Units & Batches, Keeps Products Intact!)
app.post('/api/clear-all', requireAdmin, async (_req, res) => {
  try {
    db.clearAll();
    if (isDatabaseConnected()) {
      await BatchModel.deleteMany({});
      await UnitModel.deleteMany({});
      await ProductModel.updateMany({}, { $set: { totalManufactured: 0, inStock: 0 } });
      const currentCount = await ProductModel.countDocuments();
      if (currentCount === 0) {
        for (const p of db.getProducts()) {
          await ProductModel.create(p);
        }
      }
    }
    console.log('🧹 [WIPE] All batches and QR units deleted. 3 fan models remain permanently.');
    res.json({
      success: true,
      message: 'All QR units and batches deleted. Products preserved permanently.',
      timestamp: new Date().toISOString()
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 1-Click Database Backup Download
app.get('/api/backup', requireAdmin, (_req, res) => {
  const dbPath = db.getDbFilePath();
  const dateStr = new Date().toISOString().split('T')[0];
  res.download(dbPath, `GrandAir-Factory-DB-Backup-${dateStr}.json`);
});

// API Routes
app.use('/api/auth', authRouter);
app.use('/api/otp', otpRouter);
app.use('/api/products', requireDatabase, productsRouter);
app.use('/api/batches', requireDatabase, batchesRouter);
app.use('/api/units', requireDatabase, unitsRouter);
app.use('/api/verify', requireDatabase, verifyRouter);
app.use('/api/analytics', requireDatabase, analyticsRouter);

// Get sent email notification history (Admin & Management only)
app.get('/api/emails', requireRole('admin', 'management'), (_req, res) => {
  res.json({
    success: true,
    count: emailService.getEmails().length,
    data: emailService.getEmails()
  });
});

// Diagnostic endpoint to test live Gmail SMTP delivery directly in the browser
app.get('/api/test-email', requireAdmin, async (req, res) => {
  const targetEmail = String(req.query.to || 'balajifansga@gmail.com');
  console.log(`🧪 [TEST-EMAIL] Triggering direct SMTP connection test to: ${targetEmail}`);
  try {
    const result = await emailService.testEmailDelivery(targetEmail);
    res.json({
      success: result.success,
      message: result.success 
        ? `Live email delivered to ${targetEmail} via ${result.provider || 'SMTP'}`
        : `Email delivery failed: ${result.error}`,
      targetEmail,
      provider: result.provider,
      error: result.error,
      timestamp: new Date().toISOString()
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Safe global error handler (never exposes stack traces in production)
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const status = err?.status || (err?.message === 'Origin not allowed by CORS' ? 403 : 500);
  res.status(status).json({
    success: false,
    message: isProduction && status >= 500 ? 'Internal server error' : (err?.message || 'Request failed')
  });
});

// Start Server and Connect Database
async function startServer() {
  try {
    await connectMongoDB();
  } catch (err: any) {
    console.error('❌ Server startup aborted due to MongoDB connection failure:', err.message);
    process.exit(1);
  }

  app.listen(PORT, () => {
    console.log(`=======================================================`);
    console.log(`🌀 Grand Air Manufacturing API Server is running!`);
    console.log(`📡 Local Address: http://localhost:${PORT}`);
    console.log(`📦 Health Check:  http://localhost:${PORT}/api/health`);
    console.log(`=======================================================`);
  });
}

startServer();

export default app;

