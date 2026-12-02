const BATCH_SIZE = 10;

export default async function mapInBatches<Item, Result>(
  items: Item[],
  map: (item: Item) => Promise<Result>,
): Promise<Result[]> {
  const batches = Array.from({ length: Math.ceil(items.length / BATCH_SIZE) }, (unused, index) =>
    items.slice(index * BATCH_SIZE, (index + 1) * BATCH_SIZE),
  );

  return batches.reduce(
    async (previous, batch) => [...(await previous), ...(await Promise.all(batch.map(map)))],
    Promise.resolve([] as Result[]),
  );
}
