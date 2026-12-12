import 'dotenv/config';
import express, { Express } from 'express';
import { createMarketMindRouter } from './marketmind-engine/modules/api/router';
import { createWorkspaceRouter } from './marketmind-engine/modules/api/workspaceRouter';
import { DecisionMemoryStore } from './marketmind-engine/modules/memory/decisionMemory';

let cachedAppPromise: Promise<Express> | null = null;

export function getMarketMindApp(): Promise<Express> {
  if (cachedAppPromise) return cachedAppPromise;

  cachedAppPromise = (async () => {
    const app = express();
    const workspaceRoot = process.cwd();

    app.disable('x-powered-by');
    app.use((_req, res, next) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Tenant-Id');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      if (_req.method === 'OPTIONS') {
        res.sendStatus(204);
        return;
      }
      next();
    });
    app.use(express.json({ limit: '4mb' }));

    const sharedMemory = new DecisionMemoryStore({
      persistenceFilePath: 'data/decision_memory.json',
      workspaceRoot,
    });
    const engineRouter = createMarketMindRouter(workspaceRoot, sharedMemory);
    const workspaceRouter = await createWorkspaceRouter(workspaceRoot, sharedMemory);

    app.use('/api/v1', workspaceRouter);
    app.use('/api', engineRouter);
    app.use('/', engineRouter);

    return app;
  })();

  return cachedAppPromise;
}
