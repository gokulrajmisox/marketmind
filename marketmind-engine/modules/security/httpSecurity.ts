import crypto from 'node:crypto';
import { NextFunction, Request, Response } from 'express';
import { ValidatedEnvironmentConfig } from '../storage/envConfig';
import { WorkspaceRepository } from '../storage/database';
import { AuthenticatedRequest } from './auth';

export const SAFE_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

export function hashClientIp(ip: string | undefined): string | null {
  if (!ip) return null;
  return crypto.createHash('sha256').update(ip).digest('hex').slice(0, 16);
}

/**
 * Strips potentially sensitive database/internal paths or SQL error details before sending to clients.
 */
export function sanitizeErrorMessage(err: unknown, fallback = 'Internal server error'): string {
  if (!(err instanceof Error)) return fallback;
  const msg = err.message || fallback;
  const sensitivePatterns = [
    /postgres(?:ql)?:\/\//i,
    /password/i,
    /secret/i,
    /SQLITE_/i,
    /syntax error at or near/i,
    /relation ".*" does not exist/i,
    /column ".*" of relation/i,
    /ECONNREFUSED/i,
    /\/app\/|\/home\/|\/Users\/|C:\\/i,
  ];
  for (const pat of sensitivePatterns) {
    if (pat.test(msg)) return fallback;
  }
  return msg.slice(0, 300);
}

/**
 * Enforces an explicit CORS origin allowlist (never wildcard `*` in production).
 * Only advertises permitted HTTP methods and headers.
 */
export function createCorsMiddleware(config: ValidatedEnvironmentConfig) {
  const allowedSet = new Set(config.corsAllowedOrigins.map((o) => o.toLowerCase()));

  return (req: Request, res: Response, next: NextFunction) => {
    const originHeader = req.headers.origin?.trim();
    const hostHeader = req.headers.host?.trim();
    const isSameOrigin =
      originHeader && hostHeader
        ? originHeader.toLowerCase() === `http://${hostHeader.toLowerCase()}` ||
          originHeader.toLowerCase() === `https://${hostHeader.toLowerCase()}`
        : false;

    const isAllowedOrigin =
      !originHeader || isSameOrigin || allowedSet.has(originHeader.toLowerCase());

    if (originHeader) {
      res.setHeader('Vary', 'Origin');
      if (isAllowedOrigin) {
        res.setHeader('Access-Control-Allow-Origin', originHeader);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type, Authorization, X-API-Key, Idempotency-Key, X-Tenant-Id',
        );
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Max-Age', '600');
      } else {
        if (req.method === 'OPTIONS' || req.method !== 'GET') {
          res.status(403).json({ error: 'CORS origin not permitted.' });
          return;
        }
        // For disallowed GET cross-origin requests, do NOT attach Access-Control-Allow-Origin
        // so browser SOP blocks reading the response, and also reject explicitly on /api/*.
        if (req.path.startsWith('/api')) {
          res.status(403).json({ error: 'CORS origin not permitted.' });
          return;
        }
      }
    }

    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }

    next();
  };
}

/**
 * Sets strict defensive security headers (CSP, HSTS, X-Content-Type-Options, Referrer-Policy,
 * Permissions-Policy, and frame protections on API responses).
 */
export function createSecurityHeadersMiddleware(config: ValidatedEnvironmentConfig) {
  return (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    res.setHeader('X-DNS-Prefetch-Control', 'off');

    const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
    if (config.isProduction || isHttps) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    if (req.path.startsWith('/api')) {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      );
      res.setHeader('X-Frame-Options', 'DENY');
      if (req.method !== 'GET' || req.path.includes('/export') || req.path.includes('/auth')) {
        res.setHeader('Cache-Control', 'no-store');
      }
    } else if (config.isProduction) {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'",
      );
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    }

    next();
  };
}

/**
 * Enforces explicit HTTP method allowlists per endpoint (returns 405 Method Not Allowed).
 */
