import { startDatabase } from '../../../packages/database/test/postgres.js';
import { RedisContainer } from '@testcontainers/redis';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    services: { databaseApp: string; databaseSystem: string; redis: string };
  }
}

/** One PostgreSQL and one Redis for the whole run. Tests keep apart by using their own tenants. */
export default async function setup(project: TestProject) {
  const [database, redis] = await Promise.all([
    startDatabase(),
    new RedisContainer('redis:7-alpine').start(),
  ]);
  project.provide('services', {
    databaseApp: database.urls.app,
    databaseSystem: database.urls.system,
    redis: redis.getConnectionUrl(),
  });
  return async () => {
    await Promise.all([database.stop(), redis.stop()]);
  };
}
