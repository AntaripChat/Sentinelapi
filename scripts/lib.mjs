import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('..', import.meta.url));
const envFile = `${root}.env`;

const parse = (text) =>
  new Map([...text.matchAll(/^(\w+)=(.*)$/gm)].map(([, name, value]) => [name, value]));

/**
 * Creates .env with random secrets, or adds settings that are new since it was created.
 * Existing values are never changed.
 */
export function ensureEnv() {
  const example = readFileSync(`${root}.env.example`, 'utf8');
  const existing = existsSync(envFile) ? readFileSync(envFile, 'utf8') : '';
  const values = parse(existing);
  const added = [];
  for (const [name, value] of parse(example)) {
    if (values.has(name)) continue;
    let chosen = value;
    if (value === 'change-me') chosen = randomBytes(32).toString('base64url');
    // Passwords appear inside URLs, and their variables come first in the example.
    chosen = chosen.replace(
      /(sentinel_\w+):change-me@/,
      (_, role) => `${role}:${values.get(`${role.toUpperCase()}_PASSWORD`)}@`,
    );
    values.set(name, chosen);
    added.push(`${name}=${chosen}`);
  }
  if (added.length === 0) return;
  const separator = existing === '' || existing.endsWith('\n') ? '' : '\n';
  writeFileSync(envFile, `${existing}${separator}${added.join('\n')}\n`, { mode: 0o600 });
  console.log(`Added ${added.length} settings to .env.`);
}

export function run(command, args) {
  const { status, error } = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (error) console.error(`Could not run ${command}: ${error.message}`);
  if (status !== 0) process.exit(status ?? 1);
}
