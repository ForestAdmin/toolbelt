import { PassThrough } from 'stream';

import readStdin from '../../src/utils/read-stdin';

describe('utils > readStdin', () => {
  async function pipe(...chunks: Buffer[]) {
    const originalStdin = Object.getOwnPropertyDescriptor(process, 'stdin') as PropertyDescriptor;
    const stdin = new PassThrough();
    Object.defineProperty(process, 'stdin', { configurable: true, value: stdin });

    try {
      const result = readStdin('A hint.');
      chunks.forEach(chunk => stdin.write(chunk));
      stdin.end();

      return await result;
    } finally {
      Object.defineProperty(process, 'stdin', originalStdin);
    }
  }

  it('returns the piped text', async () => {
    expect.assertions(1);

    await expect(pipe(Buffer.from('some '), Buffer.from('text\r\n'))).resolves.toBe(
      'some text\r\n',
    );
  });

  it('leaves out a leading byte order mark', async () => {
    expect.assertions(1);

    await expect(pipe(Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('text'))).resolves.toBe('text');
  });
});
