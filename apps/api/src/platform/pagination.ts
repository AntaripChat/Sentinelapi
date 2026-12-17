import type { Page } from '@sentinelapi/shared';
import { idSchema } from '@sentinelapi/shared';
import { AppError } from './errors.js';

/** IDs are UUIDv7, which sort by creation time, so "older than this ID" is a complete cursor. */
export function cursorFilter(cursor: string | undefined): { id?: { lt: string } } {
  if (cursor === undefined) return {};
  const id = idSchema.safeParse(Buffer.from(cursor, 'base64url').toString());
  if (!id.success) throw new AppError(400, 'INVALID_CURSOR', 'The cursor is not valid');
  return { id: { lt: id.data } };
}

/** Expects rows sorted newest first and queried with `take: limit + 1`. */
export function toPage<Row extends { id: string }, Item>(
  rows: Row[],
  limit: number,
  present: (row: Row) => Item,
): Page<Item> {
  const visible = rows.slice(0, limit);
  const last = visible.at(-1);
  const hasMore = rows.length > limit;
  return {
    data: visible.map(present),
    page: {
      hasMore,
      nextCursor: hasMore && last ? Buffer.from(last.id).toString('base64url') : null,
    },
  };
}
