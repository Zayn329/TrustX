import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { executePredefinedScenario } from './scenarios.ts';
import type { ScenarioWorkerInput, ScenarioWorkerOutput } from './types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function readStdinJson(): Promise<ScenarioWorkerInput> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as ScenarioWorkerInput;
}

async function main(): Promise<void> {
  // Force Hardhat to use the isolated offline sandbox config (no .env, no external RPCs)
  process.env.HARDHAT_CONFIG = path.resolve(__dirname, 'hardhat.sandbox.config.cjs');

  const input = await readStdinJson();
  const hreModule = await import('hardhat');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const hre = (hreModule.default || hreModule) as any;

  const result: ScenarioWorkerOutput = await executePredefinedScenario(
    input.scenarioId,
    input.params,
    hre.ethers
  );

  process.stdout.write(JSON.stringify(result));
}

main().catch((err) => {
  const errorOutput: ScenarioWorkerOutput = {
    verdict: 'inconclusive',
    vulnerabilityCategory: 'Sandbox Execution Error',
    executedAssertions: 0,
    totalAssertions: 1,
    coveragePercentage: 0,
    logs: [],
    errorMessage: err instanceof Error ? err.message : String(err)
  };
  process.stdout.write(JSON.stringify(errorOutput));
  process.exitCode = 1;
});
