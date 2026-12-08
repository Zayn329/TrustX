// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/**
 * @title ReputationRegistry
 * @dev On-chain portable reputation registry mapping DIDs to verifiable trust score increments
 *      with report-level idempotency and fixed contract-enforced scoring policy.
 */
contract ReputationRegistry is Ownable {
    uint256 public constant BASE_TRUST_SCORE = 50;
    uint256 public constant MAX_TRUST_SCORE = 100;
    uint256 public constant DEFAULT_REPUTATION_INCREMENT = 3;

    address public verifier;
    address public authorizedEscrow;
    bool public migrationFinalized;

    struct ReputationRecord {
        string did;
        uint256 trustScore;
        uint256 verifiedSubmissionsCount;
    }

    struct ReportAward {
        bytes32 didHash;
        address researcherAddress;
        bool awarded;
    }

    mapping(string => ReputationRecord) public records;
    mapping(bytes32 => bool) public awardedReports;
    mapping(bytes32 => ReportAward) public reportAwards;

    event VerifierUpdated(address indexed previousVerifier, address indexed newVerifier);
    event AuthorizedEscrowUpdated(address indexed previousEscrow, address indexed newEscrow);
    event LegacyReputationSeeded(string did, uint256 trustScore, uint256 verifiedSubmissionsCount);
    event MigrationFinalized();
    event ReputationUpdated(
        bytes32 indexed reportIdHash,
        string did,
        address indexed researcherAddress,
        uint256 newScore,
        uint256 increment
    );

    modifier onlyAuthorizedWriter() {
        require(
            msg.sender == owner() || msg.sender == verifier || msg.sender == authorizedEscrow,
            "ReputationRegistry: caller is not authorized"
        );
        _;
    }

    constructor(address initialVerifier) Ownable(msg.sender) {
        require(initialVerifier != address(0), "ReputationRegistry: invalid verifier");
        verifier = initialVerifier;
    }

    function setVerifier(address nextVerifier) external onlyOwner {
        require(nextVerifier != address(0), "ReputationRegistry: invalid verifier");
        address prev = verifier;
        verifier = nextVerifier;
        emit VerifierUpdated(prev, nextVerifier);
    }

    function setAuthorizedEscrow(address nextEscrow) external onlyOwner {
        require(nextEscrow != address(0), "ReputationRegistry: invalid escrow");
        address prev = authorizedEscrow;
        authorizedEscrow = nextEscrow;
        emit AuthorizedEscrowUpdated(prev, nextEscrow);
    }

    /**
     * @notice One-time pre-launch migration helper to import legacy ReputationRegistry scores.
     *         Disabled permanently once finalizeMigration() is called.
     */
    function seedLegacyReputation(
        string calldata did,
        uint256 trustScore,
        uint256 verifiedSubmissionsCount
    ) external onlyOwner {
        require(!migrationFinalized, "ReputationRegistry: migration already finalized");
        require(bytes(did).length > 0, "ReputationRegistry: missing DID");
        require(trustScore <= MAX_TRUST_SCORE, "ReputationRegistry: score exceeds maximum");
        require(bytes(records[did].did).length == 0, "ReputationRegistry: record already exists");

        records[did] = ReputationRecord({
            did: did,
            trustScore: trustScore,
            verifiedSubmissionsCount: verifiedSubmissionsCount
        });

        emit LegacyReputationSeeded(did, trustScore, verifiedSubmissionsCount);
    }

    function finalizeMigration() external onlyOwner {
        require(!migrationFinalized, "ReputationRegistry: migration already finalized");
        migrationFinalized = true;
        emit MigrationFinalized();
    }

    /**
     * @notice Awards fixed reputation increment for a verified report once per reportIdHash.
     * @dev Callers cannot supply an arbitrary increment; scoring policy is enforced on-chain.
     */
    function updateReputation(
        bytes32 reportIdHash,
        string calldata did,
        address researcherAddress
    ) external onlyAuthorizedWriter {
        require(reportIdHash != bytes32(0), "ReputationRegistry: invalid report ID hash");
        require(bytes(did).length > 0, "ReputationRegistry: missing DID");
        require(researcherAddress != address(0), "ReputationRegistry: invalid researcher address");
        require(!awardedReports[reportIdHash], "ReputationRegistry: reputation already awarded for report");

        awardedReports[reportIdHash] = true;
        reportAwards[reportIdHash] = ReportAward({
            didHash: keccak256(bytes(did)),
            researcherAddress: researcherAddress,
            awarded: true
        });

        ReputationRecord storage record = records[did];
        if (bytes(record.did).length == 0) {
            record.did = did;
            record.trustScore = BASE_TRUST_SCORE + DEFAULT_REPUTATION_INCREMENT;
        } else {
            record.trustScore += DEFAULT_REPUTATION_INCREMENT;
        }
        record.verifiedSubmissionsCount += 1;

        if (record.trustScore > MAX_TRUST_SCORE) {
            record.trustScore = MAX_TRUST_SCORE;
        }

        emit ReputationUpdated(
            reportIdHash,
            did,
            researcherAddress,
            record.trustScore,
            DEFAULT_REPUTATION_INCREMENT
        );
    }

    function getReputation(string calldata did) external view returns (uint256 trustScore, uint256 verifiedCount) {
        ReputationRecord memory record = records[did];
        return (record.trustScore, record.verifiedSubmissionsCount);
    }
}
