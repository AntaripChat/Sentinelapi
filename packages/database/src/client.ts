import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/client.js';

export interface DatabaseOptions {
  url: string;
  maxConnections: number;
}

/** A pooled client. Which rows it can see depends on the database role in the URL. */
export function createClient({ url, maxConnections }: DatabaseOptions): PrismaClient {
  const adapter = new PrismaPg({
    connectionString: url,
    max: maxConnections,
    connectionTimeoutMillis: 3_000,
  });
  return new PrismaClient({ adapter });
}

export async function ping(client: PrismaClient): Promise<void> {
  await client.$queryRaw`SELECT 1`;
}
