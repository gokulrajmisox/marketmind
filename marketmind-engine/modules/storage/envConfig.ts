import crypto from 'node:crypto';
import path from 'node:path';

export type RuntimeEnvironment = 'development' | 'test' | 'production';
export type DatabaseMode = 'postgres' | 'sqlite';

export interface ValidatedEnvironmentConfig {
  env: RuntimeEnvironment;
  isProduction: boolean;
  isVercel: boolean;
  port: number;
  databaseMode: DatabaseMode;
  databaseUrl: string | null;
  migrationDatabaseUrl: string | null;
  sqlitePath: string;
  dbPoolMax: number;
  dbIdleTimeoutMs: number;
  dbConnectionTimeoutMs: number;
  dbSslMode: 'require' | 'verify-full' | 'disable';
  supabaseUrl: string | null;
  supabaseProjectRef: string | null;
  supabaseHasServiceRole: boolean;
  jwtSecrets: string[];
  hasConfiguredJwtSecret: boolean;
  requireAuthForReads: boolean;
  corsAllowedOrigins: string[];
  rateLimitWindowMs: number;
  rateLimitMaxMutations: number;
  rateLimitMaxExports: number;
  rateLimitMaxAuth: number;
  validationErrors: string[];
  validationWarnings: string[];
}

// Ephemeral in-memory fallback secret strictly for non-production development/test runs
// when no secret env var is set. Never written to disk and strictly rejected in production.
let ephemeralDevJwtSecret: string | null = null;

