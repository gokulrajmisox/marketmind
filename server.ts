import express from 'express';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { createMarketMindRouter } from './marketmind-engine/modules/api/router';

async function startServer(): Promise<void> {
  const app = express();
  const port = Number(process.env.PORT ?? 3000);
  const workspaceRoot = process.cwd();

  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  app.use(express.json({ limit: '2mb' }));

  const engineRouter = createMarketMindRouter(workspaceRoot);
  // Expose exact documented endpoints at root and under /api
  app.use('/', engineRouter);
  app.use('/api', engineRouter);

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

  app.listen(port, '0.0.0.0', () => {
    console.log(`MarketMind Intelligence Engine server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start MarketMind server:', err);
  process.exit(1);
});
