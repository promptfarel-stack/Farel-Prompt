import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { archiveRouter } from './server/routes/archiveRoutes.ts';
import { attendanceRouter } from './server/routes/attendanceRoutes.ts';
import { authRouter } from './server/routes/authRoutes.ts';
import { backupSettingsRouter } from './server/routes/backupSettingsRoutes.ts';
import { customAttendanceRouter } from './server/routes/customAttendanceRoutes.ts';
import { dashboardRouter } from './server/routes/dashboardRoutes.ts';
import { incomingLetterRouter } from './server/routes/incomingLetterRoutes.ts';
import { masterDataRouter } from './server/routes/masterDataRoutes.ts';
import { outgoingLetterRouter } from './server/routes/outgoingLetterRoutes.ts';
import { searchRouter } from './server/routes/searchRoutes.ts';
import { studentRouter } from './server/routes/studentRoutes.ts';
import { subjectAttendanceRouter } from './server/routes/subjectAttendanceRoutes.ts';
import { userRouter } from './server/routes/userRoutes.ts';

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true }));

  // Health check endpoint (does not probe database eagerly on startup)
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Mount API routes
  app.use('/api/auth', authRouter);
  app.use('/api/dashboard', dashboardRouter);
  app.use('/api/archives', archiveRouter);
  app.use('/api/incoming-letters', incomingLetterRouter);
  app.use('/api/outgoing-letters', outgoingLetterRouter);
  app.use('/api/students', studentRouter);
  app.use('/api/attendance', attendanceRouter);
  app.use('/api/subject-attendance', subjectAttendanceRouter);
  app.use('/api/custom-attendance', customAttendanceRouter);
  app.use('/api/master', masterDataRouter);
  app.use('/api/search', searchRouter);
  app.use('/api/users', userRouter);
  app.use('/api', backupSettingsRouter);

  // Global API error handler (multer/validation/unexpected errors)
  app.use('/api', (err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = /ukuran|file too large/i.test(err.message) ? 413 : 400;
    res.status(status).json({ error: err.message || 'Terjadi kesalahan pada server.' });
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const PORT = Number(process.env.PORT || 3000);
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Sistem Administrasi SDN Duri Kosambi 04 Pagi (NPSN 20202080) berjalan di http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Gagal menjalankan server:', err);
  process.exit(1);
});
