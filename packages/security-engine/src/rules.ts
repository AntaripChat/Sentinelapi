import type { Evidence, PostureRoute } from './evidence.js';
import type { Finding, JsonValue, RuleOutcome, Severity, Source } from './types.js';

const ORDER: Severity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFORMATIONAL'];

/** Development and staging are one level lower, because they usually hold no real data. */
function inContext(severity: Severity, environment: Evidence['environment']): Severity {
  if (environment === 'PRODUCTION' || severity === 'INFORMATIONAL') return severity;
  return ORDER[ORDER.indexOf(severity) + 1] ?? severity;
}

interface Definition {
  id: string;
  title: string;
  severity: Severity;
  impact: string;
  remediation: string;
  check: (evidence: Evidence, found: Reporter) => string | undefined;
}

/** Collects findings. Returning a string from `check` means "could not run, because...". */
type Reporter = (finding: {
  source: Source;
  description: string;
  evidence: Record<string, JsonValue>;
  key?: string;
  endpoint?: { method: string; route: string };
  affectedConfig?: string;
  severity?: Severity;
}) => void;

const header = (headers: Record<string, string>, name: string) => headers[name.toLowerCase()];
const share = (count: number | undefined, total: number) =>
  total === 0 ? 0 : (count ?? 0) / total;
/** Headers set by a plugin show up on (almost) every response. */
const mostly = (count: number | undefined, total: number) => share(count, total) >= 0.9;
const NO_POSTURE = 'The SDK has not sent its configuration report yet';
const NO_SPEC = 'No OpenAPI document was uploaded';

const DEBUG_ROUTE =
  /(^|\/)(debug|_debug|__debug|actuator|heapdump|phpinfo|__inspect|_internal|\.env|env|config\/dump)(\/|$)/i;
const DOCS_ROUTE =
  /(^|\/)(docs|documentation|swagger(-ui)?|api-docs|openapi(\.json|\.ya?ml)?|reference|graphiql)(\/|$)/i;
const STACK_TRACE =
  /(\n\s+at [^\n]+:\d+:\d+)|(Traceback \(most recent call last\))|(\.(js|ts|py|java|rb|go):\d+)/;

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const routeName = (route: { method: string; url: string }) => `${route.method} ${route.url}`;

