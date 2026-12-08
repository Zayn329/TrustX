import crypto from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { type App, cert, getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import type { OracleServiceConfig } from './config.ts';

export class AuthError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode: 401 | 403 | 503 = 401) {
    super(message);
    this.name = 'AuthError';
    this.statusCode = statusCode;
  }
}

export interface ReportAuthorizationMetadata {
  bountyId?: string;
  escrowId?: string;
  researcherId?: string;
  researcherWalletAddress?: string;
  proofHash?: string;
}

export interface AuthResult {
  method: 'hmac' | 'firebase' | 'dev_unauthenticated';
  actorId: string;
  hmacNonce?: string;
  bountyId?: string;
  reportMetadata?: ReportAuthorizationMetadata;
}

export interface FirebaseTokenVerifier {
  verifyIdToken(token: string): Promise<{
    uid: string;
    organizationId?: string;
    role?: string;
  }>;
}

export interface ReportAuthorizationLookup {
  getReportAndBounty(reportId: string): Promise<{
    reportExists: boolean;
    bountyId?: string;
    organizationId?: string;
    ownerUid?: string;
    reviewerUids?: string[];
    escrowId?: string;
    researcherId?: string;
    researcherWalletAddress?: string;
    proofHash?: string;
  }>;
}

let cachedFirebaseApp: App | null = null;

function getOrInitFirebaseApp(config: OracleServiceConfig): App {
  if (cachedFirebaseApp) return cachedFirebaseApp;
  if (getApps().length > 0) {
    cachedFirebaseApp = getApp();
    return cachedFirebaseApp;
  }

  if (config.firebaseServiceAccountJson) {
    const parsed = JSON.parse(config.firebaseServiceAccountJson);
    cachedFirebaseApp = initializeApp({
      credential: cert(parsed),
      projectId: config.firebaseProjectId || parsed.project_id
    });
    return cachedFirebaseApp;
  }

  if (process.env.GOOGLE_APPLICATION_CREDENTIALS || config.firebaseProjectId) {
    cachedFirebaseApp = initializeApp(
      config.firebaseProjectId ? { projectId: config.firebaseProjectId } : undefined
    );
    return cachedFirebaseApp;
  }

  throw new AuthError('Firebase Admin is not configured on the Oracle backend', 503);
}

export function createDefaultFirebaseVerifier(config: OracleServiceConfig): FirebaseTokenVerifier {
  return {
    async verifyIdToken(token: string) {
      const app = getOrInitFirebaseApp(config);
      const decoded = await getAuth(app).verifyIdToken(token, true);
      return {
        uid: decoded.uid,
        organizationId: typeof decoded.organizationId === 'string' ? decoded.organizationId : undefined,
        role: typeof decoded.role === 'string' ? decoded.role : undefined
      };
    }
  };
}

export function createDefaultReportLookup(config: OracleServiceConfig): ReportAuthorizationLookup {
  return {
    async getReportAndBounty(reportId: string) {
      const app = getOrInitFirebaseApp(config);
      const db = getFirestore(app);
      const reportSnap = await db.collection('reports').doc(reportId).get();
      if (!reportSnap.exists) {
        return { reportExists: false };
      }
      const reportData = reportSnap.data() || {};
      const bountyId = typeof reportData.bountyId === 'string' ? reportData.bountyId : undefined;
      const researcherId = typeof reportData.researcherId === 'string' ? reportData.researcherId : undefined;
      const researcherWalletAddress =
        typeof reportData.researcherWalletAddress === 'string' ? reportData.researcherWalletAddress : undefined;
      const proofHash = typeof reportData.proofHash === 'string' ? reportData.proofHash : undefined;
      if (!bountyId) {
        return { reportExists: true, researcherId, researcherWalletAddress, proofHash };
      }
      const bountySnap = await db.collection('bounties').doc(bountyId).get();
      if (!bountySnap.exists) {
        return { reportExists: true, bountyId, researcherId, researcherWalletAddress, proofHash };
      }
      const bountyData = bountySnap.data() || {};
      return {
        reportExists: true,
        bountyId,
        organizationId: typeof bountyData.organizationId === 'string' ? bountyData.organizationId : undefined,
        ownerUid: typeof bountyData.ownerUid === 'string' ? bountyData.ownerUid : undefined,
        reviewerUids: Array.isArray(bountyData.reviewerUids)
          ? bountyData.reviewerUids.filter((u): u is string => typeof u === 'string')
          : undefined,
        escrowId: typeof bountyData.escrowId === 'string' ? bountyData.escrowId : undefined,
        researcherId,
        researcherWalletAddress,
        proofHash
      };
    }
  };
}

