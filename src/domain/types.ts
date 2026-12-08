export type IdentityRole = 'researcher' | 'organization' | 'verifier';

export interface ScoreBreakdownFactors {
  technicalContributions: number; // e.g. +35%
  bountyHistory: number;          // e.g. +30%
  verificationRate: number;       // e.g. +20%
  consistency: number;            // e.g. +15%
  riskSignals: number;            // e.g. 0%
}

export interface Identity {
  id: string; // DID format: did:trust:0x...
  handle: string;
  name: string;
  role: IdentityRole;
  walletAddress?: string;
  trustScore: number; // 0 - 100
  verifiedContributionsCount: number;
  successfulBountiesCount: number;
  totalRewardsEarned: number; // in USD or ETH equivalent
  acceptanceRate: number; // percentage e.g. 96
  reputationFactors: ScoreBreakdownFactors;
  avatarUrl?: string;
  joinedAt: string;
}

export type SeverityLevel = 'Low' | 'Medium' | 'High' | 'Critical';

export interface Bounty {
  id: string;
  title: string;
  organizationId: string;
  organizationName: string;
  organizationTrustScore: number;
  severity: SeverityLevel;
  rewardAmount: number; // USD
  rewardCurrency: string;
  scope: string[];
  rules: string[];
  deadline: string;
  verificationRequirements: string[];
  status: 'active' | 'in_review' | 'resolved' | 'closed';
  ownerUid?: string;
  reviewerUids?: string[];
  escrowId: string;
  escrowStatus: 'funded' | 'locked' | 'released' | 'disputed' | '';
  fundingTxHash: string;
  escrowAmountEth: number;
  escrowDemoRate: number;
  description: string;
}

export type OracleScenarioId =
  | 'reentrancy-vault-v1'
  | 'access-control-bypass-v1'
  | 'unchecked-withdrawal-v1';

export interface StructuredPocDescriptor {
  schemaVersion: '1.0';
  scenarioId: OracleScenarioId;
  params: Record<string, string | number | boolean>;
}

export interface OracleAttestationPayload {
  escrowId: string;
  bountyId: string;
  reportIdHash: string;
  proofHash: string;
  researcherDidHash: string;
  researcherAddress: string;
  verdict: number;
  nonce: string;
  deadline: number;
}

export interface SignedOracleAttestation {
  domain: {
    name: string;
    version: string;
    chainId: number;
    verifyingContract: string;
  };
  attestation: OracleAttestationPayload;
  researcherDid: string;
  signature: string;
  signerAddress: string;
  signedAt: string;
}

export interface OracleExecutionSummary {
  executionId: string;
  reportId?: string;
  bountyId?: string;
  researcherId?: string;
  reviewerId?: string;
  scenarioId?: string;
  schemaVersion?: string;
  executionStatus: 'queued' | 'running' | 'completed' | 'timed_out' | 'error';
  verdict: 'reproduced' | 'not_reproduced' | 'inconclusive';
  coveragePercentage: number;
  coverageMetric?: 'scenario_assertions';
  executedAssertions?: number;
  totalAssertions?: number;
  logs: string[];
  vulnerabilityCategory: string;
  executedAt: string;
  errorMessage?: string;
  attestation?: SignedOracleAttestation;
}

export interface VulnerabilityReport {
  id: string;
  bountyId: string;
  researcherId: string;
  researcherWalletAddress?: string;
  title: string;
  vulnerabilityType: string;
  severity: SeverityLevel;
  description: string;
  reproductionSteps: string;
  pocDescriptor?: StructuredPocDescriptor;
  latestOracleExecutionId?: string;
  latestOracleExecution?: OracleExecutionSummary;
  proofHash?: string;
  impact: string;
  evidence: string;
  createdAt: string;
}

export type ProofStatus = 'generated' | 'anchored_on_chain';

export interface Proof {
  id: string;
  contributionId: string;
  contentHash: string; // SHA-256
  signature: string;
  timestamp: string;
  proofStatus: ProofStatus;
  source?: 'receipt' | 'seeded_demo';
}

export type VerificationStatus = 'pending' | 'valid' | 'invalid' | 'disputed';

export interface Verification {
  id: string;
  contributionId: string;
  verifierId: string;
  verifierName: string;
  status: VerificationStatus;
  notes: string;
  verifiedAt?: string;
}

export type ReviewDecisionValue = 'approved' | 'rejected';
export type ReputationRewardStatus = 'not_applicable' | 'pending' | 'completed' | 'failed';

export interface ReviewDecisionRecord {
  reportId: string;
  bountyId: string;
  researcherId: string;
  decision: ReviewDecisionValue;
  notes: string;
  reviewerId: string;
  reviewerName: string;
  decidedAt: string;
  finalized: boolean;
  reputationRewardStatus: ReputationRewardStatus;
  reputationTxHash?: string;
  reputationBlockNumber?: string;
  reputationIncrement?: number;
  reputationNewScore?: string;
  reputationError?: string;
  reputationUpdatedAt?: string;
  statsAwarded?: boolean;
}

export interface ReviewDecisionHistoryEvent {
  id: string;
  reportId: string;
  action:
    | 'decision_recorded'
    | 'reputation_pending'
    | 'reputation_completed'
    | 'reputation_failed'
    | 'reputation_retried';
  actorId: string;
  decision: ReviewDecisionValue;
  reputationRewardStatus: ReputationRewardStatus;
  notes?: string;
  txHash?: string;
  error?: string;
  timestamp: string;
}

export interface ReputationEvent {
  id: string;
  researcherId: string;
  delta: number;
  reason: string;
  timestamp: string;
  txHash: string;
  source?: 'receipt' | 'rpc_log' | 'seeded_demo';
}

export type EscrowStatus = 'funded' | 'locked' | 'released' | 'disputed';

export interface Escrow {
  id: string;
  bountyId: string;
  amount: number;
  currency: string;
  status: EscrowStatus;
  companyAddress: string;
  escrowContractAddress: string;
  researcherAddress?: string;
}

export type BlockchainEventType =
  | 'BountyCreated'
  | 'EscrowDeposited'
  | 'SubmissionRegistered'
  | 'ProofAnchored'
  | 'VerificationRecorded'
  | 'ReputationUpdated'
  | 'EscrowReleased'
  | 'DisputeRaised';

export interface BlockchainEvent {
  id: string;
  eventType: BlockchainEventType;
  txHash: string;
  blockNumber: number;
  timestamp: string;
  actor: string;
  status: 'confirmed' | 'pending';
  source?: 'receipt' | 'rpc_log' | 'indexer' | 'seeded_demo';
  details: string;
}

export interface Dispute {
  id: string;
  contributionId: string;
  disputedBy: string;
  reason: string;
  evidence: string;
  status: 'open' | 'under_review' | 'resolved';
  createdAt: string;
}

export interface SybilRiskSignal {
  id: string;
  researcherId: string;
  riskScore: number; // 0 - 100
  signals: {
    duplicateSubmissions: boolean;
    suspiciousIdentityLink: boolean;
    anomalousFrequency: boolean;
    unusualIPOverlap: boolean;
  };
  recommendation: string;
}
