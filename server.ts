import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDatabase } from './src/db/index.ts';
import authRoutes from './src/server/routes/authRoutes.ts';
import adminRoutes from './src/server/routes/adminRoutes.ts';
import classRoutes from './src/server/routes/classRoutes.ts';
import scheduleRoutes from './src/server/routes/scheduleRoutes.ts';
import studentRoutes from './src/server/routes/studentRoutes.ts';
import attendanceRoutes from './src/server/routes/attendanceRoutes.ts';
import teacherRoutes from './src/server/routes/teacherRoutes.ts';
import reportsRoutes from './src/server/routes/reportsRoutes.ts';
import sheetsRoutes from './src/server/routes/sheetsRoutes.ts';
import smsRoutes from './src/server/routes/smsRoutes.ts';
import systemRoutes from './src/server/routes/systemRoutes.ts';
import brandingRoutes from './src/server/routes/brandingRoutes.ts';
import messageRoutes from './src/server/routes/messageRoutes.ts';
import {
  apiOriginProtectionMiddleware,
  httpsEnforcementMiddleware,
  securityHeadersMiddleware,
} from './src/server/security/headers.ts';
import { firebaseSyncMiddleware } from './src/server/firebase/firestoreSync.ts';
import { globalApiLimiter } from './src/server/security/rateLimiter.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  initDatabase();
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(httpsEnforcementMiddleware);
  app.use(securityHeadersMiddleware);

  app.use(express.json({ limit: '15mb' }));
  app.use(express.urlencoded({ extended: true, limit: '15mb' }));

  app.use('/api', (err: Error & { status?: number; type?: string }, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      return res.status(400).json({ error: 'Malformed JSON request body' });
    }
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request payload exceeds size limit' });
    }
    return next(err);
  });

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'institute-portal' });
  });

  app.use('/api', globalApiLimiter);
  app.use('/api', apiOriginProtectionMiddleware);
  app.use('/api', firebaseSyncMiddleware);

  app.use('/api/auth', authRoutes);
  app.use('/api/admins', adminRoutes);
  app.use('/api/classes', classRoutes);
  app.use('/api/schedules', scheduleRoutes);
  app.use('/api/students', studentRoutes);
  app.use('/api/attendance', attendanceRoutes);
  app.use('/api/teachers', teacherRoutes);
  app.use('/api/reports', reportsRoutes);
  app.use('/api/sheets', sheetsRoutes);
  app.use('/api/sms', smsRoutes);
  app.use('/api/branding', brandingRoutes);
  app.use('/api/messages', messageRoutes);
  app.use('/api/system', systemRoutes);
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Portal server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start portal server:', err);
  process.exit(1);
});
