#!/usr/bin/env node
import 'dotenv/config';
import { validateEnvironmentConfig } from './envConfig';
import { PostgresWorkspaceRepository } from './database';

async function main(): Promise<void> {
  const workspaceRoot = process.cwd();
  const envConfig = validateEnvironmentConfig(workspaceRoot);
  const migrationUrl = envConfig.migrationDatabaseUrl || envConfig.databaseUrl;

  if (!migrationUrl) {
    console.error(
      'Error: DATABASE_MIGRATION_URL or DATABASE_URL must be configured to run PostgreSQL migrations.',
    );
    process.exitCode = 1;
    return;
  }

  const repo = new PostgresWorkspaceRepository(
    { ...envConfig, databaseUrl: migrationUrl },
    workspaceRoot,
  );
  try {
    const applied = await repo.runMigrations();
    const health = await repo.getHealth();
    console.log(
      JSON.stringify(
        {
          ok: true,
          appliedNow: applied,
          allAppliedMigrations: health.appliedMigrations,
          databaseMode: health.mode,
          checkedAt: health.checkedAt,
        },
        null,
        2,
      ),
    );
  } finally {
    await repo.close();
  }
}

main().catch((err) => {
  console.error('Migration runner failed:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
