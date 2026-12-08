import { execFileSync } from 'node:child_process';
import { describe, it, expect } from 'vitest';
import type { OracleServiceConfig } from '../config';
import { isDockerAvailable } from '../sandbox/dockerRunner';
import { SandboxRunner } from '../sandbox/runner';

function dockerConfig(overrides: Partial<OracleServiceConfig> = {}): OracleServiceConfig {
  return {
    nodeEnv: 'production',
    isProduction: true,
    host: '127.0.0.1',
    port: 0,
    requireAuth: true,
    sharedSecret: 'docker-integration-test-secret-012345',
    firebaseProjectId: 'trustx-test',
    firebaseServiceAccountJson: undefined,
    sandboxMode: 'docker',
    dockerImage: 'trustx-oracle-sandbox:latest',
    executionTimeoutMs: 45000,
    maxConcurrentJobs: 2,
    maxBodyBytes: 32768,
    replayWindowMs: 300000,
    oracleSignerPrivateKey: undefined,
    escrowContractAddress: undefined,
    oracleChainId: 11155111,
    attestationTtlSeconds: 3600,
    ...overrides
  };
}

describe('Docker Sandbox Real Container Integration', () => {
  it('executes access-control-bypass-v1 inside trustx-oracle-sandbox:latest with no process fallback', async () => {
    const available = await isDockerAvailable();
    expect(available).toBe(true);

    const sinceSec = Math.floor(Date.now() / 1000) - 1;
    const runner = new SandboxRunner(dockerConfig());

    const output = await runner.run({
      executionId: 'docker-real-exec-1',
      scenarioId: 'access-control-bypass-v1',
      params: { proposedFeeBps: 500, targetPatched: false }
    });

    const untilSec = Math.floor(Date.now() / 1000) + 1;

    // Verify structured ScenarioWorkerOutput from the container
    expect(output.verdict).toBe('reproduced');
    expect(output.vulnerabilityCategory).toBe('Access Control Vulnerability');
    expect(output.executedAssertions).toBe(3);
    expect(output.totalAssertions).toBe(3);
    expect(output.coveragePercentage).toBe(100);
    expect(Array.isArray(output.logs)).toBe(true);
    expect(output.logs.some((line) => line.includes('feeBps=500 (unauthorizedMutation=true)'))).toBe(true);

    // Verify with the Docker daemon that a real container ran and exited cleanly (exitCode=0)
    const rawEvents = execFileSync(
      'docker',
      [
        'events',
        '--since',
        String(sinceSec),
        '--until',
        String(untilSec),
        '--filter',
        'image=trustx-oracle-sandbox:latest',
        '--format',
        '{{json .}}'
      ],
      { encoding: 'utf8' }
    );
    const events = rawEvents
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { Action?: string; Actor?: { Attributes?: Record<string, string> } });

    const dieEvent = events.find((e) => e.Action === 'die');
    expect(dieEvent).toBeDefined();
    expect(dieEvent?.Actor?.Attributes?.exitCode).toBe('0');
  }, 60000);
});
