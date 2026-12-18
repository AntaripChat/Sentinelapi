/**
 * A small shop API for trying out SentinelAPI. It is slow and fails now and then on purpose.
 *
 * By default it also has security weaknesses on purpose, so the security checks have something to
 * find. Start it with SAFE=1 to get the same API with every recommendation followed.
 */
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { SentinelAPI } from '@sentinelapi/node';
import Fastify from 'fastify';

const safe = process.env.SAFE === '1';
const app = Fastify({ logger: { level: 'warn' } });

await app.register(
  SentinelAPI({
    apiKey: process.env.SENTINEL_API_KEY,
    endpoint: process.env.SENTINEL_ENDPOINT ?? 'http://localhost:8088',
    environment: (process.env.SENTINEL_ENVIRONMENT ?? 'development') as 'development',
    ignoreRoutes: ['/.well-known/sentinelapi-verification.txt'],
  }),
);

if (safe) {
  await app.register(helmet);
  await app.register(rateLimit, { max: 1_000, timeWindow: '1 minute' });
  await app.register(cors, { origin: ['https://shop.example.com'], credentials: true });
} else {
  // Weak on purpose: tells everyone what runs here, and lets every website read answers.
  app.addHook('onSend', async (request, reply) => {
    reply.header('x-powered-by', 'Express');
    if (request.headers.origin) {
      reply.header('access-control-allow-origin', request.headers.origin);
      reply.header('access-control-allow-credentials', 'true');
    }
  });
}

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
const loginSchema = {
  body: {
    type: 'object',
    additionalProperties: true,
    properties: { email: { type: 'string' }, password: { type: 'string' } },
  },
};
app.post('/login', safe ? { schema: loginSchema } : {}, async (_request, reply) => {
  await wait(60 + Math.random() * 60);
  if (Math.random() < 0.2) return reply.code(401).send({ error: 'Wrong password' });
  const flags = safe ? '; HttpOnly; Secure; SameSite=Lax' : '';
  return reply.header('set-cookie', `session=demo${flags}; Path=/`).send({ ok: true });
});

const orderSchema = {
  body: {
    type: 'object',
    required: ['productId', 'quantity'],
    additionalProperties: false,
    properties: {
      productId: { type: 'string', maxLength: 20 },
      quantity: { type: 'integer', minimum: 1, maximum: 100 },
    },
  },
};
// Without a schema on purpose in the weak version.
app.post('/orders', safe ? { schema: orderSchema } : {}, async () => {
  await wait(80 + Math.random() * 250);
  // Set FAILURE_RATE=0.5 to see an error-rate alert.
  if (Math.random() < Number(process.env.FAILURE_RATE ?? 0.01)) {
    throw new Error('payment provider did not answer');
  }
  return { ok: true };
});

if (!safe) {
  // Left over from debugging, on purpose: reachable by anyone.
  app.get('/debug/config', () => ({ featureFlags: { newCheckout: true } }));
}

await app.listen({ port: Number(process.env.PORT ?? 3200), host: process.env.HOST ?? '127.0.0.1' });
console.log(`Demo API on http://localhost:3200 (${safe ? 'fixed' : 'with weaknesses'})`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close());
}
