# Phase 3 Legacy Settlement & Reputation Migration Plan

## 1. Scope & Safety Principles
- **No Automatic Fund Migration**: Existing ETH held in legacy `TrustBountyEscrow` deployments is **not** automatically swept or migrated. Smart contracts cannot unilaterally move user-locked escrow balances without explicit on-chain settlement on the legacy contract.
- **No Automatic Sepolia Deployment**: Phase 3 contracts (`TrustBountyEscrow`, `ReputationRegistry`, `ProofRegistry`, `DisputeArbitration`) must only be deployed after explicit operator approval.
- **Deprecated `ChainlinkOracleBridge`**: `oracle/ChainlinkOracleBridge.sol` is marked deprecated as an unused alternative. Editing its source does **not** disable any previously deployed instance on-chain; however, the new `TrustBountyEscrow` contract does not import, query, or consume results from `ChainlinkOracleBridge`.

---

## 2. Legacy Escrow & Dispute Settlement
1. **Freeze New Funding on Legacy Escrow**:
   - Update frontend `.env` (`VITE_TRUST_BOUNTY_ESCROW_ADDRESS`) and Oracle `.env` (`ESCROW_CONTRACT_ADDRESS`) to point to the new Phase 3 `TrustBountyEscrow` address once deployed.
   - Any **new** bounties funded after cutover use the Phase 3 `TrustBountyEscrow` with mandatory EIP-712 Oracle attestation enforcement.
2. **Settle In-Flight Legacy Escrows & Disputes**:
   - Export all open (`funded` / `locked` / `disputed`) legacy `escrowId` records from Firestore and legacy `EscrowFunded` / `EscrowDisputed` event logs.
   - Complete payouts or dispute resolutions for those legacy escrows directly against the **legacy** `TrustBountyEscrow` contract address until all legacy escrow balances reach `0`.
   - Preserve legacy `fundingTxHash`, `escrowId`, and dispute records in Firestore for auditability.

---

## 3. Legacy Reputation Migration (`ReputationRegistry`)
The Phase 3 `ReputationRegistry` includes a one-time, owner-gated pre-launch migration window:

1. **Snapshot Legacy Scores**:
   - Query the legacy `ReputationRegistry` (`records(did)` / `ReputationUpdated` events) and export `(did, trustScore, verifiedSubmissionsCount)` for all existing researchers.
   - Verify each `trustScore <= 100` (`MAX_TRUST_SCORE`).
2. **Seed Legacy Records on New `ReputationRegistry`**:
   - Before opening the new deployment to users, the contract owner calls:
     ```solidity
     seedLegacyReputation(did, trustScore, verifiedSubmissionsCount)
     ```
     for each researcher DID.
   - Verify on-chain via `getReputation(did)` that all migrated scores and counts match the snapshot.
3. **Permanently Lock Migration**:
   - Once verified, the owner calls:
     ```solidity
     finalizeMigration()
     ```
   - This permanently sets `migrationFinalized = true` and emits `MigrationFinalized()`, preventing any future `seedLegacyReputation()` calls.
4. **Authorize Phase 3 Escrow**:
   - `scripts/deploy-sepolia.cjs` automatically wires:
     ```solidity
     reputationRegistry.setAuthorizedEscrow(trustBountyEscrowAddress)
     ```
   - Subsequent reputation updates happen atomically inside `TrustBountyEscrow.releaseEscrow()` using the fixed contract-enforced `+3` increment (`DEFAULT_REPUTATION_INCREMENT`, capped at `100`) and report-level idempotency (`awardedReports[reportIdHash]`).

---

## 4. Operator Cutover Checklist (After Explicit Approval)
1. Confirm all `npm run contracts:test`, `npm run oracle:test`, `npm test`, and `npm run build` checks pass.
2. Set `SEPOLIA_RPC_URL`, `DEPLOYER_PRIVATE_KEY`, `VERIFIER_ADDRESS`, and `ORACLE_SIGNER_ADDRESS` (or `ORACLE_SIGNER_PRIVATE_KEY`) in `.env` (never in `VITE_*` for secrets).
3. Run `npm run contracts:deploy:sepolia` and record the deployed addresses and transaction hashes.
4. Run legacy `ReputationRegistry` snapshot -> `seedLegacyReputation(...)` -> verify -> `finalizeMigration()`.
5. Update `ESCROW_CONTRACT_ADDRESS`, `VITE_TRUST_BOUNTY_ESCROW_ADDRESS`, `VITE_REPUTATION_REGISTRY_ADDRESS`, `VITE_PROOF_REGISTRY_ADDRESS`, and `VITE_DISPUTE_ARBITRATION_ADDRESS`.
6. Restart the Oracle service and frontend; verify `/health` and run a controlled end-to-end Sepolia smoke test before announcing cutover.
