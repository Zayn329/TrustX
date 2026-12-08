// ReputationRegistry.sol ABI (Phase 3: fixed contract-enforced scoring policy, no arbitrary increment)
export const REPUTATION_REGISTRY_ABI = [
  {
    type: 'function',
    name: 'updateReputation',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'reportIdHash', type: 'bytes32' },
      { name: 'did', type: 'string' },
      { name: 'researcherAddress', type: 'address' }
    ],
    outputs: []
  },
  {
    type: 'function',
    name: 'getReputation',
    stateMutability: 'view',
    inputs: [{ name: 'did', type: 'string' }],
    outputs: [
      { name: 'trustScore', type: 'uint256' },
      { name: 'verifiedCount', type: 'uint256' }
    ]
  },
  {
    type: 'function',
    name: 'awardedReports',
    stateMutability: 'view',
    inputs: [{ name: 'reportIdHash', type: 'bytes32' }],
    outputs: [{ name: '', type: 'bool' }]
  },
  {
    type: 'event',
    name: 'ReputationUpdated',
    anonymous: false,
    inputs: [
      { indexed: true, name: 'reportIdHash', type: 'bytes32' },
      { indexed: false, name: 'did', type: 'string' },
      { indexed: true, name: 'researcherAddress', type: 'address' },
      { indexed: false, name: 'newScore', type: 'uint256' },
      { indexed: false, name: 'increment', type: 'uint256' }
    ]
  }
] as const;
