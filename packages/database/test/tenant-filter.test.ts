import { describe, expect, it } from 'vitest';
import { applyTenant } from '../src/tenant-filter.js';
import { Prisma } from '../src/index.js';

const ORG = 'org-a';

describe('applyTenant', () => {
  it('cannot be overridden by the query', () => {
    expect(
      applyTenant(
        'Project',
        'findMany',
        { where: { organizationId: 'org-b', AND: [{ x: 1 }] } },
        ORG,
      ),
    ).toEqual({ where: { organizationId: 'org-b', AND: [{ x: 1 }, { organizationId: ORG }] } });
    expect(
      applyTenant('Organization', 'update', { where: { id: 'org-b' }, data: {} }, ORG),
    ).toEqual({ where: { id: 'org-b', AND: [{ id: ORG }] }, data: {} });
  });

  it('filters queries that have no conditions at all', () => {
    expect(applyTenant('Project', 'deleteMany', undefined, ORG)).toEqual({
      where: { AND: [{ organizationId: ORG }] },
    });
  });

  it('refuses rows for another organization, and operations it does not know', () => {
    const rows = { data: [{ organizationId: ORG }, { organizationId: 'org-b' }] };
    expect(() => applyTenant('Project', 'createMany', rows, ORG)).toThrow(/another organization/);
    expect(() => applyTenant('Project', 'create', { data: {} }, ORG)).toThrow(/another/);
    expect(() => applyTenant('Project', 'upsert', {}, ORG)).toThrow(/not supported/);
  });

  it('covers every table except people and their sessions', () => {
    const free = Object.values(Prisma.ModelName).filter(
      (model) => applyTenant(model, 'findMany', undefined, ORG) === undefined,
    );
    expect(free.sort()).toEqual(['Session', 'User', 'VerificationToken']);
  });
});
