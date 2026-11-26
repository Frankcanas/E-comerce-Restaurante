import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(__dirname, '..');
const tscBin = path.resolve(apiRoot, '..', '..', 'node_modules', 'typescript', 'bin', 'tsc');

console.log('[api:dev] Compilando TypeScript con metadata de decoradores NestJS...');
execFileSync(process.execPath, [tscBin, '-p', 'tsconfig.json'], {
  cwd: apiRoot,
  stdio: 'inherit',
});

const tscWatch = spawn(
  process.execPath,
  [tscBin, '-p', 'tsconfig.json', '--watch', '--preserveWatchOutput'],
  { cwd: apiRoot, stdio: 'inherit' },
);

const nodeWatch = spawn(process.execPath, ['--watch', 'dist/main.js'], {
  cwd: apiRoot,
  stdio: 'inherit',
});

function shutdown() {
  tscWatch.kill();
  nodeWatch.kill();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
