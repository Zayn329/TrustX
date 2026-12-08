import fs from 'node:fs';
import path from 'node:path';
import type { SandboxMode } from './sandbox/types.ts';

export interface OracleServiceConfig {
  nodeEnv: string;
  isProduction: boolean;
  host: string;
  port: number;
  requireAuth: boolean;
  sharedSecret: string | undefined;
  firebaseProjectId: string | undefined;
  firebaseServiceAccountJson: string | undefined;
  sandboxMode: SandboxMode;
  dockerImage: string;
  executionTimeoutMs: number;
  maxConcurrentJobs: number;
  maxBodyBytes: number;
  replayWindowMs: number;
  oracleSignerPrivateKey: string | undefined;
  escrowContractAddress: string | undefined;
  oracleChainId: number;
  attestationTtlSeconds: number;
}

export function loadBackendEnv(envPath = path.resolve(process.cwd(), '.env')): void {
  if (!fs.existsSync(envPath)) return;
  for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    // Never load VITE_ variables as backend secrets or overwrite existing process.env
    let value = line.slice(separator + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

export function loadOracleConfig(env: NodeJS.ProcessEnv = process.env): OracleServiceConfig {
  const nodeEnv = (env.NODE_ENV || 'development').trim();
  const isProduction = nodeEnv === 'production';

  if (isProduction && env.ORACLE_REQUIRE_AUTH === 'false') {
    throw new Error('ORACLE_REQUIRE_AUTH cannot be disabled in production');
  }
  const requireAuth = isProduction ? true : env.ORACLE_REQUIRE_AUTH !== 'false';

  const rawMode = env.ORACLE_SANDBOX_MODE?.trim();
  if (rawMode && rawMode !== 'process' && rawMode !== 'docker') {
    throw new Error(`Invalid ORACLE_SANDBOX_MODE: ${rawMode}. Must be 'process' or 'docker'.`);
  }
  if (isProduction && rawMode === 'process') {
    throw new Error('ORACLE_SANDBOX_MODE=process is forbidden in production; Docker isolation is required.');
  }
  const sandboxMode: SandboxMode = isProduction ? 'docker' : (rawMode as SandboxMode) || 'process';

  const sharedSecret = env.ORACLE_SHARED_SECRET?.trim() || undefined;
  const firebaseProjectId = env.FIREBASE_PROJECT_ID?.trim() || env.VITE_FIREBASE_PROJECT_ID?.trim() || undefined;
  const firebaseServiceAccountJson = env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim() || undefined;

  if (isProduction && !sharedSecret && !firebaseProjectId && !firebaseServiceAccountJson && !env.GOOGLE_APPLICATION_CREDENTIALS) {
    throw new Error('Production Oracle service requires ORACLE_SHARED_SECRET or Firebase Admin credentials');
  }

  return {
    nodeEnv,
    isProduction,
    host: env.ORACLE_HOST?.trim() || '127.0.0.1',
    port: parsePositiveInt(env.ORACLE_PORT, 8787, 'ORACLE_PORT'),
    requireAuth,
    sharedSecret,
    firebaseProjectId,
    firebaseServiceAccountJson,
    sandboxMode,
    dockerImage: env.ORACLE_DOCKER_IMAGE?.trim() || 'trustx-oracle-sandbox:latest',
    executionTimeoutMs: parsePositiveInt(env.ORACLE_EXECUTION_TIMEOUT_MS, 15000, 'ORACLE_EXECUTION_TIMEOUT_MS'),
    maxConcurrentJobs: parsePositiveInt(env.ORACLE_MAX_CONCURRENT_JOBS, 4, 'ORACLE_MAX_CONCURRENT_JOBS'),
    maxBodyBytes: parsePositiveInt(env.ORACLE_MAX_BODY_BYTES, 32768, 'ORACLE_MAX_BODY_BYTES'),
    replayWindowMs: parsePositiveInt(env.ORACLE_REPLAY_WINDOW_MS, 300000, 'ORACLE_REPLAY_WINDOW_MS'),
    // Private signing key is backend-only and must NEVER be read from VITE_* variables.
    oracleSignerPrivateKey: env.ORACLE_SIGNER_PRIVATE_KEY?.trim() || undefined,
    escrowContractAddress:
      env.ESCROW_CONTRACT_ADDRESS?.trim() || env.VITE_TRUST_BOUNTY_ESCROW_ADDRESS?.trim() || undefined,
    oracleChainId: parsePositiveInt(env.ORACLE_CHAIN_ID || env.VITE_CHAIN_ID, 11155111, 'ORACLE_CHAIN_ID'),
    attestationTtlSeconds: parsePositiveInt(
      env.ORACLE_ATTESTATION_TTL_SECONDS,
      3600,
      'ORACLE_ATTESTATION_TTL_SECONDS'
    )
  };
}
