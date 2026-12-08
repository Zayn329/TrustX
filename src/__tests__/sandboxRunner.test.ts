import { describe, it, expect, vi, afterEach } from 'vitest';
import { OracleClientError, runSandboxEvaluation } from '../../oracle/sandboxRunner';

describe('sandboxRunner (remote technical verifier)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('fails closed when the verifier is unavailable', async () => {
    await expect(runSandboxEvaluation('reproduction steps')).rejects.toThrow();
  });

  it('sends Firebase Bearer token and Idempotency-Key and accepts structured result', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      executionId: 'exec-123',
      executionStatus: 'completed',
      verdict: 'reproduced',
      status: 'passed',
      coveragePercentage: 100,
      logs: ['remote execution complete'],
      vulnerabilityCategory: 'Reentrancy Vulnerability',
      executedAt: '2026-10-14T00:00:00.000Z'
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    vi.stubGlobal('fetch', fetchMock);

    const result = await runSandboxEvaluation('reproduction steps', {
      reportId: 'rep-1',
      idToken: 'firebase-id-token-abc',
      idempotencyKey: 'idem-123'
    });

    expect(result.executionMode).toBe('remote_oracle');
    expect(result.executionId).toBe('exec-123');
    expect(result.executionStatus).toBe('completed');
    expect(result.verdict).toBe('reproduced');
    expect(result.status).toBe('passed');

    const [, init] = fetchMock.mock.calls[0];
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer firebase-id-token-abc');
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe('idem-123');
  });

  it('polls GET /executions/:id when initial response is queued or running', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        executionId: 'exec-poll-1',
        executionStatus: 'queued',
        verdict: 'inconclusive',
        status: 'failed',
        coveragePercentage: 0,
        logs: [],
        vulnerabilityCategory: 'Pending',
        executedAt: '2026-10-14T00:00:00.000Z'
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        executionId: 'exec-poll-1',
        executionStatus: 'completed',
        verdict: 'not_reproduced',
        status: 'failed',
        coveragePercentage: 100,
        logs: ['patched'],
        vulnerabilityCategory: 'Access Control Vulnerability',
        executedAt: '2026-10-14T00:00:02.000Z'
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    vi.stubGlobal('fetch', fetchMock);

    const result = await runSandboxEvaluation('reproduction steps', {
      reportId: 'rep-poll',
      idToken: 'tok',
      pollIntervalMs: 10
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.executionStatus).toBe('completed');
    expect(result.verdict).toBe('not_reproduced');
  });

  it('prevents duplicate concurrent verification requests for the same reportId', async () => {
    let resolveFirst!: (res: Response) => void;
    const firstPromise = new Promise<Response>((r) => { resolveFirst = r; });
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(firstPromise));

    const p1 = runSandboxEvaluation('steps', { reportId: 'rep-dup', idToken: 'tok' });
    await expect(runSandboxEvaluation('steps', { reportId: 'rep-dup', idToken: 'tok' })).rejects.toMatchObject({
      statusCode: 409
    });

    resolveFirst(new Response(JSON.stringify({
      executionId: 'exec-dup',
      executionStatus: 'completed',
      verdict: 'reproduced',
      status: 'passed',
      coveragePercentage: 100,
      logs: [],
      vulnerabilityCategory: 'Reentrancy Vulnerability',
      executedAt: '2026-10-14T00:00:00.000Z'
    }), { status: 200 }));
    await p1;
  });

  it('rejects an unavailable verifier instead of fabricating a result', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 503 })));
    await expect(runSandboxEvaluation('reproduction steps')).rejects.toThrow(/HTTP 503/);
  });

  it('surfaces 401, 403, and 504 timeout errors cleanly', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 })));
    await expect(runSandboxEvaluation('steps')).rejects.toThrow(/HTTP 401/);

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 })));
    await expect(runSandboxEvaluation('steps')).rejects.toThrow(/HTTP 403/);

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      executionId: 'exec-to',
      executionStatus: 'timed_out',
      verdict: 'inconclusive',
      status: 'failed',
      coveragePercentage: 0,
      logs: ['timed out'],
      vulnerabilityCategory: 'Execution Timeout',
      executedAt: '2026-10-14T00:00:00.000Z',
      errorMessage: 'Timeout'
    }), { status: 504 })));
    await expect(runSandboxEvaluation('steps')).rejects.toBeInstanceOf(OracleClientError);
  });
});
