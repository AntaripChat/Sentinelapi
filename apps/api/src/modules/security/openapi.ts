import type { SpecSummary } from '@sentinelapi/security-engine';
import { parse } from 'yaml';
import { AppError } from '../../platform/errors.js';

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
const MAX_DEPTH = 64;
/** Example and default values often hold real-looking data, sometimes real secrets. */
const STRIPPED = new Set(['example', 'examples', 'default', 'x-example']);

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const invalid = (message: string) => new AppError(400, 'VALIDATION_FAILED', message);

/** Copies the document without example values, and refuses documents nested too deeply. */
function clean(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) throw invalid('The document is nested too deeply');
  if (Array.isArray(value)) return value.map((item) => clean(item, depth + 1));
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !STRIPPED.has(key))
      .map(([key, item]) => [key, clean(item, depth + 1)]),
  );
}

/**
 * Reads JSON or YAML. YAML aliases are limited, so a tiny file cannot expand into gigabytes,
 * and nothing outside the document is ever fetched.
 */
export function parseSpec(content: string): {
  document: Json;
  version: string;
  title: string | null;
} {
  let raw: unknown;
  try {
    raw = parse(content, { maxAliasCount: 100, uniqueKeys: true, prettyErrors: false });
  } catch {
    throw invalid('The file is neither valid JSON nor valid YAML');
  }
  if (!isObject(raw)) throw invalid('The file is not an OpenAPI document');
  const version = typeof raw.openapi === 'string' ? raw.openapi : '';
  if (!/^3\.[01]\./.test(version)) {
    throw invalid(
      typeof raw.swagger === 'string'
        ? 'Swagger 2.0 is not supported. Convert the file to OpenAPI 3 first'
        : 'Only OpenAPI 3.0 and 3.1 are supported',
    );
  }
  if (!isObject(raw.paths)) throw invalid('The document has no paths');
  const document = clean(raw) as Json;
  const info = isObject(document.info) ? document.info : {};
  return {
    document,
    version,
    title: typeof info.title === 'string' ? info.title.slice(0, 200) : null,
  };
}

/** Follows "#/components/..." references inside the document. Anything else stays unresolved. */
function resolve(document: Json, value: unknown, seen = 0): unknown {
  if (!isObject(value) || typeof value.$ref !== 'string' || seen > 10) return value;
  if (!value.$ref.startsWith('#/')) return undefined;
  let target: unknown = document;
  for (const part of value.$ref.slice(2).split('/')) {
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
    target = isObject(target) ? target[key] : undefined;
  }
  return resolve(document, target, seen + 1);
}

/** "/v1" from "https://api.example.com/v1", so paths match the routes of the app. */
function basePath(document: Json): string {
  const [server] = Array.isArray(document.servers) ? (document.servers as unknown[]) : [];
  const url = isObject(server) && typeof server.url === 'string' ? server.url : '';
  try {
    return new URL(url, 'http://placeholder').pathname.replace(/\/$/, '');
  } catch {
    return '';
  }
}

const hasRequirement = (security: unknown) =>
  Array.isArray(security) &&
  security.some((item) => isObject(item) && Object.keys(item).length > 0);

/** What the rules need to know, in the vocabulary of the route table. */
export function summarizeSpec(document: Json): SpecSummary {
  const base = basePath(document);
  const paths = isObject(document.paths) ? document.paths : {};
  const operations: SpecSummary['operations'] = [];
  for (const [path, rawItem] of Object.entries(paths)) {
    const item = resolve(document, rawItem);
    if (!isObject(item)) continue;
    for (const method of METHODS) {
      const operation = resolve(document, item[method]);
      if (!isObject(operation)) continue;
      const security = 'security' in operation ? operation.security : document.security;
      const body = resolve(document, operation.requestBody);
      const content = isObject(body) && isObject(body.content) ? Object.values(body.content) : [];
      const withSchema = content.some((media) => {
        const schema = isObject(media) ? resolve(document, media.schema) : undefined;
        return isObject(schema) && Object.keys(schema).length > 0;
      });
      operations.push({
        method: method.toUpperCase(),
        path: `${base}${path}`.replace(/\{([^}]+)\}/g, ':$1'),
        hasSecurity: hasRequirement(security),
        explicitlyPublic: Array.isArray(operation.security) && operation.security.length === 0,
        requestBody: body === undefined ? 'none' : withSchema ? 'with-schema' : 'without-schema',
      });
    }
  }
  const components = isObject(document.components) ? document.components : {};
  const schemes = isObject(components.securitySchemes) ? components.securitySchemes : {};
  const securitySchemes = Object.entries(schemes).flatMap(([name, raw]) => {
    const scheme = resolve(document, raw);
    if (!isObject(scheme) || typeof scheme.type !== 'string') return [];
    const flows = isObject(scheme.flows) ? scheme.flows : {};
    return [
      {
        name,
        type: scheme.type,
        ...(typeof scheme.scheme === 'string' && { scheme: scheme.scheme }),
        ...(typeof scheme.in === 'string' && { in: scheme.in }),
        ...(flows.implicit !== undefined && { implicitFlow: true }),
      },
    ];
  });
  return { operations, securitySchemes };
}
