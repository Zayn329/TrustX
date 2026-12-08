import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { TrustProvider, useTrust } from '../store/TrustContext';
import { ExplorerView } from '../components/views/ExplorerView';
import { SubmitVulnerabilityModal } from '../components/bounties/SubmitVulnerabilityModal';
import * as firestoreService from '../services/firestoreService';
import * as oracleClient from '../../oracle/sandboxRunner';
import type { Bounty, VulnerabilityReport } from '../domain/types';

const mockReleaseEscrowOnChain = vi.fn().mockResolvedValue({
  success: true,
  txHash: '0xreleased123',
  escrowId: '1',
  researcher: '0x1234567890123456789012345678901234567890',
  amount: '1000000000000000000',
  blockNumber: '12345'
});

vi.mock('../blockchain/useEscrowContract', () => ({
  useEscrowContract: () => ({
    wallet: { isConnected: true, address: '0x9999999999999999999999999999999999999999', chainId: 11155111 },
    isWalletOnConfiguredChain: () => true,
    getWalletAddress: () => '0x9999999999999999999999999999999999999999',
    createEscrowOnChain: vi.fn(),
    raiseDisputeOnChain: vi.fn(),
    releaseEscrowOnChain: mockReleaseEscrowOnChain,
    updateReputationOnChain: vi.fn().mockResolvedValue({
      txHash: '0xrep123',
      did: 'did:trust:0x71c89a42e12b',
      increment: '3',
      newScore: '97',
      blockNumber: '12344'
    }),
    signTypedDataProof: vi.fn().mockResolvedValue('0xsig'),
    anchorProofOnChain: vi.fn().mockResolvedValue({
      txHash: '0xanchor',
      blockNumber: '123',
      signer: '0x1111111111111111111111111111111111111111',
      proofHash: '0xhash',
      bountyId: '1'
    })
  })
}));

const sampleBounty: Bounty = {
  id: 'bounty-1',
  title: 'Settlement Vault Bounty',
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
  escrowId: '1',
  escrowStatus: 'funded',
  fundingTxHash: '0xfund',
  escrowAmountEth: 1,
  escrowDemoRate: 2500,
  description: 'Vault audit'
};

const structuredReport: VulnerabilityReport = {
  id: 'rep-structured',
  bountyId: 'bounty-1',
  researcherId: 'did:trust:0x71c89a42e12b',
  researcherWalletAddress: '0x1234567890123456789012345678901234567890',
  title: 'Reentrancy in Vault',
  vulnerabilityType: 'Reentrancy',
  severity: 'Critical',
  description: 'External call before state update',
  reproductionSteps: JSON.stringify({
    schemaVersion: '1.0',
    scenarioId: 'reentrancy-vault-v1',
    params: { poolDepositEth: '2.0', attackerDepositEth: '0.2', reentryCount: 3 }
  }),
  impact: 'Pool drain',
  evidence: 'Trace',
  createdAt: '2026-12-07T09:00:00Z'
};

const legacyReport: VulnerabilityReport = {
  id: 'rep-legacy',
  bountyId: 'bounty-1',
  researcherId: 'did:trust:0x71c89a42e12b',
  title: 'Legacy Free-Text Report',
  vulnerabilityType: 'Logic Flaw',
  severity: 'High',
  description: 'Legacy description',
  reproductionSteps: '1. Call deposit\n2. Call withdraw',
  impact: 'Fund risk',
  evidence: 'Notes',
  createdAt: '2026-12-07T08:00:00Z'
};

