import { Prisma } from './generated/client.js';

type Args = Record<string, unknown> & { where?: Record<string, unknown>; data?: unknown };

const CREATE = new Set(['create', 'createMany', 'createManyAndReturn']);
const FILTERED = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'delete',
  'deleteMany',
]);

/** The column that names the tenant, or null for people and their sessions. */
function tenantColumn(model: string): 'id' | 'organizationId' | null {
  if (model === 'Organization') return 'id';
  // Read from the generated schema, so a new table is covered without a change here.
  const fields = (Prisma as unknown as Record<string, object | undefined>)[
    `${model}ScalarFieldEnum`
  ];
  if (!fields) throw new Error(`Unknown model ${model}`);
  return 'organizationId' in fields ? 'organizationId' : null;
}

/**
 * The application layer of tenant isolation: adds the organization to every filter and checks it
 * on every new row. Row-level security is the second, independent layer.
 * Included relations are covered by composite foreign keys and row-level security.
 */
export function applyTenant(
  model: string,
  operation: string,
  args: unknown,
  organizationId: string,
): unknown {
  const column = tenantColumn(model);
  if (!column) return args;
  const given = (args ?? {}) as Args;

  if (CREATE.has(operation)) {
    for (const row of [given.data].flat() as Record<string, unknown>[]) {
      if (row[column] !== organizationId) {
        throw new Error(`${model}.${operation}: the row belongs to another organization`);
      }
    }
    return args;
  }
  // Refusing is safer than letting an operation through that nobody has thought about.
  if (!FILTERED.has(operation)) {
    throw new Error(`${model}.${operation} is not supported inside a tenant`);
  }
  const { AND = [], ...where } = given.where ?? {};
  return { ...given, where: { ...where, AND: [AND, { [column]: organizationId }].flat() } };
}
