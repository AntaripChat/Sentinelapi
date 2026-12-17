// Databases in Docker, apps on your machine with hot reload.
import { spawn } from 'node:child_process';
import { ensureEnv, root, run } from './lib.mjs';

ensureEnv();
run('docker', ['compose', 'up', '--build', '--detach', '--wait', 'postgres', 'redis', 'mailpit']);
run('docker', ['compose', 'run', '--build', '--rm', 'migrate']);
run('pnpm', ['generate']);
run('pnpm', ['--filter', '@sentinelapi/shared', 'build']);
process.loadEnvFile(`${root}.env`);

const apps = [
  ['@sentinelapi/api', 'dev:api', '4100'],
  ['@sentinelapi/api', 'dev:ingest', '4101'],
  ['@sentinelapi/api', 'dev:worker', '4102'],
  ['@sentinelapi/web', 'dev', '3100'],
];
const children = apps.map(([filter, script, PORT]) =>
  spawn('pnpm', ['--filter', filter, script], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, PORT },
  }),
);
const stop = () => children.forEach((child) => child.kill('SIGTERM'));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
// If one app stops, stop the rest, so a crash is noticed.
children.forEach((child) => child.on('exit', stop));
