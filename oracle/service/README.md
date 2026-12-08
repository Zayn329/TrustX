# TrustX Oracle Verification Backend (`oracle/service/`)

> **Phase 1 Status:** This backend is standalone and is **not yet connected** to `TrustContext.tsx` or `ExplorerView.tsx`. The visible Contribution Explorer workflow still operates without the Oracle service until Phase 2.

## Architecture & Security Model

- **Authentication (`auth.ts`)**:
  - **Firebase ID Token + Report-Level Authorization**: Browser clients send `Authorization: Bearer <firebase-id-token>`. Verified via `firebase-admin`, then checked against Firestore `reports/{reportId}` and `bounties/{bountyId}` so only authorized company reviewers (`organizationId`, `ownerUid`, `reviewerUids`, or `admin` role) can trigger verification.
  - **HMAC-SHA256**: Trusted server/proxy callers sign requests using `ORACLE_SHARED_SECRET` (`x-oracle-timestamp`, `x-oracle-nonce`, `x-oracle-signature`). `ORACLE_SHARED_SECRET` is strictly backend-only and never exposed to Vite/frontend code.
  - **Fail-Closed Production**: In `NODE_ENV=production`, authentication cannot be disabled.
- **Replay & Idempotency Protection (`executionStore.ts`)**:
  - HMAC callers require a unique `x-oracle-nonce` within `ORACLE_REPLAY_WINDOW_MS` (replays return `409 Conflict`).
  - Firebase callers can supply `Idempotency-Key` (or `idempotencyKey`) to safely deduplicate retries.
  - Concurrent executions for the same `reportId` are rejected with `409 Conflict`.
- **Versioned PoC Format (`validation.ts`)**:
  - Accepts `schemaVersion: "1.0"` JSON descriptors for **explicitly predefined MVP scenarios only**:
    - `reentrancy-vault-v1`
    - `access-control-bypass-v1`
    - `unchecked-withdrawal-v1`
  - **Limitation**: Predefined scenario testing does **not** validate arbitrary Solidity contracts or execute arbitrary user-supplied scripts/commands.
  - **Legacy Data**: Free-text `reproductionSteps` (non-JSON) are preserved and return `executionStatus: "completed"` with `verdict: "inconclusive"` rather than being falsely marked invalid.
- **Separated Status & Verdict (`sandbox/types.ts`)**:
  - `executionStatus`: `queued | running | completed | timed_out | error`
  - `verdict`: `reproduced | not_reproduced | inconclusive`
  - `coveragePercentage` measures **scenario assertion coverage** (`coverageMetric: "scenario_assertions"`), not full Solidity source-code coverage.

## Sandbox Isolation

- **Local Development (`ORACLE_SANDBOX_MODE=process`)**:
  - Runs predefined scenario modules via `child_process.spawn` with a stripped environment and an offline Hardhat config (`hardhat.sandbox.config.cjs`).
  - **WARNING:** `process` mode is **not a security boundary** and is blocked in `NODE_ENV=production`.
- **Production (`ORACLE_SANDBOX_MODE=docker`, required in production)**:
  - Runs `evmWorker.ts` inside `oracle/service/Dockerfile` with `--network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges --memory=256m --cpus=0.5 --pids-limit=64`.
  - Never mounts `/var/run/docker.sock` into the container.
  - Fails safely (`503`) if Docker is unavailable—never falls back to `process` mode.

## Windows Docker Setup & Local Environment Configuration

1. **Install Docker Desktop on Windows**:
   - Enable WSL 2 in Windows Features (`wsl --install`) and restart if prompted.
   - Install **Docker Desktop for Windows** with the **WSL 2 backend** enabled.
   - Start Docker Desktop and verify in PowerShell:
     ```powershell
     docker info
     ```
2. **Build the Sandbox Image**:
   ```powershell
   docker build -f oracle/service/Dockerfile -t trustx-oracle-sandbox:latest .
   ```
3. **Configure `.env`** (see `.env.example` for all separated `VITE_*` and `ORACLE_*` variables):
   - Local dev without Docker:
     ```env
     NODE_ENV=development
     ORACLE_PORT=8787
     ORACLE_SANDBOX_MODE=process
     ORACLE_SHARED_SECRET=replace_with_random_32_byte_hex_secret
     ```
   - Production / Docker-isolated verification:
     ```env
     NODE_ENV=production
     ORACLE_SANDBOX_MODE=docker
     ORACLE_DOCKER_IMAGE=trustx-oracle-sandbox:latest
     ORACLE_SHARED_SECRET=replace_with_random_32_byte_hex_secret
     FIREBASE_PROJECT_ID=your_firebase_project_id
     ```
4. **Start Commands**:
   - Oracle service only: `npm run oracle:start`
   - Frontend only: `npm run dev`
   - Frontend + Oracle together: `npm run dev:all`
   - Oracle test suite: `npm run oracle:test`
