// Runs `work` on every item, at most `limit` at once, and returns the results in the items'
// order. The first failure is reported at once, without waiting for the others.
export async function mapWithLimit<Item, Result>(items: readonly Item[], limit: number, work: (item: Item) => Promise<Result>): Promise<Result[]> {
  const results: Result[] = [];
  // One iterator shared by every worker, so each item is taken by exactly one of them.
  const remaining = items.entries();
  async function worker(): Promise<void> {
    for (const [index, item] of remaining) {
      results[index] = await work(item);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}
