import { describe, expect, it } from 'vitest';
import { RULES, runRules, securityScore } from '../src/index.js';
import type { Evidence, Posture, SafeChecks, SpecSummary } from '../src/index.js';

/** A well-configured app. Each test breaks one thing. */
function posture(
  changes: { responses?: Partial<Posture['responses']> } & Partial<Omit<Posture, 'responses'>> = {},
): Posture {
  const { responses, ...rest } = changes;
  return {
    routes: [
      {
        method: 'GET',
        url: '/products',
        hasBodySchema: false,
        hasQuerySchema: true,
        anonymousSuccess: true,
      },
      {
        method: 'POST',
        url: '/orders',
        hasBodySchema: true,
        hasQuerySchema: false,
        anonymousSuccess: false,
      },
    ],
    plugins: ['@fastify/helmet', '@fastify/rate-limit', '@fastify/cors'],
    ...rest,
    responses: {
      sampled: 100,
      httpsRequests: 100,
      httpRequests: 0,
      headerCounts: {
        'strict-transport-security': 100,
        'x-content-type-options': 100,
        'x-ratelimit-limit': 100,
      },
      hstsMaxAgeMin: 31_536_000,
      serverHeaderHasVersion: false,
      cors: { wildcard: false, credentials: true, echoedOrigins: 1 },
      cookies: { total: 5, withoutSecure: 0, withoutHttpOnly: 0, withoutSameSite: 0 },
      status429: 0,
      ...responses,
    },
  };
}

const spec = (changes: Partial<SpecSummary> = {}): SpecSummary => ({
  operations: [
    { method: 'GET', path: '/products', hasSecurity: false, requestBody: 'none' },
    { method: 'POST', path: '/orders', hasSecurity: true, requestBody: 'with-schema' },
  ],
  securitySchemes: [{ name: 'bearer', type: 'http', scheme: 'bearer' }],
  ...changes,
});

const traffic = [
  { method: 'GET', route: '/products', requests: 100, rateLimited: 0 },
  { method: 'POST', route: '/orders', requests: 20, rateLimited: 0 },
];

const good: Evidence = { environment: 'PRODUCTION', posture: posture(), spec: spec(), traffic };

function outcome(ruleId: string, evidence: Evidence) {
  const result = runRules(evidence).find((item) => item.ruleId === ruleId);
  if (!result) throw new Error(`no rule ${ruleId}`);
  return result;
}
const findings = (ruleId: string, evidence: Evidence) => {
  const result = outcome(ruleId, evidence);
  if (result.status !== 'ran') throw new Error(`${ruleId} skipped: ${result.reason}`);
  return result.findings;
};

const safe = (changes: Partial<SafeChecks>): SafeChecks => ({
  baseUrl: 'https://api.example.com',
  ...changes,
});
const ok = (headers: Record<string, string> = {}, body = '') => ({ status: 200, headers, body });

/** [rule, evidence with the problem, expected severity] */
const BROKEN: [string, Evidence, string][] = [
  ['SEC-001', { ...good, posture: posture({ responses: { headerCounts: {} } }) }, 'MEDIUM'],
  [
    'SEC-002',
    { ...good, posture: posture({ responses: { headerCounts: { 'x-ratelimit-limit': 100 } } }) },
    'LOW',
  ],
  [
    'SEC-003',
    {
      ...good,
      posture: posture({
        responses: { cors: { wildcard: false, credentials: true, echoedOrigins: 7 } },
      }),
    },
    'HIGH',
  ],
  [
    'SEC-004',
    { ...good, posture: posture({ plugins: [], responses: { headerCounts: {} } }) },
    'MEDIUM',
  ],
  ['SEC-005', { ...good, posture: posture({ responses: { httpRequests: 5 } }) }, 'HIGH'],
  [
    'SEC-006',
    {
      ...good,
      posture: posture({
        routes: [
          {
            method: 'GET',
            url: '/debug/config',
            hasBodySchema: false,
            hasQuerySchema: false,
            anonymousSuccess: true,
          },
        ],
      }),
    },
    'CRITICAL',
  ],
  [
    'SEC-007',
    {
      ...good,
      safeChecks: safe({
        notFound: {
          status: 404,
          headers: {},
          body: 'Error\n    at handler (/srv/app/index.js:12:5)',
        },
      }),
    },
    'MEDIUM',
  ],
  [
    'SEC-008',
    {
      ...good,
      spec: spec({
        operations: [
          { method: 'DELETE', path: '/orders/:id', hasSecurity: false, requestBody: 'none' },
        ],
      }),
    },
    'HIGH',
  ],
  [
    'SEC-009',
    { ...good, spec: spec({ securitySchemes: [{ name: 'key', type: 'apiKey', in: 'query' }] }) },
    'MEDIUM',
  ],
  [
    'SEC-010',
    {
      ...good,
      posture: posture({
        routes: [
          {
            method: 'POST',
            url: '/orders',
            hasBodySchema: false,
            hasQuerySchema: false,
            anonymousSuccess: false,
          },
        ],
      }),
    },
    'MEDIUM',
  ],
  [
    'SEC-011',
    {
      ...good,
      posture: posture({
        responses: {
          cookies: { total: 5, withoutSecure: 0, withoutHttpOnly: 5, withoutSameSite: 0 },
        },
      }),
    },
    'MEDIUM',
  ],
  [
    'SEC-012',
    {
      ...good,
      posture: posture({
        routes: [
          {
            method: 'GET',
            url: '/docs',
            hasBodySchema: false,
            hasQuerySchema: false,
            anonymousSuccess: true,
          },
        ],
      }),
    },
    'LOW',
  ],
  [
    'SEC-013',
    {
      ...good,
      traffic: [
        ...traffic,
        { method: 'GET', route: '/internal/stats', requests: 3, rateLimited: 0 },
      ],
    },
    'LOW',
  ],
  [
    'SEC-014',
    { ...good, posture: posture({ responses: { headerCounts: { 'x-powered-by': 4 } } }) },
    'INFORMATIONAL',
  ],
];

