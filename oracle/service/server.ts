import crypto from 'node:crypto';
import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { signOracleAttestation } from './attestation.ts';
import { type AuthDependencies, AuthError, authenticateRequest } from './auth.ts';
import type { OracleServiceConfig } from './config.ts';
import {
  ConflictError,
  ExecutionStore,
  type OracleExecutionPersistence,
  sanitizeExecutionLogs
} from './executionStore.ts';
import {
  ConcurrencyLimitError,
  SandboxRunner,
  SandboxTimeoutError,
  SandboxUnavailableError
} from './sandbox/runner.ts';
import type { EvaluateHttpResponse, ExecutionRecord } from './sandbox/types.ts';
import { SUPPORTED_SCENARIOS, validateEvaluatePayload, ValidationError } from './validation.ts';

export interface OracleServerDeps {
  authDeps?: AuthDependencies;
  runner?: SandboxRunner;
  store?: OracleExecutionPersistence;
}

class PayloadTooLargeError extends Error {
  readonly statusCode = 413;
  constructor(message: string) {
    super(message);
    this.name = 'PayloadTooLargeError';
  }
}

async function readRawBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new PayloadTooLargeError(`Request body exceeds ${maxBytes} bytes limit`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function setCorsHeaders(res: ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, Idempotency-Key, x-oracle-signature, x-oracle-timestamp, x-oracle-nonce'
  );
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  setCorsHeaders(res);
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function toHttpResponse(record: ExecutionRecord): EvaluateHttpResponse {
  return {
    executionId: record.executionId,
    reportId: record.reportId,
    bountyId: record.bountyId,
    researcherId: record.researcherId,
    reviewerId: record.reviewerId,
    scenarioId: record.scenarioId,
    schemaVersion: record.schemaVersion,
    executionStatus: record.executionStatus,
    verdict: record.verdict,
    status: record.status,
    coveragePercentage: record.coveragePercentage,
    coverageMetric: record.coverageMetric,
    executedAssertions: record.executedAssertions,
    totalAssertions: record.totalAssertions,
    logs: record.logs,
    vulnerabilityCategory: record.vulnerabilityCategory,
    executedAt: record.executedAt,
    executionMode: record.executionMode,
    sandboxMode: record.sandboxMode,
    ...(record.errorMessage ? { errorMessage: record.errorMessage } : {}),
    ...(record.attestation ? { attestation: record.attestation } : {})
  };
}

export function createOracleServer(
  config: OracleServiceConfig,
  deps: OracleServerDeps = {}
): { server: Server; store: OracleExecutionPersistence; runner: SandboxRunner } {
  const store: OracleExecutionPersistence = deps.store ?? new ExecutionStore();
  const runner = deps.runner ?? new SandboxRunner(config);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const method = (req.method || 'GET').toUpperCase();

    if (method === 'OPTIONS') {
      setCorsHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      if (method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, {
          status: 'ok',
          sandboxMode: config.sandboxMode,
          requireAuth: config.requireAuth,
          activeJobs: runner.getActiveJobs(),
          activeReportLocks: store.getActiveReportCount(),
          supportedScenarios: Array.from(SUPPORTED_SCENARIOS)
        });
        return;
      }

      // GET /reports/:reportId/executions (report-level authorization enforced)
      const reportExecMatch = url.pathname.match(/^\/reports\/([^/]+)\/executions$/);
      if (method === 'GET' && reportExecMatch) {
        const reportId = decodeURIComponent(reportExecMatch[1]);
        await authenticateRequest(req.headers, '', reportId, config, deps.authDeps);
        const records = await store.listByReportId(reportId);
        sendJson(res, 200, {
          reportId,
          executions: records.map(toHttpResponse)
        });
        return;
      }

      // GET /executions/:executionId (report-level authorization enforced)
      if (method === 'GET' && url.pathname.startsWith('/executions/')) {
        const executionId = decodeURIComponent(url.pathname.slice('/executions/'.length));
        const record = await store.get(executionId);
        if (!record) {
          sendJson(res, 404, { error: `Execution "${executionId}" not found` });
          return;
        }
        await authenticateRequest(req.headers, '', record.reportId, config, deps.authDeps);
        sendJson(res, 200, toHttpResponse(record));
        return;
      }

      if (method === 'POST' && url.pathname === '/evaluate') {
        const contentType = String(req.headers['content-type'] || '').toLowerCase();
        if (!contentType.includes('application/json')) {
          sendJson(res, 415, { error: 'Content-Type must be application/json' });
          return;
        }

        const rawBody = await readRawBody(req, config.maxBodyBytes);
        let jsonBody: unknown;
        try {
          jsonBody = JSON.parse(rawBody);
        } catch {
          sendJson(res, 400, { error: 'Malformed JSON body' });
          return;
        }

        const headerIdempotencyKey =
          typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined;
        const parsed = validateEvaluatePayload(jsonBody, headerIdempotencyKey);
        const researcherId =
          typeof (jsonBody as Record<string, unknown>).researcherId === 'string'
            ? ((jsonBody as Record<string, unknown>).researcherId as string).trim()
            : undefined;

        const auth = await authenticateRequest(
          req.headers,
          rawBody,
          parsed.reportId,
          config,
          deps.authDeps
        );

        if (auth.method === 'hmac') {
          await store.consumeHmacNonce(auth.hmacNonce || parsed.nonce, config.replayWindowMs);
        }

        const idempotencyScope =
          auth.method === 'firebase' && parsed.idempotencyKey
            ? `${auth.actorId}:${parsed.reportId}:${parsed.idempotencyKey}`
            : undefined;

        if (idempotencyScope) {
          const existing = await store.getByIdempotencyKey(idempotencyScope);
          if (existing) {
            sendJson(res, 200, toHttpResponse(existing));
            return;
          }
        }

        const executionId = `exec-${crypto.randomUUID()}`;
        await store.acquireReportLock(parsed.reportId, executionId);
        const nowIso = new Date().toISOString();

        try {
          if (parsed.kind === 'legacy_free_text') {
            const legacyRecord: ExecutionRecord = {
              executionId,
              reportId: parsed.reportId,
              bountyId: auth.bountyId,
              researcherId,
              reviewerId: auth.actorId,
              initiatedBy: auth.actorId,
              nonce: parsed.nonce,
              idempotencyKey: parsed.idempotencyKey,
              schemaVersion: 'legacy-free-text',
              scenarioId: 'none',
              executionStatus: 'completed',
              verdict: 'inconclusive',
              status: 'failed',
              coveragePercentage: 0,
              coverageMetric: 'scenario_assertions',
              executedAssertions: 0,
              totalAssertions: 0,
              logs: sanitizeExecutionLogs([parsed.reason]),
              vulnerabilityCategory: 'Unstructured Legacy Report',
              executionMode: 'remote_oracle',
              sandboxMode: config.sandboxMode,
              createdAt: nowIso,
              startedAt: nowIso,
              completedAt: nowIso,
              executedAt: nowIso
            };
            await store.save(legacyRecord);
            if (idempotencyScope) await store.registerIdempotencyKey(idempotencyScope, executionId);
            sendJson(res, 200, toHttpResponse(legacyRecord));
            return;
          }

          const record: ExecutionRecord = {
            executionId,
            reportId: parsed.reportId,
            bountyId: auth.bountyId,
            researcherId,
            reviewerId: auth.actorId,
            initiatedBy: auth.actorId,
            nonce: parsed.nonce || executionId,
            idempotencyKey: parsed.idempotencyKey,
            schemaVersion: parsed.descriptor.schemaVersion,
            scenarioId: parsed.descriptor.scenarioId,
            executionStatus: 'running',
            verdict: 'inconclusive',
            status: 'failed',
            coveragePercentage: 0,
            coverageMetric: 'scenario_assertions',
            executedAssertions: 0,
            totalAssertions: 0,
            logs: [],
            vulnerabilityCategory: 'Pending',
            executionMode: 'remote_oracle',
            sandboxMode: config.sandboxMode,
            createdAt: nowIso,
            startedAt: nowIso,
            executedAt: nowIso
          };
          await store.save(record);

          try {
            const output = await runner.run({
              executionId,
              scenarioId: parsed.descriptor.scenarioId,
              params: parsed.descriptor.params
            });
            const completedAt = new Date().toISOString();
            let attestation = undefined;
            const meta = auth.reportMetadata;
            const resolvedResearcherDid = meta?.researcherId || researcherId;
            if (
              output.verdict === 'reproduced' &&
              config.oracleSignerPrivateKey &&
              config.escrowContractAddress &&
              meta?.bountyId &&
              meta?.escrowId &&
              meta?.proofHash &&
              meta?.researcherWalletAddress &&
              resolvedResearcherDid
            ) {
              attestation = await signOracleAttestation({
                executionStatus: 'completed',
                verdict: 'reproduced',
                chainId: config.oracleChainId,
                escrowContractAddress: config.escrowContractAddress,
                escrowId: meta.escrowId,
                bountyId: meta.bountyId,
                reportId: parsed.reportId,
                proofHash: meta.proofHash,
                researcherDid: resolvedResearcherDid,
                researcherAddress: meta.researcherWalletAddress,
                privateKey: config.oracleSignerPrivateKey,
                ttlSeconds: config.attestationTtlSeconds
              });
            }

            const completedRecord: ExecutionRecord = {
              ...record,
              executionStatus: 'completed',
              verdict: output.verdict,
              status: output.verdict === 'reproduced' ? 'passed' : 'failed',
              coveragePercentage: output.coveragePercentage,
              executedAssertions: output.executedAssertions,
              totalAssertions: output.totalAssertions,
              logs: sanitizeExecutionLogs(output.logs),
              vulnerabilityCategory: output.vulnerabilityCategory,
              completedAt,
              executedAt: completedAt,
              ...(attestation ? { attestation } : {})
            };
            await store.save(completedRecord);
            if (idempotencyScope) await store.registerIdempotencyKey(idempotencyScope, executionId);
            sendJson(res, 200, toHttpResponse(completedRecord));
            return;
          } catch (runErr) {
            const completedAt = new Date().toISOString();
            const isTimeout = runErr instanceof SandboxTimeoutError;
            const isUnavailable = runErr instanceof SandboxUnavailableError;
            const isConcurrency = runErr instanceof ConcurrencyLimitError;
            const message = runErr instanceof Error ? runErr.message : String(runErr);

            const failedRecord: ExecutionRecord = {
              ...record,
              executionStatus: isTimeout ? 'timed_out' : 'error',
              verdict: 'inconclusive',
              status: 'failed',
              logs: sanitizeExecutionLogs([...record.logs, `[oracle] ${message}`]),
              vulnerabilityCategory: isTimeout ? 'Execution Timeout' : 'Sandbox Execution Error',
              completedAt,
              executedAt: completedAt,
              errorMessage: message
            };
            await store.save(failedRecord);

            const statusCode = isTimeout ? 504 : isUnavailable ? 503 : isConcurrency ? 429 : 500;
            sendJson(res, statusCode, toHttpResponse(failedRecord));
            return;
          }
        } finally {
          await store.releaseReportLock(parsed.reportId);
        }
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      if (
        err instanceof ValidationError ||
        err instanceof AuthError ||
        err instanceof ConflictError ||
        err instanceof PayloadTooLargeError
      ) {
        sendJson(res, err.statusCode, { error: err.message });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { error: message });
    }
  });

  return { server, store, runner };
}
