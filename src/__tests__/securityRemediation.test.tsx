import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { TrustProvider, useTrust } from '../store/TrustContext';
import { ExplorerView } from '../components/views/ExplorerView';
import * as firestoreService from '../services/firestoreService';
import * as oracleClient from '../../oracle/sandboxRunner';
import {
  resolveAuthoritativeResearcherWallet,
  validateEscrowPayout
} from '../domain/payoutValidation';
import type { Bounty, Identity, ReviewDecisionRecord, VulnerabilityReport } from '../domain/types';

const COMPANY_WALLET = '0x9999999999999999999999999999999999999999';
const RESEARCHER_WALLET = '0x1234567890123456789012345678901234567890';
const ATTACKER_WALLET = '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef';

const mockReleaseEscrowOnChain = vi.fn();
const mockUpdateReputationOnChain = vi.fn();

vi.mock('../blockchain/useEscrowContract', () => ({
  useEscrowContract: () => ({
    wallet: { isConnected: true, address: COMPANY_WALLET, chainId: 11155111 },
    isWalletOnConfiguredChain: () => true,
    getWalletAddress: () => COMPANY_WALLET,
    createEscrowOnChain: vi.fn(),
    raiseDisputeOnChain: vi.fn(),
    releaseEscrowOnChain: mockReleaseEscrowOnChain,
    updateReputationOnChain: mockUpdateReputationOnChain,
    signTypedDataProof: vi.fn().mockResolvedValue('0xsig'),
    anchorProofOnChain: vi.fn().mockResolvedValue({
      txHash: '0xanchor',
      blockNumber: '123',
      signer: RESEARCHER_WALLET,
      proofHash: '0xhash',
      bountyId: '1'
    })
  })
}));

const sampleBounty: Bounty = {
  id: 'bounty-sec-1',
  title: 'Security Remediation Bounty',
  organizationId: 'org-nexus',
  organizationName: 'Nexus Financial',
  organizationTrustScore: 98,
  severity: 'Critical',
  rewardAmount: 5000,
  rewardCurrency: 'USDC',
  scope: ['Vault.sol'],
  rules: ['No mainnet'],
  deadline: '2026-12-31',
  verificationRequirements: ['PoC'],
  status: 'active',
  ownerUid: 'owner-uid-1',
  escrowId: '1',
  escrowStatus: 'funded',
  fundingTxHash: '0xfund',
  escrowAmountEth: 1,
  escrowDemoRate: 2500,
  description: 'Vault audit'
};

const reportWithWallet: VulnerabilityReport = {
  id: 'rep-sec-1',
  bountyId: 'bounty-sec-1',
  researcherId: 'did:trust:0x71c89a42e12b',
  researcherWalletAddress: RESEARCHER_WALLET,
  title: 'Reentrancy in Vault',
  vulnerabilityType: 'Reentrancy',
  severity: 'Critical',
  description: 'External call before state update',
  reproductionSteps: JSON.stringify({
    schemaVersion: '1.0',
    scenarioId: 'reentrancy-vault-v1',
    params: { poolDepositEth: '2.0', attackerDepositEth: '0.2', reentryCount: 3 }
  }),
  latestOracleExecutionId: 'exec-persisted-1',
  latestOracleExecution: {
    executionId: 'exec-persisted-1',
    reportId: 'rep-sec-1',
    bountyId: 'bounty-sec-1',
    researcherId: 'did:trust:0x71c89a42e12b',
    scenarioId: 'reentrancy-vault-v1',
    schemaVersion: '1.0',
    executionStatus: 'completed',
    verdict: 'reproduced',
    coveragePercentage: 100,
    logs: ['[assert 3/3] drained=true'],
    vulnerabilityCategory: 'Reentrancy Vulnerability',
    executedAt: '2026-12-07T10:00:00Z',
    attestation: {
      domain: {
        name: 'TrustXOracleAttestation',
        version: '1',
        chainId: 11155111,
        verifyingContract: '0x2222222222222222222222222222222222222222'
      },
      attestation: {
        escrowId: '1',
        bountyId: '1',
        reportIdHash: `0x${'1'.repeat(64)}`,
        proofHash: `0x${'2'.repeat(64)}`,
        researcherDidHash: `0x${'3'.repeat(64)}`,
        researcherAddress: RESEARCHER_WALLET,
        verdict: 1,
        nonce: '1001',
        deadline: Math.floor(Date.now() / 1000) + 3600
      },
      researcherDid: 'did:trust:0x71c89a42e12b',
      signature: `0x${'a'.repeat(130)}`,
      signerAddress: '0x3333333333333333333333333333333333333333',
      signedAt: '2026-12-07T10:00:00Z'
    }
  },
  impact: 'Pool drain',
  evidence: 'Trace',
  createdAt: '2026-12-07T09:00:00Z'
};

