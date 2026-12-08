// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, afterAll, beforeEach, describe, it } from 'vitest';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';

const PROJECT_ID = 'trustx-rules-test';

let testEnv: RulesTestEnvironment;

function parseEmulatorHost(): { host: string; port: number } {
  const raw = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
  const [host, portStr] = raw.split(':');
  return { host: host || '127.0.0.1', port: Number(portStr || 8080) };
}

describe('Firestore Security Rules', () => {
  beforeAll(async () => {
    const { host, port } = parseEmulatorHost();
    const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: {
        host,
        port,
        rules
      }
    });
  });

  afterAll(async () => {
    if (testEnv) {
      await testEnv.cleanup();
    }
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();

    await testEnv.withSecurityRulesDisabled(async (context) => {
      const adminDb = context.firestore();

      await setDoc(doc(adminDb, 'bounties', 'bounty-1'), {
        title: 'Vault Bounty',
        organizationId: 'org-nexus',
        organizationName: 'Nexus',
        ownerUid: 'owner-1',
        reviewerUids: ['reviewer-1'],
        status: 'active',
        escrowId: '1',
        escrowStatus: 'funded'
      });

      await setDoc(doc(adminDb, 'organizations', 'org-nexus', 'members', 'org-admin-1'), {
        role: 'admin'
      });

      await setDoc(doc(adminDb, 'reports', 'report-no-oracle'), {
        bountyId: 'bounty-1',
        researcherId: 'did:trust:0x71c89a42e12b',
        researcherUid: 'researcher-1',
        title: 'Reentrancy',
        description: 'Initial description'
      });

      await setDoc(doc(adminDb, 'reports', 'report-with-oracle'), {
        bountyId: 'bounty-1',
        researcherId: 'did:trust:0x71c89a42e12b',
        researcherUid: 'researcher-1',
        title: 'Access Control',
        latestOracleExecutionId: 'exec-1',
        latestOracleExecution: {
          executionId: 'exec-1',
          verdict: 'reproduced'
        }
      });

      await setDoc(doc(adminDb, 'oracle_executions', 'exec-1'), {
        executionId: 'exec-1',
        bountyId: 'bounty-1',
        reportId: 'report-with-oracle',
        verdict: 'reproduced'
      });
    });
  });

  it('3. Unauthenticated user cannot create or modify bounty ownership', async () => {
    const anonDb = testEnv.unauthenticatedContext().firestore();

    await assertFails(
      setDoc(doc(anonDb, 'bounties', 'bounty-anon'), {
        title: 'Rogue Bounty',
        organizationId: 'org-nexus',
        ownerUid: 'anon'
      })
    );

    await assertFails(
      updateDoc(doc(anonDb, 'bounties', 'bounty-1'), {
        ownerUid: 'attacker-uid'
      })
    );
  });

  it('4. Non-owner cannot modify organizationId, ownerUid, or reviewerUids', async () => {
    const outsiderDb = testEnv.authenticatedContext('outsider-uid', {
      organizationId: 'org-other',
      role: 'org_admin'
    }).firestore();

    // Cross-org user cannot create a bounty under org-nexus
    await assertFails(
      setDoc(doc(outsiderDb, 'bounties', 'bounty-spoof'), {
        title: 'Spoofed',
        organizationId: 'org-nexus',
        ownerUid: 'outsider-uid'
      })
    );

    // Outsider cannot update bounty
    await assertFails(
      updateDoc(doc(outsiderDb, 'bounties', 'bounty-1'), {
        title: 'Hijacked'
      })
    );

    // Even a legitimate owner (without org admin role) cannot change organizationId, ownerUid, or reviewerUids
    const ownerDb = testEnv.authenticatedContext('owner-1').firestore();
    await assertFails(
      updateDoc(doc(ownerDb, 'bounties', 'bounty-1'), {
        organizationId: 'org-evil'
      })
    );
    await assertFails(
      updateDoc(doc(ownerDb, 'bounties', 'bounty-1'), {
        ownerUid: 'outsider-uid'
      })
    );
    await assertFails(
      updateDoc(doc(ownerDb, 'bounties', 'bounty-1'), {
        reviewerUids: ['outsider-uid']
      })
    );

    // Even an org admin cannot change organizationId after creation
    const orgAdminDb = testEnv.authenticatedContext('org-admin-1').firestore();
    await assertFails(
      updateDoc(doc(orgAdminDb, 'bounties', 'bounty-1'), {
        organizationId: 'org-other'
      })
    );
  });

  it('5. Legitimate bounty owner and org admin can perform authorized updates', async () => {
    const ownerDb = testEnv.authenticatedContext('owner-1').firestore();
    await assertSucceeds(
      updateDoc(doc(ownerDb, 'bounties', 'bounty-1'), {
        escrowStatus: 'released',
        status: 'resolved'
      })
    );

    const orgAdminDb = testEnv.authenticatedContext('org-admin-1').firestore();
    await assertSucceeds(
      setDoc(doc(orgAdminDb, 'bounties', 'bounty-new'), {
        title: 'New Org Bounty',
        organizationId: 'org-nexus',
        ownerUid: 'org-admin-1',
        reviewerUids: ['reviewer-1']
      })
    );

    // Org admin can manage reviewerUids
    await assertSucceeds(
      updateDoc(doc(orgAdminDb, 'bounties', 'bounty-1'), {
        reviewerUids: ['reviewer-1', 'reviewer-2']
      })
    );
  });

  it('6. Reports without latestOracleExecution can still be updated safely', async () => {
    const researcherDb = testEnv.authenticatedContext('researcher-1').firestore();
    await assertSucceeds(
      updateDoc(doc(researcherDb, 'reports', 'report-no-oracle'), {
        description: 'Updated reproduction details'
      })
    );
  });

  it('11. Browser cannot modify authoritative Oracle records or Oracle summary fields', async () => {
    const orgAdminDb = testEnv.authenticatedContext('org-admin-1').firestore();
    const researcherDb = testEnv.authenticatedContext('researcher-1').firestore();

    // Cannot write to oracle_executions, oracle_idempotency, oracle_report_locks, or oracle_hmac_nonces
    await assertFails(
      setDoc(doc(orgAdminDb, 'oracle_executions', 'exec-forged'), {
        executionId: 'exec-forged',
        bountyId: 'bounty-1',
        verdict: 'reproduced'
      })
    );
    await assertFails(
      setDoc(doc(orgAdminDb, 'oracle_idempotency', 'key-1'), { executionId: 'exec-1' })
    );
    await assertFails(
      setDoc(doc(orgAdminDb, 'oracle_report_locks', 'report-no-oracle'), { locked: true })
    );
    await assertFails(
      setDoc(doc(orgAdminDb, 'oracle_hmac_nonces', 'nonce-1'), { used: true })
    );

    // Cannot create a report with pre-populated latestOracleExecution
    await assertFails(
      setDoc(doc(researcherDb, 'reports', 'report-forged-oracle'), {
        bountyId: 'bounty-1',
        researcherId: 'did:trust:0x71c89a42e12b',
        researcherUid: 'researcher-1',
        latestOracleExecution: { verdict: 'reproduced' }
      })
    );

    // Cannot inject or overwrite latestOracleExecution on existing reports
    await assertFails(
      updateDoc(doc(researcherDb, 'reports', 'report-no-oracle'), {
        latestOracleExecution: { verdict: 'reproduced' }
      })
    );
    await assertFails(
      updateDoc(doc(orgAdminDb, 'reports', 'report-with-oracle'), {
        latestOracleExecutionId: 'exec-tampered'
      })
    );

    // Authorized reviewer can read oracle_executions; outsider cannot
    await assertSucceeds(getDoc(doc(orgAdminDb, 'oracle_executions', 'exec-1')));
    const outsiderDb = testEnv.authenticatedContext('outsider-uid').firestore();
    await assertFails(getDoc(doc(outsiderDb, 'oracle_executions', 'exec-1')));
  });

  it('Review decisions are restricted to authorized reviewers and cannot be flipped once finalized', async () => {
    const outsiderDb = testEnv.authenticatedContext('outsider-uid').firestore();
    const reviewerDb = testEnv.authenticatedContext('reviewer-1').firestore();

    // Non-reviewer cannot create a review decision
    await assertFails(
      setDoc(doc(outsiderDb, 'review_decisions', 'report-no-oracle'), {
        reportId: 'report-no-oracle',
        bountyId: 'bounty-1',
        researcherId: 'did:trust:0x71c89a42e12b',
        decision: 'approved',
        finalized: true,
        reputationRewardStatus: 'pending',
        reviewerId: 'outsider-uid'
      })
    );

    // Authorized reviewer can create a review decision
    await assertSucceeds(
      setDoc(doc(reviewerDb, 'review_decisions', 'report-no-oracle'), {
        reportId: 'report-no-oracle',
        bountyId: 'bounty-1',
        researcherId: 'did:trust:0x71c89a42e12b',
        decision: 'approved',
        finalized: true,
        reputationRewardStatus: 'pending',
        reviewerId: 'reviewer-1',
        decidedAt: '2026-12-07T12:00:00Z'
      })
    );

    // Cannot flip finalized decision
    await assertFails(
      updateDoc(doc(reviewerDb, 'review_decisions', 'report-no-oracle'), {
        decision: 'rejected'
      })
    );

    // Can transition reputationRewardStatus pending -> completed
    await assertSucceeds(
      updateDoc(doc(reviewerDb, 'review_decisions', 'report-no-oracle'), {
        reputationRewardStatus: 'completed',
        reputationTxHash: '0xrep123'
      })
    );

    // Cannot update reputationRewardStatus once completed
    await assertFails(
      updateDoc(doc(reviewerDb, 'review_decisions', 'report-no-oracle'), {
        reputationRewardStatus: 'pending'
      })
    );
  });
});
