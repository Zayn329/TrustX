import crypto from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import type { ExecutionRecord } from './sandbox/types.ts';

export class ConflictError extends Error {
  readonly statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = 'ConflictError';
  }
}

export interface OracleExecutionPersistence {
  consumeHmacNonce(nonce: string, replayWindowMs: number, nowMs?: number): Promise<void> | void;
  getByIdempotencyKey(scopeKey: string): Promise<ExecutionRecord | undefined> | ExecutionRecord | undefined;
  registerIdempotencyKey(scopeKey: string, executionId: string): Promise<void> | void;
  acquireReportLock(reportId: string, executionId?: string): Promise<void> | void;
  releaseReportLock(reportId: string): Promise<void> | void;
  save(record: ExecutionRecord): Promise<void> | void;
  get(executionId: string): Promise<ExecutionRecord | undefined> | ExecutionRecord | undefined;
  listByReportId(reportId: string): Promise<ExecutionRecord[]> | ExecutionRecord[];
  getActiveReportCount(): number;
}

const MAX_LOG_LINES = 50;
const MAX_LOG_LINE_LENGTH = 512;

/**
 * Redacts potential secrets/tokens and bounds log volume before persistence.
 */
export function sanitizeExecutionLogs(logs: string[]): string[] {
  return logs.slice(0, MAX_LOG_LINES).map((line) =>
    line
      .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
      .replace(/(secret|token|password|private[_-]?key)\s*[:=]\s*\S+/gi, '$1=[REDACTED]')
      .slice(0, MAX_LOG_LINE_LENGTH)
  );
}

/**
 * In-memory execution store for local development and unit tests.
 */
export class ExecutionStore implements OracleExecutionPersistence {
  private readonly records = new Map<string, ExecutionRecord>();
  private readonly seenHmacNonces = new Map<string, number>();
  private readonly idempotencyIndex = new Map<string, string>();
  private readonly activeReports = new Set<string>();

  consumeHmacNonce(nonce: string, replayWindowMs: number, nowMs = Date.now()): void {
    this.pruneExpiredNonces(nowMs);
    if (!nonce || nonce.trim().length < 8) {
      throw new ConflictError('A unique HMAC nonce (min 8 chars) is required to prevent replay attacks');
    }
    if (this.seenHmacNonces.has(nonce)) {
      throw new ConflictError(`Replay detected: HMAC nonce "${nonce}" has already been used`);
    }
    this.seenHmacNonces.set(nonce, nowMs + replayWindowMs);
  }

  getByIdempotencyKey(scopeKey: string): ExecutionRecord | undefined {
    const executionId = this.idempotencyIndex.get(scopeKey);
    if (!executionId) return undefined;
    return this.records.get(executionId);
  }

  registerIdempotencyKey(scopeKey: string, executionId: string): void {
    this.idempotencyIndex.set(scopeKey, executionId);
  }

  acquireReportLock(reportId: string): void {
    if (reportId === 'unspecified-report') return;
    if (this.activeReports.has(reportId)) {
      throw new ConflictError(`Verification for report "${reportId}" is already in progress`);
    }
    this.activeReports.add(reportId);
  }

  releaseReportLock(reportId: string): void {
    this.activeReports.delete(reportId);
  }

  save(record: ExecutionRecord): void {
    this.records.set(record.executionId, {
      ...record,
      logs: sanitizeExecutionLogs(record.logs)
    });
  }

  get(executionId: string): ExecutionRecord | undefined {
    return this.records.get(executionId);
  }