const reportWithoutWallet: VulnerabilityReport = {
  id: 'rep-no-wallet',
  bountyId: 'bounty-sec-1',
  // Contains 40 hex chars in DID to prove DID parsing is NEVER used as a wallet address.
  researcherId: 'did:trust:0x1111111111111111111111111111111111111111',
  title: 'Missing Wallet Report',
  vulnerabilityType: 'Access Control',
  severity: 'High',
  description: 'Researcher has no registered wallet',
  reproductionSteps: '1. Call adminMint',
  impact: 'Unauthorized mint',
  evidence: 'Trace',
  createdAt: '2026-12-07T09:30:00Z'
};

const reportWithCompanyWallet: VulnerabilityReport = {
  ...reportWithWallet,
  id: 'rep-company-wallet',
  researcherWalletAddress: COMPANY_WALLET,
  title: 'Self-payout Attempt Report'
};

function createInMemoryDecisionStore() {
  const store = new Map<string, ReviewDecisionRecord>();
  const history = new Map<string, string[]>();

  return {
    store,
    history,
    installMocks() {
      vi.spyOn(firestoreService, 'getReviewDecisions').mockImplementation(async () =>
        Array.from(store.values())
      );

      vi.spyOn(firestoreService, 'claimReviewDecision').mockImplementation(async (input) => {
        const nowIso = new Date().toISOString();
        const existing = store.get(input.reportId);
        const requestedDecision = input.isApproved ? 'approved' : 'rejected';

        if (!existing) {
          const initialStatus = input.isApproved
            ? input.hasOnChainReputation
              ? 'pending'
              : 'not_applicable'
            : 'not_applicable';
          const record: ReviewDecisionRecord = {
            reportId: input.reportId,
            bountyId: input.bountyId,
            researcherId: input.researcherId,
            decision: requestedDecision,
            notes: input.notes,
            reviewerId: input.reviewerId,
            reviewerName: input.reviewerName,
            decidedAt: nowIso,
            finalized: true,
            reputationRewardStatus: initialStatus,
            reputationUpdatedAt: nowIso,
            statsAwarded: input.isApproved
          };
          store.set(input.reportId, record);
          history.set(input.reportId, ['decision_recorded']);
          return { action: 'claimed_decision', record };
        }

        if (existing.decision !== requestedDecision) {
          throw new Error(`Review decision for report ${input.reportId} is already finalized as "${existing.decision}".`);
        }
        if (
          existing.decision === 'rejected' ||
          existing.reputationRewardStatus === 'completed' ||
          existing.reputationRewardStatus === 'not_applicable'
        ) {
          throw new Error(`Review decision for report ${input.reportId} has already been finalized.`);
        }
        if (existing.reputationRewardStatus === 'pending') {
          throw new Error(`Reputation reward processing is already in progress for report ${input.reportId}.`);
        }

        const retried: ReviewDecisionRecord = {
          ...existing,
          reputationRewardStatus: 'pending',
          reputationError: '',
          reputationUpdatedAt: nowIso
        };
        store.set(input.reportId, retried);
        history.set(input.reportId, [...(history.get(input.reportId) || []), 'reputation_retried']);
        return { action: 'retry_reputation', record: retried };
      });

      vi.spyOn(firestoreService, 'completeReputationReward').mockImplementation(
        async (reportId, _actorId, receipt) => {
          const existing = store.get(reportId);
          if (!existing) throw new Error('Not found');
          const updated: ReviewDecisionRecord = {
            ...existing,
            reputationRewardStatus: 'completed',
            reputationTxHash: receipt.txHash,
            reputationBlockNumber: receipt.blockNumber,
            reputationIncrement: receipt.increment,
            reputationNewScore: receipt.newScore,
            reputationError: ''
          };
          store.set(reportId, updated);
          history.set(reportId, [...(history.get(reportId) || []), 'reputation_completed']);
          return updated;
        }
      );

      vi.spyOn(firestoreService, 'failReputationReward').mockImplementation(
        async (reportId, _actorId, errorMessage) => {
          const existing = store.get(reportId);
          if (!existing) throw new Error('Not found');
          const updated: ReviewDecisionRecord = {
            ...existing,
            reputationRewardStatus: 'failed',
            reputationError: errorMessage
          };
          store.set(reportId, updated);
          history.set(reportId, [...(history.get(reportId) || []), 'reputation_failed']);
          return updated;
        }
      );
    }
  };
}

const ContextProbe = ({
  onReady
}: {
  onReady: (ctx: ReturnType<typeof useTrust>) => void;
}) => {
  const ctx = useTrust();
  onReady(ctx);
  return null;
};

