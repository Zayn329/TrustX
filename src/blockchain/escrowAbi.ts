// TrustBountyEscrow.sol ABI (Phase 3 EIP-712 Oracle Attestation enforcement)
export const TRUST_BOUNTY_ESCROW_ABI = [
  {
    inputs: [],
    name: 'escrowCounter',
    outputs: [{ internalType: 'uint256', name: '', type: 'uint256' }],
    stateMutability: 'view',
    type: 'function'
  },
  {
    inputs: [],
    name: 'oracleSigner',
    outputs: [{ internalType: 'address', name: '', type: 'address' }],
    stateMutability: 'view',
    type: 'function'
  },
  {
    inputs: [{ internalType: 'uint256', name: 'nonce', type: 'uint256' }],
    name: 'usedNonces',
    outputs: [{ internalType: 'bool', name: '', type: 'bool' }],
    stateMutability: 'view',
    type: 'function'
  },
  {
    inputs: [{ internalType: 'bytes32', name: 'reportIdHash', type: 'bytes32' }],
    name: 'usedReportAttestations',
    outputs: [{ internalType: 'bool', name: '', type: 'bool' }],
    stateMutability: 'view',
    type: 'function'
  },
  {
    inputs: [{ internalType: 'uint256', name: 'bountyId', type: 'uint256' }],
    name: 'createEscrow',
    outputs: [{ internalType: 'uint256', name: '', type: 'uint256' }],
    stateMutability: 'payable',
    type: 'function'
  },
  {
    inputs: [
      {
        components: [
          { internalType: 'uint256', name: 'escrowId', type: 'uint256' },
          { internalType: 'uint256', name: 'bountyId', type: 'uint256' },
          { internalType: 'bytes32', name: 'reportIdHash', type: 'bytes32' },
          { internalType: 'bytes32', name: 'proofHash', type: 'bytes32' },
          { internalType: 'bytes32', name: 'researcherDidHash', type: 'bytes32' },
          { internalType: 'address', name: 'researcherAddress', type: 'address' },
          { internalType: 'uint8', name: 'verdict', type: 'uint8' },
          { internalType: 'uint256', name: 'nonce', type: 'uint256' },
          { internalType: 'uint256', name: 'deadline', type: 'uint256' }
        ],
        internalType: 'struct TrustBountyEscrow.OracleVerificationAttestation',
        name: 'attestation',
        type: 'tuple'
      },
      { internalType: 'string', name: 'researcherDid', type: 'string' },
      { internalType: 'bytes', name: 'signature', type: 'bytes' }
    ],
    name: 'releaseEscrow',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function'
  },
  {
    inputs: [{ internalType: 'uint256', name: 'escrowId', type: 'uint256' }],
    name: 'raiseDispute',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function'
  },
  {
    anonymous: false,
    inputs: [
      { indexed: true, internalType: 'uint256', name: 'escrowId', type: 'uint256' },
      { indexed: true, internalType: 'uint256', name: 'bountyId', type: 'uint256' },
      { indexed: false, internalType: 'address', name: 'company', type: 'address' },
      { indexed: false, internalType: 'uint256', name: 'amount', type: 'uint256' }
    ],
    name: 'EscrowFunded',
    type: 'event'
  },
  {
    anonymous: false,
    inputs: [
      { indexed: true, internalType: 'uint256', name: 'escrowId', type: 'uint256' },
      { indexed: true, internalType: 'bytes32', name: 'reportIdHash', type: 'bytes32' },
      { indexed: true, internalType: 'bytes32', name: 'proofHash', type: 'bytes32' },
      { indexed: false, internalType: 'address', name: 'researcher', type: 'address' },
      { indexed: false, internalType: 'address', name: 'oracleSigner', type: 'address' },
      { indexed: false, internalType: 'uint256', name: 'nonce', type: 'uint256' }
    ],
    name: 'OracleAttestationVerified',
    type: 'event'
  },
  {
    anonymous: false,
    inputs: [
      { indexed: true, internalType: 'uint256', name: 'escrowId', type: 'uint256' },
      { indexed: false, internalType: 'address', name: 'researcher', type: 'address' },
      { indexed: false, internalType: 'uint256', name: 'amount', type: 'uint256' }
    ],
    name: 'EscrowReleased',
    type: 'event'
  },
  {
    anonymous: false,
    inputs: [
      { indexed: true, internalType: 'uint256', name: 'escrowId', type: 'uint256' },
      { indexed: false, internalType: 'address', name: 'disputedBy', type: 'address' }
    ],
    name: 'EscrowDisputed',
    type: 'event'
  }
] as const;
