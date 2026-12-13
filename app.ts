import 'dotenv/config';
import express, { Express, NextFunction, Request, Response } from 'express';
import { createMarketMindRouter } from './marketmind-engine/modules/api/router';
import { createWorkspaceRouter } from './marketmind-engine/modules/api/workspaceRouter';
import { DecisionMemoryStore } from './marketmind-engine/modules/memory/decisionMemory';
import {
  assertProductionEnvironmentSafe,
  ValidatedEnvironmentConfig,
  validateEnvironmentConfig,
} from './marketmind-engine/modules/storage/envConfig';
import {
  createWorkspaceRepository,
  WorkspaceRepository,
} from './marketmind-engine/modules/storage/database';
import { MarketMindAuthService } from './marketmind-engine/modules/security/auth';
import {
  createCorsMiddleware,
  createSecurityHeadersMiddleware,
  sanitizeErrorMessage,
} from './marketmind-engine/modules/security/httpSecurity';

export interface CreateMarketMindAppOptions {
  workspaceRoot?: string;
  envSource?: NodeJS.ProcessEnv;
  repo?: WorkspaceRepository;
  authService?: MarketMindAuthService;
  memoryFilePath?: string | null;
}

export interface MarketMindAppInstance {
  app: Express;
  repo: WorkspaceRepository;
  authService: MarketMindAuthService;
  envConfig: ValidatedEnvironmentConfig;
  close: () => Promise<void>;
}

/**
 * Creates a hardened, isolated MarketMind Express application instance.
 * Enforces fail-fast production config validation, CORS allowlist, security headers,
 * strict payload size limits, PostgreSQL/SQLite persistence, and sanitized error handling.
 */
export async function createMarketMindApp(
  options?: CreateMarketMindAppOptions,
): Promise<MarketMindAppInstance> {
  const workspaceRoot = options?.workspaceRoot ?? process.cwd();
  const envSource = options?.envSource ?? process.env;
  const envConfig = validateEnvironmentConfig(workspaceRoot, envSource);
  assertProductionEnvironmentSafe(envConfig);

  const repo = options?.repo ?? (await createWorkspaceRepository(envConfig, workspaceRoot));
  const authService = options?.authService ?? new MarketMindAuthService(envConfig, envSource);

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(createSecurityHeadersMiddleware(envConfig));
  app.use(createCorsMiddleware(envConfig));
  app.use(express.json({ limit: '512kb' }));

  const sharedMemory =
    options?.memoryFilePath === null
      ? new DecisionMemoryStore()
      : new DecisionMemoryStore({
          persistenceFilePath: options?.memoryFilePath ?? 'data/decision_memory.json',
          workspaceRoot,
        });

  const engineRouter = createMarketMindRouter(workspaceRoot, sharedMemory, {
    authService,
    envConfig,
  });
  const workspaceRouter = await createWorkspaceRouter(workspaceRoot, sharedMemory, {
    repo,
    envConfig,
    authService,
  });

  app.use('/api/v1', workspaceRouter);
  app.use('/api', engineRouter);
  app.use('/', engineRouter);

  // Express error handler: handles payload-too-large (413), malformed JSON (400), and sanitizes 500s
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const anyErr = err as { status?: number; statusCode?: number; type?: string; message?: string };
    const errStatus = typeof anyErr?.status === 'number' ? anyErr.status : anyErr?.statusCode;
    if (anyErr?.type === 'entity.too.large' || errStatus === 413) {
      res.status(413).json({ error: 'Request payload exceeds maximum allowed size.' });
      return;
    }
    if (anyErr?.type === 'entity.parse.failed' || (err instanceof SyntaxError && errStatus === 400)) {
      res.status(400).json({ error: 'Malformed JSON request body.' });
      return;
    }
    const status = typeof errStatus === 'number' && errStatus >= 400 && errStatus < 600
      ? errStatus
      : 500;
    res.status(status).json({
      error: status >= 500 ? 'Internal server error.' : sanitizeErrorMessage(err, 'Request failed.'),
    });
  });

  return {
    app,
    repo,
    authService,
    envConfig,
    close: async () => {
      await repo.close();
    },
  };
}

let cachedAppPromise: Promise<Express> | null = null;

export function getMarketMindApp(): Promise<Express> {
  if (cachedAppPromise) return cachedAppPromise;
  cachedAppPromise = createMarketMindApp().then((inst) => inst.app);
  return cachedAppPromise;
}
