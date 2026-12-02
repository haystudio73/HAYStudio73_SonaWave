import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Request, Response } from 'express';
import { getUsageStats, recordVisit, recordExport } from './api/_statsDb.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/stats', async (_req: Request, res: Response) => {
    try {
      const stats = await getUsageStats();
      res.setHeader('Cache-Control', 'no-store');
      res.json(stats);
    } catch (err) {
      console.error('Failed to read usage stats:', err);
      res.status(500).json({ error: 'Failed to read usage stats' });
    }
  });

  app.post('/api/stats/visit', async (_req: Request, res: Response) => {
    try {
      const stats = await recordVisit();
      res.setHeader('Cache-Control', 'no-store');
      res.json(stats);
    } catch (err) {
      console.error('Failed to record visit:', err);
      res.status(500).json({ error: 'Failed to record visit' });
    }
  });

  app.post('/api/stats/export', async (req: Request, res: Response) => {
    try {
      const stats = await recordExport(req.body?.format, req.body?.resolution);
      res.setHeader('Cache-Control', 'no-store');
      res.json(stats);
    } catch (err) {
      console.error('Failed to record export:', err);
      res.status(500).json({ error: 'Failed to record export' });
    }
  });

  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        watch:
          process.env.DISABLE_HMR === 'true'
            ? null
            : {
                ignored: ['**/data/**', '**/*.sqlite*', '**/*.db*'],
              },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    const mode = process.env.TURSO_DATABASE_URL ? 'Turso SQLite (Cloud)' : 'Local SQLite (data/usage_stats.sqlite)';
    console.log(`Server listening on http://0.0.0.0:${PORT} (${mode})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
