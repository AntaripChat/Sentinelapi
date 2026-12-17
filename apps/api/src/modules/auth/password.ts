import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const argon2Async = promisify(argon2);

// The OWASP minimum is 19 MiB and 2 passes. This uses more; raise it as servers get faster.
// Parameters are stored with each hash, so old hashes keep working after a change.
const PARAMETERS = { memory: 65_536, passes: 3, parallelism: 1 };
const HASH_LENGTH = 32;

interface Parsed {
  memory: number;
  passes: number;
  parallelism: number;
  salt: Buffer;
  hash: Buffer;
}

function derive(password: string, salt: Buffer, p: typeof PARAMETERS): Promise<Buffer> {
  return argon2Async('argon2id', {
    message: Buffer.from(password.normalize('NFKC')),
    nonce: salt,
    tagLength: HASH_LENGTH,
    ...p,
  });
}

/** Returns the standard PHC string: $argon2id$v=19$m=...,t=...,p=...$salt$hash */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derive(password, salt, PARAMETERS);
  const { memory, passes, parallelism } = PARAMETERS;
  const encode = (value: Buffer) => value.toString('base64').replace(/=+$/, '');
  return `$argon2id$v=19$m=${memory},t=${passes},p=${parallelism}$${encode(salt)}$${encode(hash)}`;
}

function parse(stored: string): Parsed | null {
  const match = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([^$]+)\$([^$]+)$/.exec(stored);
  if (!match) return null;
  const [, memory, passes, parallelism, salt = '', hash = ''] = match;
  return {
    memory: Number(memory),
    passes: Number(passes),
    parallelism: Number(parallelism),
    salt: Buffer.from(salt, 'base64'),
    hash: Buffer.from(hash, 'base64'),
  };
}

let decoy: Promise<string> | undefined;

/**
 * Checks a password. With no stored hash it does the same amount of work and returns false, so
 * the response time does not reveal whether the account exists.
 */
export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  decoy ??= hashPassword(randomBytes(16).toString('hex'));
  const parsed = parse(stored ?? (await decoy));
  if (!parsed) return false;
  const { salt, hash, ...parameters } = parsed;
  const actual = await derive(password, salt, parameters);
  return timingSafeEqual(actual, hash) && stored !== null;
}

// Passwords of 12 or more characters that people really choose. Shorter ones are refused anyway.
const COMMON = new Set([
  '123456789012',
  '1234567890123',
  '12345678901234',
  '123456789123',
  '123123123123',
  'qwertyuiop12',
  'qwertyuiop123',
  'qwertyuiopasdf',
  'qwerty123456',
  '1qaz2wsx3edc',
  '1q2w3e4r5t6y',
  'password1234',
  'password12345',
  'passwordpassword',
  'iloveyou1234',
  'administrator',
  'administrator1',
  'letmein12345',
  'welcome12345',
  'changeme1234',
  'correcthorsebatterystaple',
]);

/** Returns why a password is too easy to guess, or null when it is acceptable. */
export function findPasswordWeakness(password: string, personal: string[]): string | null {
  const value = password.toLowerCase();
  if (COMMON.has(value)) return 'This password is too common';
  if (new Set(value).size < 5) return 'Use more different characters';
  const known = [...personal, 'sentinelapi'].map((part) => part.toLowerCase());
  if (known.some((part) => part.length >= 4 && value.includes(part))) {
    return 'Do not use your name, your email or the product name';
  }
  return null;
}
