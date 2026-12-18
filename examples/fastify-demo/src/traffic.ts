/** Sends steady traffic to the demo API until you stop it. */
const base = process.env.DEMO_URL ?? 'http://127.0.0.1:3200';
const perSecond = Number(process.env.RATE ?? 10);

const requests: [weight: number, method: string, path: string][] = [
  [50, 'GET', '/products'],
  [30, 'GET', '/products/1'],
  [5, 'GET', '/products/999'],
  [10, 'POST', '/login'],
  [10, 'POST', '/orders'],
  [1, 'GET', '/old-page'],
  [1, 'GET', '/debug/config'],
];
const total = requests.reduce((sum, [weight]) => sum + weight, 0);

function pick() {
  let rest = Math.random() * total;
  return requests.find(([weight]) => (rest -= weight) <= 0) ?? ([1, 'GET', '/products'] as const);
}

console.log(`About ${perSecond} requests per second to ${base}. Stop with Ctrl+C.`);
setInterval(() => {
  const [, method, path] = pick();
  // Browsers on several sites, as far as CORS is concerned.
  const origin = `https://site-${Math.floor(Math.random() * 5)}.example`;
  const body = method === 'POST' ? JSON.stringify({ productId: '1', quantity: 1 }) : undefined;
  const headers = { origin, ...(body && { 'content-type': 'application/json' }) };
  fetch(base + path, { method, headers, ...(body && { body }) }).catch(() => undefined);
}, 1000 / perSecond);
