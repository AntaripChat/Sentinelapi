import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const initRoles = fileURLToPath(
  new URL('../../../infrastructure/docker/postgres/init-roles.sh', import.meta.url),
);

/** A real PostgreSQL with the production roles and every migration applied. */
export async function startDatabase() {
  const password = () => randomBytes(12).toString('hex');
  const passwords = { owner: password(), app: password(), system: password() };
  const container = await new PostgreSqlContainer('postgres:17-alpine')
    .withEnvironment({
      SENTINEL_OWNER_PASSWORD: passwords.owner,
      SENTINEL_APP_PASSWORD: passwords.app,
      SENTINEL_SYSTEM_PASSWORD: passwords.system,
    })
    .withCopyFilesToContainer([
      { source: initRoles, target: '/docker-entrypoint-initdb.d/init-roles.sh', mode: 0o755 },
    ])
    .start();
  const url = (role: keyof typeof passwords) =>
    `postgresql://sentinel_${role}:${passwords[role]}@${container.getHost()}:${container.getPort()}/sentinelapi`;
  const urls = { owner: url('owner'), app: url('app'), system: url('system') };
  prisma(['migrate', 'deploy'], urls.owner);
  return { urls, stop: () => container.stop() };
}

export function prisma(args: string[], ownerUrl: string): string {
  return execFileSync('pnpm', ['exec', 'prisma', ...args], {
    cwd: packageRoot,
    env: { ...process.env, DATABASE_URL_OWNER: ownerUrl },
    encoding: 'utf8',
  });
}
