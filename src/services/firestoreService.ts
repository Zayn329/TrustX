import { auth, db } from './firebase';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  addDoc,
  updateDoc,
  deleteDoc,
  runTransaction,
  QueryDocumentSnapshot,
} from 'firebase/firestore';
import {
  Bounty,
  VulnerabilityReport,
  ReviewDecisionRecord,
  ReviewDecisionHistoryEvent,
} from '../domain/types';

// Collection names
const BOUNTIES_COLLECTION = 'bounties';
const REPORTS_COLLECTION = 'reports';
const REVIEW_DECISIONS_COLLECTION = 'review_decisions';

export class FirestoreNotConfiguredError extends Error {
  constructor(message = 'Firestore is not initialized. Check Firebase configuration.') {
    super(message);
    this.name = 'FirestoreNotConfiguredError';
  }
}

/**
 * Converts a Firestore document to a Bounty object.
 * @param docRef Firestore document snapshot
 * @returns Bounty object
 */
const bountyFromDoc = (docRef: QueryDocumentSnapshot): Bounty => {
  const data = docRef.data();
  return {
    id: docRef.id,
    title: data.title,
    organizationId: data.organizationId,
    organizationName: data.organizationName,
    organizationTrustScore: data.organizationTrustScore,
    severity: data.severity,
    rewardAmount: data.rewardAmount,
    rewardCurrency: data.rewardCurrency,
    scope: data.scope,
    rules: data.rules,
    deadline: data.deadline,
    verificationRequirements: data.verificationRequirements,
    status: data.status,
    ownerUid: data.ownerUid,
    reviewerUids: Array.isArray(data.reviewerUids) ? data.reviewerUids : undefined,
    escrowId: data.escrowId,
    escrowStatus: data.escrowStatus ?? '',
    fundingTxHash: data.fundingTxHash ?? '',
    escrowAmountEth: data.escrowAmountEth ?? 0,
    escrowDemoRate: data.escrowDemoRate ?? 0,
    description: data.description,
  };
};

/**
 * Converts a Bounty object to a Firestore-compatible object.
 * We remove the id because it will be the document ID.
 * We also handle any Firestore-specific types (like Timestamp) if needed.
 * For now, we assume all fields are basic types.
 * @param bounty Bounty object
 * @returns Object suitable for Firestore (without id field)
 */
const bountyToFirestore = (bounty: Omit<Bounty, 'id'>) => {
  return {
    title: bounty.title,
    organizationId: bounty.organizationId,
    organizationName: bounty.organizationName,
    organizationTrustScore: bounty.organizationTrustScore,
    severity: bounty.severity,
    rewardAmount: bounty.rewardAmount,
    rewardCurrency: bounty.rewardCurrency,
    scope: bounty.scope,
    rules: bounty.rules,
    deadline: bounty.deadline,
    verificationRequirements: bounty.verificationRequirements,
    status: bounty.status,
    ...(bounty.ownerUid || auth?.currentUser?.uid
      ? { ownerUid: bounty.ownerUid || auth?.currentUser?.uid }
      : {}),
    ...(Array.isArray(bounty.reviewerUids) ? { reviewerUids: bounty.reviewerUids } : {}),
    escrowId: bounty.escrowId,
    escrowStatus: bounty.escrowStatus,
    fundingTxHash: bounty.fundingTxHash,
    escrowAmountEth: bounty.escrowAmountEth,
    escrowDemoRate: bounty.escrowDemoRate,
    description: bounty.description,
  };
};

/**
 * Get all bounties from Firestore.
 * @returns Array of Bounty objects
 */
export const getBounties = async (): Promise<Bounty[]> => {
  if (!db) {
    throw new Error('Firestore is not initialized. Check Firebase configuration.');
  }

  const bountyCol = collection(db, BOUNTIES_COLLECTION);
  const bountySnapshot = await getDocs(bountyCol);
  console.log('[getBounties] Fetched bounty docs:', bountySnapshot.docs.map(doc => doc.id));
  return bountySnapshot.docs.map(bountyFromDoc);
};

/**
 * Get a bounty by its ID.
 * @param bountyId The ID of the bounty to retrieve
 * @returns Bounty object if found, otherwise null
 */
export const getBountyById = async (bountyId: string): Promise<Bounty | null> => {
  if (!db) {
    throw new Error('Firestore is not initialized. Check Firebase configuration.');
  }

  const bountyDoc = doc(db, BOUNTIES_COLLECTION, bountyId);
  const bountySnap = await getDoc(bountyDoc);

  if (bountySnap.exists()) {
    return bountyFromDoc(bountySnap);
  }

  return null;
};

