// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

interface IProofRegistry {
    function anchoredProofs(bytes32 proofHash) external view returns (bool);
}

interface IReputationRegistry {
    function updateReputation(
        bytes32 reportIdHash,
        string calldata did,
        address researcherAddress
    ) external;
}

/**
 * @title TrustBountyEscrow
 * @dev Programmatic Smart Contract Escrow for TrustX with EIP-712 Oracle Attestation enforcement,
 *      ProofRegistry anchoring verification, atomic ReputationRegistry updates, and ReentrancyGuard.
 *
 * @notice ProofRegistry.anchoredProofs(proofHash) proves on-chain that the proofHash was anchored,
 *         while the Oracle's EIP-712 signature over (escrowId, bountyId, reportIdHash, proofHash,
 *         researcherDidHash, researcherAddress, verdict, nonce, deadline) is the trusted attestation
 *         binding that proof to the specific researcher DID, bounty, and payout recipient.
 */
contract TrustBountyEscrow is EIP712, Ownable, ReentrancyGuard {
    enum EscrowStatus { Funded, Locked, Released, Disputed }

    uint8 public constant VERDICT_REPRODUCED = 1;

    bytes32 public constant ORACLE_ATTESTATION_TYPEHASH = keccak256(
        "OracleVerificationAttestation(uint256 escrowId,uint256 bountyId,bytes32 reportIdHash,bytes32 proofHash,bytes32 researcherDidHash,address researcherAddress,uint8 verdict,uint256 nonce,uint256 deadline)"
    );

    struct Escrow {
        uint256 id;
        uint256 bountyId;
        address companyAddress;
        address researcherAddress;
        uint256 amount;
        EscrowStatus status;
        uint256 createdAt;
    }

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

    uint256 public escrowCounter;
    address public oracleSigner;
    IProofRegistry public proofRegistry;
    IReputationRegistry public reputationRegistry;

    mapping(uint256 => Escrow) public escrows;
    mapping(uint256 => bool) public usedNonces;
    mapping(bytes32 => bool) public usedReportAttestations;

    event EscrowFunded(uint256 indexed escrowId, uint256 indexed bountyId, address company, uint256 amount);
    event OracleAttestationVerified(
        uint256 indexed escrowId,
        bytes32 indexed reportIdHash,
        bytes32 indexed proofHash,
        address researcher,
        address oracleSigner,
        uint256 nonce
    );
    event EscrowReleased(uint256 indexed escrowId, address researcher, uint256 amount);
    event EscrowDisputed(uint256 indexed escrowId, address disputedBy);
    event OracleSignerUpdated(address indexed previousSigner, address indexed newSigner);
    event ProofRegistryUpdated(address indexed previousRegistry, address indexed newRegistry);
    event ReputationRegistryUpdated(address indexed previousRegistry, address indexed newRegistry);

    constructor(
        address initialOracleSigner,
        address proofRegistryAddress,
        address reputationRegistryAddress
    ) EIP712("TrustXOracleAttestation", "1") Ownable(msg.sender) {
        require(initialOracleSigner != address(0), "Invalid oracle signer");
        require(proofRegistryAddress != address(0), "Invalid proof registry");
        require(reputationRegistryAddress != address(0), "Invalid reputation registry");

        oracleSigner = initialOracleSigner;
        proofRegistry = IProofRegistry(proofRegistryAddress);
        reputationRegistry = IReputationRegistry(reputationRegistryAddress);
    }

    function setOracleSigner(address nextOracleSigner) external onlyOwner {
        require(nextOracleSigner != address(0), "Invalid oracle signer");
        address prev = oracleSigner;
        oracleSigner = nextOracleSigner;
        emit OracleSignerUpdated(prev, nextOracleSigner);
    }

    function setProofRegistry(address nextProofRegistry) external onlyOwner {
        require(nextProofRegistry != address(0), "Invalid proof registry");
        address prev = address(proofRegistry);
        proofRegistry = IProofRegistry(nextProofRegistry);
        emit ProofRegistryUpdated(prev, nextProofRegistry);
    }

    function setReputationRegistry(address nextReputationRegistry) external onlyOwner {
        require(nextReputationRegistry != address(0), "Invalid reputation registry");
        address prev = address(reputationRegistry);
        reputationRegistry = IReputationRegistry(nextReputationRegistry);
        emit ReputationRegistryUpdated(prev, nextReputationRegistry);
    }

    function createEscrow(uint256 bountyId) external payable returns (uint256) {
        require(msg.value > 0, "Must fund escrow with ETH");

        escrowCounter++;
        escrows[escrowCounter] = Escrow({
            id: escrowCounter,
            bountyId: bountyId,
            companyAddress: msg.sender,
            researcherAddress: address(0),
            amount: msg.value,
            status: EscrowStatus.Funded,
            createdAt: block.timestamp
        });

        emit EscrowFunded(escrowCounter, bountyId, msg.sender, msg.value);
        return escrowCounter;
    }

    /**
     * @notice Releases escrow to the attested researcher and atomically updates ReputationRegistry.
     * @dev Requires explicit invocation by the escrow's companyAddress AND a valid, unexpired,
     *      unconsumed EIP-712 attestation from the authorized Oracle signer for a reproduced verdict
     *      and an anchored ProofRegistry proofHash. Reverts atomically if any step fails.
     */
    function releaseEscrow(
        OracleVerificationAttestation calldata attestation,
        string calldata researcherDid,
        bytes calldata signature
    ) external nonReentrant {
        Escrow storage escrow = escrows[attestation.escrowId];
        require(escrow.id != 0, "Escrow does not exist");
        require(msg.sender == escrow.companyAddress, "Only company can release escrow");
        require(
            escrow.status == EscrowStatus.Funded || escrow.status == EscrowStatus.Locked,
            "Invalid escrow status"
        );
        require(attestation.bountyId == escrow.bountyId, "Bounty ID mismatch");
        require(attestation.reportIdHash != bytes32(0), "Invalid report ID hash");
        require(attestation.proofHash != bytes32(0), "Invalid proof hash");
        require(
            bytes(researcherDid).length > 0 &&
                keccak256(bytes(researcherDid)) == attestation.researcherDidHash,
            "Researcher DID mismatch"
        );
        require(attestation.researcherAddress != address(0), "Invalid researcher address");
        require(attestation.researcherAddress != escrow.companyAddress, "Company cannot self-payout");
        require(attestation.verdict == VERDICT_REPRODUCED, "Attestation verdict not payout-eligible");
        require(block.timestamp <= attestation.deadline, "Attestation expired");
        require(!usedNonces[attestation.nonce], "Attestation nonce already used");
        require(!usedReportAttestations[attestation.reportIdHash], "Report attestation already consumed");
        require(proofRegistry.anchoredProofs(attestation.proofHash), "Proof not anchored in ProofRegistry");

        bytes32 structHash = keccak256(
            abi.encode(
                ORACLE_ATTESTATION_TYPEHASH,
                attestation.escrowId,
                attestation.bountyId,
                attestation.reportIdHash,
                attestation.proofHash,
                attestation.researcherDidHash,
                attestation.researcherAddress,
                attestation.verdict,
                attestation.nonce,
                attestation.deadline
            )
        );
        bytes32 digest = _hashTypedDataV4(structHash);
        address recoveredSigner = ECDSA.recover(digest, signature);
        require(recoveredSigner != address(0) && recoveredSigner == oracleSigner, "Unauthorized oracle signer");

        // Checks-Effects-Interactions
        usedNonces[attestation.nonce] = true;
        usedReportAttestations[attestation.reportIdHash] = true;
        escrow.researcherAddress = attestation.researcherAddress;
        escrow.status = EscrowStatus.Released;

        reputationRegistry.updateReputation(
            attestation.reportIdHash,
            researcherDid,
            attestation.researcherAddress
        );

        (bool success, ) = payable(attestation.researcherAddress).call{value: escrow.amount}("");
        require(success, "ETH Transfer failed");

        emit OracleAttestationVerified(
            attestation.escrowId,
            attestation.reportIdHash,
            attestation.proofHash,
            attestation.researcherAddress,
            recoveredSigner,
            attestation.nonce
        );
        emit EscrowReleased(attestation.escrowId, attestation.researcherAddress, escrow.amount);
    }

    function raiseDispute(uint256 escrowId) external {
        Escrow storage escrow = escrows[escrowId];
        require(escrow.id != 0, "Escrow does not exist");
        require(escrow.status == EscrowStatus.Funded || escrow.status == EscrowStatus.Locked, "Cannot dispute");

        escrow.status = EscrowStatus.Disputed;
        emit EscrowDisputed(escrowId, msg.sender);
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }
}
