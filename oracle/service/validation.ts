import type {
  AccessControlBypassParams,
  PocDescriptorV1,
  ReentrancyVaultParams,
  ScenarioId,
  UncheckedWithdrawalParams
} from './sandbox/types.ts';

export const SUPPORTED_SCHEMA_VERSION = '1.0' as const;

export const SUPPORTED_SCENARIOS: ReadonlySet<ScenarioId> = new Set<ScenarioId>([
  'reentrancy-vault-v1',
  'access-control-bypass-v1',
  'unchecked-withdrawal-v1'
]);

const FORBIDDEN_KEYS = new Set(['code', 'script', 'command', 'cmd', 'shell', 'exec', 'eval', 'solidity', 'source']);

export interface ValidatedEvaluateRequest {
  kind: 'poc_v1';
  reportId: string;
  nonce: string;
  idempotencyKey?: string;
  descriptor: PocDescriptorV1;
}

export interface LegacyEvaluateRequest {
  kind: 'legacy_free_text';
  reportId: string;
  nonce: string;
  idempotencyKey?: string;
  rawText: string;
  reason: string;
}

export type ParsedEvaluateRequest = ValidatedEvaluateRequest | LegacyEvaluateRequest;

export class ValidationError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'ValidationError';
    this.statusCode = statusCode;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertNoForbiddenKeys(obj: Record<string, unknown>): void {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(key.toLowerCase())) {
      throw new ValidationError(`Arbitrary code or command field "${key}" is not permitted`);
    }
    const val = obj[key];
    if (isPlainObject(val)) {
      assertNoForbiddenKeys(val);
    }
  }
}

function parsePositiveEthString(value: unknown, field: string, maxEth: number): string {
  if (typeof value !== 'string' || !/^\d+(\.\d{1,18})?$/.test(value.trim())) {
    throw new ValidationError(`${field} must be a positive decimal ETH string`);
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0 || num > maxEth) {
    throw new ValidationError(`${field} must be > 0 and <= ${maxEth} ETH`);
  }
  return value.trim();
}

function validateScenarioParams(scenarioId: ScenarioId, rawParams: unknown): PocDescriptorV1['params'] {
  if (!isPlainObject(rawParams)) {
    throw new ValidationError('descriptor.params must be an object');
  }
  assertNoForbiddenKeys(rawParams);

  switch (scenarioId) {
    case 'reentrancy-vault-v1': {
      const poolDepositEth = parsePositiveEthString(rawParams.poolDepositEth, 'params.poolDepositEth', 1000);
      const attackerDepositEth = parsePositiveEthString(rawParams.attackerDepositEth, 'params.attackerDepositEth', 100);
      const reentryCount = rawParams.reentryCount;
      if (typeof reentryCount !== 'number' || !Number.isInteger(reentryCount) || reentryCount < 1 || reentryCount > 10) {
        throw new ValidationError('params.reentryCount must be an integer between 1 and 10');
      }
      if (rawParams.targetPatched !== undefined && typeof rawParams.targetPatched !== 'boolean') {
        throw new ValidationError('params.targetPatched must be a boolean');
      }
      const validated: ReentrancyVaultParams = {
        poolDepositEth,
        attackerDepositEth,
        reentryCount,
        targetPatched: rawParams.targetPatched ?? false
      };
      return validated;
    }

    case 'access-control-bypass-v1': {
      const proposedFeeBps = rawParams.proposedFeeBps;
      if (typeof proposedFeeBps !== 'number' || !Number.isInteger(proposedFeeBps) || proposedFeeBps < 0 || proposedFeeBps > 10000) {
        throw new ValidationError('params.proposedFeeBps must be an integer between 0 and 10000');
      }
      if (rawParams.targetPatched !== undefined && typeof rawParams.targetPatched !== 'boolean') {
        throw new ValidationError('params.targetPatched must be a boolean');
      }
      const validated: AccessControlBypassParams = {
        proposedFeeBps,
        targetPatched: rawParams.targetPatched ?? false
      };
      return validated;
    }

    case 'unchecked-withdrawal-v1': {
      const depositEth = parsePositiveEthString(rawParams.depositEth, 'params.depositEth', 1000);
      const withdrawEth = parsePositiveEthString(rawParams.withdrawEth, 'params.withdrawEth', 1000);
      if (rawParams.targetPatched !== undefined && typeof rawParams.targetPatched !== 'boolean') {
        throw new ValidationError('params.targetPatched must be a boolean');
      }
      const validated: UncheckedWithdrawalParams = {
        depositEth,
        withdrawEth,
        targetPatched: rawParams.targetPatched ?? false
      };
      return validated;
    }
  }
}

