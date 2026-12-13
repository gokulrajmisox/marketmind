import crypto from 'node:crypto';
import { NextFunction, Request, Response } from 'express';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { ValidatedEnvironmentConfig } from '../storage/envConfig';
import { inferClientId } from '../ingestion/requestParser';

export type UserRole = 'viewer' | 'analyst' | 'approver' | 'admin';

export interface AuthPrincipal {
  actorId: string;
  email: string | null;
  role: UserRole;
  tenantId: string;
  /** ['*'] means unrestricted within tenant; otherwise explicit clientIds and/or campaignIds */
  allowedClients: string[];
  allowedCampaigns: string[];
  authMethod: 'jwt' | 'supabase_jwt' | 'api_key';
  tokenId?: string;
}

export interface AuthenticatedRequest extends Request {
  principal?: AuthPrincipal;
}

export interface ConfiguredApiKeyEntry {
  keyId: string;
  secretHash: string;
  actorId: string;
  role: UserRole;
  tenantId: string;
  allowedClients?: string[];
  allowedCampaigns?: string[];
}

const VALID_ROLES = new Set<UserRole>(['viewer', 'analyst', 'approver', 'admin']);
const ROLE_LEVEL: Record<UserRole, number> = {
  viewer: 1,
  analyst: 2,
  approver: 3,
  admin: 4,
};

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf-8') : input;
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecode(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

/**
 * Hashes a secret or password with scrypt and a random 16-byte salt.
 * Format: scrypt$<saltHex>$<derivedHex>
 */
export function hashSecretScrypt(secret: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(secret, salt, 32);
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export function verifySecretScrypt(secret: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  try {
    const salt = Buffer.from(parts[1], 'hex');
    const expected = Buffer.from(parts[2], 'hex');
    if (salt.length < 8 || expected.length !== 32) return false;
    const actual = crypto.scryptSync(secret, salt, 32);
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export interface JwtClaimsPayload {
  sub: string;
  email?: string;
  role?: UserRole;
  tenant_id?: string;
  client_id?: string;
  allowed_clients?: string[];
  allowed_campaigns?: string[];
  iat?: number;
  nbf?: number;
  exp?: number;
  jti?: string;
  iss?: string;
  app_metadata?: Record<string, unknown>;
}

/**
 * Signs an HS256 JWT using native Node crypto (no third-party JWT dependency).
 */
export function signHs256Jwt(
  claims: Omit<JwtClaimsPayload, 'iat' | 'exp' | 'jti'>,
  secret: string,
  expiresInSeconds = 3600,
): string {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload: JwtClaimsPayload = {
    ...claims,
    iat: now,
    exp: now + expiresInSeconds,
    jti: crypto.randomUUID(),
    iss: 'marketmind',
  };
  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const sig = crypto.createHmac('sha256', secret).update(signingInput).digest();
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

/**
 * Verifies an HS256 JWT against one or more secrets (supports zero-downtime key rotation).
 * Strictly rejects `alg: none`, mismatched algorithms, expired tokens, future `nbf`, and bad signatures.
 */
export function verifyHs256Jwt(token: string, secrets: string[]): JwtClaimsPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [encodedHeader, encodedPayload, encodedSig] = parts;
  if (!encodedHeader || !encodedPayload || !encodedSig) return null;

  let header: { alg?: string; typ?: string };
  let payload: JwtClaimsPayload;
  try {
    header = JSON.parse(base64UrlDecode(encodedHeader).toString('utf-8')) as { alg?: string; typ?: string };
    payload = JSON.parse(base64UrlDecode(encodedPayload).toString('utf-8')) as JwtClaimsPayload;
  } catch {
    return null;
  }

  if (header.alg !== 'HS256') return null;
  if (!payload || typeof payload !== 'object' || typeof payload.sub !== 'string' || !payload.sub.trim()) {
    return null;
  }

  const providedSig = base64UrlDecode(encodedSig);
  const signingInput = `${encodedHeader}.${encodedPayload}`;

  let sigValid = false;
  for (const secret of secrets) {
    if (!secret) continue;
    const expectedSig = crypto.createHmac('sha256', secret).update(signingInput).digest();
    if (providedSig.length === expectedSig.length && crypto.timingSafeEqual(providedSig, expectedSig)) {
      sigValid = true;
      break;
    }
  }
  if (!sigValid) return null;

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= now) return null;
  if (typeof payload.nbf === 'number' && payload.nbf > now + 30) return null;

  return payload;
}

function normalizePrincipalFromClaims(
  claims: JwtClaimsPayload,
  authMethod: 'jwt' | 'supabase_jwt',
): AuthPrincipal {
  const meta = (claims.app_metadata && typeof claims.app_metadata === 'object' ? claims.app_metadata : {}) as Record<string, unknown>;
  const rawRole = String(claims.role ?? meta.role ?? 'viewer').toLowerCase() as UserRole;
  const role: UserRole = VALID_ROLES.has(rawRole) ? rawRole : 'viewer';
  const tenantId = String(claims.tenant_id ?? meta.tenant_id ?? 'mm_default').trim() || 'mm_default';

  let allowedClients: string[] = [];
  if (Array.isArray(claims.allowed_clients)) {
    allowedClients = claims.allowed_clients.map(String).filter(Boolean);
  } else if (Array.isArray(meta.allowed_clients)) {
    allowedClients = meta.allowed_clients.map(String).filter(Boolean);
  } else if (typeof claims.client_id === 'string' && claims.client_id.trim()) {
    allowedClients = [claims.client_id.trim()];
  } else if (typeof meta.client_id === 'string' && meta.client_id.trim()) {
    allowedClients = [meta.client_id.trim()];
  } else if (role === 'admin') {
    allowedClients = ['*'];
  }

  let allowedCampaigns: string[] = [];
  if (Array.isArray(claims.allowed_campaigns)) {
    allowedCampaigns = claims.allowed_campaigns.map(String).filter(Boolean);
  } else if (Array.isArray(meta.allowed_campaigns)) {
    allowedCampaigns = meta.allowed_campaigns.map(String).filter(Boolean);
  }

  return {
    actorId: claims.sub.trim(),
    email: typeof claims.email === 'string' ? claims.email : null,
    role,
    tenantId,
    allowedClients,
    allowedCampaigns,
    authMethod,
    tokenId: claims.jti,
  };
}

export class MarketMindAuthService {
  private readonly jwtSecrets: string[];
  private readonly apiKeys: Map<string, ConfiguredApiKeyEntry>;
  private readonly supabaseAuthClient: SupabaseClient | null = null;
  private readonly adminEmail: string | null;
  private readonly adminPasswordHash: string | null;

  constructor(config: ValidatedEnvironmentConfig, envSource: NodeJS.ProcessEnv = process.env) {
    this.jwtSecrets = [...config.jwtSecrets];
    this.apiKeys = new Map();

    const rawKeysJson = envSource.MARKETMIND_API_KEYS_JSON?.trim();
    if (rawKeysJson) {
      try {
        const parsed = JSON.parse(rawKeysJson) as ConfiguredApiKeyEntry[];
        if (Array.isArray(parsed)) {
          for (const entry of parsed) {
            if (entry?.keyId && entry?.secretHash && entry?.actorId && VALID_ROLES.has(entry.role)) {
              this.apiKeys.set(entry.keyId, entry);
            }
          }
        }
      } catch {
        // Invalid JSON ignored safely; auth will fail closed
      }
    }

    const supabaseUrl = envSource.SUPABASE_URL?.trim();
    const supabaseKey = envSource.SUPABASE_ANON_KEY?.trim() || envSource.SUPABASE_SERVICE_ROLE_KEY?.trim();
    if (supabaseUrl && supabaseKey) {
      this.supabaseAuthClient = createClient(supabaseUrl, supabaseKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
    }

    this.adminEmail = envSource.MARKETMIND_ADMIN_EMAIL?.trim().toLowerCase() || null;
    this.adminPasswordHash = envSource.MARKETMIND_ADMIN_PASSWORD_HASH?.trim() || null;
  }

  public get primarySigningSecret(): string {
    return this.jwtSecrets[0] ?? '';
  }

  public issueToken(
    claims: Omit<JwtClaimsPayload, 'iat' | 'exp' | 'jti'>,
    expiresInSeconds = 3600,
  ): string {
    if (!this.primarySigningSecret) {
      throw new Error('No JWT signing secret configured.');
    }
    return signHs256Jwt(claims, this.primarySigningSecret, expiresInSeconds);
  }

  public verifyAdminCredentials(email: string, password: string): AuthPrincipal | null {
    if (!this.adminEmail || !this.adminPasswordHash) return null;
    if (email.trim().toLowerCase() !== this.adminEmail) return null;
    if (!verifySecretScrypt(password, this.adminPasswordHash)) return null;
    return {
      actorId: this.adminEmail,
      email: this.adminEmail,
      role: 'admin',
      tenantId: 'mm_default',
      allowedClients: ['*'],
      allowedCampaigns: ['*'],
      authMethod: 'jwt',
    };
  }

  public async verifyRequestCredentials(req: Request): Promise<{
    provided: boolean;
    principal: AuthPrincipal | null;
    error: string | null;
  }> {
    const authHeader = req.headers.authorization?.trim();
    const apiKeyHeader =
      typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'].trim() : null;

    if (authHeader) {
      if (authHeader.startsWith('Bearer ')) {
        const token = authHeader.slice(7).trim();
        if (!token) {
          return { provided: true, principal: null, error: 'Empty Bearer token.' };
        }
        const localClaims = verifyHs256Jwt(token, this.jwtSecrets);
        if (localClaims) {
          return {
            provided: true,
            principal: normalizePrincipalFromClaims(localClaims, 'jwt'),
            error: null,
          };
        }

        // Optional Supabase Auth live JWT verification if configured
        if (this.supabaseAuthClient) {
          try {
            const { data, error } = await this.supabaseAuthClient.auth.getUser(token);
            if (!error && data?.user) {
              const user = data.user;
              const claims: JwtClaimsPayload = {
                sub: user.id,
                email: user.email,
                app_metadata: (user.app_metadata ?? {}) as Record<string, unknown>,
              };
              return {
                provided: true,
                principal: normalizePrincipalFromClaims(claims, 'supabase_jwt'),
                error: null,
              };
            }
          } catch {
            // Fall through to invalid token error
          }
        }

        return { provided: true, principal: null, error: 'Invalid or expired authentication token.' };
      }

      if (authHeader.startsWith('ApiKey ')) {
        return this.verifyApiKeyString(authHeader.slice(7).trim());
      }

      return { provided: true, principal: null, error: 'Unsupported Authorization scheme.' };
    }

    if (apiKeyHeader) {
      return this.verifyApiKeyString(apiKeyHeader);
    }

    return { provided: false, principal: null, error: null };
  }

  private verifyApiKeyString(rawKey: string): {
    provided: boolean;
    principal: AuthPrincipal | null;
    error: string | null;
  } {
    const dot = rawKey.indexOf('.');
    if (dot <= 0 || dot >= rawKey.length - 1) {
      return { provided: true, principal: null, error: 'Malformed API key.' };
    }
    const keyId = rawKey.slice(0, dot);
    const secret = rawKey.slice(dot + 1);
    const entry = this.apiKeys.get(keyId);
    if (!entry || !verifySecretScrypt(secret, entry.secretHash)) {
      return { provided: true, principal: null, error: 'Invalid API key.' };
    }
    return {
      provided: true,
      principal: {
        actorId: entry.actorId,
        email: null,
        role: entry.role,
        tenantId: entry.tenantId,
        allowedClients: entry.allowedClients ?? (entry.role === 'admin' ? ['*'] : []),
        allowedCampaigns: entry.allowedCampaigns ?? [],
        authMethod: 'api_key',
        tokenId: entry.keyId,
      },
      error: null,
    };
  }
}

export function isUnrestrictedClientAccess(principal: AuthPrincipal): boolean {
  return (
    principal.role === 'admin' ||
    principal.allowedClients.includes('*') ||
    principal.allowedCampaigns.includes('*')
  );
}

/**
 * Verifies server-side whether the authenticated principal is permitted to read or mutate
 * data belonging to a given campaignId / clientId (prevents BOLA / cross-client access).
 */
export function canAccessCampaignOrClient(
  principal: AuthPrincipal,
  target: { campaignId?: string | null; clientId?: string | null },
): boolean {
  if (isUnrestrictedClientAccess(principal)) return true;

  const targetCampaign = target.campaignId?.trim() || null;
  const targetClient =
    target.clientId?.trim() || (targetCampaign ? inferClientId(targetCampaign) : null);

  if (targetCampaign && principal.allowedCampaigns.includes(targetCampaign)) {
    return true;
  }
  if (targetClient && principal.allowedClients.includes(targetClient)) {
    return true;
  }
  // Also allow campaignId stored in allowedClients for ergonomic client-context tokens
  if (targetCampaign && principal.allowedClients.includes(targetCampaign)) {
    return true;
  }
  return false;
}

export function hasMinimumRole(principal: AuthPrincipal, minRole: UserRole): boolean {
  return ROLE_LEVEL[principal.role] >= ROLE_LEVEL[minRole];
}

export function createAuthMiddlewares(
  authService: MarketMindAuthService,
  options: { requireAuthForReads: boolean },
) {
  /**
   * Parses and cryptographically validates credentials if provided.
   * Rejects tampered/expired tokens immediately with 401 on EVERY route.
   */
  const parseCredentials = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const result = await authService.verifyRequestCredentials(req);
    if (result.provided && !result.principal) {
      res.status(401).json({ error: result.error ?? 'Unauthorized' });
      return;
    }
    if (result.principal) {
      req.principal = result.principal;
    }
    next();
  };

  const requireAuth = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.principal) {
      res.status(401).json({ error: 'Authentication required. Supply a valid Bearer token or API key.' });
      return;
    }
    next();
  };

  const requireReadAuthIfStrict = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (options.requireAuthForReads && !req.principal) {
      res.status(401).json({ error: 'Authentication required to access workspace data.' });
      return;
    }
    next();
  };

  const requireRole = (minRole: UserRole) => {
    return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      if (!req.principal) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      if (!hasMinimumRole(req.principal, minRole)) {
        res.status(403).json({
          error: `Forbidden: requires role "${minRole}" or higher (current role: "${req.principal.role}").`,
        });
        return;
      }
      next();
    };
  };

  return {
    parseCredentials,
    requireAuth,
    requireReadAuthIfStrict,
    requireRole,
  };
}
