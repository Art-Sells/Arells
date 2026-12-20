import { fork, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { constants } from 'node:os';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const nextArgs = process.argv.slice(2);
const web = spawn(process.execPath, [require.resolve('next/dist/bin/next'), 'dev', ...nextArgs], {
  stdio: 'inherit',
});

const showHelp = nextArgs.some((arg) => arg === '--help' || arg === '-h');
const sync = showHelp ? undefined : fork(
  fileURLToPath(new URL('./prime-local-portfolio-feed.cjs', import.meta.url)),
  ['--watch'],
  { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] },
);
sync?.on('error', (error) => {
  console.error('[local conversations] Could not start sync:', error.code);
});

web.once('error', (error) => {
  console.error('Could not start Next.js:', error.code);
  process.exitCode = 1;
  sync?.kill();
});
web.once('exit', (code, signal) => {
  process.exitCode ??= signal ? 128 + constants.signals[signal] : (code ?? 1);
  sync?.kill();
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    process.exitCode = 128 + constants.signals[signal];
    sync?.kill();
    web.kill(signal);
  });
}
