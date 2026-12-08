const { spawn } = require('node:child_process');

const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const spawnOptions = { stdio: 'inherit', shell: process.platform === 'win32' };

const frontend = spawn(npmCmd, ['run', 'dev'], spawnOptions);
const oracle = spawn(npmCmd, ['run', 'oracle:dev'], spawnOptions);

function shutdown(signal) {
  frontend.kill(signal);
  oracle.kill(signal);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

frontend.on('exit', (code) => {
  if (code && code !== 0) {
    oracle.kill('SIGTERM');
    process.exit(code);
  }
});

oracle.on('exit', (code) => {
  if (code && code !== 0) {
    frontend.kill('SIGTERM');
    process.exit(code);
  }
});
