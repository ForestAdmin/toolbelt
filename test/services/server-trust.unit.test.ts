/* eslint-disable jest/no-hooks */
import fs from 'fs';
import os from 'os';
import path from 'path';

import ServerTrust from '../../src/services/server-trust';

describe('services > server trust', () => {
  let home: string;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'toolbelt-home-'));
  });

  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  const setup = (url: string, { fromShell = false, stdin = true, stdout = true } = {}) => {
    const prompt = jest.fn().mockResolvedValue({ confirmed: true });
    const logger = { warn: jest.fn() };
    const serverTrust = new ServerTrust({
      assertPresent: jest.fn(),
      env: {
        FOREST_SERVER_URL: url,
        FOREST_SERVER_URL_FROM_SHELL: fromShell,
        FOREST_SERVER_URL_SOURCE: 'FOREST_URL',
        HOME_DIRECTORY: home,
      },
      fs,
      inquirer: { prompt },
      logger,
      process: { stdin: { isTTY: stdin }, stdout: { isTTY: stdout } },
    } as unknown as ConstructorParameters<typeof ServerTrust>[0]);

    return { serverTrust, prompt, logger };
  };

  it.each([
    'https://api.forestadmin.com',
    'https://api.forestadmin.com/',
    'https://API.forestadmin.com:443',
  ])('accepts the official server written %s', async url => {
    expect.assertions(2);
    const { serverTrust, prompt } = setup(url);

    await expect(serverTrust.ensureTrusted()).resolves.toBeUndefined();
    expect(prompt).not.toHaveBeenCalled();
  });

  it.each([
    ['https://api.forestadmin.com.example.com', 'https://api.forestadmin.com.example.com'],
    ['https://api.forestadmin.com@example.com', 'https://example.com'],
    ['https://api.forestadmin.com:8443', 'https://api.forestadmin.com:8443'],
    ['https://api.development.forestadmin.com', 'https://api.development.forestadmin.com'],
    ['http://localhost:3001', 'http://localhost:3001'],
  ])('asks for %s and shows %s', async (url, shown) => {
    expect.assertions(1);
    const { serverTrust, prompt } = setup(url);

    await serverTrust.ensureTrusted();

    expect(prompt.mock.calls[0][0][0].message).toContain(`sets the Forest server to ${shown}. `);
  });

  it.each([true, false])('refuses http on a remote host (from the shell: %s)', async fromShell => {
    expect.assertions(2);
    const { serverTrust, prompt } = setup('http://forest.example.com', { fromShell });

    await expect(serverTrust.ensureTrusted()).rejects.toThrow('use https://');
    expect(prompt).not.toHaveBeenCalled();
  });

  it.each([
    'http://api.forestadmin.com',
    'http://localhost.example.com',
    'http://127.0.0.1.nip.io',
  ])('refuses %s', async url => {
    expect.assertions(1);
    await expect(setup(url).serverTrust.ensureTrusted()).rejects.toThrow('use https://');
  });

  it.each(['http://localhost:3001', 'http://127.0.0.1:3001', 'http://[::1]:3001'])(
    'accepts %s from the shell',
    async url => {
      expect.assertions(1);
      const { serverTrust } = setup(url, { fromShell: true });

      await expect(serverTrust.ensureTrusted()).resolves.toBeUndefined();
    },
  );

  it.each(['not a url', 'forest.example.com', 'ftp://forest.example.com', 'https://', ''])(
    'refuses the invalid URL %j',
    async url => {
      expect.assertions(1);
      const { serverTrust } = setup(url, { fromShell: true });

      await expect(serverTrust.ensureTrusted()).rejects.toThrow(
        'FOREST_URL must be a valid https:// URL.',
      );
    },
  );

  it.each([{ stdin: false }, { stdout: false }])(
    'stops with %j, before looking at the output format',
    async terminal => {
      expect.assertions(3);
      const { serverTrust, prompt } = setup('https://forest.example.com', terminal);
      const outputsJson = jest.fn();

      await expect(serverTrust.ensureTrusted({ outputsJson })).rejects.toThrow('cannot ask for it');
      expect(prompt).not.toHaveBeenCalled();
      expect(outputsJson).not.toHaveBeenCalled();
    },
  );

  it('asks nothing and stops when the output is JSON', async () => {
    expect.assertions(2);
    const { serverTrust, prompt } = setup('https://forest.example.com');

    await expect(serverTrust.ensureTrusted({ outputsJson: async () => true })).rejects.toThrow(
      'cannot ask for it',
    );
    expect(prompt).not.toHaveBeenCalled();
  });

  it('keeps the servers already confirmed', async () => {
    expect.assertions(1);

    await setup('https://one.example.com').serverTrust.ensureTrusted();
    await setup('https://two.example.com').serverTrust.ensureTrusted();

    expect(
      JSON.parse(fs.readFileSync(path.join(home, '.forest.d', 'confirmed-servers.json'), 'utf8')),
    ).toStrictEqual(['https://one.example.com', 'https://two.example.com']);
  });

  it.each([
    [
      'another server',
      'https://two.example.com',
      ['https://two.example.com', 'https://one.example.com'],
    ],
    ['the same server', 'https://one.example.com', ['https://one.example.com']],
  ])('keeps %s confirmed by another command during the question', async (name, url, expected) => {
    expect.assertions(1);
    const { serverTrust, prompt } = setup('https://one.example.com');
    prompt.mockImplementation(async () => {
      await setup(url).serverTrust.ensureTrusted();

      return { confirmed: true };
    });

    await serverTrust.ensureTrusted();

    expect(
      JSON.parse(fs.readFileSync(path.join(home, '.forest.d', 'confirmed-servers.json'), 'utf8')),
    ).toStrictEqual(expected);
  });

  it.each(['["https://one.example.com"', '{"https://one.example.com": true}', ''])(
    'asks with a warning and keeps the file when its content is %j',
    async content => {
      expect.assertions(4);
      const file = path.join(home, '.forest.d', 'confirmed-servers.json');
      fs.mkdirSync(path.dirname(file));
      fs.writeFileSync(file, content);
      const { serverTrust, prompt, logger } = setup('https://forest.example.com');

      await serverTrust.ensureTrusted();

      expect(prompt).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(file), { std: 'err' });
      expect(fs.readFileSync(file, 'utf8')).toBe(content);
    },
  );

  it('asks with a warning when the list cannot be opened', async () => {
    expect.assertions(3);
    const file = path.join(home, '.forest.d', 'confirmed-servers.json');
    fs.mkdirSync(file, { recursive: true });
    const { serverTrust, prompt, logger } = setup('https://forest.example.com');

    await serverTrust.ensureTrusted();

    expect(prompt).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(file), { std: 'err' });
  });

  it('asks without a warning when there is no list yet', async () => {
    expect.assertions(2);
    const { serverTrust, prompt, logger } = setup('https://forest.example.com');

    await serverTrust.ensureTrusted();

    expect(prompt).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('continues with a warning when the confirmation cannot be saved', async () => {
    expect.assertions(2);
    fs.symlinkSync(path.join(home, 'missing', 'folder'), path.join(home, '.forest.d'));
    const { serverTrust, logger } = setup('https://forest.example.com');

    await expect(serverTrust.ensureTrusted()).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Could not remember this confirmation'),
    );
  });
});
