import type { SignedOracleAttestation } from '../attestation.ts';

export type ExecutionStatus = 'queued' | 'running' | 'completed' | 'timed_out' | 'error';

export type VulnerabilityVerdict = 'reproduced' | 'not_reproduced' | 'inconclusive';

export type SandboxMode = 'process' | 'docker';

export type ScenarioId =
  | 'reentrancy-vault-v1'
  | 'access-control-bypass-v1'
  | 'unchecked-withdrawal-v1';

export interface ReentrancyVaultParams {
  /** Initial ETH deposited by victim/liquidity pool (in wei string or decimal ETH string, e.g. "1.0") */
  poolDepositEth: string;
  /** Attacker initial deposit (e.g. "0.1") */
  attackerDepositEth: string;
  /** Number of reentrant withdrawal rounds attempted (1..10) */
  reentryCount: number;
  /** Whether to test against the vulnerable target (true) or patched target (false) */
  targetPatched?: boolean;
}

export interface AccessControlBypassParams {
  /** Whether the target contract enforces role/owner check (false = vulnerable, true = patched) */
  targetPatched?: boolean;
  /** Proposed unauthorized fee/owner value (0..10000 bps) */
  proposedFeeBps: number;
}

export interface UncheckedWithdrawalParams {
  /** Amount deposited into escrow/vault in ETH string (e.g. "1.0") */
  depositEth: string;
  /** Amount attempted to withdraw in ETH string (e.g. "1.5") */
  withdrawEth: string;
  /** Whether balance check is enforced (false = vulnerable, true = patched) */
  targetPatched?: boolean;
}

export type ScenarioParams =
  | ReentrancyVaultParams
  | AccessControlBypassParams
  | UncheckedWithdrawalParams;

export interface PocDescriptorV1 {
  schemaVersion: '1.0';
  scenarioId: ScenarioId;
  params: ScenarioParams;
  reportId?: string;
  nonce?: string;
}

export interface ScenarioWorkerInput {
  executionId: string;
  scenarioId: ScenarioId;
  params: ScenarioParams;
}

export interface ScenarioWorkerOutput {
  verdict: VulnerabilityVerdict;
  vulnerabilityCategory: string;
  executedAssertions: number;
  totalAssertions: number;
  coveragePercentage: number;
  logs: string[];
  errorMessage?: string;
}

export interface ExecutionRecord {
  executionId: string;
  reportId: string;
  bountyId?: string;
  researcherId?: string;
  reviewerId?: string;
  initiatedBy?: string;
  nonce: string;
  idempotencyKey?: string;
  schemaVersion: string;
  scenarioId: string;
  executionStatus: ExecutionStatus;
  verdict: VulnerabilityVerdict;
  /**
   * Compatibility field for oracle/sandboxRunner.ts:
   * 'passed' ONLY when executionStatus === 'completed' && verdict === 'reproduced'.
   * Callers MUST inspect executionStatus & verdict to distinguish timeouts/errors/inconclusive from invalid reports.
   */
  status: 'passed' | 'failed';
  /** Percentage of predefined scenario assertions executed and evaluated (NOT full Solidity source coverage). */
  coveragePercentage: number;
  coverageMetric: 'scenario_assertions';
  executedAssertions: number;
  totalAssertions: number;
  logs: string[];
  vulnerabilityCategory: string;
  executionMode: 'remote_oracle';
  sandboxMode: SandboxMode;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  executedAt: string;
  errorMessage?: string;
  attestation?: SignedOracleAttestation;
}

export interface EvaluateHttpResponse {
  executionId: string;
  reportId: string;
  bountyId?: string;
  researcherId?: string;
  reviewerId?: string;
  scenarioId: string;
  schemaVersion: string;
  executionStatus: ExecutionStatus;
  verdict: VulnerabilityVerdict;
  status: 'passed' | 'failed';
  coveragePercentage: number;
  coverageMetric: 'scenario_assertions';
  executedAssertions: number;
  totalAssertions: number;
  logs: string[];
  vulnerabilityCategory: string;
  executedAt: string;
  executionMode: 'remote_oracle';
  sandboxMode: SandboxMode;
  errorMessage?: string;
  attestation?: SignedOracleAttestation;
}