export function createMethodGuard(allowedMethods: Array<'GET' | 'POST' | 'HEAD' | 'OPTIONS'>) {
  const allowed = new Set<string>(allowedMethods);
  return (req: Request, res: Response, next: NextFunction) => {
    if (!allowed.has(req.method.toUpperCase())) {
      res.setHeader('Allow', allowedMethods.join(', '));
      res.status(405).json({ error: `Method ${req.method} not allowed on this endpoint.` });
      return;
    }
    next();
  };
}

/**
 * In-memory fixed/sliding window rate limiter for sensitive endpoints (mutations, exports, auth).
 */
export function createRateLimiter(params: {
  name: string;
  windowMs: number;
  maxRequests: number;
}) {
  const buckets = new Map<string, { count: number; resetAt: number }>();

  const middleware = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const now = Date.now();
    const keyBase = req.principal?.actorId || req.ip || 'unknown';
    const key = `${params.name}:${keyBase}`;

    let entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + params.windowMs };
      buckets.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, params.maxRequests - entry.count);
    res.setHeader('X-RateLimit-Limit', String(params.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count > params.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: `Rate limit exceeded for ${params.name}. Retry after ${retryAfterSec}s.`,
      });
      return;
    }

    // Periodic cleanup to avoid unbounded map growth
    if (buckets.size > 5000) {
      for (const [k, v] of buckets.entries()) {
        if (v.resetAt <= now) buckets.delete(k);
      }
    }

    next();
  };

  const reset = () => buckets.clear();

  return Object.assign(middleware, { reset });
}

/**
 * Prevents mass assignment by extracting only explicitly allowed top-level body keys
 * and rejecting unexpected prototype-polluting keys (`__proto__`, `constructor`, `prototype`).
 */
export function validateObjectBody(
  body: unknown,
  allowedKeys: string[],
): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }
  const obj = body as Record<string, unknown>;
  const allowed = new Set(allowedKeys);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(obj)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      return { ok: false, error: `Forbidden property "${key}" in request body.` };
    }
    if (!allowed.has(key)) {
      return { ok: false, error: `Unexpected field "${key}" is not allowed on this endpoint.` };
    }
    out[key] = obj[key];
  }
  return { ok: true, data: out };
}

/**
 * Helper for idempotent mutation handling: checks Idempotency-Key header against persisted DB store.
 */
export async function checkOrReplayIdempotency(params: {
  repo: WorkspaceRepository;
  req: AuthenticatedRequest;
  res: Response;
  routeKey: string;
}): Promise<{
  handled: boolean;
  idempotencyKey: string | null;
  requestHash: string;
  saveResult: (statusCode: number, body: unknown) => Promise<void>;
}> {
  const rawKey = params.req.headers['idempotency-key'];
  const idempotencyKey =
    typeof rawKey === 'string' && rawKey.trim().length > 0 ? rawKey.trim().slice(0, 128) : null;
  const tenantId = params.req.principal?.tenantId ?? 'mm_default';
  const requestHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(params.req.body ?? {}))
    .digest('hex');

  if (idempotencyKey) {
    const existing = await params.repo.getIdempotencyRecord(tenantId, params.routeKey, idempotencyKey);
    if (existing) {
      if (existing.requestHash !== requestHash) {
        params.res.status(409).json({
          error: 'Idempotency-Key already used with a different request payload.',
        });
        return {
          handled: true,
          idempotencyKey,
          requestHash,
          saveResult: async () => {},
        };
      }
      params.res.setHeader('X-Idempotency-Replayed', 'true');
      params.res.status(existing.statusCode).json(existing.responseBody);
      return {
        handled: true,
        idempotencyKey,
        requestHash,
        saveResult: async () => {},
      };
    }
  }

  return {
    handled: false,
    idempotencyKey,
    requestHash,
    saveResult: async (statusCode: number, body: unknown) => {
      if (!idempotencyKey) return;
      const now = new Date();
      const expires = new Date(now.getTime() + 24 * 60 * 60 * 1000);
      await params.repo.saveIdempotencyRecord({
        idempotencyKey,
        tenantId,
        route: params.routeKey,
        requestHash,
        statusCode,
        responseBody: body,
        createdAt: now.toISOString(),
        expiresAt: expires.toISOString(),
      });
    },
  };
}