/**
 * Create a new bounty in Firestore.
 * @param bounty The bounty object to create (without id)
 * @returns The ID of the created bounty
 */
export const createBounty = async (bounty: Omit<Bounty, 'id'>): Promise<string> => {
  if (!db) {
    throw new Error('Firestore is not initialized. Check Firebase configuration.');
  }

  const bountyCol = collection(db, BOUNTIES_COLLECTION);
  const docRef = await addDoc(bountyCol, bountyToFirestore(bounty));
  return docRef.id;
};

/**
 * Update an existing bounty.
 * @param bountyId The ID of the bounty to update
 * @param data The partial bounty data to update
 */
export const updateBounty = async (
  bountyId: string,
  data: Partial<Omit<Bounty, 'id'>>
): Promise<void> => {
  if (!db) {
    throw new Error('Firestore is not initialized. Check Firebase configuration.');
  }

  const bountyDoc = doc(db, BOUNTIES_COLLECTION, bountyId);
  await updateDoc(bountyDoc, data);
};

/**
 * Delete a bounty by its ID.
 * @param bountyId The ID of the bounty to delete
 */
export const deleteBounty = async (bountyId: string): Promise<void> => {
  if (!db) {
    throw new Error('Firestore is not initialized. Check Firebase configuration.');
  }

  const bountyDoc = doc(db, BOUNTIES_COLLECTION, bountyId);
  await deleteDoc(bountyDoc);
};

/**
 * Converts a Firestore document to a VulnerabilityReport object.
 * @param docRef Firestore document snapshot
 * @returns VulnerabilityReport object
 */
const reportFromDoc = (docRef: QueryDocumentSnapshot): VulnerabilityReport => {
  const data = docRef.data();
  if (!data) {
    throw new Error('Firestore document data is null or undefined');
  }

  return {
    id: docRef.id,
    bountyId: data.bountyId,
    researcherId: data.researcherId,
    researcherWalletAddress: data.researcherWalletAddress,
    title: data.title,
    vulnerabilityType: data.vulnerabilityType,
    severity: data.severity,
    description: data.description,
    reproductionSteps: data.reproductionSteps,
    pocDescriptor: data.pocDescriptor,
    latestOracleExecutionId: data.latestOracleExecutionId,
    latestOracleExecution: data.latestOracleExecution,
    impact: data.impact,
    evidence: data.evidence,
    createdAt: data.createdAt
  } as VulnerabilityReport;
};

/**
 * Converts a VulnerabilityReport object to a Firestore-compatible object.
 * We remove the id because it will be the document ID.
 * @param report VulnerabilityReport object
 * @returns Object suitable for Firestore (without id field)
 */
const reportToFirestore = (report: Omit<VulnerabilityReport, 'id'>) => {
  return {
    ...report
  };
};

/**
 * Get all reports from Firestore.
 * @returns Array of VulnerabilityReport objects
 */
export const getReports = async (): Promise<VulnerabilityReport[]> => {
  if (!db) {
    throw new Error('Firestore is not initialized. Check Firebase configuration.');
  }

  const reportsCol = collection(db, REPORTS_COLLECTION);
  const reportsSnapshot = await getDocs(reportsCol);
  console.log('[getReports] Fetched report docs:', reportsSnapshot.docs.map(doc => doc.id));
  return reportsSnapshot.docs.map(reportFromDoc);
};

/**
 * Get a report by its ID.
 * @param reportId The ID of the report to retrieve
 * @returns VulnerabilityReport object if found, otherwise null
 */
export const getReportById = async (reportId: string): Promise<VulnerabilityReport | null> => {
  if (!db) {
    throw new Error('Firestore is not initialized. Check Firebase configuration.');
  }

  const reportDoc = doc(db, REPORTS_COLLECTION, reportId);
  const reportSnap = await getDoc(reportDoc);

  if (reportSnap.exists()) {
    return reportFromDoc(reportSnap);
  }

  return null;
};

/**
 * Create a new report in Firestore.
 * @param report The report object to create (without id)
 * @returns The ID of the created report
 */
export const createReport = async (report: Omit<VulnerabilityReport, 'id'>): Promise<string> => {
  if (!db) {
    throw new Error('Firestore is not initialized. Check Firebase configuration.');
  }

  const reportsCol = collection(db, REPORTS_COLLECTION);
  const docRef = await addDoc(reportsCol, reportToFirestore(report));
  return docRef.id;
};

/**
 * Update an existing report.
 * @param reportId The ID of the report to update
 * @param data The partial report data to update
 */
