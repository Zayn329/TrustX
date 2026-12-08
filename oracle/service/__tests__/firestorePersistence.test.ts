import { describe, it, expect } from 'vitest';
import { ConflictError, FirestoreExecutionStore, sanitizeExecutionLogs } from '../executionStore';
import type { ExecutionRecord } from '../sandbox/types';

function createFakeFirestore() {
  const collections = new Map<string, Map<string, Record<string, unknown>>>();

  const getCol = (name: string) => {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name)!;
  };

  const makeDocRef = (colName: string, docId: string) => ({
    async get() {
      const data = getCol(colName).get(docId);
      return {
        exists: data !== undefined,
        data: () => (data ? { ...data } : undefined)
      };
    },
    async set(data: Record<string, unknown>) {
      getCol(colName).set(docId, { ...data });
    },
    async update(patch: Record<string, unknown>) {
      const existing = getCol(colName).get(docId);
      if (!existing) throw new Error(`Missing doc ${colName}/${docId}`);
      getCol(colName).set(docId, { ...existing, ...patch });
    },
    async delete() {
      getCol(colName).delete(docId);
    }
  });

  const db = {
    collection(name: string) {
      return {
        doc: (id: string) => makeDocRef(name, id),
        where(field: string, _op: string, value: unknown) {
          return {
            async get() {
              const docs = Array.from(getCol(name).values())
                .filter((d) => d[field] === value)
                .map((d) => ({ data: () => ({ ...d }) }));
              return { docs };
            }
          };
        }
      };
    },
    async runTransaction<T>(fn: (tx: {
      get: (ref: ReturnType<typeof makeDocRef>) => Promise<{ exists: boolean; data: () => Record<string, unknown> | undefined }>;
      set: (ref: ReturnType<typeof makeDocRef>, data: Record<string, unknown>) => void;
    }) => Promise<T>): Promise<T> {
      const tx = {
        get: (ref: ReturnType<typeof makeDocRef>) => ref.get(),
        set: (ref: ReturnType<typeof makeDocRef>, data: Record<string, unknown>) => {
          void ref.set(data);
        }
      };
      return fn(tx);
    }
  };

  return { db: db as unknown as import('firebase-admin/firestore').Firestore, collections };
}

function makeRecord(overrides: Partial<ExecutionRecord> = {}): ExecutionRecord {
  return {
    executionId: 'exec-1',
    reportId: 'rep-1',
    bountyId: 'bounty-1',
    researcherId: 'res-1',
    reviewerId: 'rev-1',
    nonce: 'nonce-12345678',
    schemaVersion: '1.0',
    scenarioId: 'reentrancy-vault-v1',
    executionStatus: 'completed',
    verdict: 'reproduced',
    status: 'passed',
    coveragePercentage: 100,
    coverageMetric: 'scenario_assertions',
    executedAssertions: 3,
    totalAssertions: 3,
    logs: ['[assert 1/3] ok'],
    vulnerabilityCategory: 'Reentrancy Vulnerability',
    executionMode: 'remote_oracle',
    sandboxMode: 'process',
    createdAt: '2026-12-07T10:00:00.000Z',
    executedAt: '2026-12-07T10:00:01.000Z',
    ...overrides
  };
}

describe('FirestoreExecutionStore', () => {
  it('persists execution history, updates report latestOracleExecution, and preserves prior runs', async () => {
    const { db, collections } = createFakeFirestore();
    collections.set('reports', new Map([['rep-1', { bountyId: 'bounty-1', title: 'Test' }]]));
    const store = new FirestoreExecutionStore(db);

    await store.save(makeRecord({ executionId: 'exec-1', createdAt: '2026-12-07T10:00:00.000Z' }));
    await store.save(makeRecord({ executionId: 'exec-2', verdict: 'not_reproduced', status: 'failed', createdAt: '2026-12-07T10:05:00.000Z' }));

    const history = await store.listByReportId('rep-1');
    expect(history).toHaveLength(2);
    expect(history[0].executionId).toBe('exec-2');
    expect(history[1].executionId).toBe('exec-1');

    const reportDoc = collections.get('reports')!.get('rep-1')!;
    expect(reportDoc.latestOracleExecutionId).toBe('exec-2');
  });

  it('enforces distributed report locks and idempotency keys', async () => {
    const { db } = createFakeFirestore();
    const store = new FirestoreExecutionStore(db, 30_000);

    await store.acquireReportLock('rep-1', 'exec-1');
    await expect(store.acquireReportLock('rep-1', 'exec-2')).rejects.toThrow(ConflictError);
    await store.releaseReportLock('rep-1');
    await expect(store.acquireReportLock('rep-1', 'exec-2')).resolves.toBeUndefined();

    await store.save(makeRecord({ executionId: 'exec-9' }));
    await store.registerIdempotencyKey('uid1:rep-1:idem-1', 'exec-9');
    const cached = await store.getByIdempotencyKey('uid1:rep-1:idem-1');
    expect(cached?.executionId).toBe('exec-9');
  });

  it('sanitizes Bearer tokens and secrets from persisted execution logs', () => {
    const sanitized = sanitizeExecutionLogs([
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig',
      'ORACLE_SHARED_SECRET=supersecretvalue'
    ]);
    expect(sanitized[0]).toContain('Bearer [REDACTED]');
    expect(sanitized[0]).not.toContain('eyJhbGci');
    expect(sanitized[1]).toContain('[REDACTED]');
    expect(sanitized[1]).not.toContain('supersecretvalue');
  });
});
