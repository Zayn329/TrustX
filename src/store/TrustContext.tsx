import React, { createContext, useContext, useState, ReactNode, useEffect, useRef } from 'react';
import {
  Identity,
  Bounty,
  VulnerabilityReport,
  Proof,
  Verification,
  ReputationEvent,
  Escrow,
  BlockchainEvent,
  Dispute,
  SybilRiskSignal,
  StructuredPocDescriptor,
  ReviewDecisionRecord
} from '../domain/types';
import {
  INITIAL_IDENTITIES,
  INITIAL_BOUNTIES,
  INITIAL_ESCROWS,
  INITIAL_REPORTS,
  INITIAL_PROOFS,
  INITIAL_VERIFICATIONS,
  INITIAL_REPUTATION_EVENTS,
  INITIAL_BLOCKCHAIN_EVENTS,
  INITIAL_DISPUTES,
  INITIAL_SYBIL_RISK
} from '../domain/mockData';
import {
  getBounties,
  createBounty,
  updateBounty,
  getReports,
  createReport,
  updateReport,
  getReviewDecisions,
  claimReviewDecision,
  FirestoreNotConfiguredError
} from '../services/firestoreService';
import { auth } from '../services/firebase';
import { isValidEvmAddress, validateEscrowPayout } from '../domain/payoutValidation';
import { usdcToEth, generateOnChainIdFromFirestoreId, getDemoUsdcPerEth } from '../services/conversionService';
import { useEscrowContract } from '../blockchain/useEscrowContract';
import {
  fetchReportExecutions,
  OracleClientError,
  runSandboxEvaluation,
  type SandboxExecutionResult
} from '../../oracle/sandboxRunner';
import { sha256 } from '../domain/cryptoUtils';
import { useArbitrationStore } from './useArbitrationStore';

interface NewSubmissionPayload {
  bountyId: string;
  researcherId: string;
  researcherWalletAddress?: string;
  title: string;
  vulnerabilityType: string;
  severity: VulnerabilityReport['severity'];
  description: string;
  reproductionSteps: string;
  pocDescriptor?: StructuredPocDescriptor;
  impact: string;
  evidence: string;
  createdAt: string;
}

interface TrustContextType {
  identities: Identity[];
  bounties: Bounty[];
  reports: VulnerabilityReport[];
  proofs: Proof[];
  verifications: Verification[];
  reputationEvents: ReputationEvent[];
  escrows: Escrow[];
  blockchainEvents: BlockchainEvent[];
  disputes: Dispute[];
  sybilRisks: SybilRiskSignal[];
  currentResearcher: Identity;
  connectedWalletAddress: string | null;
  oracleExecutionsByReport: Record<string, SandboxExecutionResult[]>;
  verifyingReportIds: Record<string, boolean>;
  reviewDecisionsByReport: Record<string, ReviewDecisionRecord>;
  // UI state for modals
  createBountyModalOpen: boolean;
  createBountyForm: Omit<Bounty, 'id'>;
  createBountyLoading: boolean;
  createBountyError: string | null;
  // Escrow funding state
  fundEscrowLoading: boolean;
  fundEscrowError: string | null;
  // Functions
  submitVulnerability: (payload: NewSubmissionPayload) => Promise<void>;
  verifySubmission: (reportId: string, isApproved?: boolean, notes?: string) => Promise<SandboxExecutionResult | void>;
  reviewSubmission: (reportId: string, isApproved: boolean, notes: string) => Promise<void>;
  loadReportExecutions: (reportId: string) => Promise<void>;
  raiseDispute: (reportId: string, reason: string, evidence: string) => Promise<void>;
  releaseEscrow: (bountyId: string, researcherAddress: string, reportId?: string) => Promise<void>;
  openCreateBountyModal: () => void;
  closeCreateBountyModal: () => void;
  handleCreateBounty: (formData: Omit<Bounty, 'id'>) => Promise<void>;
  fundEscrow: (bountyId: string) => Promise<void>;
}

const TrustContext = createContext<TrustContextType | undefined>(undefined);

