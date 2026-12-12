import fs from 'node:fs';
import path from 'node:path';
import {
  ClientBriefRecord,
  CreativeRecord,
  EvidenceStore,
  PerformanceRecord,
} from '../domain/types';
import { parseCsv } from './csvParser';

export function resolveSafeWorkspacePath(baseDir: string, userProvidedPath: string): string {
  const normalizedBase = path.resolve(baseDir);
  const resolved = path.resolve(normalizedBase, userProvidedPath);
  if (resolved !== normalizedBase && !resolved.startsWith(normalizedBase + path.sep)) {
    throw new Error(`Security error: path "${userProvidedPath}" escapes allowed base directory.`);
  }
  return resolved;
}

export function createEmptyEvidenceStore(sourceName = 'none_mounted'): EvidenceStore {
  return {
    sourceName,
    briefs: [],
    creatives: [],
    performance: [],
  };
}

/**
 * Loads an external evidence store from:
 * - A JSON file containing { briefs, creatives, performance }
 * - A directory containing briefs.csv/json, creatives.csv/json, performance.csv/json
 * - A SQLite database (.sqlite / .db) using Node 22 built-in node:sqlite (read-only)
 */
export async function loadEvidenceStore(
  evidencePath: string,
  allowedBaseDir?: string,
): Promise<EvidenceStore> {
  const targetPath = allowedBaseDir
    ? resolveSafeWorkspacePath(allowedBaseDir, evidencePath)
    : path.resolve(evidencePath);

  if (!fs.existsSync(targetPath)) {
    throw new Error(`Evidence path does not exist: ${targetPath}`);
  }

  const stat = fs.statSync(targetPath);

  if (stat.isFile() && targetPath.endsWith('.json')) {
    const parsed = JSON.parse(fs.readFileSync(targetPath, 'utf-8')) as Partial<EvidenceStore>;
    return {
      sourceName: path.basename(targetPath),
      briefs: Array.isArray(parsed.briefs) ? parsed.briefs : [],
      creatives: Array.isArray(parsed.creatives) ? parsed.creatives : [],
      performance: Array.isArray(parsed.performance) ? parsed.performance : [],
    };
  }

  if (stat.isFile() && (targetPath.endsWith('.sqlite') || targetPath.endsWith('.db'))) {
    return loadEvidenceFromSqlite(targetPath);
  }

  if (stat.isDirectory()) {
    const briefs = loadTableFromDir<ClientBriefRecord>(targetPath, 'briefs');
    const creatives = loadTableFromDir<CreativeRecord>(targetPath, 'creatives');
    const performance = loadTableFromDir<PerformanceRecord>(targetPath, 'performance');
    return {
      sourceName: path.basename(targetPath),
      briefs,
      creatives,
      performance,
    };
  }

  throw new Error(`Unsupported evidence store format at ${targetPath}. Expected .json, .sqlite, .db, or directory.`);
}

function loadTableFromDir<T>(dir: string, tableName: string): T[] {
  const jsonPath = path.join(dir, `${tableName}.json`);
  if (fs.existsSync(jsonPath)) {
    const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'));
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  }
  const csvPath = path.join(dir, `${tableName}.csv`);
  if (fs.existsSync(csvPath)) {
    const { rows } = parseCsv(fs.readFileSync(csvPath, 'utf-8'));
    return rows.map((row) => coerceCsvObject(row) as unknown as T);
  }
  return [];
}

function coerceCsvObject(row: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(row)) {
    const trimmed = val.trim();
    if (trimmed === '') {
      out[key] = null;
    } else if (trimmed === 'true') {
      out[key] = true;
    } else if (trimmed === 'false') {
      out[key] = false;
    } else if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
      out[key] = Number(trimmed);
    } else {
      out[key] = trimmed;
    }
  }
  return out;
}

async function loadEvidenceFromSqlite(sqlitePath: string): Promise<EvidenceStore> {
  const sqliteMod = await import('node:sqlite');
  const db = new sqliteMod.DatabaseSync(sqlitePath, { readOnly: true });
  try {
    const tableStmt = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'");
    const tables = new Set((tableStmt.all() as Array<{ name: string }>).map((t) => t.name));

    const briefs: ClientBriefRecord[] = tables.has('briefs')
      ? (db.prepare('SELECT * FROM briefs').all() as unknown as ClientBriefRecord[])
      : [];
    const creatives: CreativeRecord[] = tables.has('creatives')
      ? (db.prepare('SELECT * FROM creatives').all() as unknown as CreativeRecord[])
      : [];
    const performance: PerformanceRecord[] = tables.has('performance')
      ? (db.prepare('SELECT * FROM performance').all() as unknown as PerformanceRecord[])
      : [];

    return {
      sourceName: path.basename(sqlitePath),
      briefs,
      creatives,
      performance,
    };
  } finally {
    db.close();
  }
}
