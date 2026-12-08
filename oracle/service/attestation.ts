import crypto from 'node:crypto';
import { ethers } from 'ethers';
import type { ExecutionStatus, VulnerabilityVerdict } from './sandbox/types.ts';

export const ORACLE_ATTESTATION_DOMAIN_NAME = 'TrustXOracleAttestation';
export const ORACLE_ATTESTATION_DOMAIN_VERSION = '1';
export const VERDICT_REPRODUCED = 1;

export const ORACLE_ATTESTATION_TYPES = {
  OracleVerificationAttestation: [
    { name: 'escrowId', type: 'uint256' },
    { name: 'bountyId', type: 'uint256' },
    { name: 'reportIdHash', type: 'bytes32' },
    { name: 'proofHash', type: 'bytes32' },
    { name: 'researcherDidHash', type: 'bytes32' },
    { name: 'researcherAddress', type: 'address' },
    { name: 'verdict', type: 'uint8' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' }
  ]
};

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

export interface SignOracleAttestationInput {
  executionStatus: ExecutionStatus;
  verdict: VulnerabilityVerdict;
  chainId: number;
  escrowContractAddress: string;
  escrowId: string;
  bountyId: string;
  reportId: string;
  proofHash: string;
  researcherDid: string;
  researcherAddress: string;
  privateKey: string;
  ttlSeconds?: number;
  nowSeconds?: number;
}

/**
 * Matches src/services/conversionService.ts generateOnChainIdFromFirestoreId
 * so off-chain Firestore bounty IDs map deterministically to on-chain uint256 bountyId.
 */
export function generateOnChainBountyId(firestoreBountyId: string): string {
  let hash = 0;
  for (let i = 0; i < firestoreBountyId.length; i++) {
    const char = firestoreBountyId.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash;
  }
  return Math.max(1, Math.abs(hash)).toString();
}

function isValidBytes32(value?: string): value is string {
  return Boolean(value && /^0x[a-fA-F0-9]{64}$/.test(value) && !/^0x0{64}$/.test(value));
}

function isValidNonZeroAddress(value?: string): value is string {
  return Boolean(value && ethers.isAddress(value) && value !== ethers.ZeroAddress);
}

/**
 * Signs an EIP-712 OracleVerificationAttestation ONLY for completed, reproduced verdicts
 * bound to authoritative report, proof, escrow, and researcher records.
 */
export async function signOracleAttestation(
  input: SignOracleAttestationInput
): Promise<SignedOracleAttestation> {
  if (input.executionStatus !== 'completed' || input.verdict !== 'reproduced') {
    throw new Error(
      `Only completed reproduced verdicts can be attested (received ${input.executionStatus}/${input.verdict})`
    );
  }
  if (!Number.isInteger(input.chainId) || input.chainId <= 0) {
    throw new Error('Invalid chainId for EIP-712 attestation');
  }
  if (!isValidNonZeroAddress(input.escrowContractAddress)) {
    throw new Error('Invalid verifyingContract escrow address');
  }
  if (!/^\d+$/.test(input.escrowId) || BigInt(input.escrowId) <= 0n) {
    throw new Error('A positive numeric on-chain escrowId is required for attestation');
  }
  if (!input.reportId.trim()) {
    throw new Error('reportId is required for attestation');
  }
  if (!isValidBytes32(input.proofHash)) {
    throw new Error('A valid non-zero bytes32 proofHash is required for attestation');
  }
  if (!input.researcherDid.trim()) {
    throw new Error('researcherDid is required for attestation');
  }
  if (!isValidNonZeroAddress(input.researcherAddress)) {
    throw new Error('A valid non-zero researcherAddress is required for attestation');
  }
  if (!/^0x[a-fA-F0-9]{64}$/.test(input.privateKey) || /^0x0{64}$/.test(input.privateKey)) {
    throw new Error('Invalid ORACLE_SIGNER_PRIVATE_KEY');
  }

  const numericBountyId = /^\d+$/.test(input.bountyId)
    ? input.bountyId
    : generateOnChainBountyId(input.bountyId);

  const reportIdHash = ethers.keccak256(ethers.toUtf8Bytes(input.reportId));
  const researcherDidHash = ethers.keccak256(ethers.toUtf8Bytes(input.researcherDid));
  const nonce = BigInt(`0x${crypto.randomBytes(16).toString('hex')}`).toString();
  const nowSec = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttl = input.ttlSeconds && input.ttlSeconds > 0 ? input.ttlSeconds : 3600;
  const deadline = nowSec + ttl;

  const domain = {
    name: ORACLE_ATTESTATION_DOMAIN_NAME,
    version: ORACLE_ATTESTATION_DOMAIN_VERSION,
    chainId: input.chainId,
    verifyingContract: ethers.getAddress(input.escrowContractAddress)
  };

  const attestation: OracleAttestationPayload = {
    escrowId: input.escrowId,
    bountyId: numericBountyId,
    reportIdHash,
    proofHash: input.proofHash,
    researcherDidHash,
    researcherAddress: ethers.getAddress(input.researcherAddress),
    verdict: VERDICT_REPRODUCED,
    nonce,
    deadline
  };

  const wallet = new ethers.Wallet(input.privateKey);
  const signature = await wallet.signTypedData(domain, ORACLE_ATTESTATION_TYPES, attestation);

  return {
    domain,
    attestation,
    researcherDid: input.researcherDid,
    signature,
    signerAddress: wallet.address,
    signedAt: new Date(nowSec * 1000).toISOString()
  };
}
