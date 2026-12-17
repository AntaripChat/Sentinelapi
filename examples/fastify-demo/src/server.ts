/**
 * A small shop API for trying out SentinelAPI. It is slow and fails now and then on purpose.
 * Everything it reports is real traffic to this process.
 */
import { SentinelAPI } from '@sentinelapi/node';
import Fastify from 'fastify';

const app = Fastify({ logger: { level: 'warn' } });

await app.register(
  SentinelAPI({
    apiKey: process.env.SENTINEL_API_KEY,
    endpoint: process.env.SENTINEL_ENDPOINT ?? 'http://localhost:8088',
    environment: 'development',
    ignoreRoutes: ['/.well-known/sentinelapi-verification.txt'],
  }),
);

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const products = new Map([
  ['1', { id: '1', name: 'Tea', price: 4.5 }],
  ['2', { id: '2', name: 'Coffee', price: 7 }],
]);

app.get('/health', () => ({ status: 'ok' }));
// Proves to SentinelAPI that you control this host.
app.get('/.well-known/sentinelapi-verification.txt', () => process.env.SENTINEL_VERIFICATION ?? '');

app.get('/products', async () => {
  await wait(5 + Math.random() * 20);
  return [...products.values()];
});
app.get<{ Params: { id: string } }>('/products/:id', async (request, reply) => {
  await wait(3 + Math.random() * 10);
  return products.get(request.params.id) ?? reply.code(404).send({ error: 'Not found' });
});
app.post('/login', async (_request, reply) => {
  await wait(60 + Math.random() * 60);
  return Math.random() < 0.2 ? reply.code(401).send({ error: 'Wrong password' }) : { ok: true };
});
app.post('/orders', async () => {
  await wait(80 + Math.random() * 250);
  // Set FAILURE_RATE=0.5 to see an error-rate alert.
  if (Math.random() < Number(process.env.FAILURE_RATE ?? 0.01)) {
    throw new Error('payment provider did not answer');
  }
  return { ok: true };
});

await app.listen({ port: Number(process.env.PORT ?? 3200), host: process.env.HOST ?? '127.0.0.1' });
console.log('Demo API on http://localhost:3200');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close());
}
