// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface ITrustBountyEscrowTarget {
    struct OracleVerificationAttestation {
        uint256 escrowId;
        uint256 bountyId;
        bytes32 reportIdHash;
        bytes32 proofHash;
        bytes32 researcherDidHash;
        address researcherAddress;
        uint8 verdict;
        uint256 nonce;
        uint256 deadline;
    }

    function releaseEscrow(
        OracleVerificationAttestation calldata attestation,
        string calldata researcherDid,
        bytes calldata signature
    ) external;
}

/**
 * @title ReentrancyAttacker
 * @dev Test-only contract to verify ReentrancyGuard on TrustBountyEscrow.
 */
contract ReentrancyAttacker {
    ITrustBountyEscrowTarget public immutable target;
    ITrustBountyEscrowTarget.OracleVerificationAttestation public storedAttestation;
    string public storedDid;
    bytes public storedSignature;
    bool public reentrancyAttempted;
    bool public reentrancySucceeded;

    constructor(address targetAddress) {
        target = ITrustBountyEscrowTarget(targetAddress);
    }

    function configureAttack(
        ITrustBountyEscrowTarget.OracleVerificationAttestation calldata attestation,
        string calldata researcherDid,
        bytes calldata signature
    ) external {
        storedAttestation = attestation;
        storedDid = researcherDid;
        storedSignature = signature;
    }

    receive() external payable {
        if (!reentrancyAttempted) {
            reentrancyAttempted = true;
            try target.releaseEscrow(storedAttestation, storedDid, storedSignature) {
                reentrancySucceeded = true;
            } catch {
                reentrancySucceeded = false;
            }
        }
    }
}
