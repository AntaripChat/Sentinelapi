// Checks a running stack from the outside, through Nginx.
import assert from 'node:assert/strict';

const base = process.env.SMOKE_URL ?? 'http://localhost:8088';
const get = (path, init) => fetch(base + path, init);

const checks = {
  'landing page is served with a strict policy': async () => {
    const response = await get('/');
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Secure your APIs\. Monitor everything\./);
    const policy = response.headers.get('content-security-policy');
    assert.match(policy, /script-src 'self' 'nonce-/);
    assert.doesNotMatch(policy, /unsafe/);
    assert.equal(response.headers.get('x-powered-by'), null);
  },
  'API answers with the standard error format': async () => {
    const response = await get('/api/v1/nothing-here');
    assert.equal(response.status, 404);
    const body = await response.json();
    assert.equal(body.code, 'NOT_FOUND');
    assert.equal(body.requestId, response.headers.get('x-request-id'));
  },
  'ingestion is answered by its own process': async () => {
    const response = await get('/api/v1/ingestion/events', { method: 'POST' });
    assert.equal(response.status, 401);
    assert.equal((await response.json()).code, 'INVALID_API_KEY');
  },
  'health checks are not public': async () => {
    const response = await get('/health/ready');
    assert.equal(response.status, 404);
    assert.doesNotMatch(await response.text(), /postgres/);
  },
  'large bodies are refused': async () => {
    const response = await get('/api/v1/x', { method: 'POST', body: 'x'.repeat(70_000) });
    assert.equal(response.status, 413);
  },
};

// The whole path a new user takes, with the real email queue and a real mail server.
const mail = process.env.SMOKE_MAIL_URL ?? 'http://localhost:8035';

async function linkToken(to) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const search = new URLSearchParams({ query: `to:"${to}"` });
    const { messages } = await (await fetch(`${mail}/api/v1/search?${search}`)).json();
    if (messages.length > 0) {
      const { Text } = await (await fetch(`${mail}/api/v1/message/${messages[0].ID}`)).json();
      return /#token=([\w-]+)/.exec(Text)[1];
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`no email arrived for ${to}`);
}

checks['a new user can sign up, create an API key, send an event and see it counted'] =
  async () => {
    const email = `smoke-${Date.now()}@example.com`;
    const password = 'violet-otter-canyon-42'; // gitleaks:allow (test data only)
    const call = async (method, path, status, body, headers = {}) => {
      const response = await get(`/api/v1${path}`, {
        method,
        headers: { ...(body && { 'content-type': 'application/json' }), ...headers },
        ...(body && { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      assert.equal(response.status, status, `${method} ${path}: ${text}`);
      return text ? JSON.parse(text) : undefined;
    };
    await call('POST', '/auth/register', 202, { name: 'Smoke', email, password });
    const token = await linkToken(email);
    const { accessToken } = await call('POST', '/auth/verify-email', 200, { token, password });
    const auth = { authorization: `Bearer ${accessToken}` };
    const org = await call('POST', '/organizations', 201, { name: 'Smoke test' }, auth);
    const tenant = { ...auth, 'x-organization-id': org.id };
    const project = await call('POST', '/projects', 201, { name: 'Shop' }, tenant);
    const keys = `/environments/${project.environments[0].id}/api-keys`;
    const { key } = await call('POST', keys, 201, { name: 'smoke' }, tenant);
    assert.match(key, /^snt_dev_/);
    const at = new Date();
    const event = {
      occurredAt: at.toISOString(),
      method: 'GET',
      route: '/smoke',
      status: 200,
      durationMs: 5,
      errorCategory: 'NONE',
    };
    const batch = {
      batchId: crypto.randomUUID(),
      environment: 'development',
      sdk: { name: 'smoke', version: '0' },
      events: [event],
    };
    await call('POST', '/ingestion/events', 202, batch, { authorization: `Bearer ${key}` });
    const range = new URLSearchParams({
      environmentId: project.environments[0].id,
      from: new Date(at - 3_600_000).toISOString(),
      to: new Date(at.getTime() + 60_000).toISOString(),
    });
    let requests = 0;
    for (let attempt = 0; attempt < 40 && requests === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      const metrics = await call(
        'GET',
        `/projects/${project.id}/metrics?${range}`,
        200,
        null,
        tenant,
      );
      requests = metrics.totals.requests;
    }
    assert.equal(requests, 1);
    await call('DELETE', `/organizations/${org.id}`, 204, { confirmName: org.name }, auth);
    await call('DELETE', '/me', 204, { password }, auth);
  };

let failed = 0;
for (const [name, check] of Object.entries(checks)) {
  try {
    await check();
    console.log(`ok    ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL  ${name}\n      ${error.message}`);
  }
}
process.exit(failed ? 1 : 0);