describe('Phase 2 Security Remediation', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockReleaseEscrowOnChain.mockReset().mockResolvedValue({
      success: true,
      txHash: '0xreleased123',
      escrowId: '1',
      researcher: RESEARCHER_WALLET,
      amount: '1000000000000000000',
      blockNumber: '12345'
    });
    mockUpdateReputationOnChain.mockReset().mockResolvedValue({
      txHash: '0xrep123',
      did: 'did:trust:0x71c89a42e12b',
      increment: '3',
      newScore: '97',
      blockNumber: '12344'
    });

    vi.spyOn(firestoreService, 'getBounties').mockResolvedValue([sampleBounty]);
    vi.spyOn(firestoreService, 'getReports').mockResolvedValue([reportWithWallet]);
    vi.spyOn(firestoreService, 'updateBounty').mockResolvedValue();
    vi.spyOn(oracleClient, 'fetchReportExecutions').mockResolvedValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1. Reviewer cannot modify the researcher payout address in ExplorerView or via validation', async () => {
    const decisions = createInMemoryDecisionStore();
    decisions.installMocks();

    render(
      <TrustProvider>
        <ExplorerView />
      </TrustProvider>
    );

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Reentrancy in Vault' })).toBeTruthy());

    const payoutInput = screen.getByLabelText(/Researcher Payout Wallet Address/i) as HTMLInputElement;
    expect(payoutInput.readOnly).toBe(true);
    expect(payoutInput.value).toBe(RESEARCHER_WALLET);

    // Attempt to override the input value to an attacker address
    fireEvent.change(payoutInput, { target: { value: ATTACKER_WALLET } });

    // Approve & release escrow
    fireEvent.click(screen.getByRole('button', { name: /Approve Contribution/i }));
    const releaseBtn = screen.getByRole('button', { name: /Release Escrow to Researcher/i }) as HTMLButtonElement;
    await waitFor(() => expect(releaseBtn.disabled).toBe(false));

    fireEvent.click(releaseBtn);
    await waitFor(() => {
      expect(mockReleaseEscrowOnChain).toHaveBeenCalledWith(
        expect.objectContaining({
          researcherDid: 'did:trust:0x71c89a42e12b',
          attestation: expect.objectContaining({
            escrowId: '1',
            researcherAddress: RESEARCHER_WALLET,
            verdict: 1
          })
        })
      );
    });
    expect(mockReleaseEscrowOnChain.mock.calls[0][0].attestation.researcherAddress).not.toBe(ATTACKER_WALLET);

    // Direct validation check rejects any mismatched candidate address
    const mismatchResult = validateEscrowPayout({
      report: reportWithWallet,
      bounty: sampleBounty,
      candidateAddress: ATTACKER_WALLET,
      connectedCompanyWallet: COMPANY_WALLET
    });
    expect(mismatchResult.valid).toBe(false);
  });

  it('2. Invalid, missing, DID-derived, or company-matching researcher wallet blocks payout', async () => {
    // Never derive EVM address from DID string
    expect(resolveAuthoritativeResearcherWallet(reportWithoutWallet, undefined)).toBe('');

    const missingWalletCheck = validateEscrowPayout({
      report: reportWithoutWallet,
      bounty: sampleBounty,
      connectedCompanyWallet: COMPANY_WALLET
    });
    expect(missingWalletCheck.valid).toBe(false);

    // Reject if researcher address equals company connected wallet
    const selfPayoutCheck = validateEscrowPayout({
      report: reportWithCompanyWallet,
      bounty: sampleBounty,
      connectedCompanyWallet: COMPANY_WALLET
    });
    expect(selfPayoutCheck.valid).toBe(false);
    if (!selfPayoutCheck.valid) {
      expect(selfPayoutCheck.error).toMatch(/cannot equal the connected company wallet/i);
    }

    // Reject mismatched identity
    const wrongResearcher: Identity = {
      id: 'did:trust:0xother',
      handle: 'other',
      name: 'Other',
      role: 'researcher',
      walletAddress: ATTACKER_WALLET,
      trustScore: 50,
      verifiedContributionsCount: 0,
      successfulBountiesCount: 0,
      totalRewardsEarned: 0,
      acceptanceRate: 0,
      reputationFactors: {
        technicalContributions: 0,
        bountyHistory: 0,
        verificationRate: 0,
        consistency: 0,
        riskSignals: 0
      },
      joinedAt: '2026-01-01T00:00:00Z'
    };
    expect(resolveAuthoritativeResearcherWallet(reportWithWallet, wrongResearcher)).toBe('');

    // UI blocks payout when researcher has no valid wallet
    const decisions = createInMemoryDecisionStore();
    decisions.installMocks();
    vi.spyOn(firestoreService, 'getReports').mockResolvedValue([reportWithoutWallet]);

    render(
      <TrustProvider>
        <ExplorerView />
      </TrustProvider>
    );

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Missing Wallet Report' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Approve Contribution/i }));
    await waitFor(() => expect(screen.getByText(/Persisted Decision:/i)).toBeTruthy());

    const releaseBtn = screen.getByRole('button', { name: /Release Escrow to Researcher/i }) as HTMLButtonElement;
    expect(releaseBtn.disabled).toBe(true);
    expect(screen.getByText(/Payout blocked: researcher has no valid registered Ethereum wallet address/i)).toBeTruthy();
    expect(mockReleaseEscrowOnChain).not.toHaveBeenCalled();
  });

  it('7. Duplicate approval does not award reputation repeatedly and does not accept arbitrary increments', async () => {
    const decisions = createInMemoryDecisionStore();
    decisions.installMocks();

    let latestCtx!: ReturnType<typeof useTrust>;
    render(
      <TrustProvider>
        <ContextProbe onReady={(ctx) => { latestCtx = ctx; }} />
        <ExplorerView />
      </TrustProvider>
    );

    await waitFor(() => expect(latestCtx.reports.length).toBe(1));
    const initialScore = latestCtx.identities[0].trustScore;
    const initialCount = latestCtx.identities[0].verifiedContributionsCount;

    await latestCtx.reviewSubmission('rep-sec-1', true, 'Approved');
    expect(decisions.store.get('rep-sec-1')?.decision).toBe('approved');
    expect(mockUpdateReputationOnChain).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(latestCtx.identities[0].trustScore).toBe(initialScore + 3);
      expect(latestCtx.identities[0].verifiedContributionsCount).toBe(initialCount + 1);
    });

    // Duplicate approval or flipping to reject after completion is rejected without double-incrementing stats
    await expect(latestCtx.reviewSubmission('rep-sec-1', true, 'Duplicate')).rejects.toThrow(/already been finalized/i);
    await expect(latestCtx.reviewSubmission('rep-sec-1', false, 'Flip to reject')).rejects.toThrow(/already finalized/i);
    expect(latestCtx.identities[0].trustScore).toBe(initialScore + 3);
    expect(latestCtx.identities[0].verifiedContributionsCount).toBe(initialCount + 1);
    expect(decisions.history.get('rep-sec-1')).toEqual(['decision_recorded']);
  });

  it('8. Concurrent approval requests cannot create duplicate decisions or atomic escrow releases', async () => {
    const decisions = createInMemoryDecisionStore();
    decisions.installMocks();

    let latestCtx!: ReturnType<typeof useTrust>;
    render(
      <TrustProvider>
        <ContextProbe onReady={(ctx) => { latestCtx = ctx; }} />
      </TrustProvider>
    );

    await waitFor(() => expect(latestCtx.reports.length).toBe(1));

    const p1 = latestCtx.reviewSubmission('rep-sec-1', true, 'First');
    const p2 = latestCtx.reviewSubmission('rep-sec-1', true, 'Concurrent second');
    const results = await Promise.allSettled([p1, p2]);

    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(r => r.status === 'rejected')).toHaveLength(1);
    expect(mockUpdateReputationOnChain).not.toHaveBeenCalled();
  });

  it('9 & 10. Approval status persists across browser refresh while Oracle execution history remains intact', async () => {
    const decisions = createInMemoryDecisionStore();
    decisions.installMocks();

    const { unmount } = render(
      <TrustProvider>
        <ExplorerView />
      </TrustProvider>
    );

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Reentrancy in Vault' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Approve Contribution/i }));
    await waitFor(() => expect(screen.getByText(/Persisted Decision:/i)).toBeTruthy());

    // Simulate browser refresh by unmounting and remounting TrustProvider + ExplorerView
    unmount();

    render(
      <TrustProvider>
        <ExplorerView />
      </TrustProvider>
    );

    await waitFor(() => {
      expect(screen.getByText(/Persisted Decision:/i)).toBeTruthy();
      expect(screen.getByText(/Approved; payout ready/i)).toBeTruthy();
      expect(screen.getByText(/Reputation reward:/i)).toBeTruthy();
      // Oracle execution history remains intact
      expect(screen.getByText('exec-persisted-1')).toBeTruthy();
      expect(screen.getByText(/Vulnerability reproduced \(100%\)/i)).toBeTruthy();
    });

    const approveBtn = screen.getByRole('button', { name: /Approve Contribution/i }) as HTMLButtonElement;
    const rejectBtn = screen.getByRole('button', { name: /Reject Contribution/i }) as HTMLButtonElement;
    const releaseBtn = screen.getByRole('button', { name: /Release Escrow to Researcher/i }) as HTMLButtonElement;

    expect(approveBtn.disabled).toBe(true);
    expect(rejectBtn.disabled).toBe(true);
    expect(releaseBtn.disabled).toBe(false);
  });
});
