import { describe, it, expect } from 'vitest';
import { authenticateRequest, AuthError, signHmacPayload } from '../auth';
import { loadOracleConfig, OracleServiceConfig } from '../config';

function makeConfig(overrides: Partial<OracleServiceConfig> = {}): OracleServiceConfig {
  return {
    nodeEnv: 'development',
    isProduction: false,
    host: '127.0.0.1',
    port: 8787,
    requireAuth: true,
    sharedSecret: 'test-hmac-secret-value-123456',
    firebaseProjectId: 'trustx-test',
    firebaseServiceAccountJson: undefined,
    sandboxMode: 'process',
    dockerImage: 'trustx-oracle-sandbox:latest',
    executionTimeoutMs: 15000,
    maxConcurrentJobs: 4,
    maxBodyBytes: 32768,
    replayWindowMs: 300000,
    ...overrides
  };
}

describe('Oracle config & authentication', () => {
  it('fails closed in production if auth is disabled or process mode is requested', () => {
    expect(() =>
      loadOracleConfig({ NODE_ENV: 'production', ORACLE_REQUIRE_AUTH: 'false', ORACLE_SHARED_SECRET: 'abc' })
    ).toThrow(/cannot be disabled in production/i);

    expect(() =>
      loadOracleConfig({ NODE_ENV: 'production', ORACLE_SANDBOX_MODE: 'process', ORACLE_SHARED_SECRET: 'abc' })
    ).toThrow(/forbidden in production/i);

    expect(() =>
      loadOracleConfig({ NODE_ENV: 'production' })
    ).toThrow(/requires ORACLE_SHARED_SECRET or Firebase Admin/i);
  });

  it('authenticates valid HMAC-signed server requests', async () => {
    const config = makeConfig();
    const rawBody = JSON.stringify({ reproductionSteps: 'test' });
    const ts = String(1_700_000_000_000);
    const nonce = 'nonce-abc-12345';
    const sig = signHmacPayload(config.sharedSecret!, ts, nonce, rawBody);

    const res = await authenticateRequest(
      {
        'x-oracle-timestamp': ts,
        'x-oracle-nonce': nonce,
        'x-oracle-signature': sig
      },
      rawBody,
      'rep-1',
      config,
      { nowMs: () => 1_700_000_001_000 }
    );

    expect(res.method).toBe('hmac');
    expect(res.hmacNonce).toBe(nonce);
  });

  it('rejects expired or tampered HMAC signatures', async () => {
    const config = makeConfig();
    const rawBody = JSON.stringify({ reproductionSteps: 'test' });
    const ts = String(1_700_000_000_000);
    const nonce = 'nonce-abc-12345';
    const sig = signHmacPayload(config.sharedSecret!, ts, nonce, rawBody);

    await expect(
      authenticateRequest(
        { 'x-oracle-timestamp': ts, 'x-oracle-nonce': nonce, 'x-oracle-signature': sig },
        rawBody,
        'rep-1',
        config,
        { nowMs: () => 1_700_000_999_000 }
      )
    ).rejects.toThrow(/expired/i);

    await expect(
      authenticateRequest(
        { 'x-oracle-timestamp': ts, 'x-oracle-nonce': nonce, 'x-oracle-signature': sig.replace(/^./, 'f') },
        rawBody,
        'rep-1',
        config,
        { nowMs: () => 1_700_000_001_000 }
      )
    ).rejects.toThrow(/Invalid HMAC signature/i);
  });

  it('enforces Firebase ID-token and report-level company reviewer authorization', async () => {
    const config = makeConfig();
    const reportLookup = {
      async getReportAndBounty(reportId: string) {
        if (reportId !== 'rep-101') return { reportExists: false };
        return {
          reportExists: true,
          bountyId: 'bounty-1',
          organizationId: 'org-nexus',
          reviewerUids: ['reviewer-1']
        };
      }
    };

    const authorized = await authenticateRequest(
      { authorization: 'Bearer valid-token' },
      '{}',
      'rep-101',
      config,
      {
        firebaseVerifier: {
          async verifyIdToken() {
            return { uid: 'reviewer-1', organizationId: 'org-nexus' };
          }
        },
        reportLookup
      }
    );
    expect(authorized.method).toBe('firebase');
    expect(authorized.bountyId).toBe('bounty-1');

    await expect(
      authenticateRequest(
        { authorization: 'Bearer valid-token' },
        '{}',
        'rep-101',
        config,
        {
          firebaseVerifier: {
            async verifyIdToken() {
              return { uid: 'outsider-uid', organizationId: 'org-other' };
            }
          },
          reportLookup
        }
      )
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('rejects unauthenticated requests when requireAuth is true', async () => {
    const config = makeConfig({ requireAuth: true });
    await expect(authenticateRequest({}, '{}', 'rep-1', config)).rejects.toBeInstanceOf(AuthError);
  });
});
