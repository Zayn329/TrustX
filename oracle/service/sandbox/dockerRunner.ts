import { spawn } from 'node:child_process';
import type { ScenarioWorkerInput, ScenarioWorkerOutput } from './types.ts';

export class SandboxUnavailableError extends Error {
  readonly statusCode = 503;
  constructor(message: string) {
    super(message);
    this.name = 'SandboxUnavailableError';
  }
}

export class SandboxTimeoutError extends Error {
  readonly statusCode = 504;
  constructor(message: string) {
    super(message);
    this.name = 'SandboxTimeoutError';
  }
}

export async function isDockerAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    const proc = spawn('docker', ['info', '--format', '{{.ServerVersion}}'], {
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      resolve(false);
    }, 3000);
    proc.on('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}

/**
 * Runs a predefined scenario inside an isolated Docker container:
 * - No network access (--network=none)
 * - Read-only root filesystem (--read-only) with bounded noexec /tmp
 * - Dropped Linux capabilities (--cap-drop=ALL, --security-opt=no-new-privileges)
 * - Strict memory, CPU, and PID limits
 * - Never mounts the Docker socket or host .env
 */
export async function runInDockerSandbox(
  input: ScenarioWorkerInput,
  dockerImage: string,
  timeoutMs: number
): Promise<ScenarioWorkerOutput> {
  const available = await isDockerAvailable();
  if (!available) {
    throw new SandboxUnavailableError(
      'Docker daemon is unavailable; refusing to fall back to unsandboxed process mode.'
    );
  }

  return new Promise<ScenarioWorkerOutput>((resolve, reject) => {
    const args = [
      'run',
      '--rm',
      '-i',
      '--network=none',
      '--read-only',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--memory=256m',
      '--cpus=0.5',
      '--pids-limit=64',
      '--tmpfs',
      '/tmp:rw,noexec,nosuid,size=64m',
      dockerImage
    ];

    const child = spawn('docker', args, {
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(new SandboxTimeoutError(`Docker sandbox execution timed out after ${timeoutMs}ms`));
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
      reject(new SandboxUnavailableError(`Failed to start Docker sandbox: ${err.message}`));
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(stdout.trim()) as ScenarioWorkerOutput;
        if (code !== 0) {
          reject(new Error(parsed.errorMessage || `Docker sandbox exited with code ${code}`));
          return;
        }
        resolve(parsed);
      } catch {
        reject(
          new Error(
            `Docker sandbox returned invalid output (exit=${code}): ${stderr.trim() || stdout.trim() || 'empty output'}`
          )
        );
      }
    });

    child.stdin.write(JSON.stringify(input));
    child.stdin.end();
  });
}