export const updateReport = async (
  reportId: string,
  data: Partial<Omit<VulnerabilityReport, 'id'>>
): Promise<void> => {
  if (!db) {
    throw new Error('Firestore is not initialized. Check Firebase configuration.');
  }

  const reportDoc = doc(db, REPORTS_COLLECTION, reportId);
  await updateDoc(reportDoc, data);
};

/**
 * Delete a report by its ID.
 * @param reportId The ID of the report to delete
 */
export const deleteReport = async (reportId: string): Promise<void> => {
  if (!db) {
    throw new FirestoreNotConfiguredError();
  }

  const reportDoc = doc(db, REPORTS_COLLECTION, reportId);
  await deleteDoc(reportDoc);
};

export interface ClaimReviewDecisionInput {
  reportId: string;
  bountyId: string;
  researcherId: string;
  isApproved: boolean;
  notes: string;
  reviewerId: string;
  reviewerName: string;
  hasOnChainReputation: boolean;
}

export interface ClaimReviewDecisionResult {
  action: 'claimed_decision' | 'retry_reputation';
  record: ReviewDecisionRecord;
}

export const getReviewDecisions = async (): Promise<ReviewDecisionRecord[]> => {
  if (!db) {
    throw new FirestoreNotConfiguredError();
  }

  const colRef = collection(db, REVIEW_DECISIONS_COLLECTION);
  const snapshot = await getDocs(colRef);
  return snapshot.docs.map(d => d.data() as ReviewDecisionRecord);
};

export const getReviewDecisionByReportId = async (
  reportId: string
): Promise<ReviewDecisionRecord | null> => {
  if (!db) {
    throw new FirestoreNotConfiguredError();
  }

  const decisionDoc = doc(db, REVIEW_DECISIONS_COLLECTION, reportId);
  const snap = await getDoc(decisionDoc);
  return snap.exists() ? (snap.data() as ReviewDecisionRecord) : null;
};

/**
 * Atomically claims or retries a review decision for a report keyed by reportId.
 * Prevents duplicate approvals/rejections, concurrent race conditions, and
 * repeated reputation rewards after completion.
 */
export const claimReviewDecision = async (
  input: ClaimReviewDecisionInput
): Promise<ClaimReviewDecisionResult> => {
  if (!db) {
    throw new FirestoreNotConfiguredError();
  }

  const firestore = db;
  const decisionRef = doc(firestore, REVIEW_DECISIONS_COLLECTION, input.reportId);
  const historyColRef = collection(firestore, REVIEW_DECISIONS_COLLECTION, input.reportId, 'history');
  const nowIso = new Date().toISOString();
  const requestedDecision = input.isApproved ? 'approved' : 'rejected';

  return runTransaction(firestore, async (tx) => {
    const snap = await tx.get(decisionRef);

    if (!snap.exists()) {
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
        statsAwarded: input.isApproved,
      };

      tx.set(decisionRef, record);

      const historyDocRef = doc(historyColRef);
      const historyEvent: ReviewDecisionHistoryEvent = {
        id: historyDocRef.id,
        reportId: input.reportId,
        action: 'decision_recorded',
        actorId: input.reviewerId,
        decision: requestedDecision,
        reputationRewardStatus: initialStatus,
        notes: input.notes,
        timestamp: nowIso,
      };
      tx.set(historyDocRef, historyEvent);

      return { action: 'claimed_decision', record };
    }

    const existing = snap.data() as ReviewDecisionRecord;

    if (existing.decision !== requestedDecision) {
      throw new Error(
        `Review decision for report ${input.reportId} is already finalized as "${existing.decision}".`
      );
    }

    if (
      existing.decision === 'rejected' ||
      existing.reputationRewardStatus === 'completed' ||
      existing.reputationRewardStatus === 'not_applicable'
    ) {
      throw new Error(
        `Review decision for report ${input.reportId} has already been finalized.`
      );
    }

    if (existing.reputationRewardStatus === 'pending') {
      throw new Error(
        `Reputation reward processing is already in progress for report ${input.reportId}.`
      );
    }

    // Only failed approved reputation updates can be retried safely.
    const updatedRecord: ReviewDecisionRecord = {
      ...existing,
      reputationRewardStatus: 'pending',
      reputationError: '',
      reputationUpdatedAt: nowIso,
    };

    tx.update(decisionRef, {
      reputationRewardStatus: 'pending',
      reputationError: '',
      reputationUpdatedAt: nowIso,
    });

    const historyDocRef = doc(historyColRef);
    const historyEvent: ReviewDecisionHistoryEvent = {
      id: historyDocRef.id,
      reportId: input.reportId,
      action: 'reputation_retried',
      actorId: input.reviewerId,
      decision: existing.decision,
      reputationRewardStatus: 'pending',
      notes: 'Retrying previously failed reputation reward transaction.',
      timestamp: nowIso,
    };
    tx.set(historyDocRef, historyEvent);

    return { action: 'retry_reputation', record: updatedRecord };
  });
};

