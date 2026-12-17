import { z } from 'zod';

const flag = z.enum(['true', 'false']).transform((value) => value === 'true');
const postgresUrl = z.url({ protocol: /^postgres(ql)?$/ });
const redisUrl = z.url({ protocol: /^rediss?$/ });

const baseSchema = z.object({
  /** Where this runs. NODE_ENV only tells libraries whether to optimise. */
  APP_ENV: z.enum(['local', 'test', 'staging', 'production']),
  APP_URL: z.url({ protocol: /^https?$/ }),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(0).max(65_535),
  /** Number of reverse proxies in front of us. 0 = ignore X-Forwarded-For completely. */
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  DATABASE_URL_APP: postgresUrl,
  DATABASE_URL_SYSTEM: postgresUrl,
  DATABASE_POOL_SIZE: z.coerce.number().int().min(1).max(100).default(10),
  REDIS_QUEUE_URL: redisUrl,
  REDIS_CACHE_URL: redisUrl,
  /** Lets SafeHttpClient reach private addresses. For local development only. */
  ALLOW_PRIVATE_TARGETS: flag.default(false),
});

const emailSettings = {
  SMTP_URL: z.url({ protocol: /^smtps?$/ }),
  EMAIL_FROM: z.string().min(3),
};

const apiSchema = baseSchema.extend({
  /** Signs access tokens. Changing it only forces browsers to fetch a new token. */
  JWT_SECRET: z.string().min(43, 'must be at least 32 random bytes in base64url'),
});
const workerSchema = baseSchema.extend({
  ...emailSettings,
  /** Platform maximum for raw events. An environment may only choose less. */
  RAW_RETENTION_DAYS: z.coerce.number().int().min(1).max(7).default(7),
});
const ingestSchema = baseSchema.extend({
  /** Above this many waiting batches, SDKs are told to slow down. */
  INGEST_MAX_QUEUE_DEPTH: z.coerce.number().int().min(1).default(5_000),
});

function checkDeployment(env: z.infer<typeof baseSchema>): string[] {
  if (env.APP_ENV !== 'staging' && env.APP_ENV !== 'production') return [];
  const problems: string[] = [];
  if (env.ALLOW_PRIVATE_TARGETS) {
    problems.push('ALLOW_PRIVATE_TARGETS: must be false in staging and production');
  }
  if (!env.APP_URL.startsWith('https://')) {
    problems.push('APP_URL: must use https in staging and production');
  }
  return problems;
}

export type Config = z.infer<typeof baseSchema>;
export type ApiConfig = z.infer<typeof apiSchema>;
export type IngestConfig = z.infer<typeof ingestSchema>;
export type WorkerConfig = z.infer<typeof workerSchema>;

/** Reads settings once at start-up. The error names the variables but never prints their values. */
function load<T extends z.ZodType<Config>>(schema: T, env: NodeJS.ProcessEnv): z.infer<T> {
  const result = schema.safeParse(env);
  const problems = result.success
    ? checkDeployment(result.data)
    : result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
  if (!result.success || problems.length > 0) {
    throw new Error(`Invalid configuration:\n  ${problems.join('\n  ')}`);
  }
  return result.data;
}

// Each mode asks only for what it needs, so ingestion never holds the signing or email secrets.
export const loadIngestConfig = (env: NodeJS.ProcessEnv): IngestConfig => load(ingestSchema, env);
export const loadApiConfig = (env: NodeJS.ProcessEnv): ApiConfig => load(apiSchema, env);
export const loadWorkerConfig = (env: NodeJS.ProcessEnv): WorkerConfig => load(workerSchema, env);