function getEphemeralDevSecret(): string {
  if (!ephemeralDevJwtSecret) {
    ephemeralDevJwtSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralDevJwtSecret;
}

export function resolveRuntimeEnvironment(envSource: NodeJS.ProcessEnv = process.env): RuntimeEnvironment {
  const raw = (envSource.MARKETMIND_ENV || envSource.VERCEL_ENV || envSource.NODE_ENV || 'development')
    .trim()
    .toLowerCase();
  if (raw === 'production' || raw === 'prod') return 'production';
  if (raw === 'test') return 'test';
  return 'development';
}

export function validateEnvironmentConfig(
  workspaceRoot = process.cwd(),
  envSource: NodeJS.ProcessEnv = process.env,
): ValidatedEnvironmentConfig {
  const env = resolveRuntimeEnvironment(envSource);
  const isProduction = env === 'production';
  const isVercel = Boolean(envSource.VERCEL);

  const validationErrors: string[] = [];
  const validationWarnings: string[] = [];

  const port = Math.max(
    1,
    Number(
      envSource.MARKETMIND_PORT ??
        envSource.DEFAULT_APP_PORT ??
        (isProduction ? envSource.PORT : undefined) ??
        3000,
    ) || 3000,
  );

  const databaseUrl =
    envSource.DATABASE_URL?.trim() ||
    envSource.POSTGRES_URL?.trim() ||
    envSource.SUPABASE_DB_URL?.trim() ||
    null;

  const migrationDatabaseUrl = envSource.DATABASE_MIGRATION_URL?.trim() || databaseUrl;

  const explicitMode = envSource.MARKETMIND_DB_MODE?.trim().toLowerCase();
  const allowSqliteInProd = envSource.ALLOW_SQLITE_IN_PRODUCTION === 'true';

  let databaseMode: DatabaseMode;
  if (explicitMode === 'postgres') {
    databaseMode = 'postgres';
  } else if (explicitMode === 'sqlite') {
    if (isProduction && !allowSqliteInProd) {
      validationErrors.push(
        'SQLite storage mode is prohibited in production. Configure DATABASE_URL for PostgreSQL.',
      );
      databaseMode = 'postgres';
    } else {
      databaseMode = 'sqlite';
    }
  } else if (databaseUrl) {
    databaseMode = 'postgres';
  } else if (isProduction && !allowSqliteInProd) {
    databaseMode = 'postgres';
    validationErrors.push(
      'Missing mandatory DATABASE_URL (or POSTGRES_URL / SUPABASE_DB_URL) in production. MarketMind refuses to fall back to ephemeral SQLite.',
    );
  } else {
    databaseMode = 'sqlite';
  }

  if (databaseMode === 'postgres' && !databaseUrl) {
    validationErrors.push('DATABASE_URL is required when database mode is postgres.');
  }

  if (databaseUrl && !/^postgres(?:ql)?:\/\//i.test(databaseUrl)) {
    validationErrors.push('DATABASE_URL must be a valid postgresql:// or postgres:// connection URI.');
  }

  const sqliteFileEnv = envSource.MARKETMIND_SQLITE_PATH?.trim();
  const sqlitePath = sqliteFileEnv
    ? path.resolve(workspaceRoot, sqliteFileEnv)
    : isVercel
      ? path.join('/tmp', 'marketmind_data', 'marketmind_workspace.db')
      : path.resolve(workspaceRoot, 'data', 'marketmind_workspace.db');

  const dbPoolMax = Math.min(50, Math.max(1, Number(envSource.DB_POOL_MAX ?? 10) || 10));
  const dbIdleTimeoutMs = Math.max(1000, Number(envSource.DB_IDLE_TIMEOUT_MS ?? 30_000) || 30_000);
  const dbConnectionTimeoutMs = Math.max(
    1000,
    Number(envSource.DB_CONNECTION_TIMEOUT_MS ?? 5_000) || 5_000,
  );
  const rawSsl = (envSource.DB_SSL_MODE ?? (isProduction ? 'require' : 'disable')).trim().toLowerCase();
  const dbSslMode: 'require' | 'verify-full' | 'disable' =
    rawSsl === 'verify-full' ? 'verify-full' : rawSsl === 'require' ? 'require' : 'disable';

  const supabaseUrl = envSource.SUPABASE_URL?.trim() || null;
  const supabaseProjectRef =
    envSource.SUPABASE_PROJECT_REF?.trim() ||
    supabaseUrl?.match(/https?:\/\/([a-z0-9-]+)\.supabase\.co/i)?.[1] ||
    null;
  const supabaseHasServiceRole = Boolean(envSource.SUPABASE_SERVICE_ROLE_KEY?.trim());

  const jwtSecrets: string[] = [];
  for (const candidate of [
    envSource.MARKETMIND_JWT_SECRET?.trim(),
    envSource.SUPABASE_JWT_SECRET?.trim(),
    envSource.MARKETMIND_JWT_SECRET_PREVIOUS?.trim(),
  ]) {
    if (candidate && candidate.length > 0 && !jwtSecrets.includes(candidate)) {
      if (isProduction && candidate.length < 32) {
        validationErrors.push(
          'JWT signing secret must be at least 32 characters in production.',
        );
      }
      jwtSecrets.push(candidate);
    }
  }

  const hasConfiguredJwtSecret = jwtSecrets.length > 0;
  if (!hasConfiguredJwtSecret) {
    if (isProduction) {
      validationErrors.push(
        'Missing MARKETMIND_JWT_SECRET or SUPABASE_JWT_SECRET in production.',
      );
    } else {
      jwtSecrets.push(getEphemeralDevSecret());
      validationWarnings.push(
        'Using ephemeral in-memory JWT signing key for development/test. Set MARKETMIND_JWT_SECRET in production.',
      );
    }
  }

  const requireAuthForReads =
    envSource.MARKETMIND_REQUIRE_AUTH_FOR_READS !== undefined
      ? envSource.MARKETMIND_REQUIRE_AUTH_FOR_READS === 'true'
      : isProduction;

  const rawCors = (
    envSource.CORS_ALLOWED_ORIGINS ??
    (isProduction
      ? ''
      : 'http://localhost:3000,http://127.0.0.1:3000,http://localhost:3001,http://127.0.0.1:3001,http://localhost:3002,http://127.0.0.1:3002')
  )
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (rawCors.includes('*')) {
    if (isProduction) {
      validationErrors.push('Wildcard CORS (*) is strictly forbidden in production. Specify explicit origins in CORS_ALLOWED_ORIGINS.');
    } else {
      validationWarnings.push('Wildcard CORS (*) detected in non-production configuration; stripping wildcard.');
    }
  }

  const corsAllowedOrigins = rawCors.filter((origin) => origin !== '*');
  if (isProduction && corsAllowedOrigins.length === 0) {
    validationErrors.push(
      'CORS_ALLOWED_ORIGINS must specify at least one explicit trusted origin in production.',
    );
  }

  const rateLimitWindowMs = Math.max(1000, Number(envSource.RATE_LIMIT_WINDOW_MS ?? 60_000) || 60_000);
  const rateLimitMaxMutations = Math.max(1, Number(envSource.RATE_LIMIT_MAX_MUTATIONS ?? 60) || 60);
  const rateLimitMaxExports = Math.max(1, Number(envSource.RATE_LIMIT_MAX_EXPORTS ?? 30) || 30);
  const rateLimitMaxAuth = Math.max(1, Number(envSource.RATE_LIMIT_MAX_AUTH ?? 20) || 20);

  return {
    env,
    isProduction,
    isVercel,
    port,
    databaseMode,
    databaseUrl,
    migrationDatabaseUrl,
    sqlitePath,
    dbPoolMax,
    dbIdleTimeoutMs,
    dbConnectionTimeoutMs,
    dbSslMode,
    supabaseUrl,
    supabaseProjectRef,
    supabaseHasServiceRole,
    jwtSecrets,
    hasConfiguredJwtSecret,
    requireAuthForReads,
    corsAllowedOrigins,
    rateLimitWindowMs,
    rateLimitMaxMutations,
    rateLimitMaxExports,
    rateLimitMaxAuth,
    validationErrors,
    validationWarnings,
  };
}

/**
 * Throws a structured startup error if mandatory production environment variables are missing
 * or insecurely configured.
 */
export function assertProductionEnvironmentSafe(config: ValidatedEnvironmentConfig): void {
  if (config.isProduction && config.validationErrors.length > 0) {
    throw new Error(
      `MarketMind production configuration validation failed:\n- ${config.validationErrors.join('\n- ')}`,
    );
  }
}

/**
 * Returns a redacted, client-safe diagnostic snapshot (never exposes secrets or credentials).
 */
export function redactEnvConfigForDiagnostics(config: ValidatedEnvironmentConfig) {
  return {
    env: config.env,
    databaseMode: config.databaseMode,
    postgresConfigured: Boolean(config.databaseUrl),
    sslMode: config.dbSslMode,
    poolMax: config.dbPoolMax,
    supabaseConfigured: Boolean(config.supabaseUrl && config.supabaseHasServiceRole),
    supabaseProjectRef: config.supabaseProjectRef,
    jwtConfigured: config.hasConfiguredJwtSecret,
    requireAuthForReads: config.requireAuthForReads,
    corsOriginCount: config.corsAllowedOrigins.length,
    validationErrorCount: config.validationErrors.length,
  };
}