/** [rule, evidence without what the rule needs] */
const UNKNOWN: [string, Evidence][] = [
  ['SEC-001', { environment: 'PRODUCTION' }],
  ['SEC-001', { ...good, posture: posture({ responses: { httpsRequests: 0, headerCounts: {} } }) }],
  ['SEC-002', { environment: 'PRODUCTION' }],
  ['SEC-003', { environment: 'PRODUCTION' }],
  ['SEC-004', { environment: 'PRODUCTION', traffic }],
  ['SEC-005', { environment: 'PRODUCTION' }],
  ['SEC-005', { ...good, environment: 'DEVELOPMENT' }],
  ['SEC-006', { environment: 'PRODUCTION' }],
  ['SEC-007', good],
  ['SEC-008', { environment: 'PRODUCTION', posture: posture() }],
  ['SEC-009', { environment: 'PRODUCTION', posture: posture() }],
  ['SEC-010', { environment: 'PRODUCTION' }],
  [
    'SEC-011',
    {
      ...good,
      posture: posture({
        responses: {
          cookies: { total: 0, withoutSecure: 0, withoutHttpOnly: 0, withoutSameSite: 0 },
        },
      }),
    },
  ],
  ['SEC-012', { environment: 'PRODUCTION' }],
  ['SEC-013', { environment: 'PRODUCTION', traffic }],
  ['SEC-013', { environment: 'PRODUCTION', spec: spec() }],
  ['SEC-014', { environment: 'PRODUCTION' }],
];

describe('every rule', () => {
  it('is covered by the three tables below', () => {
    const ids = RULES.map((rule) => rule.id);
    expect(ids).toHaveLength(14);
    for (const table of [BROKEN.map(([id]) => id), UNKNOWN.map(([id]) => id)]) {
      expect(new Set(table)).toEqual(new Set(ids));
    }
  });

  it.each(BROKEN)('%s finds the problem', (ruleId, evidence, severity) => {
    const [first, ...rest] = findings(ruleId, evidence);
    expect(rest).toEqual([]);
    expect(first).toMatchObject({ ruleId, severity });
    expect(first?.description.length).toBeGreaterThan(10);
    expect(first?.remediation.length).toBeGreaterThan(10);
  });

  it.each(RULES.map((rule) => rule.id))('%s stays quiet when all is well', (ruleId) => {
    const withChecks: Evidence = {
      ...good,
      safeChecks:
        ruleId === 'SEC-007'
          ? safe({ notFound: { status: 404, headers: {}, body: '{"code":"NOT_FOUND"}' } })
          : undefined,
    };
    expect(findings(ruleId, withChecks)).toEqual([]);
  });

  it.each(UNKNOWN)('%s says it cannot tell when its evidence is missing', (ruleId, evidence) => {
    expect(outcome(ruleId, evidence)).toMatchObject({
      status: 'skipped',
      reason: expect.any(String),
    });
  });

  it('gives the same answer for the same evidence', () => {
    const evidence = BROKEN.map(([, item]) => item);
    expect(evidence.map(runRules)).toEqual(evidence.map(runRules));
  });

  it('keeps going when one rule fails', () => {
    const broken = { ...good, posture: { ...posture(), routes: null } } as unknown as Evidence;
    const results = runRules(broken);
    expect(results.find((r) => r.ruleId === 'SEC-006')).toMatchObject({ status: 'skipped' });
    expect(results.find((r) => r.ruleId === 'SEC-008')).toMatchObject({ status: 'ran' });
  });
});

