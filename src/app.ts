import './modules/audit/auditPlugin.js'; // must run before any model is compiled
import express, { Express, Request, Response, NextFunction } from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import apiRouter from './routes/index.js';
import { requestLogger } from './middleware/requestLogger.js';
import { errorHandler, apiNotFound } from './middleware/errorHandler.js';
import { revisionService } from './modules/realtime/revision.service.js';
import { ENV } from './config/env.js';
import { runWithAuditContext, AuditContext } from './modules/audit/auditContext.js';
import { auditService } from './modules/audit/audit.service.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const securityHeaders = (_req: Request, res: Response, next: NextFunction): void => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  if (ENV.IS_PRODUCTION) res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  res.removeHeader('X-Powered-By');
  next();
};

export const createApp = (): Express => {
  const app = express();
  app.disable('x-powered-by');
  // Behind Render/Vercel proxies: needed so rate limiting sees the real client IP.
  app.set('trust proxy', 1);

  app.use(securityHeaders);
  app.use(
    cors({
      // Same-origin (Vercel /api rewrite) needs no CORS. Cross-origin callers must be listed in CORS_ORIGINS.
      origin: (origin, cb) => {
        if (!origin) return cb(null, true);
        if (ENV.CORS_ORIGINS.includes(origin)) return cb(null, true);
        if (!ENV.IS_PRODUCTION && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return cb(null, true);
        return cb(null, false);
      },
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Otp-Code'],
    })
  );
  app.use(express.json({ limit: '300kb' }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));
  app.use(requestLogger);

  // Audit context: who is acting is filled in by the auth middleware; the model hooks read it to write the audit trail.
  app.use((req, res, next) => {
    const ctx: AuditContext = { method: req.method.toUpperCase(), path: (req.originalUrl || req.url || '').split('?')[0], ip: String(req.ip ?? ''), rowsWritten: 0 };
    res.on('finish', () => {
      // A signed-in person's successful write that changed no audited record (send payslip, close month, ...) still shows up.
      if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(ctx.method) || res.statusCode < 200 || res.statusCode >= 300) return;
      if (!ctx.actor || ctx.rowsWritten > 0 || /\/(preview|salary-preview|auth\/(login|logout|otp)|realtime)/.test(ctx.path)) return;
      void runWithAuditContext(ctx, () => auditService.record({ action: 'ACTION', summary: `${ctx.method} ${ctx.path.replace(/^\/api/, '')}` }));
    });
    runWithAuditContext(ctx, next);
  });

  // Automatically bump real-time data revision for any successful database mutation
  app.use((req, res, next) => {
    res.on('finish', () => {
      const method = req.method.toUpperCase();
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && res.statusCode >= 200 && res.statusCode < 300) {
        const url = req.originalUrl || req.url || '';
        // Skip previews, logins, and stream endpoints
        if (!url.includes('/auth/login') && !url.includes('/preview') && !url.includes('/realtime')) {
          const cleanPath = url.split('?')[0].replace(/^\/api\/?/, '');
          const scope = cleanPath.split('/')[0] || 'general';
          revisionService.bump(scope);
        }
      }
    });
    next();
  });

  app.use('/api', apiRouter);
  app.use('/api', apiNotFound);

  // Optional static client bundle
  const candidates = [
    path.resolve(process.cwd(), '../client/dist'),
    path.resolve(process.cwd(), './client/dist'),
    path.resolve(__dirname, '../../client/dist'),
    path.resolve(__dirname, '../public'),
  ];
  const clientDist = candidates.find((c) => fs.existsSync(c));
  if (clientDist) {
    app.use(express.static(clientDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) return next();
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res.json({ name: 'ColorMyles HRMS API', status: 'online' });
    });
  }

  app.use(errorHandler);
  return app;
};
