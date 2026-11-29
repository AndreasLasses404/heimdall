// Opaque paging cursors shared by every paged query: an encoded row offset.

export const encodeCursor = (offset: number): string => Buffer.from(JSON.stringify({ o: offset })).toString('base64url');

/** 0 when there is no cursor; null when the cursor is not one this module produced. */
export function decodeCursor(cursor: string | undefined): number | null {
  if (cursor === undefined) return 0;
  try {
    const o = (JSON.parse(Buffer.from(cursor, 'base64url').toString()) as { o?: unknown }).o;
    return typeof o === 'number' && Number.isInteger(o) && o >= 0 ? o : null;
  } catch {
    return null;
  }
}

/** Runs a LIMIT/OFFSET query for one page: fetches one extra row to learn whether another page follows. */
export function pageOf<T>(offset: number, limit: number, fetch: (limit: number, offset: number) => T[]): { items: T[]; nextCursor?: string } {
  const rows = fetch(limit + 1, offset);
  const items = rows.slice(0, limit);
  return rows.length > limit ? { items, nextCursor: encodeCursor(offset + limit) } : { items };
}
