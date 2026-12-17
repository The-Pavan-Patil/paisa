/** Supabase answers with at most this many rows at a time. */
const PAGE = 1_000;

/** Every row of a query that can have more than one answer holds. The query needs a fixed order. Throws when a page fails. */
export async function allRows<T>(
  page: (first: number, last: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let first = 0; ; first += PAGE) {
    const { data, error } = await page(first, first + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if ((data ?? []).length < PAGE) return rows;
  }
}
