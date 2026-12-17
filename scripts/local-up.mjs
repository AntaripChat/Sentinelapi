// Builds and starts everything in Docker. Needs only Node.js and Docker.
import { ensureEnv, run } from './lib.mjs';

ensureEnv();
run('docker', ['compose', '--profile', 'app', 'up', '--build', '--detach', '--wait']);
console.log(`
SentinelAPI   http://localhost:8088
Test inbox    http://localhost:8035

Stop it with: docker compose --profile app down`);