export const completeReputationReward = async (
  reportId: string,
  actorId: string,
  receipt: {
    txHash: string;
    blockNumber: string;
    increment: number;
    newScore: string;
  }
): Promise<ReviewDecisionRecord> => {
  if (!db) {
    throw new FirestoreNotConfiguredError();
  }

  const firestore = db;
  const decisionRef = doc(firestore, REVIEW_DECISIONS_COLLECTION, reportId);
  const historyColRef = collection(firestore, REVIEW_DECISIONS_COLLECTION, reportId, 'history');
  const nowIso = new Date().toISOString();

  return runTransaction(firestore, async (tx) => {
    const snap = await tx.get(decisionRef);
    if (!snap.exists()) {
      throw new Error(`Review decision for report ${reportId} not found.`);
    }
    const existing = snap.data() as ReviewDecisionRecord;
    if (existing.reputationRewardStatus === 'completed') {
      return existing;
    }

    const updated: ReviewDecisionRecord = {
      ...existing,
      reputationRewardStatus: 'completed',
      reputationTxHash: receipt.txHash,
      reputationBlockNumber: receipt.blockNumber,
      reputationIncrement: receipt.increment,
      reputationNewScore: receipt.newScore,
      reputationError: '',
      reputationUpdatedAt: nowIso,
    };

    tx.update(decisionRef, {
      reputationRewardStatus: 'completed',
      reputationTxHash: receipt.txHash,
      reputationBlockNumber: receipt.blockNumber,
      reputationIncrement: receipt.increment,
      reputationNewScore: receipt.newScore,
      reputationError: '',
      reputationUpdatedAt: nowIso,
    });

    const historyDocRef = doc(historyColRef);
    tx.set(historyDocRef, {
      id: historyDocRef.id,
      reportId,
      action: 'reputation_completed',
      actorId,
      decision: existing.decision,
      reputationRewardStatus: 'completed',
      txHash: receipt.txHash,
      timestamp: nowIso,
    } satisfies ReviewDecisionHistoryEvent);

    return updated;
  });
};

export const failReputationReward = async (
  reportId: string,
  actorId: string,
  errorMessage: string
): Promise<ReviewDecisionRecord> => {
  if (!db) {
    throw new FirestoreNotConfiguredError();
  }

  const firestore = db;
  const decisionRef = doc(firestore, REVIEW_DECISIONS_COLLECTION, reportId);
  const historyColRef = collection(firestore, REVIEW_DECISIONS_COLLECTION, reportId, 'history');
  const nowIso = new Date().toISOString();

  return runTransaction(firestore, async (tx) => {
    const snap = await tx.get(decisionRef);
    if (!snap.exists()) {
      throw new Error(`Review decision for report ${reportId} not found.`);
    }
    const existing = snap.data() as ReviewDecisionRecord;
    if (existing.reputationRewardStatus === 'completed') {
      return existing;
    }

    const updated: ReviewDecisionRecord = {
      ...existing,
      reputationRewardStatus: 'failed',
      reputationError: errorMessage,
      reputationUpdatedAt: nowIso,
    };

    tx.update(decisionRef, {
      reputationRewardStatus: 'failed',
      reputationError: errorMessage,
      reputationUpdatedAt: nowIso,
    });

    const historyDocRef = doc(historyColRef);
    tx.set(historyDocRef, {
      id: historyDocRef.id,
      reportId,
      action: 'reputation_failed',
      actorId,
      decision: existing.decision,
      reputationRewardStatus: 'failed',
      error: errorMessage,
      timestamp: nowIso,
    } satisfies ReviewDecisionHistoryEvent);

    return updated;
  });
};

export const getReviewDecisionHistory = async (
  reportId: string
): Promise<ReviewDecisionHistoryEvent[]> => {
  if (!db) {
    throw new FirestoreNotConfiguredError();
  }

  const historyColRef = collection(db, REVIEW_DECISIONS_COLLECTION, reportId, 'history');
  const snap = await getDocs(historyColRef);
  return snap.docs
    .map(d => d.data() as ReviewDecisionHistoryEvent)
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
};