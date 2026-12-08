import { describe, it, expect } from 'vitest';
import { validateEvaluatePayload, ValidationError } from '../validation';

describe('Oracle PoC validation', () => {
  it('accepts a valid versioned 1.0 reentrancy PoC descriptor', () => {
    const parsed = validateEvaluatePayload({
      reportId: 'rep-1',
      nonce: 'nonce-12345678',
      reproductionSteps: JSON.stringify({
        schemaVersion: '1.0',
        scenarioId: 'reentrancy-vault-v1',
        params: {
          poolDepositEth: '2.0',
          attackerDepositEth: '0.2',
          reentryCount: 3,
          targetPatched: false
        }
      })
    });

    expect(parsed.kind).toBe('poc_v1');
    if (parsed.kind === 'poc_v1') {
      expect(parsed.descriptor.scenarioId).toBe('reentrancy-vault-v1');
      expect(parsed.descriptor.schemaVersion).toBe('1.0');
    }
  });

  it('preserves legacy free-text reproductionSteps as legacy_free_text instead of failing', () => {
    const parsed = validateEvaluatePayload({
      reportId: 'rep-legacy',
      reproductionSteps: '1. Call deposit(1000)\n2. Execute flashLoan\n3. Trigger settlement'
    });

    expect(parsed.kind).toBe('legacy_free_text');
    expect(parsed.reportId).toBe('rep-legacy');
  });

  it('rejects arbitrary code, command, or shell injection fields', () => {
    expect(() =>
      validateEvaluatePayload({
        reproductionSteps: JSON.stringify({
          schemaVersion: '1.0',
          scenarioId: 'reentrancy-vault-v1',
          command: 'rm -rf /',
          params: { poolDepositEth: '1.0', attackerDepositEth: '0.1', reentryCount: 2 }
        })
      })
    ).toThrow(ValidationError);

    expect(() =>
      validateEvaluatePayload({
        script: 'process.exit(1)',
        reproductionSteps: 'hello'
      })
    ).toThrow(/not permitted/i);
  });

  it('rejects unsupported scenarios, schema versions, and malformed JSON', () => {
    expect(() =>
      validateEvaluatePayload({
        reproductionSteps: JSON.stringify({
          schemaVersion: '2.0',
          scenarioId: 'reentrancy-vault-v1',
          params: {}
        })
      })
    ).toThrow(/Unsupported PoC schemaVersion/i);

    expect(() =>
      validateEvaluatePayload({
        reproductionSteps: JSON.stringify({
          schemaVersion: '1.0',
          scenarioId: 'arbitrary-solidity-eval',
          params: {}
        })
      })
    ).toThrow(/Unsupported scenarioId/i);

    expect(() =>
      validateEvaluatePayload({
        reproductionSteps: '{not-valid-json'
      })
    ).toThrow(/could not be parsed/i);
  });
});
