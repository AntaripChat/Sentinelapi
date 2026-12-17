import { describe, expect, it } from 'vitest';
import { loadIngestConfig } from './config.js';

const valid = {
  APP_ENV: 'local',
  APP_URL: 'http://localhost:8088',
  PORT: '4100',
  DATABASE_URL_APP: 'postgresql://app:s3cret-value@localhost/db',
  DATABASE_URL_SYSTEM: 'postgresql://system:s3cret-value@localhost/db',
  REDIS_QUEUE_URL: 'redis://localhost:6379',
  REDIS_CACHE_URL: 'redis://localhost:6379',
};

describe('loadIngestConfig', () => {
  it('reads valid settings and applies defaults', () => {
    expect(loadIngestConfig(valid)).toMatchObject({
      PORT: 4100,
      TRUSTED_PROXY_HOPS: 0,
      ALLOW_PRIVATE_TARGETS: false,
    });
  });

  it('names what is wrong without printing values', () => {
    const load = () =>
      loadIngestConfig({ ...valid, DATABASE_URL_APP: 's3cret-value', PORT: undefined });
    expect(load).toThrow(/DATABASE_URL_APP/);
    expect(load).toThrow(/PORT/);
    expect(load).not.toThrow(/s3cret-value/);
  });

  it.each(['staging', 'production'])('refuses private targets and plain http in %s', (APP_ENV) => {
    const load = () => loadIngestConfig({ ...valid, APP_ENV, ALLOW_PRIVATE_TARGETS: 'true' });
    expect(load).toThrow(/ALLOW_PRIVATE_TARGETS/);
    expect(load).toThrow(/APP_URL/);
  });
});