export function signHmacPayload(
  secret: string,
  timestamp: string,
  nonce: string,
  rawBody: string
): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${nonce}.${rawBody}`)
    .digest('hex');
}

function getHeader(headers: IncomingHttpHeaders, name: string): string | undefined {
  const val = headers[name.toLowerCase()];
  if (Array.isArray(val)) return val[0];
  return val;
}

export interface AuthDependencies {
  firebaseVerifier?: FirebaseTokenVerifier;
  reportLookup?: ReportAuthorizationLookup;
  nowMs?: () => number;
}

export async function authenticateRequest(
  headers: IncomingHttpHeaders,
  rawBody: string,
  reportId: string,
  config: OracleServiceConfig,
  deps: AuthDependencies = {}
): Promise<AuthResult> {
  const authHeader = getHeader(headers, 'authorization');
  const hmacSig = getHeader(headers, 'x-oracle-signature');
  const hmacTimestamp = getHeader(headers, 'x-oracle-timestamp');
  const hmacNonce = getHeader(headers, 'x-oracle-nonce');
  const nowMs = deps.nowMs ? deps.nowMs() : Date.now();

  // 1. Trusted server/proxy HMAC-SHA256 authentication
  if (hmacSig || hmacTimestamp || hmacNonce) {
    if (!config.sharedSecret) {
      throw new AuthError('HMAC authentication is not configured on this Oracle instance', 503);
    }
    if (!hmacSig || !hmacTimestamp || !hmacNonce) {
      throw new AuthError('Missing required HMAC headers (x-oracle-signature, x-oracle-timestamp, x-oracle-nonce)', 401);
    }
    const tsMs = Number(hmacTimestamp);
    if (!Number.isFinite(tsMs) || Math.abs(nowMs - tsMs) > config.replayWindowMs) {
      throw new AuthError('HMAC timestamp is expired or invalid', 401);
    }
    const expected = signHmacPayload(config.sharedSecret, hmacTimestamp, hmacNonce, rawBody);
    const sigBuf = Buffer.from(hmacSig, 'hex');
    const expBuf = Buffer.from(expected, 'hex');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      throw new AuthError('Invalid HMAC signature', 401);
    }
    return {
      method: 'hmac',
      actorId: 'trusted-hmac-caller',
      hmacNonce
    };
  }

  // 2. Firebase ID-token authentication + report-level reviewer authorization
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (!token) {
      throw new AuthError('Empty Bearer token', 401);
    }
    const verifier = deps.firebaseVerifier ?? createDefaultFirebaseVerifier(config);
    let decoded: { uid: string; organizationId?: string; role?: string };
    try {
      decoded = await verifier.verifyIdToken(token);
    } catch (err) {
      if (err instanceof AuthError) throw err;
      throw new AuthError('Invalid or expired Firebase ID token', 401);
    }

    if (!reportId || reportId === 'unspecified-report') {
      throw new AuthError('A valid reportId is required for reviewer authorization', 403);
    }

    const lookup = deps.reportLookup ?? createDefaultReportLookup(config);
    const record = await lookup.getReportAndBounty(reportId);
    if (!record.reportExists) {
      throw new AuthError(`Report "${reportId}" not found for authorization`, 403);
    }
    if (!record.bountyId) {
      throw new AuthError(`Bounty for report "${reportId}" could not be resolved`, 403);
    }

    const isAuthorizedReviewer =
      decoded.role === 'admin' ||
      (Boolean(decoded.organizationId) && decoded.organizationId === record.organizationId) ||
      (Boolean(record.ownerUid) && record.ownerUid === decoded.uid) ||
      (Array.isArray(record.reviewerUids) && record.reviewerUids.includes(decoded.uid));

    if (!isAuthorizedReviewer) {
      throw new AuthError(
        `User "${decoded.uid}" is not an authorized company reviewer for bounty "${record.bountyId}"`,
        403
      );
    }

    return {
      method: 'firebase',
      actorId: decoded.uid,
      bountyId: record.bountyId,
      reportMetadata: {
        bountyId: record.bountyId,
        escrowId: record.escrowId,
        researcherId: record.researcherId,
        researcherWalletAddress: record.researcherWalletAddress,
        proofHash: record.proofHash
      }
    };
  }

  // 3. No credentials provided
  if (config.requireAuth) {
    throw new AuthError('Authentication required: provide Firebase Bearer token or HMAC signature', 401);
  }

  return {
    method: 'dev_unauthenticated',
    actorId: 'local-dev'
  };
}
