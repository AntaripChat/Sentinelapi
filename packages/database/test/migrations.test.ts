import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSystemDatabase } from '../src/system.js';
import { prisma, startDatabase } from './postgres.js';

let db: Awaited<ReturnType<typeof startDatabase>>;
let app: Client;
let system: Client;

beforeAll(async () => {
  db = await startDatabase();
  app = new Client({ connectionString: db.urls.app });
  system = new Client({ connectionString: db.urls.system });
  await app.connect();
  await system.connect();
});

afterAll(async () => {
  await app?.end();
  await system?.end();
  await db?.stop();
});

async function createOrganization(slug: string) {
  const organizationId = randomUUID();
  const projectId = randomUUID();
  await system.query(
    `INSERT INTO "Organization" (id, name, slug, "updatedAt") VALUES ($1, $2, $2, now())`,
    [organizationId, slug],
  );
  await system.query(
    `INSERT INTO "Project" (id, "organizationId", name, slug, "updatedAt") VALUES ($1, $2, 'P', 'p', now())`,
    [projectId, organizationId],
  );
  return { organizationId, projectId };
}

/** Runs `work` as the app role inside one transaction for the given tenant, then rolls back. */
async function asTenant<T>(organizationId: string, work: () => Promise<T>): Promise<T> {
  await app.query('BEGIN');
  try {
    await app.query(`SELECT set_config('app.org_id', $1, true)`, [organizationId]);
    return await work();
  } finally {
    await app.query('ROLLBACK');
  }
}

describe('tenant isolation in the database', () => {
  it('protects every table that has an organizationId', async () => {
    const { rows } = await system.query<{ name: string }>(`
      SELECT c.relname AS name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      WHERE c.relkind IN ('r', 'p')
        AND (c.relname = 'Organization' OR EXISTS (
          SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'organizationId'))
        AND NOT (c.relrowsecurity AND c.relforcerowsecurity AND EXISTS (
          SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid))`);
    expect(rows).toEqual([]);
  });

  it('shows nothing when no tenant is set', async () => {
    await createOrganization('no-context');
    const { rows } = await app.query(`SELECT id FROM "Project"`);
    expect(rows).toEqual([]);
  });

  it('blocks reads, updates and inserts across tenants', async () => {
    const a = await createOrganization('tenant-a');
    const b = await createOrganization('tenant-b');

    const visible = await asTenant(a.organizationId, () => app.query(`SELECT id FROM "Project"`));
    expect(visible.rows).toEqual([{ id: a.projectId }]);

    const updated = await asTenant(a.organizationId, () =>
      app.query(`UPDATE "Project" SET name = 'x' WHERE id = $1`, [b.projectId]),
    );
    expect(updated.rowCount).toBe(0);

    await expect(
      asTenant(a.organizationId, () =>
        app.query(
          `INSERT INTO "Project" (id, "organizationId", name, slug, "updatedAt") VALUES ($1, $2, 'x', 'x', now())`,
          [randomUUID(), b.organizationId],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('rejects an environment attached to another tenant’s project', async () => {
    const a = await createOrganization('fk-a');
    const b = await createOrganization('fk-b');
    await expect(
      system.query(
        `INSERT INTO "Environment" (id, "organizationId", "projectId", type, "updatedAt") VALUES ($1, $2, $3, 'STAGING', now())`,
        [randomUUID(), a.organizationId, b.projectId],
      ),
    ).rejects.toThrow(/foreign key/);
  });
});

describe('least privilege', () => {
  it('lets the app role add audit entries but not change them', async () => {
    const { organizationId } = await createOrganization('audit');
    await asTenant(organizationId, async () => {
      const inserted = await app.query(
        `INSERT INTO "AuditLog" (id, "organizationId", action) VALUES ($1, $2, 'test')`,
        [randomUUID(), organizationId],
      );
      expect(inserted.rowCount).toBe(1);
    });
    await expect(app.query(`DELETE FROM "AuditLog"`)).rejects.toThrow(/permission denied/);
    await expect(app.query(`UPDATE "AuditLog" SET action = 'x'`)).rejects.toThrow(
      /permission denied/,
    );
  });

  it.each([
    ['create tables', `CREATE TABLE public.nope (id int)`],
    ['manage partitions', `SELECT drop_event_partition('2026-01-01')`],
    ['read migration history', `SELECT * FROM public._prisma_migrations`],
  ])('does not let the app role %s', async (_name, sql) => {
    await expect(app.query(sql)).rejects.toThrow(/permission denied/);
  });
});

describe('event partitions', () => {
  it('creates them ahead, safely repeated, and crosses month ends', async () => {
    const database = createSystemDatabase({ url: db.urls.system, maxConnections: 1 });
    try {
      const now = new Date('2026-12-30T23:59:00Z');
      const days = await database.ensureEventPartitions(now, 2);
      await database.ensureEventPartitions(now, 2);
      expect(days).toEqual(['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01']);
      const { rows } = await system.query<{ name: string }>(`
        SELECT c.relname AS name FROM pg_inherits i
        JOIN pg_class c ON c.oid = i.inhrelid
        WHERE i.inhparent = 'public."MonitoringEvent"'::regclass ORDER BY 1`);
      expect(rows.map((r) => r.name)).toEqual([
        'event_20261229',
        'event_20261230',
        'event_20261231',
        'event_20270101',
      ]);
    } finally {
      await database.close();
    }
  });

  it('can be created by several workers at the same moment', async () => {
    const database = createSystemDatabase({ url: db.urls.system, maxConnections: 5 });
    try {
      const now = new Date('2027-03-01T00:00:00Z');
      await Promise.all([1, 2, 3, 4, 5].map(() => database.ensureEventPartitions(now, 3)));
    } finally {
      await database.close();
    }
  });

  it('leaves no difference between the Prisma schema and the migrated database', () => {
    // Exit code 2 means "different" and would make this throw.
    expect(() =>
      prisma(
        [
          'migrate',
          'diff',
          '--from-config-datasource',
          '--to-schema',
          'prisma/schema.prisma',
          '--exit-code',
        ],
        db.urls.owner,
      ),
    ).not.toThrow();
  });
});

describe('data migrations', () => {
  /**
   * Row-level security is forced, so a migration that reads or changes rows of a tenant table sees
   * none, and does nothing without an error. It has to lift the forced mode for that table first.
   */
  it('lift forced row-level security before they touch tenant rows', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const folder = new URL('../prisma/migrations/', import.meta.url);
    const dataChange =
      /^\s*(UPDATE\s+"(\w+)"|DELETE\s+FROM\s+"(\w+)"|INSERT\s+INTO\s+"(\w+)"[^;]*\bSELECT\b)/gim;
    const problems: string[] = [];
    for (const name of readdirSync(folder)
      .filter((entry) => /^\d{14}_/.test(entry))
      .sort()) {
      // Written before this rule existed, and repaired by a later migration.
      if (name === '20261219000000_monitoring') continue;
      const sql = readFileSync(new URL(`${name}/migration.sql`, folder), 'utf8');
      for (const match of sql.matchAll(dataChange)) {
        const table = match[2] ?? match[3] ?? match[4];
        if (table && !sql.includes(`ALTER TABLE "${table}" NO FORCE ROW LEVEL SECURITY`)) {
          problems.push(`${name}: ${table}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });
});