  listByReportId(reportId: string): ExecutionRecord[] {
    return Array.from(this.records.values())
      .filter((r) => r.reportId === reportId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getActiveReportCount(): number {
    return this.activeReports.size;
  }

  static toFirestoreRecord(record: ExecutionRecord): Record<string, unknown> {
    return {
      executionId: record.executionId,
      reportId: record.reportId,
      bountyId: record.bountyId ?? null,
      researcherId: record.researcherId ?? null,
      reviewerId: record.reviewerId ?? null,
      initiatedBy: record.initiatedBy ?? null,
      nonce: record.nonce,
      idempotencyKey: record.idempotencyKey ?? null,
      schemaVersion: record.schemaVersion,
      scenarioId: record.scenarioId,
      executionStatus: record.executionStatus,
      verdict: record.verdict,
      status: record.status,
      coveragePercentage: record.coveragePercentage,
      coverageMetric: record.coverageMetric,
      executedAssertions: record.executedAssertions,
      totalAssertions: record.totalAssertions,
      logs: sanitizeExecutionLogs(record.logs),
      vulnerabilityCategory: record.vulnerabilityCategory,
      executionMode: record.executionMode,
      sandboxMode: record.sandboxMode,
      createdAt: record.createdAt,
      startedAt: record.startedAt ?? null,
      completedAt: record.completedAt ?? null,
      executedAt: record.executedAt,
      errorMessage: record.errorMessage ?? null
    };
  }

  private pruneExpiredNonces(nowMs: number): void {
    for (const [nonce, expiresAt] of this.seenHmacNonces.entries()) {
      if (expiresAt <= nowMs) {
        this.seenHmacNonces.delete(nonce);
      }
    }
  }
}

/**
 * Authoritative Firestore-backed execution store using Firebase Admin.
 * Preserves full execution history in `oracle_executions`, keeps a latest summary
 * on `reports/{reportId}`, and enforces distributed locks & idempotency across restarts.
 */
export class FirestoreExecutionStore implements OracleExecutionPersistence {
  private activeLocalCount = 0;
  private readonly db: Firestore;
  private readonly lockTtlMs: number;

  constructor(db: Firestore, lockTtlMs = 60_000) {
    this.db = db;
    this.lockTtlMs = lockTtlMs;
  }

  private hashKey(raw: string): string {
    return crypto.createHash('sha256').update(raw).digest('hex');
  }

  async consumeHmacNonce(nonce: string, replayWindowMs: number, nowMs = Date.now()): Promise<void> {
    if (!nonce || nonce.trim().length < 8) {
      throw new ConflictError('A unique HMAC nonce (min 8 chars) is required to prevent replay attacks');
    }
    const docRef = this.db.collection('oracle_hmac_nonces').doc(this.hashKey(nonce));
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(docRef);
      if (snap.exists) {
        const data = snap.data() as { expiresAtMs?: number } | undefined;
        if ((data?.expiresAtMs ?? 0) > nowMs) {
          throw new ConflictError(`Replay detected: HMAC nonce "${nonce}" has already been used`);
        }
      }
      tx.set(docRef, {
        expiresAtMs: nowMs + replayWindowMs,
        createdAt: new Date(nowMs).toISOString()
      });
    });
  }

  async getByIdempotencyKey(scopeKey: string): Promise<ExecutionRecord | undefined> {
    const docRef = this.db.collection('oracle_idempotency').doc(this.hashKey(scopeKey));
    const snap = await docRef.get();
    if (!snap.exists) return undefined;
    const data = snap.data() as { executionId?: string } | undefined;
    if (!data?.executionId) return undefined;
    return this.get(data.executionId);
  }

  async registerIdempotencyKey(scopeKey: string, executionId: string): Promise<void> {
    const docRef = this.db.collection('oracle_idempotency').doc(this.hashKey(scopeKey));
    await docRef.set({
      executionId,
      createdAt: new Date().toISOString()
    });
  }

  async acquireReportLock(reportId: string, executionId = 'pending'): Promise<void> {
    if (reportId === 'unspecified-report') return;
    const lockRef = this.db.collection('oracle_report_locks').doc(reportId);
    const nowMs = Date.now();

    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(lockRef);
      if (snap.exists) {
        const data = snap.data() as { expiresAtMs?: number } | undefined;
        if ((data?.expiresAtMs ?? 0) > nowMs) {
          throw new ConflictError(`Verification for report "${reportId}" is already in progress`);
        }
      }
      tx.set(lockRef, {
        reportId,
        executionId,
        lockedAt: new Date(nowMs).toISOString(),
        expiresAtMs: nowMs + this.lockTtlMs
      });
    });
    this.activeLocalCount++;
  }

  async releaseReportLock(reportId: string): Promise<void> {
    if (reportId === 'unspecified-report') return;
    await this.db.collection('oracle_report_locks').doc(reportId).delete().catch(() => undefined);
    this.activeLocalCount = Math.max(0, this.activeLocalCount - 1);
  }

  async save(record: ExecutionRecord): Promise<void> {
    const serialized = ExecutionStore.toFirestoreRecord(record);
    await this.db.collection('oracle_executions').doc(record.executionId).set(serialized);

    if (record.reportId && record.reportId !== 'unspecified-report') {
      const reportRef = this.db.collection('reports').doc(record.reportId);
      const reportSnap = await reportRef.get();
      if (reportSnap.exists) {
        await reportRef.update({
          latestOracleExecutionId: record.executionId,
          latestOracleExecution: {
            executionId: record.executionId,
            executionStatus: record.executionStatus,
            verdict: record.verdict,
            scenarioId: record.scenarioId,
            schemaVersion: record.schemaVersion,
            coveragePercentage: record.coveragePercentage,
            coverageMetric: record.coverageMetric,
            vulnerabilityCategory: record.vulnerabilityCategory,
            executedAt: record.executedAt,
            errorMessage: record.errorMessage ?? null
          }
        });
      }
    }
  }

  async get(executionId: string): Promise<ExecutionRecord | undefined> {
    const snap = await this.db.collection('oracle_executions').doc(executionId).get();
    if (!snap.exists) return undefined;
    return snap.data() as ExecutionRecord;
  }

  async listByReportId(reportId: string): Promise<ExecutionRecord[]> {
    const snap = await this.db
      .collection('oracle_executions')
      .where('reportId', '==', reportId)
      .get();
    return snap.docs
      .map((d) => d.data() as ExecutionRecord)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getActiveReportCount(): number {
    return this.activeLocalCount;
  }
}