export function validateEvaluatePayload(body: unknown, headerIdempotencyKey?: string): ParsedEvaluateRequest {
  if (!isPlainObject(body)) {
    throw new ValidationError('Request body must be a JSON object');
  }

  assertNoForbiddenKeys(body);

  const rawSteps = body.reproductionSteps;
  if (typeof rawSteps !== 'string' || rawSteps.trim().length === 0) {
    throw new ValidationError('reproductionSteps must be a non-empty string');
  }

  const reportId =
    typeof body.reportId === 'string' && body.reportId.trim().length > 0
      ? body.reportId.trim()
      : 'unspecified-report';

  const idempotencyKey =
    typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim().length > 0
      ? body.idempotencyKey.trim()
      : headerIdempotencyKey?.trim() || undefined;

  const trimmed = rawSteps.trim();
  // Legacy free-text preservation: non-JSON reproductionSteps are preserved as inconclusive
  if (!trimmed.startsWith('{')) {
    return {
      kind: 'legacy_free_text',
      reportId,
      nonce: typeof body.nonce === 'string' && body.nonce.trim() ? body.nonce.trim() : `legacy-${Date.now()}`,
      idempotencyKey,
      rawText: trimmed,
      reason: 'Legacy free-text reproductionSteps cannot be auto-reproduced against predefined EVM scenarios.'
    };
  }

  let parsedDescriptor: unknown;
  try {
    parsedDescriptor = JSON.parse(trimmed);
  } catch {
    throw new ValidationError('reproductionSteps appears to be JSON but could not be parsed');
  }

  if (!isPlainObject(parsedDescriptor)) {
    throw new ValidationError('PoC descriptor must be a JSON object');
  }

  assertNoForbiddenKeys(parsedDescriptor);

  if (parsedDescriptor.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
    throw new ValidationError(
      `Unsupported PoC schemaVersion "${String(parsedDescriptor.schemaVersion)}". Expected "${SUPPORTED_SCHEMA_VERSION}".`
    );
  }

  const scenarioId = parsedDescriptor.scenarioId;
  if (typeof scenarioId !== 'string' || !SUPPORTED_SCENARIOS.has(scenarioId as ScenarioId)) {
    throw new ValidationError(
      `Unsupported scenarioId "${String(scenarioId)}". Supported MVP scenarios: ${Array.from(SUPPORTED_SCENARIOS).join(', ')}.`
    );
  }

  const validatedParams = validateScenarioParams(scenarioId as ScenarioId, parsedDescriptor.params);

  const descriptorReportId =
    typeof parsedDescriptor.reportId === 'string' && parsedDescriptor.reportId.trim().length > 0
      ? parsedDescriptor.reportId.trim()
      : reportId;

  const nonce =
    typeof body.nonce === 'string' && body.nonce.trim().length > 0
      ? body.nonce.trim()
      : typeof parsedDescriptor.nonce === 'string' && parsedDescriptor.nonce.trim().length > 0
        ? parsedDescriptor.nonce.trim()
        : '';

  return {
    kind: 'poc_v1',
    reportId: descriptorReportId,
    nonce,
    idempotencyKey,
    descriptor: {
      schemaVersion: SUPPORTED_SCHEMA_VERSION,
      scenarioId: scenarioId as ScenarioId,
      params: validatedParams,
      reportId: descriptorReportId,
      nonce: nonce || undefined
    }
  };
}
