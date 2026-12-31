const STDIN_FIRST_BYTE_TIMEOUT_MS = 10_000;

export default function readStdin(missingInputHint: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    let timeout: ReturnType<typeof setTimeout>;

    // Detach our listeners and release stdin on every exit path: a lingering
    // flowing-mode listener would keep the event loop alive and hang the CLI.
    const cleanup = () => {
      clearTimeout(timeout);
      process.stdin.removeAllListeners('data');
      process.stdin.removeAllListeners('end');
      process.stdin.removeAllListeners('error');
      process.stdin.pause();
    };

    // In a spawned process with an open-but-silent stdin, `isTTY` is undefined
    // and `end` never fires (oclif's own parser defends against the same hang):
    // give the FIRST byte a deadline, then let a slow-but-real pipe stream for
    // as long as it needs.
    timeout = setTimeout(() => {
      cleanup();
      reject(
        new Error(
          `No data received on stdin after ${
            STDIN_FIRST_BYTE_TIMEOUT_MS / 1000
          }s. ${missingInputHint}`,
        ),
      );
    }, STDIN_FIRST_BYTE_TIMEOUT_MS);

    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => {
      clearTimeout(timeout);
      data += chunk;
    });
    process.stdin.on('end', () => {
      cleanup();
      // Windows PowerShell 5.1 starts a pipe with a byte order mark in a UTF-8 terminal.
      resolve(data.replace(/^\uFEFF/, ''));
    });
    process.stdin.on('error', error => {
      cleanup();
      reject(error);
    });
  });
}
