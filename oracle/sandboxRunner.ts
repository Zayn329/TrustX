import { auth } from '../src/services/firebase';
import type { SignedOracleAttestation } from '../src/domain/types';

export type OracleExecutionStatus = 'queued' | 'running' | 'completed' | 'timed_out' | 'error';
export type OracleVerdict = 'reproduced' | 'not_reproduced' | 'inconclusive';

export interface SandboxExecutionResult {
  executionId: string;
  reportId?: string;
  bountyId?: string;
  researcherId?: string;
  reviewerId?: string;
  scenarioId?: string;
  schemaVersion?: string;
  executionStatus: OracleExecutionStatus;
  verdict: OracleVerdict;
  status: 'passed' | 'failed';
  coveragePercentage: number;
  coverageMetric?: 'scenario_assertions';
  executedAssertions?: number;
  totalAssertions?: number;
  logs: string[];
  vulnerabilityCategory: string;
  executedAt: string;
  executionMode: 'remote_oracle';
  errorMessage?: string;
  attestation?: SignedOracleAttestation;
}

export interface RunSandboxOptions {
  reportId?: string;
  researcherId?: string;
  idempotencyKey?: string;
  idToken?: string;
  getIdToken?: () => Promise<string | null>;
  timeoutMs?: number;
  pollIntervalMs?: number;
}

export class OracleClientError extends Error {
  readonly statusCode: number;
  readonly executionResult?: SandboxExecutionResult;

  constructor(message: string, statusCode: number, executionResult?: SandboxExecutionResult) {
    super(message);
    this.name = 'OracleClientError';
    this.statusCode = statusCode;
    this.executionResult = executionResult;
  }
}

const inFlightReportVerifications = new Set<string>();

function getOracleBaseUrl(): string {
  const oracleUrl =
    typeof process !== 'undefined' && process.env?.VITE_ORACLE_SERVICE_URL
      ? process.env.VITE_ORACLE_SERVICE_URL
      : (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_ORACLE_SERVICE_URL;

  if (!oracleUrl) {
    throw new Error('Technical verifier is not configured');
  }
  return oracleUrl.replace(/\/$/, '');
}

async function resolveFirebaseIdToken(options?: RunSandboxOptions): Promise<string | null> {
  if (options?.idToken) return options.idToken;
  if (options?.getIdToken) return options.getIdToken();
  if (auth?.currentUser) {
    return auth.currentUser.getIdToken();
  }
  return null;
}

function normalizeRemoteResult(raw: Partial<SandboxExecutionResult>): SandboxExecutionResult {
  if (
    typeof raw.executionId !== 'string' ||
    (raw.status !== 'passed' && raw.status !== 'failed') ||
    typeof raw.coveragePercentage !== 'number' ||
    !Array.isArray(raw.logs) ||
    typeof raw.vulnerabilityCategory !== 'string' ||
    typeof raw.executedAt !== 'string'
  ) {
    throw new Error('Technical verifier returned an invalid result');
  }

  const executionStatus: OracleExecutionStatus =
    raw.executionStatus ?? 'completed';
  const verdict: OracleVerdict =
    raw.verdict ?? (raw.status === 'passed' ? 'reproduced' : 'not_reproduced');

  return {
    executionId: raw.executionId,
    reportId: raw.reportId,
    bountyId: raw.bountyId,
    researcherId: raw.researcherId,
    reviewerId: raw.reviewerId,
    scenarioId: raw.scenarioId,
    schemaVersion: raw.schemaVersion,
    executionStatus,
    verdict,
    status: raw.status,
    coveragePercentage: raw.coveragePercentage,
    coverageMetric: raw.coverageMetric,
    executedAssertions: raw.executedAssertions,
    totalAssertions: raw.totalAssertions,
    logs: raw.logs,
    vulnerabilityCategory: raw.vulnerabilityCategory,
    executedAt: raw.executedAt,
    executionMode: 'remote_oracle',
    ...(raw.errorMessage ? { errorMessage: raw.errorMessage } : {}),
    ...(raw.attestation ? { attestation: raw.attestation } : {})
  };
}

function formatHttpErrorMessage(status: number, bodyError?: string): string {
  const detail = bodyError ? `: ${bodyError}` : '';
  switch (status) {
    case 400:
      return `Invalid PoC payload (HTTP 400)${detail}`;
    case 401:
      return `Authentication required to run Oracle verification (HTTP 401)${detail}`;
    case 403:
      return `Not authorized as a company reviewer for this bounty report (HTTP 403)${detail}`;
    case 409:
      return `Verification already in progress or duplicate request (HTTP 409)${detail}`;
    case 429:
      return `Oracle sandbox capacity reached; retry shortly (HTTP 429)${detail}`;
    case 503:
      return `Technical verifier returned HTTP 503${detail}`;
    case 504:
      return `Oracle execution timed out (HTTP 504)${detail}`;
    default:
      return `Technical verifier returned HTTP ${status}${detail}`;
  }
}

async function pollExecutionUntilDone(
  baseUrl: string,
  executionId: string,
  idToken: string | null,
  timeoutMs: number,
  pollIntervalMs: number
): Promise<SandboxExecutionResult> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, pollIntervalMs));
    const headers: Record<string, string> = {};
    if (idToken) headers.Authorization = `Bearer ${idToken}`;

    const res = await fetch(`${baseUrl}/executions/${encodeURIComponent(executionId)}`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(Math.min(5000, timeoutMs))
    });
    if (!res.ok) {
      throw new OracleClientError(formatHttpErrorMessage(res.status), res.status);
    }
    const json = (await res.json()) as Partial<SandboxExecutionResult>;
    const normalized = normalizeRemoteResult(json);
    if (
      normalized.executionStatus === 'completed' ||
      normalized.executionStatus === 'timed_out' ||
      normalized.executionStatus === 'error'
    ) {
      return normalized;
    }
  }

  throw new OracleClientError('Oracle verification polling timed out (HTTP 504)', 504);
}

