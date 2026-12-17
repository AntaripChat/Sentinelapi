import { randomInt } from 'node:crypto';
import type { EnvironmentType } from '@sentinelapi/database';
import { hashToken } from '../../platform/tokens.js';

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const LABEL: Record<EnvironmentType, string> = {
  DEVELOPMENT: 'dev',
  STAGING: 'stg',
  PRODUCTION: 'prod',
};

const random = (length: number) =>
  Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

/**
 * "snt_prod_<8 characters>_<43 characters>". The first three parts are the public prefix used to
 * find the key. The last part holds 256 random bits, so a fast hash is enough to store it.
 */
export function createApiKey(type: EnvironmentType) {
  const prefix = `snt_${LABEL[type]}_${random(8)}`;
  const key = `${prefix}_${random(43)}`;
  return { key, prefix, secretHash: hashToken(key) };
}
