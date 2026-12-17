import { defineConfig } from 'prisma/config';

// Migrations run as the table owner. The running application never gets this URL.
// `prisma generate` needs no database, so a missing URL is only an error when connecting.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL_OWNER ?? '' },
});
