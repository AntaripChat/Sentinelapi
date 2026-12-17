// How much time the SDK adds to a request. Run "pnpm --filter @sentinelapi/node build" first.
import { createServer } from 'node:http';
import Fastify from 'fastify';
import { SentinelAPI } from './dist/index.js';

const collector = createServer((request, response) => {
  request.resume();
  request.on('end', () => response.writeHead(202).end('{}'));
});
await new Promise((resolve) => collector.listen(0, '127.0.0.1', resolve));
const endpoint = `http://127.0.0.1:${collector.address().port}`;

async function build(enabled) {
  const app = Fastify();
  app.register(SentinelAPI({ apiKey: 'k', endpoint, environment: 'production', enabled }));
  app.get('/items/:id', () => ({ ok: true }));
  await app.ready();
  return app;
}

const apps = { without: await build(false), with: await build(true) };
const times = { without: [], with: [] };
// Alternating, so that a busy moment of the machine hits both in the same way.
for (let i = 0; i < 60_000; i += 1) {
  const name = i % 2 ? 'with' : 'without';
  const start = process.hrtime.bigint();
  await apps[name].inject('/items/1');
  if (i > 10_000) times[name].push(Number(process.hrtime.bigint() - start) / 1e6);
}
for (const [name, list] of Object.entries(times)) {
  list.sort((a, b) => a - b);
  const at = (share) => list[Math.floor(list.length * share)].toFixed(3);
  console.log(`${name.padEnd(8)} P50 ${at(0.5)} ms   P95 ${at(0.95)} ms   P99 ${at(0.99)} ms`);
}
await Promise.all(Object.values(apps).map((app) => app.close()));
collector.close();
