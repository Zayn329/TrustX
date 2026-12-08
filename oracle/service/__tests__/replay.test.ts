import { describe, it, expect } from 'vitest';
import { ConflictError, ExecutionStore } from '../executionStore';

describe('ExecutionStore replay & concurrency protection', () => {
  it('rejects duplicate HMAC nonces within the replay window', () => {
    const store = new ExecutionStore();
    store.consumeHmacNonce('hmac-nonce-0001', 300_000, 1000);
    expect(() => store.consumeHmacNonce('hmac-nonce-0001', 300_000, 2000)).toThrow(ConflictError);
    // Allowed again once expired
    expect(() => store.consumeHmacNonce('hmac-nonce-0001', 300_000, 400_000)).not.toThrow();
  });

  it('prevents concurrent execution for the same reportId', () => {
    const store = new ExecutionStore();
    store.acquireReportLock('rep-42');
    expect(() => store.acquireReportLock('rep-42')).toThrow(/already in progress/i);
    store.releaseReportLock('rep-42');
    expect(() => store.acquireReportLock('rep-42')).not.toThrow();
  });
});