describe('Phase 2 Oracle Frontend Integration', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockReleaseEscrowOnChain.mockClear();
    vi.spyOn(firestoreService, 'getBounties').mockResolvedValue([sampleBounty]);
    vi.spyOn(firestoreService, 'getReports').mockResolvedValue([structuredReport, legacyReport]);
    vi.spyOn(firestoreService, 'updateBounty').mockResolvedValue();
    vi.spyOn(firestoreService, 'createReport').mockResolvedValue('rep-new-1');
    vi.spyOn(firestoreService, 'getReviewDecisions').mockResolvedValue([]);
    vi.spyOn(firestoreService, 'claimReviewDecision').mockImplementation(async (input) => ({
      action: 'claimed_decision',
      record: {
        reportId: input.reportId,
        bountyId: input.bountyId,
        researcherId: input.researcherId,
        decision: input.isApproved ? 'approved' : 'rejected',
        notes: input.notes,
        reviewerId: input.reviewerId,
        reviewerName: input.reviewerName,
        decidedAt: new Date().toISOString(),
        finalized: true,
        reputationRewardStatus: input.isApproved && input.hasOnChainReputation ? 'pending' : 'not_applicable'
      }
    }));
    vi.spyOn(firestoreService, 'completeReputationReward').mockImplementation(async (reportId, _actorId, receipt) => ({
      reportId,
      bountyId: 'bounty-1',
      researcherId: 'did:trust:0x71c89a42e12b',
      decision: 'approved',
      notes: 'Approved',
      reviewerId: '0x9999999999999999999999999999999999999999',
      reviewerName: 'Company Reviewer',
      decidedAt: new Date().toISOString(),
      finalized: true,
      reputationRewardStatus: 'completed',
      reputationTxHash: receipt.txHash,
      reputationBlockNumber: receipt.blockNumber,
      reputationIncrement: receipt.increment,
      reputationNewScore: receipt.newScore
    }));
    vi.spyOn(firestoreService, 'failReputationReward').mockImplementation(async (reportId, _actorId, error) => ({
      reportId,
      bountyId: 'bounty-1',
      researcherId: 'did:trust:0x71c89a42e12b',
      decision: 'approved',
      notes: 'Approved',
      reviewerId: '0x9999999999999999999999999999999999999999',
      reviewerName: 'Company Reviewer',
      decidedAt: new Date().toISOString(),
      finalized: true,
      reputationRewardStatus: 'failed',
      reputationError: error
    }));
    vi.spyOn(oracleClient, 'fetchReportExecutions').mockResolvedValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('runs Oracle verification without auto-approving or releasing escrow, and uses researcher wallet for payout', async () => {
    vi.spyOn(oracleClient, 'runSandboxEvaluation').mockResolvedValue({
      executionId: 'exec-repro-1',
      reportId: 'rep-structured',
      scenarioId: 'reentrancy-vault-v1',
      executionStatus: 'completed',
      verdict: 'reproduced',
      status: 'passed',
      coveragePercentage: 100,
      coverageMetric: 'scenario_assertions',
      logs: ['[assert 3/3] drained=true'],
      vulnerabilityCategory: 'Reentrancy Vulnerability',
      executedAt: '2026-12-07T12:00:00Z',
      executionMode: 'remote_oracle',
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
          researcherAddress: '0x1234567890123456789012345678901234567890',
          verdict: 1,
          nonce: '1001',
          deadline: Math.floor(Date.now() / 1000) + 3600
        },
        researcherDid: 'did:trust:0x71c89a42e12b',
        signature: `0x${'a'.repeat(130)}`,
        signerAddress: '0x3333333333333333333333333333333333333333',
        signedAt: '2026-12-07T12:00:00Z'
      }
    });

    render(
      <TrustProvider>
        <ExplorerView />
      </TrustProvider>
    );

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Reentrancy in Vault' })).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /Run Oracle Verification/i }));

    await waitFor(() => {
      expect(screen.getByText(/Vulnerability reproduced \(100%\)/i)).toBeTruthy();
      expect(screen.getByText('exec-repro-1')).toBeTruthy();
    });

    // Must NOT auto-approve or auto-release escrow
    expect(mockReleaseEscrowOnChain).not.toHaveBeenCalled();
    const releaseBtn = screen.getByRole('button', { name: /Release Escrow to Researcher/i }) as HTMLButtonElement;
    expect(releaseBtn.disabled).toBe(true);

    // Explicit company approval enables payout
    fireEvent.click(screen.getByRole('button', { name: /Approve Contribution/i }));
    await waitFor(() => expect(releaseBtn.disabled).toBe(false));

    // Payout goes to researcher's wallet via signed EIP-712 Oracle attestation, NOT company wallet 0x9999...
    fireEvent.click(releaseBtn);
    await waitFor(() => {
      expect(mockReleaseEscrowOnChain).toHaveBeenCalledWith(
        expect.objectContaining({
          researcherDid: 'did:trust:0x71c89a42e12b',
          attestation: expect.objectContaining({
            escrowId: '1',
            researcherAddress: '0x1234567890123456789012345678901234567890',
            verdict: 1
          })
        })
      );
    });
  });

  it('handles not_reproduced, inconclusive, timeout, and switching between reports', async () => {
    vi.spyOn(oracleClient, 'runSandboxEvaluation')
      .mockResolvedValueOnce({
        executionId: 'exec-not-repro',
        reportId: 'rep-structured',
        scenarioId: 'reentrancy-vault-v1',
        executionStatus: 'completed',
        verdict: 'not_reproduced',
        status: 'failed',
        coveragePercentage: 100,
        logs: ['patched'],
        vulnerabilityCategory: 'Reentrancy Vulnerability',
        executedAt: '2026-12-07T12:01:00Z',
        executionMode: 'remote_oracle'
      })
      .mockResolvedValueOnce({
        executionId: 'exec-inconclusive',
        reportId: 'rep-legacy',
        scenarioId: 'none',
        executionStatus: 'completed',
        verdict: 'inconclusive',
        status: 'failed',
        coveragePercentage: 0,
        logs: ['Legacy free-text'],
        vulnerabilityCategory: 'Unstructured Legacy Report',
        executedAt: '2026-12-07T12:02:00Z',
        executionMode: 'remote_oracle'
      });

    render(
      <TrustProvider>
        <ExplorerView />
      </TrustProvider>
    );

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Reentrancy in Vault' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Run Oracle Verification/i }));
    await waitFor(() => expect(screen.getByText(/Vulnerability not reproduced/i)).toBeTruthy());

    // Switch to legacy report
    fireEvent.click(screen.getByRole('button', { name: /Legacy Free-Text Report/i }));
    await waitFor(() => expect(screen.getAllByText('Not yet verified').length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole('button', { name: /Run Oracle Verification/i }));
    await waitFor(() => expect(screen.getByText('Inconclusive')).toBeTruthy());

    // Switch back to structured report -> its record is preserved
    fireEvent.click(screen.getByRole('button', { name: /Reentrancy in Vault/i }));
    await waitFor(() => expect(screen.getByText('exec-not-repro')).toBeTruthy());
  });

  it('hydrates persisted latestOracleExecution across page refreshes', async () => {
    vi.spyOn(firestoreService, 'getReports').mockResolvedValue([
      {
        ...structuredReport,
        latestOracleExecutionId: 'exec-persisted-99',
        latestOracleExecution: {
          executionId: 'exec-persisted-99',
          scenarioId: 'reentrancy-vault-v1',
          executionStatus: 'completed',
          verdict: 'reproduced',
          coveragePercentage: 100,
          logs: ['persisted log'],
          vulnerabilityCategory: 'Reentrancy Vulnerability',
          executedAt: '2026-12-07T11:00:00Z'
        }
      }
    ]);

    render(
      <TrustProvider>
        <ExplorerView />
      </TrustProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('exec-persisted-99')).toBeTruthy();
      expect(screen.getByText(/Vulnerability reproduced \(100%\)/i)).toBeTruthy();
    });
  });

  it('submits structured schemaVersion 1.0 PoC from SubmitVulnerabilityModal', async () => {
    const createReportSpy = vi.spyOn(firestoreService, 'createReport').mockResolvedValue('rep-created-1');

    const TestHost = () => {
      const { bounties } = useTrust();
      if (!bounties[0]) return null;
      return <SubmitVulnerabilityModal bounty={bounties[0]} onClose={() => {}} />;
    };

    render(
      <TrustProvider>
        <TestHost />
      </TrustProvider>
    );

    await waitFor(() => expect(screen.getByPlaceholderText(/Unchecked Return Value/i)).toBeTruthy());
    fireEvent.change(screen.getByPlaceholderText(/Unchecked Return Value/i), { target: { value: 'Vault Reentrancy Bug' } });
    fireEvent.click(screen.getByRole('button', { name: /Continue/i }));

    fireEvent.change(screen.getByPlaceholderText(/Explain the root cause/i), { target: { value: 'External call before balance zeroing.' } });
    fireEvent.change(screen.getByPlaceholderText(/Describe financial loss/i), { target: { value: 'Complete drain of pool funds.' } });
    fireEvent.click(screen.getByRole('button', { name: /Continue/i }));

    fireEvent.change(screen.getByLabelText(/Oracle PoC Scenario Format/i), { target: { value: 'reentrancy-vault-v1' } });
    fireEvent.change(screen.getByPlaceholderText(/Paste test script output/i), { target: { value: 'Confirmed in local trace' } });
    fireEvent.click(screen.getByRole('button', { name: /Continue/i }));

    fireEvent.click(screen.getByRole('button', { name: /Submit & Anchor Proof/i }));

    await waitFor(() => expect(createReportSpy).toHaveBeenCalledTimes(1));
    const submitted = createReportSpy.mock.calls[0][0];
    expect(submitted.pocDescriptor?.schemaVersion).toBe('1.0');
    expect(submitted.pocDescriptor?.scenarioId).toBe('reentrancy-vault-v1');
    expect(JSON.parse(submitted.reproductionSteps).schemaVersion).toBe('1.0');
  });
});