/**
 * Remote PoC Evaluation Engine.
 * Communicates with the Phase 1 Oracle backend using Firebase ID-token auth.
 * Never exposes ORACLE_SHARED_SECRET to browser code and never fabricates results.
 */
export async function runSandboxEvaluation(
  reproductionSteps: string,
  options?: RunSandboxOptions
): Promise<SandboxExecutionResult> {
  const baseUrl = getOracleBaseUrl();
  const reportKey = options?.reportId;

  if (reportKey) {
    if (inFlightReportVerifications.has(reportKey)) {
      throw new OracleClientError(
        `Verification for report "${reportKey}" is already in progress`,
        409
      );
    }
    inFlightReportVerifications.add(reportKey);
  }

  try {
    const idToken = await resolveFirebaseIdToken(options);
    const idempotencyKey =
      options?.idempotencyKey ??
      `idem-${reportKey || 'anon'}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey
    };
    if (idToken) {
      headers.Authorization = `Bearer ${idToken}`;
    }

    const timeoutMs = options?.timeoutMs ?? 20_000;
    const pollIntervalMs = options?.pollIntervalMs ?? 500;

    const response = await fetch(`${baseUrl}/evaluate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        reproductionSteps,
        ...(reportKey ? { reportId: reportKey } : {}),
        ...(options?.researcherId ? { researcherId: options.researcherId } : {}),
        idempotencyKey
      }),
      signal: AbortSignal.timeout(timeoutMs)
    });

    const rawText = await response.text();
    let parsedJson: Partial<SandboxExecutionResult> & { error?: string } = {};
    if (rawText) {
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        // Leave empty if non-JSON
      }
    }

    if (!response.ok) {
      let structuredErrResult: SandboxExecutionResult | undefined;
      try {
        structuredErrResult = normalizeRemoteResult(parsedJson);
      } catch {
        structuredErrResult = undefined;
      }
      throw new OracleClientError(
        formatHttpErrorMessage(response.status, parsedJson.error || structuredErrResult?.errorMessage),
        response.status,
        structuredErrResult
      );
    }

    const normalized = normalizeRemoteResult(parsedJson);
    if (normalized.executionStatus === 'queued' || normalized.executionStatus === 'running') {
      return await pollExecutionUntilDone(baseUrl, normalized.executionId, idToken, timeoutMs, pollIntervalMs);
    }

    return normalized;
  } finally {
    if (reportKey) {
      inFlightReportVerifications.delete(reportKey);
    }
  }
}

export async function fetchReportExecutions(
  reportId: string,
  options?: Pick<RunSandboxOptions, 'idToken' | 'getIdToken' | 'timeoutMs'>
): Promise<SandboxExecutionResult[]> {
  const baseUrl = getOracleBaseUrl();
  const idToken = await resolveFirebaseIdToken(options);
  const headers: Record<string, string> = {};
  if (idToken) {
    headers.Authorization = `Bearer ${idToken}`;
  }

  const response = await fetch(`${baseUrl}/reports/${encodeURIComponent(reportId)}/executions`, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(options?.timeoutMs ?? 8000)
  });

  if (!response.ok) {
    throw new OracleClientError(formatHttpErrorMessage(response.status), response.status);
  }

  const data = (await response.json()) as { executions?: Array<Partial<SandboxExecutionResult>> };
  if (!Array.isArray(data.executions)) return [];
  return data.executions.map(normalizeRemoteResult);
}
