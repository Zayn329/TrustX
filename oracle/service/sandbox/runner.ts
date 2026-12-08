import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { OracleServiceConfig } from '../config.ts';
import { runInDockerSandbox, SandboxTimeoutError, SandboxUnavailableError } from './dockerRunner.ts';
import type { ScenarioWorkerInput, ScenarioWorkerOutput } from './types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export class ConcurrencyLimitError extends Error {
  readonly statusCode = 429;
  constructor(message: string) {
    super(message);
    this.name = 'ConcurrencyLimitError';
  }
}

/**
 * Local-development-only process runner for predefined trusted scenarios.
 * WARNING: child_process is NOT a security boundary and MUST NOT be used in production.
 */
async function runInLocalDevProcess(
  input: ScenarioWorkerInput,
  timeoutMs: number
): Promise<ScenarioWorkerOutput> {
  const workerPath = path.resolve(__dirname, 'evmWorker.ts');

  return new Promise<ScenarioWorkerOutput>((resolve, reject) => {
    // Minimal sanitized environment: strips ORACLE_SHARED_SECRET, DEPLOYER_PRIVATE_KEY, etc.
    const cleanEnv: NodeJS.ProcessEnv = {
      NODE_ENV: 'development',
      PATH: process.env.PATH,
      SYSTEMROOT: process.env.SYSTEMROOT,
      ComSpec: process.env.ComSpec,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP
    };

    const child = spawn(
      process.execPath,
      ['--experimental-strip-types', '--no-warnings', '--max-old-space-size=256', workerPath],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: cleanEnv
      }
    );

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(new SandboxTimeoutError(`Local process worker timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(stdout.trim()) as ScenarioWorkerOutput;
        if (code !== 0) {
          reject(new Error(parsed.errorMessage || `Process worker exited with code ${code}`));
          return;
        }
        resolve(parsed);
      } catch {
        reject(
          new Error(
            `Process worker returned invalid output (exit=${code}): ${stderr.trim() || stdout.trim() || 'empty output'}`
          )
        );
      }
    });

    child.stdin.write(JSON.stringify(input));
    child.stdin.end();
  });
}

export class SandboxRunner {
  private activeJobs = 0;
  private readonly config: OracleServiceConfig;

  constructor(config: OracleServiceConfig) {
    this.config = config;
  }

  getActiveJobs(): number {
    return this.activeJobs;
  }

  async run(input: ScenarioWorkerInput): Promise<ScenarioWorkerOutput> {
    if (this.activeJobs >= this.config.maxConcurrentJobs) {
      throw new ConcurrencyLimitError(
        `Oracle sandbox capacity reached (${this.config.maxConcurrentJobs} concurrent jobs)`
      );
    }

    if (this.config.isProduction && this.config.sandboxMode !== 'docker') {
      throw new SandboxUnavailableError('Production mode requires Docker sandbox isolation');
    }

    this.activeJobs++;
    try {
      if (this.config.sandboxMode === 'docker') {
        return await runInDockerSandbox(
          input,
          this.config.dockerImage,
          this.config.executionTimeoutMs
        );
      }
      return await runInLocalDevProcess(input, this.config.executionTimeoutMs);
    } finally {
      this.activeJobs--;
    }
  }
}

export { SandboxTimeoutError, SandboxUnavailableError };
