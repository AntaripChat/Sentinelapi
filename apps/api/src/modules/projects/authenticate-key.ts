import { timingSafeEqual } from 'node:crypto';
import type { SystemDatabase } from '@sentinelapi/database/system';
import type { IngestionKey } from '../../platform/route-access.js';
import { hashToken } from '../../platform/tokens.js';
import type { ApiKeyCache } from './api-key-cache.js';

const KEY_FORMAT = /^(snt_(?:dev|stg|prod)_[0-9A-Za-z]{8})_[0-9A-Za-z]{43}$/;

export function createKeyAuthenticator(
  systemDb: Pick<SystemDatabase, 'findApiKey'>,
  cache: ApiKeyCache,
  now: () => Date,
) {
  return async (key: string): Promise<IngestionKey | null> => {
    const prefix = KEY_FORMAT.exec(key)?.[1];
    if (!prefix) return null;

    let entry = await cache.get(prefix).catch(() => undefined);
    if (entry === undefined) {
      const found = await systemDb.findApiKey(prefix, now());
      entry = found && { ...found, secretHash: Buffer.from(found.secretHash).toString('hex') };
      // A cache that is down only costs speed here.
      await cache.set(prefix, entry).catch(() => undefined);
    }
    if (!entry) return null;

    const { secretHash, ...identity } = entry;
    const matches = timingSafeEqual(hashToken(key), Buffer.from(secretHash, 'hex'));
    return matches ? identity : null;
  };
}
