import { randomBytes } from 'node:crypto';

/** "Acme GmbH & Co." becomes "acme-gmbh-co". */
function slugify(name: string): string {
  const slug = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/, '');
  return slug.length >= 2 ? slug : `x-${randomBytes(3).toString('hex')}`;
}

/** Prisma's code for "a unique rule was broken". */
export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'P2002';
}

/** Creates something named by a slug, adding a random ending when the slug is taken. */
export async function withFreeSlug<T>(
  name: string,
  create: (slug: string) => Promise<T>,
): Promise<T> {
  const base = slugify(name);
  try {
    return await create(base);
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return create(`${base}-${randomBytes(3).toString('hex')}`);
  }
}
