const mapInBatches = require('../../src/utils/map-in-batches').default;

describe('utils > mapInBatches', () => {
  it('maps every item, in order, across several batches', async () => {
    expect.assertions(1);

    const items = Array.from({ length: 23 }, (unused, index) => index);

    await expect(mapInBatches(items, async item => item * 2)).resolves.toStrictEqual(
      items.map(item => item * 2),
    );
  });

  it('runs at most ten items at once', async () => {
    expect.assertions(1);

    let running = 0;
    let maxRunning = 0;
    await mapInBatches(
      Array.from({ length: 11 }, (unused, index) => index),
      async () => {
        running += 1;
        maxRunning = Math.max(maxRunning, running);
        await new Promise(resolve => {
          setImmediate(resolve);
        });
        running -= 1;
      },
    );

    expect(maxRunning).toBe(10);
  });
});