export const RULES: Definition[] = [
  {
    id: 'SEC-001',
    title: 'Strict-Transport-Security header is missing',
    severity: 'MEDIUM',
    impact:
      'Without it, a browser may connect over plain HTTP first, where someone on the same network can read or change the traffic.',
    remediation:
      'Send Strict-Transport-Security with a max-age of at least one year, for example with @fastify/helmet:\n\napp.register(helmet, { hsts: { maxAge: 31536000, includeSubDomains: true } })',
    check({ posture, safeChecks }, found) {
      const health = safeChecks?.health;
      if (health && safeChecks.baseUrl.startsWith('https:')) {
        const value = header(health.headers, 'strict-transport-security');
        const maxAge = Number(/max-age=(\d+)/i.exec(value ?? '')?.[1] ?? 0);
        if (!value || maxAge < 15_552_000) {
          found({
            source: 'SAFE_HTTP_CHECK',
            description: value
              ? `The header is set, but max-age is only ${maxAge} seconds.`
              : `${safeChecks.baseUrl} answered without the header.`,
            evidence: { url: safeChecks.baseUrl, header: value ?? null },
            ...(value && { severity: 'LOW' as const }),
          });
        }
        return undefined;
      }
      if (!posture) return NO_POSTURE;
      const { responses } = posture;
      // Behind a proxy without TLS, as in local development, the header has no meaning.
      if (responses.httpsRequests === 0) return 'No request reached the app over HTTPS';
      const count = responses.headerCounts['strict-transport-security'];
      if (!mostly(count, responses.sampled)) {
        found({
          source: 'SDK_POSTURE',
          description: `Only ${count ?? 0} of ${responses.sampled} responses that were looked at carried the header.`,
          evidence: { responses: responses.sampled, withHeader: count ?? 0 },
        });
      } else if ((responses.hstsMaxAgeMin ?? 0) < 15_552_000) {
        found({
          source: 'SDK_POSTURE',
          description: `The header is set, but max-age is only ${responses.hstsMaxAgeMin ?? 0} seconds.`,
          evidence: { maxAge: responses.hstsMaxAgeMin },
          severity: 'LOW',
        });
      }
      return undefined;
    },
  },
  {
    id: 'SEC-002',
    title: 'X-Content-Type-Options header is missing',
    severity: 'LOW',
    impact:
      'Browsers may guess the type of a response and run it as script, which helps cross-site scripting when an answer contains user input.',
    remediation:
      'Send "X-Content-Type-Options: nosniff" on every response. @fastify/helmet does this by default.',
    check({ posture, safeChecks }, found) {
      if (safeChecks?.health) {
        const value = header(safeChecks.health.headers, 'x-content-type-options');
        if (value?.toLowerCase() !== 'nosniff') {
          found({
            source: 'SAFE_HTTP_CHECK',
            description: `${safeChecks.baseUrl} answered without "nosniff".`,
            evidence: { header: value ?? null },
          });
        }
        return undefined;
      }
      if (!posture) return NO_POSTURE;
      const { sampled, headerCounts } = posture.responses;
      if (sampled === 0) return 'The SDK has not seen any response yet';
      if (!mostly(headerCounts['x-content-type-options'], sampled)) {
        found({
          source: 'SDK_POSTURE',
          description: `Only ${headerCounts['x-content-type-options'] ?? 0} of ${sampled} responses carried the header.`,
          evidence: { responses: sampled, withHeader: headerCounts['x-content-type-options'] ?? 0 },
        });
      }
      return undefined;
    },
  },
  {
    id: 'SEC-003',
    title: 'CORS allows any website to read answers',
    severity: 'HIGH',
    impact:
      'Any website a signed-in user visits could call this API in their name and read the answers, including personal data.',
    remediation:
      "Allow only the origins of your own frontends, for example:\n\napp.register(cors, { origin: ['https://app.example.com'], credentials: true })",
    check({ posture, safeChecks }, found) {
      const preflight = safeChecks?.preflight;
      if (preflight) {
        const origin = header(preflight.headers, 'access-control-allow-origin');
        const credentials =
          header(preflight.headers, 'access-control-allow-credentials') === 'true';
        if (origin === preflight.testOrigin && credentials) {
          found({
            source: 'SAFE_HTTP_CHECK',
            description: `A request from the made-up origin ${preflight.testOrigin} was allowed, with credentials.`,
            evidence: {
              testOrigin: preflight.testOrigin,
              allowOrigin: origin,
              allowCredentials: true,
            },
          });
        } else if (origin === '*' || origin === preflight.testOrigin) {
          found({
            source: 'SAFE_HTTP_CHECK',
            description: `Any origin may read answers, but without credentials. That is fine for public data only.`,
            evidence: { testOrigin: preflight.testOrigin, allowOrigin: origin },
            severity: 'LOW',
          });
        }
        return undefined;
      }
      if (!posture) return NO_POSTURE;
      const { cors } = posture.responses;
      // A fixed list of origins also echoes the origin, but only for a few different ones.
      if (cors.echoedOrigins >= 3 && cors.credentials) {
        found({
          source: 'SDK_POSTURE',
          description: `The app repeated ${cors.echoedOrigins} different request origins back as allowed, together with Access-Control-Allow-Credentials.`,
          evidence: { echoedOrigins: cors.echoedOrigins, allowCredentials: true },
        });
      } else if (cors.wildcard || cors.echoedOrigins >= 3) {
        found({
          source: 'SDK_POSTURE',
          description:
            'Any origin may read answers, but without credentials. That is fine for public data only.',
          evidence: { wildcard: cors.wildcard, echoedOrigins: cors.echoedOrigins },
          severity: 'LOW',
        });
      }
      return undefined;
    },
  },
  {
    id: 'SEC-004',
    title: 'No rate limiting was observed',
    severity: 'MEDIUM',
    impact:
      'Without limits, one client can guess passwords, scrape data or run up costs. A gateway in front of the app may already limit traffic; this check cannot see it.',
    remediation:
      "Limit requests per client, for example with @fastify/rate-limit:\n\napp.register(rateLimit, { max: 100, timeWindow: '1 minute' })\n\nIf a gateway already does this, mark the finding as an accepted risk.",
    check({ posture, traffic }, found) {
      if (!posture) return NO_POSTURE;
      const plugin = posture.plugins.some((name) => /rate-?limit/i.test(name));
      const headers = Object.keys(posture.responses.headerCounts).some((name) =>
        /^(x-)?ratelimit-/.test(name),
      );
      const limited =
        posture.responses.status429 > 0 ||
        (traffic ?? []).some((endpoint) => endpoint.rateLimited > 0);
      if (!plugin && !headers && !limited) {
        found({
          source: 'SDK_POSTURE',
          description:
            'No rate limiting plugin is registered, no response carried RateLimit headers, and no request was answered with status 429.',
          evidence: { plugins: posture.plugins, status429: posture.responses.status429 },
          affectedConfig: 'Rate limiting',
        });
      }
      return undefined;
    },
  },
  {
    id: 'SEC-005',
    title: 'The API answers over plain HTTP',
    severity: 'HIGH',
    impact:
      'Requests over HTTP, including credentials, can be read and changed by anyone on the network path.',
    remediation:
      'Serve the API over HTTPS only, and answer plain HTTP with a permanent redirect (301 or 308) to HTTPS.',
    check({ environment, posture, safeChecks }, found) {
      const plain = safeChecks?.plainHttp;
      if (plain) {
        const redirected = plain.status >= 300 && plain.status < 400;
        const toHttps = header(plain.headers, 'location')?.startsWith('https:') === true;
        if (!(redirected && toHttps)) {
          found({
            source: 'SAFE_HTTP_CHECK',
            description: `A request over plain HTTP got status ${plain.status} instead of a redirect to HTTPS.`,
            evidence: { status: plain.status, location: header(plain.headers, 'location') ?? null },
          });
        }
        return undefined;
      }
      if (!posture) return NO_POSTURE;
      if (environment !== 'PRODUCTION') {
        return safeChecks
          ? 'The host has no HTTPS address, which is usual outside production'
          : 'Only checked in production without a safe check';
      }
      const { httpRequests, httpsRequests } = posture.responses;
      if (httpRequests > 0) {
        found({
          source: 'SDK_POSTURE',
          description: `${httpRequests} of ${httpRequests + httpsRequests} requests that were looked at arrived over plain HTTP.`,
          evidence: { httpRequests, httpsRequests },
        });
      }
      return undefined;
    },
  },
  {
    id: 'SEC-006',
    title: 'Debug or internal endpoint is reachable',
    severity: 'HIGH',
    impact:
      'Endpoints made for debugging often reveal configuration, secrets or internal data, and are rarely protected.',
    remediation:
      'Remove the route from production builds, or require authentication and restrict it to the internal network.',
    check({ environment, posture }, found) {
      if (!posture) return NO_POSTURE;
      for (const route of posture.routes.filter((candidate) => DEBUG_ROUTE.test(candidate.url))) {
        const open = route.anonymousSuccess;
        found({
          source: 'SDK_POSTURE',
          description: open
            ? `${routeName(route)} answered successfully to a request without any credential.`
            : `${routeName(route)} exists. No unauthenticated success was seen, so it may be protected.`,
          evidence: { route: route.url, method: route.method, answeredWithoutCredential: open },
          endpoint: { method: route.method, route: route.url },
          key: routeName(route),
          severity: open ? (environment === 'PRODUCTION' ? 'CRITICAL' : 'HIGH') : 'LOW',
        });
      }
      return undefined;
    },
  },
  {
    id: 'SEC-007',
    title: 'Error responses reveal internal details',
    severity: 'MEDIUM',
    impact:
      'Stack traces and file paths tell an attacker which software and versions you run, and where to look for weaknesses.',
    remediation:
      'Return a generic message for unexpected errors and log the details on the server. In Fastify, set your own error handler with app.setErrorHandler.',
    check({ safeChecks }, found) {
      const answer = safeChecks?.notFound;
      if (!answer) return 'Needs the safe checks, which need a verified host';
      const match = STACK_TRACE.exec(answer.body);
      if (match) {
        found({
          source: 'SAFE_HTTP_CHECK',
          description: `The answer to a request for a page that does not exist contained what looks like a stack trace.`,
          evidence: { status: answer.status, excerpt: match[0].trim().slice(0, 120) },
        });
      }
      return undefined;
    },
  },
  {
    id: 'SEC-008',
    title: 'Write operation without authentication',
    severity: 'HIGH',
    impact: 'Anyone who finds the operation could create, change or delete data.',
    remediation:
      'Declare a security requirement for the operation in the OpenAPI document, and make sure the server enforces it. If it must be public, such as a login, declare that with "security: []": the finding then stays as information only.',
    check({ spec }, found) {
      if (!spec) return NO_SPEC;
      for (const operation of spec.operations) {
        if (WRITE_METHODS.has(operation.method) && !operation.hasSecurity) {
          const deliberate = operation.explicitlyPublic === true;
          found({
            source: 'OPENAPI_SPEC',
            description: deliberate
              ? `${operation.method} ${operation.path} is declared public on purpose (security: []). Check that this is still intended.`
              : `${operation.method} ${operation.path} declares no authentication.`,
            ...(deliberate && { severity: 'INFORMATIONAL' as const }),
            evidence: { method: operation.method, path: operation.path },
            endpoint: { method: operation.method, route: operation.path },
            key: `${operation.method} ${operation.path}`,
          });
        }
      }
      return undefined;
    },
  },
  {
    id: 'SEC-009',
    title: 'Weak authentication scheme',
    severity: 'MEDIUM',
    impact:
      'Keys in the query string end up in logs and browser history. Basic authentication sends the password with every request.',
    remediation:
      'Send API keys in a header such as Authorization or X-API-Key, and prefer short-lived tokens over Basic authentication.',
    check({ spec }, found) {
      if (!spec) return NO_SPEC;
      for (const scheme of spec.securitySchemes) {
        const problem =
          scheme.type === 'apiKey' && scheme.in === 'query'
            ? 'puts the API key in the query string'
            : scheme.type === 'http' && scheme.scheme?.toLowerCase() === 'basic'
              ? 'uses Basic authentication'
              : scheme.implicitFlow
                ? 'uses the OAuth implicit flow, which is no longer recommended'
                : null;
        if (problem) {
          found({
            source: 'OPENAPI_SPEC',
            description: `The security scheme "${scheme.name}" ${problem}.`,
            evidence: { scheme: scheme.name, type: scheme.type, in: scheme.in ?? null },
            affectedConfig: `securitySchemes.${scheme.name}`,
            key: scheme.name,
          });
        }
      }
      return undefined;
    },
  },
  {
    id: 'SEC-010',
    title: 'Input is accepted without validation',
    severity: 'MEDIUM',
    impact:
      'Without a schema, unexpected fields and types reach your code. That is how mass assignment and many injection bugs start.',
    remediation:
      'Give the route a body schema that lists the allowed fields and sets additionalProperties to false. With Fastify, add schema.body to the route options.',
    check({ posture, spec }, found) {
      if (!posture && !spec) return `${NO_POSTURE}, and ${NO_SPEC.toLowerCase()}`;
      const seen = new Set<string>();
      for (const route of posture?.routes ?? []) {
        if (['POST', 'PUT', 'PATCH'].includes(route.method) && !route.hasBodySchema) {
          seen.add(routeName(route));
          found({
            source: 'SDK_POSTURE',
            description: `${routeName(route)} accepts a body, but the route has no body schema.`,
            evidence: { method: route.method, route: route.url },
            endpoint: { method: route.method, route: route.url },
            key: routeName(route),
          });
        }
      }
      for (const operation of spec?.operations ?? []) {
        const name = `${operation.method} ${operation.path}`;
        if (operation.requestBody === 'without-schema' && !seen.has(name)) {
          found({
            source: 'OPENAPI_SPEC',
            description: `${name} takes a request body without a schema in the OpenAPI document.`,
            evidence: { method: operation.method, path: operation.path },
            endpoint: { method: operation.method, route: operation.path },
            key: name,
          });
        }
      }
      return undefined;
    },
  },
  {
    id: 'SEC-011',
    title: 'Cookies are missing security flags',
    severity: 'MEDIUM',
    impact:
      'Without HttpOnly, scripts can read the cookie. Without Secure it travels over plain HTTP. Without SameSite, other sites can send it along.',
    remediation:
      "Set the flags on every cookie, for example:\n\nreply.setCookie('session', value, { httpOnly: true, secure: true, sameSite: 'lax', path: '/' })",
    check({ posture }, found) {
      if (!posture) return NO_POSTURE;
      const { cookies, httpsRequests } = posture.responses;
      if (cookies.total === 0) return 'The app set no cookie in the responses that were looked at';
      const missing = [
        cookies.withoutHttpOnly > 0 && 'HttpOnly',
        // Browsers ignore cookies marked Secure on plain HTTP, so it is only expected with HTTPS.
        cookies.withoutSecure > 0 && httpsRequests > 0 && 'Secure',
        cookies.withoutSameSite > 0 && 'SameSite',
      ].filter(Boolean);
      if (missing.length > 0) {
        found({
          source: 'SDK_POSTURE',
          description: `Cookies were set without: ${missing.join(', ')}.`,
          evidence: { ...cookies },
          affectedConfig: 'Set-Cookie',
        });
      }
      return undefined;
    },
  },
  {
    id: 'SEC-012',
    title: 'API documentation is public',
    severity: 'LOW',
    impact:
      'A full description of every endpoint saves an attacker the work of finding them. Fine for a public API, risky for an internal one.',
    remediation:
      'In production, serve the documentation only to signed-in users or on the internal network, or turn it off.',
    check({ environment, posture, safeChecks }, found) {
      const docs = safeChecks?.docs;
      if (docs && docs.status === 200 && /swagger|openapi|redoc/i.test(docs.body)) {
        found({
          source: 'SAFE_HTTP_CHECK',
          description: `${docs.path} served API documentation without any credential.`,
          evidence: { path: docs.path, status: docs.status },
          endpoint: { method: 'GET', route: docs.path },
          key: docs.path,
        });
      }
      if (!posture) return docs ? undefined : NO_POSTURE;
      if (environment !== 'PRODUCTION') return 'Only checked in production';
      for (const route of posture.routes) {
        if (route.method === 'GET' && DOCS_ROUTE.test(route.url) && route.anonymousSuccess) {
          if (docs?.path === route.url) continue;
          found({
            source: 'SDK_POSTURE',
            description: `${routeName(route)} answered successfully without any credential.`,
            evidence: { route: route.url },
            endpoint: { method: route.method, route: route.url },
            key: route.url,
          });
        }
      }
      return undefined;
    },
  },
  {
    id: 'SEC-013',
    title: 'Endpoint is missing from the OpenAPI document',
    severity: 'LOW',
    impact:
      'Undocumented endpoints are easily forgotten: they miss reviews, security updates and retirement.',
    remediation:
      'Add the endpoint to the OpenAPI document, or remove it if it is no longer needed.',
    check({ spec, traffic }, found) {
      if (!spec) return NO_SPEC;
      if (!traffic) return 'No traffic was received yet';
      const documented = new Set(spec.operations.map((op) => `${op.method} ${op.path}`));
      for (const endpoint of traffic) {
        const name = `${endpoint.method} ${endpoint.route}`;
        if (
          endpoint.route.startsWith('__') ||
          endpoint.method === 'HEAD' ||
          endpoint.method === 'OPTIONS'
        )
          continue;
        if (!documented.has(name)) {
          found({
            source: 'TELEMETRY',
            description: `${name} received ${endpoint.requests} requests in the last 7 days but is not in the document.`,
            evidence: {
              method: endpoint.method,
              route: endpoint.route,
              requests: endpoint.requests,
            },
            endpoint: { method: endpoint.method, route: endpoint.route },
            key: name,
          });
        }
      }
      return undefined;
    },
  },
  {
    id: 'SEC-014',
    title: 'Server reveals its technology',
    severity: 'INFORMATIONAL',
    impact:
      'Headers such as X-Powered-By tell an attacker which software to look up vulnerabilities for.',
    remediation: 'Remove X-Powered-By, and the version from the Server header.',
    check({ posture, safeChecks }, found) {
      const health = safeChecks?.health;
      if (health) {
        const powered = header(health.headers, 'x-powered-by');
        const server = header(health.headers, 'server');
        if (powered || /\d/.test(server ?? '')) {
          found({
            source: 'SAFE_HTTP_CHECK',
            description: 'The answer names the software that produced it.',
            evidence: { xPoweredBy: powered ?? null, server: server ?? null },
          });
        }
        return undefined;
      }
      if (!posture) return NO_POSTURE;
      const { headerCounts, serverHeaderHasVersion } = posture.responses;
      if ((headerCounts['x-powered-by'] ?? 0) > 0 || serverHeaderHasVersion) {
        found({
          source: 'SDK_POSTURE',
          description: 'Responses carry X-Powered-By, or a Server header with a version.',
          evidence: { xPoweredBy: (headerCounts['x-powered-by'] ?? 0) > 0, serverHeaderHasVersion },
        });
      }
      return undefined;
    },
  },
];

/** Runs every rule. A rule that throws is reported as skipped, so one bug cannot hide the rest. */
export function runRules(evidence: Evidence): RuleOutcome[] {
  return RULES.map((rule) => {
    const findings: Finding[] = [];
    try {
      const skipped = rule.check(evidence, (item) => {
        const { severity, key, ...rest } = item;
        findings.push({
          ...rest,
          ruleId: rule.id,
          title: rule.title,
          impact: rule.impact,
          remediation: rule.remediation,
          severity: inContext(severity ?? rule.severity, evidence.environment),
          key: key ?? rule.id,
        });
      });
      return skipped
        ? { ruleId: rule.id, status: 'skipped', reason: skipped }
        : { ruleId: rule.id, status: 'ran', findings };
    } catch (error) {
      const reason = `The check failed: ${error instanceof Error ? error.message : 'unknown error'}`;
      return { ruleId: rule.id, status: 'skipped', reason };
    }
  });
}

export type { PostureRoute };
