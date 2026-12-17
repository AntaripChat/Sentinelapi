import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const tsc = path.join(packageRoot, 'node_modules/.bin/tsc');
let project: string;
const run = (command: string, args: string[], cwd = project) =>
  execFileSync(command, args, { cwd, encoding: 'utf8', stdio: 'pipe' });

const USE = `const app = Fastify();
app.register(SentinelAPI({ apiKey: 'k', endpoint: 'http://127.0.0.1:1', environment: 'production', onError() {} }));
app.get('/', () => 'ok');
app.inject('/').then(async (r) => { console.log(r.statusCode); await app.close(); });`;

/** Installs the packed file in an empty project, as a customer would. */
beforeAll(() => {
  project = mkdtempSync(path.join(tmpdir(), 'sentinel-sdk-'));
  run('pnpm', ['pack', '--pack-destination', project], packageRoot);
  const archive = readdirSync(project).find((file) => file.endsWith('.tgz')) ?? '';
  writeFileSync(path.join(project, 'package.json'), '{"name":"customer","private":true}');
  run('npm', ['install', '--no-audit', '--no-fund', `./${archive}`, 'fastify@5', '@types/node@24']);
}, 120_000);
afterAll(() => rmSync(project, { recursive: true, force: true }));

describe('the packed file', () => {
  it('works with import', () => {
    const code = `import Fastify from 'fastify';\nimport { SentinelAPI } from '@sentinelapi/node';\n${USE}`;
    writeFileSync(path.join(project, 'esm.mjs'), code);
    expect(run('node', ['esm.mjs']).trim()).toBe('200');
  });

  it('works with require', () => {
    const code = `const Fastify = require('fastify');\nconst { SentinelAPI } = require('@sentinelapi/node');\n${USE}`;
    writeFileSync(path.join(project, 'cjs.cjs'), code);
    expect(run('node', ['cjs.cjs']).trim()).toBe('200');
  });

  it('has types for both, and they reject a missing option', () => {
    const imports = `import Fastify from 'fastify';\nimport { SentinelAPI } from '@sentinelapi/node';\n`;
    writeFileSync(path.join(project, 'good.mts'), imports + USE);
    writeFileSync(path.join(project, 'good.cts'), imports + USE);
    const bad = `${imports}// @ts-expect-error environment is missing\nSentinelAPI({ apiKey: 'k', endpoint: 'x' });\nFastify();`;
    writeFileSync(path.join(project, 'bad.mts'), bad);
    const flags = [
      '--noEmit',
      '--strict',
      '--skipLibCheck',
      '--module',
      'nodenext',
      '--types',
      'node',
    ];
    expect(() => run(tsc, [...flags, 'good.mts', 'good.cts', 'bad.mts'])).not.toThrow();
  });

  it('contains only what is needed', () => {
    const files = readdirSync(path.join(project, 'node_modules/@sentinelapi/node')).sort();
    expect(files).toEqual(['README.md', 'dist', 'package.json']);
    // The "source" entry exists only inside this repository.
    const manifest = readFileSync(
      path.join(project, 'node_modules/@sentinelapi/node/package.json'),
      'utf8',
    );
    expect(manifest).not.toContain('./src/');
  });
});
