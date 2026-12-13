import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { getMarketMindApp } from './app';

async function startServer(): Promise<void> {
  const app = await getMarketMindApp();
  const port = Number(
    process.env.MARKETMIND_PORT ||
      process.env.DEFAULT_APP_PORT ||
      (process.env.NODE_ENV === 'production' ? process.env.PORT : undefined) ||
      3000,
  );
  const workspaceRoot = process.cwd();

  if (process.env.API_ONLY !== 'true' && !process.env.VERCEL) {
    if (process.env.NODE_ENV === 'production') {
      const distDir = path.resolve(workspaceRoot, 'dist');
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    } else {
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    }
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`MarketMind Backend & Engine listening on http://127.0.0.1:${port}`);
  });
}

if (!process.env.VERCEL) {
  startServer().catch((err) => {
    console.error('Failed to start MarketMind server:', err);
    process.exit(1);
  });
}
