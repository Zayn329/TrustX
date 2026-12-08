import React, { useState, useRef, useEffect } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  ShieldCheck,
  UserRound,
  Wallet,
  XCircle
} from 'lucide-react';
import { useTrust } from '../../store/TrustContext';
import {
  isValidEvmAddress,
  resolveAuthoritativeResearcherWallet,
  validateEscrowPayout
} from '../../domain/payoutValidation';
import { ProofCard } from '../ui/ProofCard';
import { OracleVerificationBadge } from '../ui/OracleVerificationBadge';
import { VerificationTimeline, TimelineStage } from '../ui/VerificationTimeline';

export const ExplorerView: React.FC = () => {
  const {
    reports,
    proofs,
    verifications,
    identities,
    bounties,
    escrows,
    connectedWalletAddress,
    oracleExecutionsByReport,
    verifyingReportIds,
    reviewDecisionsByReport,
    verifySubmission,
    reviewSubmission,
    loadReportExecutions,
    releaseEscrow
  } = useTrust();

  const [selectedReportId, setSelectedReportId] = useState<string>(reports[0]?.id || '');
  const [copiedCode, setCopiedCode] = useState(false);
  const [isPayloadExpanded, setIsPayloadExpanded] = useState(false);
  const [oracleError, setOracleError] = useState<string | null>(null);
  const [reviewNotes, setReviewNotes] = useState('');
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewMessage, setReviewMessage] = useState<string | null>(null);
  const [isReviewing, setIsReviewing] = useState(false);
  const [isReleasing, setIsReleasing] = useState(false);
  const [payoutError, setPayoutError] = useState<string | null>(null);
  const [payoutMessage, setPayoutMessage] = useState<string | null>(null);
  const detailPanelRef = useRef<HTMLDivElement>(null);

  const activeReport = reports.find(r => r.id === selectedReportId) || reports[0];
  const activeProof = proofs.find(p => p.contributionId === activeReport?.id);
  const activeVerification = verifications.find(v => v.contributionId === activeReport?.id);
  const activeReviewDecision = activeReport ? reviewDecisionsByReport[activeReport.id] : undefined;
  const activeResearcher = identities.find(i => i.id === activeReport?.researcherId);
  const authoritativePayoutAddress = resolveAuthoritativeResearcherWallet(activeReport, activeResearcher);
  const activeBounty = bounties.find(b => b.id === activeReport?.bountyId);
  const activeEscrow = activeBounty
    ? escrows.find(e => e.id === activeBounty.escrowId || e.bountyId === activeBounty.id)
    : undefined;

  const executionsForReport = activeReport ? oracleExecutionsByReport[activeReport.id] || [] : [];
  const latestExecution = executionsForReport[0] || (activeReport?.latestOracleExecution
    ? {
        ...activeReport.latestOracleExecution,
        status:
          activeReport.latestOracleExecution.executionStatus === 'completed' &&
          activeReport.latestOracleExecution.verdict === 'reproduced'
            ? ('passed' as const)
            : ('failed' as const),
        executionMode: 'remote_oracle' as const
      }
    : null);
  const isOracleRunning = Boolean(activeReport && verifyingReportIds[activeReport.id]);

  useEffect(() => {
    if (!activeReport) return;
    setOracleError(null);
    setReviewError(null);
    setReviewMessage(null);
    setPayoutError(null);
    setPayoutMessage(null);
    void loadReportExecutions(activeReport.id);
  }, [activeReport?.id]);

  const handleSelectReport = (id: string) => {
    setSelectedReportId(id);
    if (window.innerWidth < 1024 && detailPanelRef.current) {
      detailPanelRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  };

  const handleCopyPayload = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2000);
  };

  const handleRunOracleVerification = async () => {
    if (!activeReport) return;
    setOracleError(null);
    try {
      await verifySubmission(activeReport.id);
    } catch (error) {
      setOracleError(error instanceof Error ? error.message : String(error));
    }
  };

  const handleCompanyDecision = async (isApproved: boolean) => {
    if (!activeReport) return;
    setIsReviewing(true);
    setReviewError(null);
    setReviewMessage(null);
    try {
      await reviewSubmission(
        activeReport.id,
        isApproved,
        reviewNotes.trim() || (isApproved ? 'Approved by company reviewer.' : 'Rejected by company reviewer.')
      );
      setReviewMessage(isApproved ? 'Contribution approved by company reviewer.' : 'Contribution rejected by company reviewer.');
    } catch (error) {
      setReviewError(error instanceof Error ? error.message : String(error));
    } finally {
      setIsReviewing(false);
    }
  };

  const handleReleaseEscrow = async () => {
    if (!activeBounty || !activeReport) {
      setPayoutError('The bounty or report record could not be found.');
      return;
    }
    if (activeVerification?.status !== 'valid') {
      setPayoutError('Company reviewer approval is required before releasing escrow.');
      return;
    }

    const payoutCheck = validateEscrowPayout({
      report: activeReport,
      bounty: activeBounty,
      researcher: activeResearcher,
      candidateAddress: authoritativePayoutAddress,
      connectedCompanyWallet: connectedWalletAddress
    });
    if (!payoutCheck.valid) {
      setPayoutError(payoutCheck.error);
      return;
    }

    setIsReleasing(true);
    setPayoutError(null);
    setPayoutMessage(null);
    try {
      await releaseEscrow(activeBounty.id, payoutCheck.address, activeReport.id);
      setPayoutMessage(`Escrow released to researcher wallet ${payoutCheck.address}.`);
    } catch (error) {
      setPayoutError(error instanceof Error ? error.message : String(error));
    } finally {
      setIsReleasing(false);
    }
  };

  if (!activeReport) {
    return (
      <div className="tx-surface rounded-2xl p-10 text-center text-sm text-slate-400">
        No contributions are available yet.
      </div>
    );
  }

  const escrowIsReleased = activeBounty?.escrowStatus === 'released' || activeEscrow?.status === 'released';
  const lifecycleStage: TimelineStage = escrowIsReleased
    ? 'escrow_released'
    : activeVerification?.status === 'valid'
      ? 'validated'
      : activeVerification?.status === 'pending' || activeVerification?.status === 'invalid' || Boolean(latestExecution) || Boolean(activeProof)
        ? 'technical_verification'
        : 'submitted';
  const lifecycleStatusLabel = escrowIsReleased
    ? 'Escrow released'
    : activeVerification?.status === 'valid'
      ? 'Verified · payout pending'
      : activeVerification?.status === 'invalid'
        ? 'Rejected by reviewer'
        : activeVerification?.status === 'disputed'
          ? 'Disputed'
          : 'Pending review';

  return (
    <div className="space-y-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <button
            onClick={() => { window.location.hash = '#dashboard'; }}
            className="mb-5 inline-flex items-center gap-2 text-xs font-semibold text-slate-500 hover:text-slate-200"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back to workspace
          </button>
          <div className="tx-kicker text-blue-300/80">Trust investigation / evidence center</div>
          <h1 className="tx-page-title mt-3">Contribution audit explorer</h1>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-400">
            Follow who acted, what they contributed, what proves it, and what happened after verification.
          </p>
        </div>
        <span className="status-pill status-success">
          <ShieldCheck className="mr-1.5 h-3.5 w-3.5" /> Evidence register
        </span>
      </header>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
        <aside className="tx-surface h-fit rounded-2xl p-4 lg:sticky lg:top-28">
          <div className="flex items-center justify-between px-1">
            <div className="tx-kicker">Contributions</div>
            <span className="font-mono text-[10px] text-slate-600">{reports.length} total</span>
          </div>
          <div className="mt-4 space-y-2">
            {reports.map(rep => {
              const ver = verifications.find(v => v.contributionId === rep.id);
              const repBounty = bounties.find(b => b.id === rep.bountyId);
              const repEscrow = repBounty
                ? escrows.find(e => e.id === repBounty.escrowId || e.bountyId === repBounty.id)
                : undefined;
              const repEscrowReleased = repBounty?.escrowStatus === 'released' || repEscrow?.status === 'released';
              const reportStatus = repEscrowReleased ? 'Escrow released' : ver?.status || 'Pending review';
              const isSelected = rep.id === activeReport.id;
              return (
                <button
                  key={rep.id}
                  onClick={() => handleSelectReport(rep.id)}
                  className={`w-full rounded-xl border p-3.5 text-left transition ${
                    isSelected
                      ? 'border-blue-300/30 bg-blue-400/10'
                      : 'border-slate-700/40 bg-slate-950/35 hover:border-slate-500/60 hover:bg-slate-800/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] font-semibold text-blue-200">{rep.id}</span>
                    <span
                      className={`status-pill ${
                        repEscrowReleased || ver?.status === 'valid'
                          ? 'status-success'
                          : ver?.status === 'pending' || !ver
                            ? 'status-warning'
                            : 'status-critical'
                      }`}
                    >
                      {reportStatus}
                    </span>
                  </div>
                  <div className="mt-3 line-clamp-2 text-xs font-medium leading-5 text-slate-200">{rep.title}</div>
                </button>
              );
            })}
          </div>
        </aside>

        <main ref={detailPanelRef} className="min-w-0 space-y-5">
          <section className="tx-surface-raised rounded-2xl p-6 sm:p-8">
            <div className="flex flex-col gap-6 lg:flex-row lg:items-start lg:justify-between">
              <div className="min-w-0">
                <div className="tx-kicker">Selected contribution / {activeReport.id}</div>
                <h2 className="mt-3 max-w-3xl text-2xl font-semibold tracking-[-0.04em] text-white sm:text-3xl">
                  {activeReport.title}
                </h2>
                <div className="mt-4 flex flex-wrap items-center gap-3 text-xs text-slate-400">
                  <span className="inline-flex items-center gap-1.5">
                    <UserRound className="h-3.5 w-3.5 text-blue-300" /> {activeResearcher?.name || 'Researcher'}
                  </span>
                  <span className="font-mono text-slate-600">{activeResearcher?.id || activeReport.researcherId}</span>
                </div>
              </div>
              <div className="flex shrink-0 flex-col items-start gap-2 lg:items-end">
                <span
                  className={`status-pill ${
                    escrowIsReleased || activeVerification?.status === 'valid'
                      ? 'status-success'
                      : activeVerification?.status === 'pending' || !activeVerification
                        ? 'status-warning'
                        : 'status-critical'
                  }`}
                >
                  {lifecycleStatusLabel}
                </span>
                <span className="text-xs text-slate-500">{activeProof ? 'Proof available' : 'Proof generating'}</span>
              </div>
            </div>
            <div className="mt-8 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-slate-700/40 bg-slate-700/40 sm:grid-cols-4">
              <div className="bg-slate-950/65 p-4">
                <div className="tx-kicker">Severity</div>
                <div className="mt-2 text-sm font-semibold text-rose-200">{activeReport.severity}</div>
              </div>
              <div className="bg-slate-950/65 p-4">
                <div className="tx-kicker">Proof state</div>
                <div className="mt-2 text-sm font-semibold text-emerald-300">
                  {activeProof?.proofStatus === 'anchored_on_chain' ? 'Anchored' : 'Generated'}
                </div>
              </div>
              <div className="bg-slate-950/65 p-4">
                <div className="tx-kicker">Oracle Verdict</div>
                <div className="mt-2 truncate text-sm font-semibold text-slate-200">
                  {latestExecution ? latestExecution.verdict : 'Not yet verified'}
                </div>
              </div>
              <div className="bg-slate-950/65 p-4">
                <div className="tx-kicker">Outcome</div>
                <div className="mt-2 text-sm font-semibold text-cyan-200">
                  {escrowIsReleased ? 'Escrow released' : activeVerification?.status === 'valid' ? 'Approved; payout ready' : 'Under review'}
                </div>
              </div>
            </div>
          </section>

          <VerificationTimeline currentStage={lifecycleStage} statusLabel={lifecycleStatusLabel} />

          {/* 1. Oracle Technical Verification */}
          <section className="tx-surface rounded-2xl p-6 sm:p-7 space-y-4">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <div className="tx-kicker">Step 1 · Oracle Technical Verification</div>
                <h3 className="mt-2 text-lg font-semibold text-white">Run isolated PoC scenario verification</h3>
                <p className="mt-1 text-sm text-slate-400">
                  A reproduced predefined test provides technical evidence only—it does not automatically accept the bounty report or release escrow.
                </p>
              </div>
              <button
                type="button"
                onClick={handleRunOracleVerification}
                disabled={isOracleRunning}
                className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Cpu className="h-4 w-4" />
                {isOracleRunning ? 'Running Oracle…' : 'Run Oracle Verification'}
              </button>
            </div>

            <OracleVerificationBadge
              result={latestExecution}
              isRunning={isOracleRunning}
              errorMessage={oracleError}
            />

            {executionsForReport.length > 1 && (
              <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-4 space-y-2">
                <div className="text-xs font-semibold text-slate-300">
                  Previous Oracle executions ({executionsForReport.length - 1})
                </div>
                <div className="space-y-1.5">
                  {executionsForReport.slice(1).map(prevExec => (
                    <div
                      key={prevExec.executionId}
                      className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400 border-t border-slate-800/70 pt-1.5"
                    >
                      <span>{prevExec.executionId}</span>
                      <span>{prevExec.scenarioId || 'legacy'}</span>
                      <span>{prevExec.executionStatus} / {prevExec.verdict}</span>
                      <span>{prevExec.executedAt}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* 2. Company Reviewer Approval / Rejection */}
          {activeVerification?.status !== 'disputed' && (() => {
            const isDecisionFinalized =
              activeVerification?.status === 'valid' ||
              activeVerification?.status === 'invalid' ||
              Boolean(activeReviewDecision?.finalized);
            const canRetryFailedReputation =
              activeReviewDecision?.decision === 'approved' &&
              activeReviewDecision?.reputationRewardStatus === 'failed';

            return (
              <section className="tx-surface rounded-2xl p-6 sm:p-7 space-y-4">
                <div>
                  <div className="tx-kicker">Step 2 · Company Reviewer Decision</div>
                  <h3 className="mt-2 text-lg font-semibold text-white">Approve or reject contribution</h3>
                  <p className="mt-1 text-sm text-slate-400">
                    Reviewer approval updates researcher reputation and marks the contribution eligible for payout. Escrow release remains a separate action.
                  </p>
                </div>

                {isDecisionFinalized && (
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-xs text-slate-300 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-white">
                        Persisted Decision:{' '}
                        <span className={activeVerification?.status === 'valid' ? 'text-emerald-300' : 'text-rose-300'}>
                          {activeVerification?.status === 'valid' ? 'Approved' : 'Rejected'}
                        </span>
                      </span>
                      {activeReviewDecision && (
                        <span className="font-mono text-[11px] text-slate-400">
                          Reputation reward: {activeReviewDecision.reputationRewardStatus}
                        </span>
                      )}
                    </div>
                    {activeVerification?.notes && (
                      <p className="text-slate-400">Notes: {activeVerification.notes}</p>
                    )}
                    {activeReviewDecision?.reputationTxHash && (
                      <p className="font-mono text-[11px] text-emerald-300/90">
                        Reputation tx: {activeReviewDecision.reputationTxHash}
                      </p>
                    )}
                    {activeReviewDecision?.reputationError && (
                      <p className="text-rose-300">
                        Reputation error: {activeReviewDecision.reputationError}
                      </p>
                    )}
                  </div>
                )}

                {!isDecisionFinalized && (
                  <textarea
                    rows={2}
                    value={reviewNotes}
                    onChange={e => setReviewNotes(e.target.value)}
                    placeholder="Optional reviewer notes..."
                    className="w-full rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-2 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
                  />
                )}

                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={() => handleCompanyDecision(true)}
                    disabled={isReviewing || isOracleRunning || (isDecisionFinalized && !canRetryFailedReputation)}
                    className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    {canRetryFailedReputation ? 'Retry Reputation Reward' : 'Approve Contribution'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCompanyDecision(false)}
                    disabled={isReviewing || isOracleRunning || isDecisionFinalized}
                    className="inline-flex items-center gap-2 rounded-lg bg-rose-600/80 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <XCircle className="h-4 w-4" />
                    Reject Contribution
                  </button>
                </div>
                {reviewError && <p role="alert" className="rounded-lg border border-rose-400/20 bg-rose-400/10 p-3 text-sm text-rose-200">{reviewError}</p>}
                {reviewMessage && <p role="status" className="rounded-lg border border-emerald-400/20 bg-emerald-400/10 p-3 text-sm text-emerald-200">{reviewMessage}</p>}
              </section>
            );
          })()}

          {/* 3. Authorized Escrow Payout */}
          {escrowIsReleased ? (
            <section className="tx-surface rounded-2xl border border-emerald-400/20 p-6 sm:p-7">
              <div className="tx-kicker text-emerald-300">Escrow status</div>
              <h3 className="mt-2 text-lg font-semibold text-white">This bounty's escrow has already been released</h3>
              <p className="mt-1 text-sm text-slate-400">
                All reports linked to this bounty share the same escrow. The payout cannot be sent again for another report under the same bounty.
              </p>
            </section>
          ) : (
            activeBounty && activeVerification?.status !== 'disputed' && (
              <section className="tx-surface rounded-2xl p-6 sm:p-7 space-y-4">
                <div>
                  <div className="tx-kicker">Step 3 · Authorized Escrow Payout</div>
                  <h3 className="mt-2 text-lg font-semibold text-white">Release escrow to researcher wallet</h3>
                  <p className="mt-1 text-sm text-slate-400">
                    Payout is locked to the researcher&apos;s verified wallet address and requires explicit company approval plus a valid EIP-712 Oracle attestation verified on-chain by <code className="text-slate-300">TrustBountyEscrow</code>.
                  </p>
                </div>
                <div className="flex flex-col sm:flex-row gap-3">
                  <div className="flex-1">
                    <label htmlFor="researcher-payout-address" className="block text-xs font-semibold text-slate-300 mb-1">
                      Researcher Payout Wallet Address (Locked)
                    </label>
                    <input
                      id="researcher-payout-address"
                      type="text"
                      value={authoritativePayoutAddress}
                      readOnly
                      aria-readonly="true"
                      placeholder="No valid researcher wallet registered"
                      className="w-full cursor-not-allowed rounded-lg border border-slate-800 bg-slate-950/50 px-3 py-2 font-mono text-xs text-slate-300 focus:outline-none"
                    />
                  </div>
                  <div className="flex items-end">
                    <button
                      type="button"
                      onClick={handleReleaseEscrow}
                      disabled={
                        isReleasing ||
                        activeVerification?.status !== 'valid' ||
                        !isValidEvmAddress(authoritativePayoutAddress)
                      }
                      className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Wallet className="h-4 w-4" />
                      {isReleasing ? 'Releasing escrow…' : 'Release Escrow to Researcher'}
                    </button>
                  </div>
                </div>
                {!isValidEvmAddress(authoritativePayoutAddress) && (
                  <p role="alert" className="rounded-lg border border-amber-400/20 bg-amber-400/10 p-3 text-xs text-amber-200">
                    Payout blocked: researcher has no valid registered Ethereum wallet address.
                  </p>
                )}
                {payoutError && <p role="alert" className="rounded-lg border border-rose-400/20 bg-rose-400/10 p-3 text-sm text-rose-200">{payoutError}</p>}
                {payoutMessage && <p role="status" className="rounded-lg border border-emerald-400/20 bg-emerald-400/10 p-3 text-sm text-emerald-200">{payoutMessage}</p>}
              </section>
            )
          )}

          {activeProof && <ProofCard proof={activeProof} verification={activeVerification} />}

          <section className="tx-surface rounded-2xl p-6 sm:p-7">
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="tx-kicker">Technical evidence</div>
                <h3 className="mt-2 text-xl font-semibold tracking-[-0.03em] text-white">Why this contribution can be inspected</h3>
              </div>
              <button
                onClick={() => setIsPayloadExpanded(!isPayloadExpanded)}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-300 hover:text-blue-200"
              >
                {isPayloadExpanded ? 'Collapse' : 'Expand'}{' '}
                {isPayloadExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>
            </div>
            <div className="mt-6 grid grid-cols-1 gap-6 md:grid-cols-2">
              <div>
                <div className="tx-kicker">Impact</div>
                <p className="mt-3 text-sm leading-7 text-slate-300">{activeReport.impact}</p>
              </div>
              <div>
                <div className="tx-kicker">Report description</div>
                <p className="mt-3 text-sm leading-7 text-slate-300">{activeReport.description}</p>
              </div>
            </div>
            {isPayloadExpanded && (
              <div className="mt-7 border-t border-slate-700/40 pt-6">
                <div className="flex items-center justify-between gap-3">
                  <div className="tx-kicker">Reproduction payload &amp; code evidence</div>
                  <button
                    onClick={() => handleCopyPayload(activeReport.reproductionSteps)}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-300 hover:text-blue-200"
                  >
                    {copiedCode ? <Check className="h-3.5 w-3.5 text-emerald-300" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedCode ? 'Copied' : 'Copy payload'}
                  </button>
                </div>
                <pre className="mt-3 overflow-x-auto whitespace-pre-wrap rounded-xl border border-slate-700/40 bg-slate-950/75 p-4 font-mono text-xs leading-6 text-blue-100">
                  {activeReport.reproductionSteps}
                </pre>
                <div className="mt-5">
                  <div className="tx-kicker">Evidence input</div>
                  <p className="mt-2 text-sm leading-6 text-slate-400">{activeReport.evidence}</p>
                </div>
              </div>
            )}
          </section>
        </main>
      </div>
    </div>
  );
};
