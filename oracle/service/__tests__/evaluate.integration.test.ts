import { describe, it, expect, afterEach, vi } from 'vitest';
import { AddressInfo } from 'node:net';
import { Server } from 'node:http';
import { createOracleServer } from '../server';
import { OracleServiceConfig } from '../config';
import { signHmacPayload } from '../auth';
import { SandboxRunner, SandboxUnavailableError } from '../sandbox/runner';

function baseConfig(overrides: Partial<OracleServiceConfig> = {}): OracleServiceConfig {
  return {
    nodeEnv: 'development',
    isProduction: false,
    host: '127.0.0.1',
    port: 0,
    requireAuth: true,
    sharedSecret: 'integration-test-secret-0123456789',
    firebaseProjectId: 'trustx-test',
    firebaseServiceAccountJson: undefined,
    sandboxMode: 'process',
    dockerImage: 'trustx-oracle-sandbox:latest',
    executionTimeoutMs: 25000,
    maxConcurrentJobs: 2,
    maxBodyBytes: 32768,
    replayWindowMs: 300000,
    ...overrides
  };
}

async function startServer(config: OracleServiceConfig, runner?: SandboxRunner) {
  const { server } = createOracleServer(config, {
    ...(runner ? { runner } : {}),
    authDeps: {
      firebaseVerifier: {
        async verifyIdToken(token) {
          if (token === 'reviewer-token') {
            return { uid: 'uid-reviewer', organizationId: 'org-1' };
          }
          if (token === 'outsider-token') {
            return { uid: 'uid-outsider', organizationId: 'org-other' };
          }
          throw new Error('Bad token');
        }
      },
      reportLookup: {
        async getReportAndBounty(reportId) {
          if (reportId === 'rep-1') {
            return { reportExists: true, bountyId: 'bounty-1', organizationId: 'org-1' };
          }
          return { reportExists: false };
        }
      }
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

function hmacHeaders(secret: string, nonce: string, rawBody: string) {
  const ts = String(Date.now());
  return {
    'Content-Type': 'application/json',
    'x-oracle-timestamp': ts,
    'x-oracle-nonce': nonce,
    'x-oracle-signature': signHmacPayload(secret, ts, nonce, rawBody)
  };
}

describe('POST /evaluate integration (real EVM sandbox execution)', () => {
  let activeServer: Server | null = null;

  afterEach(async () => {
    if (activeServer) {
      await new Promise<void>((resolve) => activeServer!.close(() => resolve()));
      activeServer = null;
    }
  });

  it('reproduces a real reentrancy vulnerability on an ephemeral EVM', async () => {
    const config = baseConfig();
    const started = await startServer(config);
    activeServer = started.server;

    const body = JSON.stringify({
      reportId: 'rep-1',
      reproductionSteps: JSON.stringify({
        schemaVersion: '1.0',
        scenarioId: 'reentrancy-vault-v1',
        params: { poolDepositEth: '2.0', attackerDepositEth: '0.2', reentryCount: 3, targetPatched: false }
      })
    });

    const res = await fetch(`${started.baseUrl}/evaluate`, {
      method: 'POST',
      headers: hmacHeaders(config.sharedSecret!, 'nonce-reentrancy-1', body),
      body
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.executionStatus).toBe('completed');
    expect(json.verdict).toBe('reproduced');
    expect(json.status).toBe('passed');
    expect(json.coveragePercentage).toBe(100);
    expect(json.coverageMetric).toBe('scenario_assertions');
    expect(json.vulnerabilityCategory).toBe('Reentrancy Vulnerability');
    expect(Array.isArray(json.logs)).toBe(true);
    expect(json.logs.some((l: string) => l.includes('drained=true'))).toBe(true);
  });

  it('reports not_reproduced when the target contract is patched', async () => {
    const config = baseConfig();
    const started = await startServer(config);
    activeServer = started.server;

    const body = JSON.stringify({
      reportId: 'rep-1',
      reproductionSteps: JSON.stringify({
        schemaVersion: '1.0',
        scenarioId: 'access-control-bypass-v1',
        params: { proposedFeeBps: 500, targetPatched: true }
      })
    });

    const res = await fetch(`${started.baseUrl}/evaluate`, {
      method: 'POST',
      headers: hmacHeaders(config.sharedSecret!, 'nonce-patched-1', body),
      body
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.executionStatus).toBe('completed');
    expect(json.verdict).toBe('not_reproduced');
    expect(json.status).toBe('failed');
  });

  it('preserves legacy free-text reproductionSteps as inconclusive', async () => {
    const config = baseConfig();
    const started = await startServer(config);
    activeServer = started.server;

    const body = JSON.stringify({
      reportId: 'rep-1',
      reproductionSteps: '1. Call deposit(1000)\n2. Trigger settlement before state update'
    });

    const res = await fetch(`${started.baseUrl}/evaluate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer reviewer-token',
        'Idempotency-Key': 'idem-legacy-1'
      },
      body
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.executionStatus).toBe('completed');
    expect(json.verdict).toBe('inconclusive');
    expect(json.status).toBe('failed');
  });

  it('rejects unauthorized callers, cross-org reviewers, malformed payloads, and HMAC replays', async () => {
    const config = baseConfig();
    const started = await startServer(config);
    activeServer = started.server;

    const validBody = JSON.stringify({
      reportId: 'rep-1',
      reproductionSteps: JSON.stringify({
        schemaVersion: '1.0',
        scenarioId: 'access-control-bypass-v1',
        params: { proposedFeeBps: 250, targetPatched: false }
      })
    });

    // 1. Missing auth -> 401
    const unauth = await fetch(`${started.baseUrl}/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: validBody
    });
    expect(unauth.status).toBe(401);

    // 2. Cross-org Firebase user -> 403
    const forbidden = await fetch(`${started.baseUrl}/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer outsider-token' },
      body: validBody
    });
    expect(forbidden.status).toBe(403);

    // 3. Malformed JSON -> 400
    const badJson = await fetch(`${started.baseUrl}/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid'
    });
    expect(badJson.status).toBe(400);

    // 4. HMAC replay -> first succeeds (200), second with same nonce fails (409)
    const headers = hmacHeaders(config.sharedSecret!, 'nonce-replay-check-1', validBody);
    const first = await fetch(`${started.baseUrl}/evaluate`, { method: 'POST', headers, body: validBody });
    expect(first.status).toBe(200);
    const replay = await fetch(`${started.baseUrl}/evaluate`, { method: 'POST', headers, body: validBody });
    expect(replay.status).toBe(409);
  });

  it('returns 504 timed_out with inconclusive verdict when execution exceeds timeout', async () => {
    const config = baseConfig({ executionTimeoutMs: 50 });
    const started = await startServer(config);
    activeServer = started.server;

    const body = JSON.stringify({
      reportId: 'rep-1',
      reproductionSteps: JSON.stringify({
        schemaVersion: '1.0',
        scenarioId: 'reentrancy-vault-v1',
        params: { poolDepositEth: '1.0', attackerDepositEth: '0.1', reentryCount: 2 }
      })
    });

    const res = await fetch(`${started.baseUrl}/evaluate`, {
      method: 'POST',
      headers: hmacHeaders(config.sharedSecret!, 'nonce-timeout-1', body),
      body
    });

    expect(res.status).toBe(504);
    const json = await res.json();
    expect(json.executionStatus).toBe('timed_out');
    expect(json.verdict).toBe('inconclusive');
  });

  it('fails safely with 503 when docker mode is configured and runner reports Docker is unavailable', async () => {
    const config = baseConfig({ sandboxMode: 'docker' });
    const runner = new SandboxRunner(config);
    vi.spyOn(runner, 'run').mockRejectedValue(
      new SandboxUnavailableError('Docker daemon is unavailable; refusing to fall back to unsandboxed process mode.')
    );
    const started = await startServer(config, runner);
    activeServer = started.server;

    const body = JSON.stringify({
      reportId: 'rep-1',
      reproductionSteps: JSON.stringify({
        schemaVersion: '1.0',
        scenarioId: 'access-control-bypass-v1',
        params: { proposedFeeBps: 500 }
      })
    });

    const res = await fetch(`${started.baseUrl}/evaluate`, {
      method: 'POST',
      headers: hmacHeaders(config.sharedSecret!, 'nonce-docker-missing-1', body),
      body
    });

    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.executionStatus).toBe('error');
    expect(json.verdict).toBe('inconclusive');
    expect(json.errorMessage).toMatch(/Docker/i);
  });
});
