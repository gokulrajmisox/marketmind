import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createMarketMindApp, MarketMindAppInstance } from '../../app';
import { hashSecretScrypt, signHs256Jwt } from '../modules/security/auth';

const TEST_JWT_SECRET = 'test_jwt_secret_for_marketmind_security_suite_64chars_minimum!!';
const TEST_ADMIN_EMAIL = 'admin@marketmind.test';
const TEST_ADMIN_PASSWORD = 'Str0ng!TestPassword#2026';
const TEST_API_KEY_ID = 'mm_ci_key';
const TEST_API_KEY_SECRET = 'ci_secret_value_99887766';

async function startIsolatedServer(extraEnv: Record<string, string> = {}): Promise<{
  baseUrl: string;
  instance: MarketMindAppInstance;
  cleanup: () => Promise<void>;
}> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-sec-'));
  const sqlitePath = path.join(tmpDir, 'security_test.db');
  const memPath = path.join(tmpDir, 'memory.json');

  const apiKeys = JSON.stringify([
    {
      keyId: TEST_API_KEY_ID,
      secretHash: hashSecretScrypt(TEST_API_KEY_SECRET),
      actorId: 'ci_service_bot',
      role: 'analyst',
      tenantId: 'mm_default',
      allowedClients: ['*'],
      allowedCampaigns: ['*'],
    },
  ]);

  const envSource: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'test',
    MARKETMIND_DB_MODE: 'sqlite',
    MARKETMIND_SQLITE_PATH: sqlitePath,
    MARKETMIND_JWT_SECRET: TEST_JWT_SECRET,
    MARKETMIND_ADMIN_EMAIL: TEST_ADMIN_EMAIL,
    MARKETMIND_ADMIN_PASSWORD_HASH: hashSecretScrypt(TEST_ADMIN_PASSWORD),
    MARKETMIND_API_KEYS_JSON: apiKeys,
    MARKETMIND_REQUIRE_AUTH_FOR_READS: 'false',
    CORS_ALLOWED_ORIGINS: 'https://trusted.marketmind.app',
    RATE_LIMIT_WINDOW_MS: '60000',
    RATE_LIMIT_MAX_MUTATIONS: '100',
    RATE_LIMIT_MAX_EXPORTS: '100',
    RATE_LIMIT_MAX_AUTH: '5',
    ...extraEnv,
  };

  const instance = await createMarketMindApp({
    workspaceRoot: process.cwd(),
    envSource,
    memoryFilePath: null,
  });

  const server = http.createServer(instance.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    instance,
    cleanup: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await instance.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('Security Suite: AuthN, RBAC, BOLA isolation, input validation, CORS, headers, rate limits, idempotency, and audit logs', async () => {
  const { baseUrl, instance, cleanup } = await startIsolatedServer();

  const adminToken = instance.authService.issueToken({
    sub: 'admin_user',
    email: TEST_ADMIN_EMAIL,
    role: 'admin',
    tenant_id: 'mm_default',
    allowed_clients: ['*'],
    allowed_campaigns: ['*'],
  });
  const approverToken = instance.authService.issueToken({
    sub: 'approver_user',
    role: 'approver',
    tenant_id: 'mm_default',
    allowed_clients: ['*'],
    allowed_campaigns: ['*'],
  });
  const analystToken = instance.authService.issueToken({
    sub: 'analyst_user',
    role: 'analyst',
    tenant_id: 'mm_default',
    allowed_clients: ['*'],
    allowed_campaigns: ['*'],
  });
  const viewerToken = instance.authService.issueToken({
    sub: 'viewer_user',
    role: 'viewer',
    tenant_id: 'mm_default',
    allowed_clients: ['*'],
    allowed_campaigns: ['*'],
  });
  const starbucksOnlyApprover = instance.authService.issueToken({
    sub: 'starbucks_lead',
    role: 'approver',
    tenant_id: 'mm_default',
    allowed_campaigns: ['campaign_01'],
  });

  try {
    // 1. Unauthorized mutations & exports return 401
    for (const [method, url, body] of [
      ['POST', '/api/v1/decisions/case_01/approve', {}],
      ['POST', '/api/v1/decisions/case_01/reject', { reasonText: 'no' }],
      ['POST', '/api/v1/decisions/case_01/review', { action: 'approved' }],
      ['POST', '/api/v1/decisions/case_01/implement', {}],
      ['POST', '/api/v1/decisions/case_01/outcome', { observedSpendUsd: 100, qualifyingOutcomes: 10 }],
      ['POST', '/api/v1/requests/import', { csv: 'a,b' }],
      ['POST', '/api/v1/decisions/run', { caseId: 'case_01' }],
      ['POST', '/api/v1/evaluation/run', { scope: 'sample' }],
      ['GET', '/api/v1/export/csv?scope=sample', undefined],
      ['GET', '/api/v1/export/download?kind=results_csv&scope=sample', undefined],
    ] as const) {
      const res = await fetch(`${baseUrl}${url}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      assert.equal(res.status, 401, `Expected 401 on unauthenticated ${method} ${url}, got ${res.status}`);
    }

    // 2. Invalid, tampered, alg:none, and expired JWTs are rejected with 401
    const expiredToken = signHs256Jwt({ sub: 'expired', role: 'admin', tenant_id: 'mm_default' }, TEST_JWT_SECRET, -10);
    const tamperedToken = `${adminToken.slice(0, -4)}AAAA`;
    const algNoneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const algNonePayload = Buffer.from(
      JSON.stringify({ sub: 'hacker', role: 'admin', exp: Math.floor(Date.now() / 1000) + 3600 }),
    ).toString('base64url');
    const algNoneToken = `${algNoneHeader}.${algNonePayload}.`;

    for (const badToken of [expiredToken, tamperedToken, algNoneToken, 'not.a.jwt']) {
      const res = await fetch(`${baseUrl}/api/v1/overview`, {
        headers: { Authorization: `Bearer ${badToken}` },
      });
      assert.equal(res.status, 401, 'Tampered/expired/alg:none token must be rejected with 401');
    }

    // 3. Real scrypt session login & API key verification
    const badLogin = await fetch(`${baseUrl}/api/v1/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: TEST_ADMIN_EMAIL, password: 'WrongPassword!' }),
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await fetch(`${baseUrl}/api/v1/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: TEST_ADMIN_EMAIL, password: TEST_ADMIN_PASSWORD }),
    });
    assert.equal(goodLogin.status, 200);
    const loginJson = (await goodLogin.json()) as { accessToken: string; principal: { role: string } };
    assert.equal(loginJson.principal.role, 'admin');
    assert.ok(loginJson.accessToken.split('.').length === 3);

    // Valid API key works on analyst export; tampered API key fails with 401
    const goodKeyRes = await fetch(`${baseUrl}/api/v1/export/csv?scope=sample`, {
      headers: { 'X-API-Key': `${TEST_API_KEY_ID}.${TEST_API_KEY_SECRET}` },
    });
    assert.equal(goodKeyRes.status, 200);
    const badKeyRes = await fetch(`${baseUrl}/api/v1/export/csv?scope=sample`, {
      headers: { 'X-API-Key': `${TEST_API_KEY_ID}.wrong_secret` },
    });
    assert.equal(badKeyRes.status, 401);

    // 4. RBAC role enforcement
    const viewerExport = await fetch(`${baseUrl}/api/v1/export/csv?scope=sample`, {
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    assert.equal(viewerExport.status, 403);

    const analystApprove = await fetch(`${baseUrl}/api/v1/decisions/case_01/approve`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${analystToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reasonText: 'Trying to approve as analyst' }),
    });
    assert.equal(analystApprove.status, 403);

    // 5. Cross-client isolation (BOLA): Starbucks-only approver can read campaign_01 but gets 403 on campaign_02/case_36
    const sbOwn = await fetch(`${baseUrl}/api/v1/campaigns/campaign_01`, {
      headers: { Authorization: `Bearer ${starbucksOnlyApprover}` },
    });
    assert.equal(sbOwn.status, 200);

    const sbOtherCamp = await fetch(`${baseUrl}/api/v1/campaigns/campaign_02`, {
      headers: { Authorization: `Bearer ${starbucksOnlyApprover}` },
    });
    assert.equal(sbOtherCamp.status, 403);

    // Find a case belonging to campaign_02 via admin
    const camp2DecsRes = await fetch(`${baseUrl}/api/v1/decisions?campaignId=campaign_02&limit=1`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const camp2Decs = (await camp2DecsRes.json()) as { decisions: Array<{ caseId: string }> };
    assert.ok(camp2Decs.decisions.length > 0);
    const otherCaseId = camp2Decs.decisions[0].caseId;

    const sbCrossRead = await fetch(`${baseUrl}/api/v1/decisions/${otherCaseId}`, {
      headers: { Authorization: `Bearer ${starbucksOnlyApprover}` },
    });
    assert.equal(sbCrossRead.status, 403);

    const sbCrossMutate = await fetch(`${baseUrl}/api/v1/decisions/${otherCaseId}/approve`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${starbucksOnlyApprover}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reasonText: 'Cross-client attempt' }),
    });
    assert.equal(sbCrossMutate.status, 403);

    const sbListCampaigns = await fetch(`${baseUrl}/api/v1/campaigns`, {
      headers: { Authorization: `Bearer ${starbucksOnlyApprover}` },
    });
    const sbCampaignData = (await sbListCampaigns.json()) as { campaigns: Array<{ campaignId: string }> };
    assert.equal(sbCampaignData.campaigns.length, 1);
    assert.equal(sbCampaignData.campaigns[0].campaignId, 'campaign_01');

    // 6. SQL injection & path traversal payloads rejected with 400 (no error leakage)
    const sqliParam = await fetch(`${baseUrl}/api/v1/decisions/${encodeURIComponent("case_01' OR 1=1--")}`);
    assert.equal(sqliParam.status, 400);
    const sqliQuery = await fetch(`${baseUrl}/api/v1/campaigns?campaignId=${encodeURIComponent("campaign_01; DROP TABLE mm_ws_decisions;")}`);
    assert.equal(sqliQuery.status, 400);
    const traversal = await fetch(`${baseUrl}/api/v1/media/..%2F..%2Fpackage.json`);
    assert.ok([400, 404].includes(traversal.status));

    // 7. Malformed JSON, mass-assignment unexpected fields, prototype pollution, and oversized payload
    const malformedJson = await fetch(`${baseUrl}/api/v1/decisions/case_01/approve`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${approverToken}`,
        'Content-Type': 'application/json',
      },
      body: '{"broken_json": ',
    });
    assert.equal(malformedJson.status, 400);

    const massAssign = await fetch(`${baseUrl}/api/v1/decisions/case_01/approve`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${approverToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reasonText: 'ok', role: 'admin', isAdmin: true }),
    });
    assert.equal(massAssign.status, 400);

    const protoPollute = await fetch(`${baseUrl}/api/v1/decisions/case_01/approve`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${approverToken}`,
        'Content-Type': 'application/json',
      },
      body: '{"constructor":{"prototype":{"pwned":true}}}',
    });
    assert.equal(protoPollute.status, 400);

    const oversized = await fetch(`${baseUrl}/api/v1/decisions/case_01/approve`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${approverToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reasonText: 'x'.repeat(700_000) }),
    });
    assert.equal(oversized.status, 413);

    // 8. CORS allowlist & defensive security headers
    const allowedCors = await fetch(`${baseUrl}/api/v1/health`, {
      headers: { Origin: 'https://trusted.marketmind.app' },
    });
    assert.equal(allowedCors.status, 200);
    assert.equal(allowedCors.headers.get('access-control-allow-origin'), 'https://trusted.marketmind.app');
    assert.equal(allowedCors.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(allowedCors.headers.get('x-frame-options'), 'DENY');
    assert.ok(allowedCors.headers.get('content-security-policy')?.includes("default-src 'none'"));
    assert.ok(allowedCors.headers.get('referrer-policy'));
    assert.ok(allowedCors.headers.get('permissions-policy'));
    assert.equal(allowedCors.headers.get('x-powered-by'), null);

    const disallowedCors = await fetch(`${baseUrl}/api/v1/health`, {
      headers: { Origin: 'https://evil-attacker.example' },
    });
    assert.equal(disallowedCors.status, 403);
    assert.equal(disallowedCors.headers.get('access-control-allow-origin'), null);

    // 9. Unsupported HTTP methods return 405 Method Not Allowed
    const badMethod = await fetch(`${baseUrl}/api/v1/decisions/case_01`, { method: 'DELETE' });
    assert.equal(badMethod.status, 405);
    assert.ok(badMethod.headers.get('allow')?.includes('GET'));

    // 10. Idempotency replay & payload mismatch conflict (409)
    const idemKey = 'idem_approve_case_01_v1';
    const firstApprove = await fetch(`${baseUrl}/api/v1/decisions/case_01/approve`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${approverToken}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idemKey,
      },
      body: JSON.stringify({ reasonText: 'Evidence verified for Q1' }),
    });
    assert.equal(firstApprove.status, 200);
    const firstJson = (await firstApprove.json()) as { decision: { decisionId: string } };

    const replayApprove = await fetch(`${baseUrl}/api/v1/decisions/case_01/approve`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${approverToken}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idemKey,
      },
      body: JSON.stringify({ reasonText: 'Evidence verified for Q1' }),
    });
    assert.equal(replayApprove.status, 200);
    assert.equal(replayApprove.headers.get('x-idempotency-replayed'), 'true');
    const replayJson = (await replayApprove.json()) as { decision: { decisionId: string } };
    assert.equal(replayJson.decision.decisionId, firstJson.decision.decisionId);

    const conflictApprove = await fetch(`${baseUrl}/api/v1/decisions/case_01/approve`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${approverToken}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idemKey,
      },
      body: JSON.stringify({ reasonText: 'Different payload with same key' }),
    });
    assert.equal(conflictApprove.status, 409);

    // 11. Rate limiting triggers 429 + Retry-After on auth endpoint (max 5 configured)
    let got429 = false;
    for (let i = 0; i < 6; i++) {
      const r = await fetch(`${baseUrl}/api/v1/auth/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: TEST_ADMIN_EMAIL, password: 'bad' }),
      });
      if (r.status === 429) {
        got429 = true;
        assert.ok(Number(r.headers.get('retry-after')) >= 1);
        break;
      }
    }
    assert.equal(got429, true, 'Expected rate limiter to trigger 429 on excessive auth requests');

    // 12. Security audit logs recorded sensitive actions
    const secLogs = await instance.repo.listSecurityAuditLogs('mm_default', 50);
    const actions = new Set(secLogs.map((l) => String(l.action)));
    assert.ok(actions.has('auth_login_failed'));
    assert.ok(actions.has('auth_login_succeeded'));
    assert.ok(actions.has('unauthorized_cross_client_mutation'));
    assert.ok(actions.has('official_csv_exported'));
    assert.ok(actions.has('decision_approved'));
  } finally {
    await cleanup();
  }
});
