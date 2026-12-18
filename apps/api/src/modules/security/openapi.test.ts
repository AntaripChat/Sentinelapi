import { describe, expect, it } from 'vitest';
import { parseSpec, summarizeSpec } from './openapi.js';

const YAML = `
openapi: 3.0.3
info: { title: Shop }
servers: [{ url: https://api.example.com/v1 }]
security: [{ bearer: [] }]
components:
  securitySchemes:
    bearer: { type: http, scheme: bearer }
    legacy: { type: apiKey, in: query, name: key }
  requestBodies:
    Order:
      content:
        application/json:
          schema: { $ref: '#/components/schemas/Order' }
  schemas:
    Order:
      type: object
      properties: { password: { type: string, example: hunter2 } }
paths:
  /orders:
    post:
      requestBody: { $ref: '#/components/requestBodies/Order' }
  /orders/{id}:
    delete:
      security: []
    patch:
      requestBody: { content: { application/json: {} } }
  /remote:
    post:
      requestBody: { $ref: 'https://evil.example/schema.json' }
`;

describe('OpenAPI documents', () => {
  it('summarizes operations in the style of the route table', () => {
    const { document, title, version } = parseSpec(YAML);
    expect([title, version]).toEqual(['Shop', '3.0.3']);
    expect(summarizeSpec(document)).toEqual({
      operations: [
        {
          method: 'POST',
          path: '/v1/orders',
          hasSecurity: true,
          explicitlyPublic: false,
          requestBody: 'with-schema',
        },
        {
          method: 'DELETE',
          path: '/v1/orders/:id',
          hasSecurity: false,
          explicitlyPublic: true,
          requestBody: 'none',
        },
        {
          method: 'PATCH',
          path: '/v1/orders/:id',
          hasSecurity: true,
          explicitlyPublic: false,
          requestBody: 'without-schema',
        },
        {
          method: 'POST',
          path: '/v1/remote',
          hasSecurity: true,
          explicitlyPublic: false,
          requestBody: 'none',
        },
      ],
      securitySchemes: [
        { name: 'bearer', type: 'http', scheme: 'bearer' },
        { name: 'legacy', type: 'apiKey', in: 'query' },
      ],
    });
  });

  it('removes example values before anything is saved', () => {
    expect(JSON.stringify(parseSpec(YAML).document)).not.toContain('hunter2');
  });

  it.each([
    ['not YAML', '{ nope', /neither valid JSON nor valid YAML/],
    ['Swagger 2', 'swagger: "2.0"\npaths: {}', /Swagger 2.0 is not supported/],
    ['without paths', 'openapi: 3.1.0', /no paths/],
    [
      'an alias bomb',
      `openapi: 3.1.0\npaths: {}\na: &a [x,x,x,x,x,x,x,x,x,x]\n${Array.from({ length: 30 }, (_, i) => `b${i}: &b${i} [*${i === 0 ? 'a' : `b${i - 1}`},*${i === 0 ? 'a' : `b${i - 1}`},*${i === 0 ? 'a' : `b${i - 1}`},*${i === 0 ? 'a' : `b${i - 1}`},*${i === 0 ? 'a' : `b${i - 1}`}]`).join('\n')}`,
      /neither valid/,
    ],
    [
      'too deep',
      `{"openapi":"3.1.0","paths":{},"x":${'['.repeat(100)}${']'.repeat(100)}}`,
      /too deeply/,
    ],
  ])('refuses %s', (_name, content, message) => {
    expect(() => parseSpec(content)).toThrow(message);
  });
});