describe('context', () => {
  it('lowers the severity outside production', () => {
    const [evidence] = BROKEN.filter(([id]) => id === 'SEC-003').map(([, item]) => item);
    const staging = findings('SEC-003', { ...(evidence as Evidence), environment: 'STAGING' });
    expect(staging[0]?.severity).toBe('MEDIUM');
  });

  it('treats a debug route that refused anonymous callers as low', () => {
    const route = {
      method: 'GET',
      url: '/actuator/health',
      hasBodySchema: false,
      hasQuerySchema: false,
      anonymousSuccess: false,
    };
    expect(
      findings('SEC-006', { ...good, posture: posture({ routes: [route] }) })[0]?.severity,
    ).toBe('LOW');
  });

  it('does not mistake a short list of allowed origins for "any origin"', () => {
    const cors = { wildcard: false, credentials: true, echoedOrigins: 2 };
    expect(findings('SEC-003', { ...good, posture: posture({ responses: { cors } }) })).toEqual([]);
  });

  it('counts a 429 answer as evidence of rate limiting', () => {
    const evidence: Evidence = {
      ...good,
      posture: posture({ plugins: [], responses: { headerCounts: {} } }),
      traffic: [{ method: 'POST', route: '/login', requests: 50, rateLimited: 3 }],
    };
    expect(findings('SEC-004', evidence)).toEqual([]);
  });
});

describe('declared public', () => {
  it('keeps a deliberately public write operation as information only', () => {
    const operations = [
      {
        method: 'POST',
        path: '/login',
        hasSecurity: false,
        explicitlyPublic: true,
        requestBody: 'with-schema' as const,
      },
    ];
    const [finding] = findings('SEC-008', { ...good, spec: spec({ operations }) });
    expect(finding).toMatchObject({ severity: 'INFORMATIONAL' });
    expect(finding?.description).toContain('on purpose');
  });
});

describe('safe checks', () => {
  it('prefer what the host really answered over what the SDK saw', () => {
    const checks = safe({
      health: ok({ 'x-powered-by': 'Express' }),
      preflight: {
        ...ok({
          'access-control-allow-origin': 'https://x.invalid',
          'access-control-allow-credentials': 'true',
        }),
        testOrigin: 'https://x.invalid',
      },
      plainHttp: ok(),
      docs: { ...ok({}, '<title>Swagger UI</title>'), path: '/docs' },
    });
    const all = runRules({ ...good, safeChecks: checks }).flatMap((r) =>
      r.status === 'ran' ? r.findings : [],
    );
    expect(all.map((f) => [f.ruleId, f.source]).sort()).toEqual([
      ['SEC-001', 'SAFE_HTTP_CHECK'],
      ['SEC-002', 'SAFE_HTTP_CHECK'],
      ['SEC-003', 'SAFE_HTTP_CHECK'],
      ['SEC-005', 'SAFE_HTTP_CHECK'],
      ['SEC-012', 'SAFE_HTTP_CHECK'],
      ['SEC-014', 'SAFE_HTTP_CHECK'],
    ]);
  });

  it('accept a redirect to HTTPS', () => {
    const plainHttp = {
      status: 308,
      headers: { location: 'https://api.example.com/health' },
      body: '',
    };
    expect(findings('SEC-005', { ...good, safeChecks: safe({ plainHttp }) })).toEqual([]);
  });
});

describe('score', () => {
  it('follows the documented example', () => {
    const { score } = securityScore([
      { ruleId: 'A', severity: 'HIGH', status: 'OPEN' },
      ...[1, 2, 3].map(() => ({
        ruleId: 'B',
        severity: 'MEDIUM' as const,
        status: 'OPEN' as const,
      })),
    ]);
    expect(score).toBe(70);
  });

  it('caps at 49 with a live critical finding, and ignores accepted ones', () => {
    expect(
      securityScore([{ ruleId: 'A', severity: 'CRITICAL', status: 'ACKNOWLEDGED' }]).score,
    ).toBe(49);
    expect(
      securityScore([{ ruleId: 'A', severity: 'CRITICAL', status: 'ACCEPTED_RISK' }]).score,
    ).toBe(100);
    expect(securityScore([{ ruleId: 'A', severity: 'HIGH', status: 'FIXED' }]).score).toBe(100);
  });

  it('never goes below zero and limits the extra for many places', () => {
    const many = Array.from({ length: 60 }, (_, i) => ({
      ruleId: `R${i % 6}`,
      severity: 'HIGH' as const,
      status: 'OPEN' as const,
    }));
    const result = securityScore(many);
    expect(result.score).toBe(0);
    expect(result.deductions[0]?.points).toBe(30);
  });
});