export const TrustProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [identities, setIdentities] = useState<Identity[]>(INITIAL_IDENTITIES);
  const [bounties, setBounties] = useState<Bounty[]>([]);
  const [reports, setReports] = useState<VulnerabilityReport[]>(INITIAL_REPORTS);
  const [proofs, setProofs] = useState<Proof[]>(INITIAL_PROOFS);
  const [verifications, setVerifications] = useState<Verification[]>(INITIAL_VERIFICATIONS);
  const [reputationEvents, setReputationEvents] = useState<ReputationEvent[]>(INITIAL_REPUTATION_EVENTS);
  const [escrows, setEscrows] = useState<Escrow[]>(INITIAL_ESCROWS);
  const [blockchainEvents, setBlockchainEvents] = useState<BlockchainEvent[]>(INITIAL_BLOCKCHAIN_EVENTS);
  const [disputes, setDisputes] = useState<Dispute[]>(INITIAL_DISPUTES);
  const [sybilRisks] = useState<SybilRiskSignal[]>(INITIAL_SYBIL_RISK);
  const [oracleExecutionsByReport, setOracleExecutionsByReport] = useState<Record<string, SandboxExecutionResult[]>>({});
  const [verifyingReportIds, setVerifyingReportIds] = useState<Record<string, boolean>>({});
  const [reviewDecisionsByReport, setReviewDecisionsByReport] = useState<Record<string, ReviewDecisionRecord>>({});
  const inFlightReviewsRef = useRef<Set<string>>(new Set());
  const localReviewDecisionsRef = useRef<Record<string, ReviewDecisionRecord>>({});
  // Create bounty modal state
  const [createBountyModalOpen, setCreateBountyModalOpen] = useState(false);
  const [createBountyForm, setCreateBountyForm] = useState<Omit<Bounty, 'id'>>({
    title: '',
    organizationId: '',
    organizationName: '',
    organizationTrustScore: 50,
    severity: 'Low' as const,
    rewardAmount: 0,
    rewardCurrency: 'USDC',
    scope: [],
    rules: [],
    deadline: '',
    verificationRequirements: [],
    status: 'active' as const,
    escrowId: '',
    escrowStatus: '',
    fundingTxHash: '',
    escrowAmountEth: 0,
    escrowDemoRate: 0,
    description: ''
  });
  const [createBountyLoading, setCreateBountyLoading] = useState(false);
  const [createBountyError, setCreateBountyError] = useState<string | null>(null);
  // Escrow funding state
  const [fundEscrowLoading, setFundEscrowLoading] = useState(false);
  const [fundEscrowError, setFundEscrowError] = useState<string | null>(null);

  // Wallet and blockchain functions - moved to component level to avoid Hook violations
  const {
    wallet,
    isWalletOnConfiguredChain,
    getWalletAddress,
    createEscrowOnChain,
    raiseDisputeOnChain,
    releaseEscrowOnChain,
    signTypedDataProof,
    anchorProofOnChain
  } = useEscrowContract();
  const { createArbitrationCase } = useArbitrationStore();

  const currentResearcher = identities[0];

  // Load bounties from Firestore on mount
  useEffect(() => {
    const loadBounties = async () => {
      try {
        const fetchedBounties = await getBounties();
        console.log('[TrustContext] Loaded bounties from Firestore:', fetchedBounties.length);
        console.log('[TrustContext] Loaded bounty IDs:', fetchedBounties.map(b => b.id));
        setBounties(fetchedBounties);
      } catch (err) {
        console.error('[TrustContext] Failed to load bounties from Firestore, falling back to mock data:', err);
        // Fallback to mock data
        setBounties(INITIAL_BOUNTIES);
      }
    };

    // Load reports from Firestore on mount
    const loadReports = async () => {
      try {
        const fetchedReports = await getReports();
        console.log('[TrustContext] Loaded reports from Firestore:', fetchedReports.length);
        console.log('[TrustContext] Loaded report IDs:', fetchedReports.map(r => r.id));
        setReports(fetchedReports);
        const hydrated: Record<string, SandboxExecutionResult[]> = {};
        for (const r of fetchedReports) {
          if (r.latestOracleExecution) {
            hydrated[r.id] = [{
              ...r.latestOracleExecution,
              status: r.latestOracleExecution.executionStatus === 'completed' && r.latestOracleExecution.verdict === 'reproduced'
                ? 'passed'
                : 'failed',
              executionMode: 'remote_oracle'
            }];
          }
        }
        if (Object.keys(hydrated).length > 0) {
          setOracleExecutionsByReport(prev => ({ ...hydrated, ...prev }));
        }
      } catch (err) {
        console.error('[TrustContext] Failed to load reports from Firestore, falling back to mock data:', err);
        // Fallback to mock data
        setReports(INITIAL_REPORTS);
      }
    };

    const loadDecisions = async () => {
      try {
        const fetchedDecisions = await getReviewDecisions();
        if (fetchedDecisions.length === 0) return;

        const decisionMap: Record<string, ReviewDecisionRecord> = {};
        const persistedVerifications: Verification[] = [];
        for (const d of fetchedDecisions) {
          decisionMap[d.reportId] = d;
          localReviewDecisionsRef.current[d.reportId] = d;
          persistedVerifications.push({
            id: `ver-${d.reportId}`,
            contributionId: d.reportId,
            verifierId: d.reviewerId,
            verifierName: d.reviewerName,
            status: d.decision === 'approved' ? 'valid' : 'invalid',
            notes: d.notes,
            verifiedAt: d.decidedAt
          });
        }

        setReviewDecisionsByReport(prev => ({ ...prev, ...decisionMap }));
        setVerifications(prev => {
          const byContribution = new Map(prev.map(v => [v.contributionId, v]));
          for (const v of persistedVerifications) {
            byContribution.set(v.contributionId, v);
          }
          return Array.from(byContribution.values());
        });
      } catch (err) {
        if (!(err instanceof FirestoreNotConfiguredError)) {
          console.error('[TrustContext] Failed to load review decisions from Firestore:', err);
        }
      }
    };

    loadBounties();
    loadReports();
    loadDecisions();
  }, []);

  /**
   * Registers a vulnerability submission via Firestore persistence.
   * Blockchain anchoring for proofs and other verification steps remain in their respective functions.
   */
  const submitVulnerability = async (payload: NewSubmissionPayload) => {
    // Validate payload
    if (!payload.bountyId || !payload.researcherId || !payload.title.trim()) {
      throw new Error('Invalid submission payload');
    }

    // Create report object with auto-generated ID to be replaced by Firestore
    const nowIso = new Date().toISOString();
    const newReport: Omit<VulnerabilityReport, 'id'> = {
      bountyId: payload.bountyId,
      researcherId: payload.researcherId,
      ...(payload.researcherWalletAddress ? { researcherWalletAddress: payload.researcherWalletAddress } : {}),
      title: payload.title,
      vulnerabilityType: payload.vulnerabilityType,
      severity: payload.severity,
      description: payload.description,
      reproductionSteps: payload.reproductionSteps,
      ...(payload.pocDescriptor ? { pocDescriptor: payload.pocDescriptor } : {}),
      impact: payload.impact,
      evidence: payload.evidence,
      createdAt: nowIso
    };

    try {
      // Save report to Firestore and get the real document ID
      const reportId = await createReport(newReport);

      // Create the complete report with the real Firestore ID
      const reportWithId: VulnerabilityReport = {
        id: reportId,
        ...newReport
      };

      const proofHash = await sha256(JSON.stringify(newReport));
      const proofNonce = Date.now();
      const signature = await signTypedDataProof({
        researcherDid: payload.researcherId,
        bountyId: generateOnChainIdFromFirestoreId(payload.bountyId),
        proofHash,
        nonce: proofNonce
      });
      const anchor = await anchorProofOnChain(
        generateOnChainIdFromFirestoreId(payload.bountyId),
        proofHash,
        payload.researcherId,
        signature,
        proofNonce
      );

      try {
        await updateReport(reportId, { proofHash });
      } catch {
        // Non-fatal if Firestore report update is unavailable in local fallback
      }

      setReports(prev => [{ ...reportWithId, proofHash }, ...prev]);
      setProofs(prev => [{
        id: `proof-${reportId}`,
        contributionId: reportId,
        contentHash: proofHash,
        signature,
        timestamp: nowIso,
        proofStatus: 'anchored_on_chain',
        source: 'receipt'
      }, ...prev]);
      setBlockchainEvents(prev => [{
        id: `${anchor.txHash}:0`,
        eventType: 'ProofAnchored',
        txHash: anchor.txHash,
        blockNumber: Number(anchor.blockNumber),
        timestamp: nowIso,
        actor: anchor.signer,
        status: 'confirmed',
        source: 'receipt',
        details: `Proof ${anchor.proofHash} anchored for bounty ${anchor.bountyId}.`
      }, ...prev]);

    } catch (err) {
      console.error('[submitVulnerability] Failed to create report in Firestore:', err);
      throw err;
    }
  };

  const loadReportExecutions = async (reportId: string) => {
    try {
      const executions = await fetchReportExecutions(reportId);
      if (executions.length > 0) {
        setOracleExecutionsByReport(prev => ({
          ...prev,
          [reportId]: executions
        }));
      }
    } catch {
      // Preserve existing hydrated/local records if Oracle backend is offline or unauthenticated
    }
  };

  /**
   * Initiates technical Oracle verification for a report.
   * Technical verification NEVER automatically approves/rejects a report or releases escrow.
   */
  const verifySubmission = async (reportId: string) => {
    const report = reports.find(r => r.id === reportId);
    if (!report) return;

    setVerifyingReportIds(prev => ({ ...prev, [reportId]: true }));
    try {
      const technicalResult = await runSandboxEvaluation(report.reproductionSteps, {
        reportId: report.id,
        researcherId: report.researcherId
      });

      setOracleExecutionsByReport(prev => ({
        ...prev,
        [reportId]: [technicalResult, ...(prev[reportId] || [])]
      }));

      setReports(prev =>
        prev.map(r =>
          r.id === reportId
            ? {
                ...r,
                latestOracleExecutionId: technicalResult.executionId,
                latestOracleExecution: {
                  executionId: technicalResult.executionId,
                  reportId: technicalResult.reportId,
                  bountyId: technicalResult.bountyId,
                  researcherId: technicalResult.researcherId,
                  reviewerId: technicalResult.reviewerId,
                  scenarioId: technicalResult.scenarioId,
                  schemaVersion: technicalResult.schemaVersion,
                  executionStatus: technicalResult.executionStatus,
                  verdict: technicalResult.verdict,
                  coveragePercentage: technicalResult.coveragePercentage,
                  coverageMetric: technicalResult.coverageMetric,
                  executedAssertions: technicalResult.executedAssertions,
                  totalAssertions: technicalResult.totalAssertions,
                  logs: technicalResult.logs,
                  vulnerabilityCategory: technicalResult.vulnerabilityCategory,
                  executedAt: technicalResult.executedAt,
                  errorMessage: technicalResult.errorMessage,
                  ...(technicalResult.attestation ? { attestation: technicalResult.attestation } : {})
                }
              }
            : r
        )
      );

      return technicalResult;
    } catch (err) {
      if (err instanceof OracleClientError && err.executionResult) {
        const failedResult = err.executionResult;
        setOracleExecutionsByReport(prev => ({
          ...prev,
          [reportId]: [failedResult, ...(prev[reportId] || [])]
        }));
      }
      throw err;
    } finally {
      setVerifyingReportIds(prev => ({ ...prev, [reportId]: false }));
    }
  };

  /**
   * Explicit company reviewer approval or rejection, separated from Oracle execution and escrow payout.
   *
   * Idempotency & Phase 3 limitation:
   * - Uses an atomic Firestore transaction on `review_decisions/{reportId}` plus an in-flight guard
   *   to prevent duplicate approvals, concurrent race conditions, and repeated researcher stat increments.
   * - Tracks reputation reward status (`not_applicable` | `pending` | `completed` | `failed`) so failed
   *   on-chain transactions can be retried safely without re-awarding completed rewards.
   * - Remaining limitation: `TrustBountyEscrow.sol` does not yet enforce per-reportId on-chain
   *   idempotency for reputation updates; exactly-once on-chain enforcement requires Phase 3 contract changes.
   */
  const reviewSubmission = async (reportId: string, isApproved: boolean, notes: string) => {
    const report = reports.find(r => r.id === reportId);
    if (!report) {
      throw new Error('Report not found');
    }

    if (inFlightReviewsRef.current.has(reportId)) {
      throw new Error(`Review submission for report ${reportId} is already in progress.`);
    }

    inFlightReviewsRef.current.add(reportId);

    try {
      const nowIso = new Date().toISOString();
      // Phase 3: On-chain reputation is updated atomically inside TrustBountyEscrow.releaseEscrow()
      // with fixed contract-enforced scoring policy (never via an arbitrary frontend increment).
      const hasOnChainReputation = false;
      const reviewerId = auth?.currentUser?.uid || wallet.address || 'company-reviewer';
      const reviewerName = 'Company Reviewer';

      let claimResult: { action: 'claimed_decision' | 'retry_reputation'; record: ReviewDecisionRecord };
      try {
        claimResult = await claimReviewDecision({
          reportId,
          bountyId: report.bountyId,
          researcherId: report.researcherId,
          isApproved,
          notes,
          reviewerId,
          reviewerName,
          hasOnChainReputation
        });
      } catch (err) {
        if (!(err instanceof FirestoreNotConfiguredError)) {
          throw err;
        }
        const existing = localReviewDecisionsRef.current[reportId];
        const requestedDecision = isApproved ? 'approved' : 'rejected';

        if (!existing) {
          const initialStatus: ReviewDecisionRecord['reputationRewardStatus'] = isApproved
            ? hasOnChainReputation
              ? 'pending'
              : 'not_applicable'
            : 'not_applicable';
          const record: ReviewDecisionRecord = {
            reportId,
            bountyId: report.bountyId,
            researcherId: report.researcherId,
            decision: requestedDecision,
            notes,
            reviewerId,
            reviewerName,
            decidedAt: nowIso,
            finalized: true,
            reputationRewardStatus: initialStatus,
            reputationUpdatedAt: nowIso,
            statsAwarded: isApproved
          };
          localReviewDecisionsRef.current[reportId] = record;
          claimResult = { action: 'claimed_decision', record };
        } else {
          if (existing.decision !== requestedDecision) {
            throw new Error(
              `Review decision for report ${reportId} is already finalized as "${existing.decision}".`
            );
          }
          if (
            existing.decision === 'rejected' ||
            existing.reputationRewardStatus === 'completed' ||
            existing.reputationRewardStatus === 'not_applicable'
          ) {
            throw new Error(`Review decision for report ${reportId} has already been finalized.`);
          }
          if (existing.reputationRewardStatus === 'pending') {
            throw new Error(`Reputation reward processing is already in progress for report ${reportId}.`);
          }
          const updated: ReviewDecisionRecord = {
            ...existing,
            reputationRewardStatus: 'pending',
            reputationError: '',
            reputationUpdatedAt: nowIso
          };
          localReviewDecisionsRef.current[reportId] = updated;
          claimResult = { action: 'retry_reputation', record: updated };
        }
      }

      const claimedRecord = claimResult.record;
      localReviewDecisionsRef.current[reportId] = claimedRecord;
      setReviewDecisionsByReport(prev => ({ ...prev, [reportId]: claimedRecord }));

      // Reflect the persisted decision in verifications state immediately.
      setVerifications(prev => {
        const nextVerification: Verification = {
          id: `ver-${reportId}`,
          contributionId: reportId,
          verifierId: claimedRecord.reviewerId,
          verifierName: claimedRecord.reviewerName,
          status: claimedRecord.decision === 'approved' ? 'valid' : 'invalid',
          notes: claimedRecord.notes,
          verifiedAt: claimedRecord.decidedAt
        };
        const exists = prev.some(v => v.contributionId === reportId);
        return exists
          ? prev.map(v => (v.contributionId === reportId ? nextVerification : v))
          : [nextVerification, ...prev];
      });

      // Local reviewer statistics are recorded on initial approval; on-chain reputation
      // is awarded atomically when TrustBountyEscrow.releaseEscrow() executes.
      if (claimResult.action === 'claimed_decision' && isApproved) {
        const bounty = bounties.find(b => b.id === report.bountyId);
        setIdentities(prev =>
          prev.map(id => {
            if (id.id === report.researcherId) {
              const rewardAmt = bounty ? bounty.rewardAmount : 5000;
              return {
                ...id,
                trustScore: Math.min(100, id.trustScore + 3),
                verifiedContributionsCount: id.verifiedContributionsCount + 1,
                successfulBountiesCount: id.successfulBountiesCount + 1,
                totalRewardsEarned: id.totalRewardsEarned + rewardAmt
              };
            }
            return id;
          })
        );
      }
    } finally {
      inFlightReviewsRef.current.delete(reportId);
    }
  };

  /**
   * Raises a dispute on-chain or updates dispute registry state.
   */
  const raiseDispute = async (reportId: string, reason: string, evidence: string) => {
    const nowIso = new Date().toISOString();
    const disputeId = `disp-${Date.now().toString().slice(-4)}`;

    const report = reports.find(r => r.id === reportId);
    if (!report) throw new Error('Report not found');
    const bounty = bounties.find(b => b.id === report.bountyId);
    if (!bounty || !/^\d+$/.test(bounty.escrowId)) {
      throw new Error('A confirmed on-chain escrow ID is required before raising a dispute');
    }
    const chainResult = await raiseDisputeOnChain(bounty.escrowId);
    const arbitrationCase = await createArbitrationCase(
      bounty.escrowId,
      generateOnChainIdFromFirestoreId(reportId)
    );

    const newDispute: Dispute = {
      id: disputeId,
      contributionId: reportId,
      disputedBy: currentResearcher.handle,
      reason,
      evidence,
      status: 'open',
      createdAt: nowIso
    };

    setDisputes(prev => [newDispute, ...prev]);

    setVerifications(prev =>
      prev.map(v => (v.contributionId === reportId ? { ...v, status: 'disputed' } : v))
    );

    const blkEvent: BlockchainEvent = {
      id: `${chainResult.txHash}:0`,
      eventType: 'DisputeRaised',
      txHash: chainResult.txHash,
      blockNumber: Number(chainResult.blockNumber),
      timestamp: nowIso,
      actor: chainResult.disputedBy,
      status: 'confirmed',
      source: 'receipt',
      details: `Dispute raised for submission ${reportId}: ${reason}. Arbitration case confirmed in ${arbitrationCase.txHash}.`
    };
    setBlockchainEvents(prev => [blkEvent, ...prev]);
  };

  const releaseEscrow = async (bountyId: string, researcherAddress: string, reportId?: string) => {
    const bounty = bounties.find((item) => item.id === bountyId);
    if (!bounty) throw new Error('Bounty not found');
    if (!/^\d+$/.test(bounty.escrowId)) {
      throw new Error('A confirmed on-chain escrow ID is required before release');
    }

    if (!isValidEvmAddress(researcherAddress)) {
      throw new Error('Researcher does not have a valid registered Ethereum wallet address for payout.');
    }

    if (wallet.address && researcherAddress.trim().toLowerCase() === wallet.address.toLowerCase()) {
      throw new Error('Payout rejected: researcher payout address cannot equal the connected company wallet.');
    }

    const targetReport = reportId
      ? reports.find((item) => item.id === reportId)
      : reports.find((item) => item.bountyId === bountyId && Boolean(item.latestOracleExecution?.attestation));

    if (reportId) {
      const researcher = targetReport ? identities.find((item) => item.id === targetReport.researcherId) : undefined;
      const payoutCheck = validateEscrowPayout({
        report: targetReport,
        bounty,
        researcher,
        candidateAddress: researcherAddress,
        connectedCompanyWallet: wallet.address
      });
      if (!payoutCheck.valid) {
        throw new Error(payoutCheck.error);
      }
    }

    // Never submit a second payout when local state already says it was released.
    if (bounty.escrowStatus === 'released') {
      throw new Error('This bounty is already marked released. Refresh its Firestore record instead of sending another payout.');
    }
    if (bounty.escrowStatus !== 'funded' && bounty.escrowStatus !== 'locked') {
      throw new Error(`Escrow status is '${bounty.escrowStatus || 'unset'}', so a new payout was not submitted. If a release transaction already succeeded, synchronize its confirmed transaction with Firestore first.`);
    }

    const signedAttestation =
      (targetReport
        ? oracleExecutionsByReport[targetReport.id]?.find((exec) => Boolean(exec.attestation))?.attestation
        : undefined) ?? targetReport?.latestOracleExecution?.attestation;

    if (!signedAttestation) {
      throw new Error('A valid EIP-712 Oracle attestation is required before releasing escrow.');
    }
    if (signedAttestation.attestation.escrowId !== bounty.escrowId) {
      throw new Error('Oracle attestation escrowId does not match the bounty escrowId.');
    }
    if (signedAttestation.attestation.researcherAddress.toLowerCase() !== researcherAddress.trim().toLowerCase()) {
      throw new Error('Oracle attestation researcherAddress does not match the payout address.');
    }

    // The on-chain function returns only after a successful receipt, atomic ReputationRegistry update, and EscrowReleased event.
    const result = await releaseEscrowOnChain(signedAttestation);
    const nowIso = new Date().toISOString();

    // Persist first. If this fails, surface the confirmed transaction hash so the
    // database can be repaired without attempting another on-chain payout.
    try {
      await updateBounty(bounty.id, {
        escrowStatus: 'released',
        escrowId: result.escrowId,
        fundingTxHash: bounty.fundingTxHash
      });
    } catch (error) {
      console.error('[releaseEscrow] On-chain release confirmed but Firestore update failed', {
        bountyId: bounty.id,
        escrowId: result.escrowId,
        releaseTxHash: result.txHash,
        error
      });
      throw new Error(`Escrow release succeeded on-chain, but Firestore could not save the released status. Do not retry the payout. Transaction: ${result.txHash}. Database error: ${error instanceof Error ? error.message : String(error)}`);
    }

    setBounties((prev) => prev.map((item) => item.id === bounty.id
      ? { ...item, escrowStatus: 'released', escrowId: result.escrowId }
      : item));
    setEscrows((prev) => {
      const existing = prev.some((item) => item.id === result.escrowId || item.bountyId === bounty.id);
      const releasedEscrow = {
        id: result.escrowId,
        bountyId: bounty.id,
        amount: Number(result.amount) / 1e18,
        currency: 'ETH',
        status: 'released' as const,
        companyAddress: prev.find((item) => item.id === result.escrowId || item.bountyId === bounty.id)?.companyAddress || '',
        escrowContractAddress: import.meta.env.VITE_TRUST_BOUNTY_ESCROW_ADDRESS || '',
        researcherAddress: result.researcher
      };
      return existing
        ? prev.map((item) => item.id === result.escrowId || item.bountyId === bounty.id ? { ...item, ...releasedEscrow } : item)
        : [releasedEscrow, ...prev];
    });
    setBlockchainEvents((prev) => [{
      id: `${result.txHash}:0`,
      eventType: 'EscrowReleased',
      txHash: result.txHash,
      blockNumber: Number(result.blockNumber),
      timestamp: nowIso,
      actor: result.researcher,
      status: 'confirmed',
      source: 'receipt',
      details: `Escrow ${result.escrowId} released to ${result.researcher} for ${result.amount} wei.`
    }, ...(result.reputationNewScore && targetReport ? [{
      id: `${result.txHash}:rep`,
      eventType: 'ReputationUpdated' as const,
      txHash: result.txHash,
      blockNumber: Number(result.blockNumber),
      timestamp: nowIso,
      actor: result.researcher,
      status: 'confirmed' as const,
      source: 'receipt' as const,
      details: `Atomic reputation updated for ${targetReport.researcherId}; score ${result.reputationNewScore}.`
    }] : []), ...prev]);
    if (result.reputationNewScore && targetReport) {
      setReputationEvents((prev) => [{
        id: `${result.txHash}:rep`,
        researcherId: targetReport.researcherId,
        delta: Number(result.reputationIncrement || 3),
        reason: `Escrow released for verified report ${targetReport.id}`,
        timestamp: nowIso,
        txHash: result.txHash,
        source: 'receipt'
      }, ...prev]);
    }
  };

  const openCreateBountyModal = () => {
    setCreateBountyModalOpen(true);
    // Reset form when opening
    setCreateBountyForm({
      title: '',
      organizationId: '',
      organizationName: '',
      organizationTrustScore: 50,
      severity: 'Low' as const,
      rewardAmount: 0,
      rewardCurrency: 'USD',
      scope: [],
      rules: [],
      deadline: '',
      verificationRequirements: [],
      status: 'active' as const,
      escrowId: '',
      escrowStatus: '',
      fundingTxHash: '',
      escrowAmountEth: 0,
      escrowDemoRate: 0,
      description: ''
    });
    setCreateBountyError(null);
  };

  const closeCreateBountyModal = () => {
    setCreateBountyModalOpen(false);
    // Reset form
    setCreateBountyForm({
      title: '',
      organizationId: '',
      organizationName: '',
      organizationTrustScore: 50,
      severity: 'Low' as const,
      rewardAmount: 0,
      rewardCurrency: 'USD',
      scope: [],
      rules: [],
      deadline: '',
      verificationRequirements: [],
      status: 'active' as const,
      escrowId: '',
      escrowStatus: '',
      fundingTxHash: '',
      escrowAmountEth: 0,
      escrowDemoRate: 0,
      description: ''
    });
    setCreateBountyError(null);
  };

  const handleCreateBounty = async (formData: Omit<Bounty, 'id'>) => {
    setCreateBountyLoading(true);
    setCreateBountyError(null);
    try {
      await createBounty(formData);
      // Refetch bounties to get the newly created one
      try {
        const freshBounties = await getBounties();
        setBounties(freshBounties);
      } catch (fetchErr) {
        // Error fetching bounties after creation, but we still created the bounty.
        // We can log the error and keep the current bounties.
        console.error('Failed to refetch bounties after creation:', fetchErr);
      }
      closeCreateBountyModal();
    } catch (err) {
      setCreateBountyError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreateBountyLoading(false);
    }
  };

  const fundEscrow = async (bountyId: string) => {
    const nowIso = new Date().toISOString();
    setFundEscrowLoading(true);
    setFundEscrowError(null);

    let result: {
      txHash: string;
      escrowId: string;
      bountyId: string;
      companyAddress: string;
      amount: string;
      blockNumber: string;
    } | null = null;
    try {
      // Get the bounty to validate
      const bounty = bounties.find(b => b.id === bountyId);
      if (!bounty) {
        throw new Error('Bounty not found');
      }

      // Debug logging for document ID verification
      console.log('[fundEscrow] Attempting to fund bounty with ID:', bounty.id);

      // Check if escrow already funded
      if (bounty.escrowId && bounty.escrowId.trim() !== '') {
        throw new Error('Escrow already funded for this bounty');
      }

      // Bounties are currently denominated in USDC-equivalent display values;
      // the deployed escrow contract receives native Sepolia ETH.
      if (bounty.rewardCurrency !== 'USDC') {
        throw new Error('Only USDC-equivalent display rewards are supported for ETH escrow funding in this demo');
      }

      // Validate reward amount
      if (bounty.rewardAmount <= 0) {
        throw new Error('Invalid reward amount');
      }

      // Validate wallet connection
      if (!wallet.isConnected) {
        throw new Error('Wallet not connected');
      }

      // Validate network
      if (!isWalletOnConfiguredChain()) {
        throw new Error(`Wallet is not on the configured Sepolia network. Please switch to Sepolia.`);
      }

      // Get wallet address
      const walletAddress = getWalletAddress();
      if (!walletAddress) {
        throw new Error('Invalid wallet address');
      }

      // Convert the display value to native Sepolia ETH using the demo rate.
      const ethAmount = parseFloat(usdcToEth(bounty.rewardAmount));
      if (ethAmount <= 0) {
        throw new Error('Invalid ETH amount after conversion');
      }

      // Generate deterministic on-chain ID from Firestore ID
      const onChainBountyId = generateOnChainIdFromFirestoreId(bounty.id);

      // Call the escrow contract
      result = await createEscrowOnChain(onChainBountyId, ethAmount);

      // Update the bounty in Firestore with escrow information
      const updatePayload = {
        escrowId: result!.escrowId,
        escrowStatus: 'funded' as const,
        fundingTxHash: result!.txHash,
        escrowAmountEth: parseFloat(usdcToEth(bounty.rewardAmount)), // Store as ETH amount
        escrowDemoRate: getDemoUsdcPerEth() // Store the demo rate used
      };

      console.log('[fundEscrow] Attempting Firestore update for bounty:', bounty.id, 'with payload:', updatePayload);
      try {
        await updateBounty(bounty.id, updatePayload);
      } catch (error) {
        console.warn('Escrow funding confirmed on-chain but projection sync failed:', error);
      }
      console.log('[fundEscrow] Firestore update completed for bounty:', bounty.id);

      // Update local state optimistically with all persisted values
      setBounties(prev =>
        prev.map(b =>
          b.id === bounty.id
            ? {
                ...b,
                escrowId: result!.escrowId,
                escrowStatus: 'funded',
                fundingTxHash: result!.txHash,
                escrowAmountEth: parseFloat(usdcToEth(bounty.rewardAmount)),
                escrowDemoRate: getDemoUsdcPerEth()
              }
            : b
        )
      );

      setEscrows(prev => {
        const nextEscrow: Escrow = {
          id: result!.escrowId,
          bountyId: bounty.id,
          amount: parseFloat(usdcToEth(bounty.rewardAmount)),
          currency: 'ETH',
          status: 'funded',
          companyAddress: walletAddress,
          escrowContractAddress: import.meta.env.VITE_TRUST_BOUNTY_ESCROW_ADDRESS,
        };
        const existing = prev.some((escrow) => escrow.id === nextEscrow.id || escrow.bountyId === bounty.id);
        return existing
          ? prev.map((escrow) => escrow.bountyId === bounty.id ? { ...escrow, ...nextEscrow } : escrow)
          : [nextEscrow, ...prev];
      });

      setBlockchainEvents(prev => [{
        id: `${result!.txHash}:0`,
        eventType: 'EscrowDeposited',
        txHash: result!.txHash,
        blockNumber: Number(result!.blockNumber),
        timestamp: nowIso,
        actor: result!.companyAddress,
        status: 'confirmed',
        source: 'receipt',
        details: `Escrow ${result!.escrowId} funded for bounty ${result!.bountyId} with ${result!.amount} wei.`
      }, ...prev]);

    } catch (err) {
      let errorMessage = err instanceof Error ? err.message : String(err);
      if (result && result.txHash) {
        errorMessage += ` (Transaction hash: ${result.txHash})`;
      }
      console.error('[fundEscrow] Error updating bounty:', err);
      setFundEscrowError(errorMessage);
    } finally {
      setFundEscrowLoading(false);
    }
  };

  return (
    <TrustContext.Provider
      value={{
        identities,
        bounties,
        reports,
        proofs,
        verifications,
        reputationEvents,
        escrows,
        blockchainEvents,
        disputes,
        sybilRisks,
        currentResearcher,
        connectedWalletAddress: wallet.address,
        oracleExecutionsByReport,
        verifyingReportIds,
        reviewDecisionsByReport,
        submitVulnerability,
        verifySubmission,
        reviewSubmission,
        loadReportExecutions,
        raiseDispute,
        releaseEscrow,
        createBountyModalOpen,
        createBountyForm,
        createBountyLoading,
        createBountyError,
        openCreateBountyModal,
        closeCreateBountyModal,
        handleCreateBounty,
        fundEscrowLoading,
        fundEscrowError,
        fundEscrow
      }}
    >
      {children}
    </TrustContext.Provider>
  );
};

export const useTrust = () => {
  const context = useContext(TrustContext);
  if (!context) {
    throw new Error('useTrust must be used within a TrustProvider');
  }
  return context;
};
