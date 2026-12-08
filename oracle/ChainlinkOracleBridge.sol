// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/**
 * @title ChainlinkOracleBridge
 * @notice DEPRECATED: Unused legacy bridge. Phase 3 uses direct EIP-712 Oracle attestations
 *         verified directly inside TrustBountyEscrow.sol. Editing this source file does NOT
 *         disable any previously deployed instance; TrustBountyEscrow does not consume results
 *         from this contract.
 */
contract ChainlinkOracleBridge is Ownable {
    struct VerificationResult {
        uint256 reportId;
        bool isVerified;
        uint256 coveragePercentage;
        uint256 timestamp;
        bool fulfilled;
    }

    address public authorizedFulfiller;
    mapping(uint256 => VerificationResult) public results;

    event AuthorizedFulfillerUpdated(address indexed previousFulfiller, address indexed newFulfiller);
    event VerificationFulfilled(uint256 indexed reportId, bool isVerified, uint256 coverage);

    modifier onlyAuthorizedFulfiller() {
        require(
            msg.sender == owner() || msg.sender == authorizedFulfiller,
            "ChainlinkOracleBridge: caller is not authorized"
        );
        _;
    }

    constructor(address initialFulfiller) Ownable(msg.sender) {
        require(initialFulfiller != address(0), "ChainlinkOracleBridge: invalid fulfiller");
        authorizedFulfiller = initialFulfiller;
    }

    function setAuthorizedFulfiller(address nextFulfiller) external onlyOwner {
        require(nextFulfiller != address(0), "ChainlinkOracleBridge: invalid fulfiller");
        address prev = authorizedFulfiller;
        authorizedFulfiller = nextFulfiller;
        emit AuthorizedFulfillerUpdated(prev, nextFulfiller);
    }

    function fulfillVerification(
        uint256 reportId,
        bool isVerified,
        uint256 coverage
    ) external onlyAuthorizedFulfiller {
        require(!results[reportId].fulfilled, "ChainlinkOracleBridge: report already fulfilled");
        results[reportId] = VerificationResult({
            reportId: reportId,
            isVerified: isVerified,
            coveragePercentage: coverage,
            timestamp: block.timestamp,
            fulfilled: true
        });

        emit VerificationFulfilled(reportId, isVerified, coverage);
    }
}
