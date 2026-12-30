const fs = require('fs');
const nock = require('nock');
const os = require('os');
const path = require('path');

const testCli = require('../test-cli-helper/test-cli');
const SemanticLayerPullCommand = require('../../../src/commands/semantic-layer/pull').default;
const { getEnvironmentListValid } = require('../../fixtures/api');
const { testEnvWithoutSecret } = require('../../fixtures/env');

const PRODUCTION_ID = 4;
const SEMANTIC_LAYER_PATH = `/api/environments/${PRODUCTION_ID}/semantic-layer`;

const WORKFLOW_ID = '0b7f1e8e-5d1c-4a5e-9a39-3f2f1f0c2a11';

const described = (text, versionId) => ({
  hasVersion: true,
  text,
  versionId,
  origin: 'cli',
  author: { id: 7, firstName: 'Ada', lastName: 'Editor', isServiceAccount: false },
  updatedAt: '2026-11-30T10:00:00.000Z',
});

const neverDescribed = {
  hasVersion: false,
  text: null,
  versionId: null,
  origin: null,
  author: null,
  updatedAt: null,
};

const ordersLayer = {
  collection: described('Customer orders', 10),
  fields: { id: neverDescribed, status: described('Order state', 11) },
  actions: { Refund: neverDescribed },
  workflows: [{ id: WORKFLOW_ID, name: 'KYC review', description: neverDescribed }],
};

const customersLayer = {
  collection: neverDescribed,
  fields: { email: neverDescribed },
  actions: {},
  workflows: [],
};

const ordersFile = {
  collection: 'orders',
  description: 'Customer orders',
  fields: { id: '', status: 'Order state' },
  actions: { Refund: '' },
  workflows: { [WORKFLOW_ID]: { name: 'KYC review', description: '' } },
};

const ordersPulled = {
  collection: { versionId: 10, text: 'Customer orders' },
  'field/id': { versionId: null, text: '' },
  'field/status': { versionId: 11, text: 'Order state' },
  'action/Refund': { versionId: null, text: '' },
  [`workflow/${WORKFLOW_ID}`]: { versionId: null, text: '' },
};

const serverApi = () => nock('http://localhost:3001');

const pullApi = () => [
  () => getEnvironmentListValid(),
  () =>
    serverApi()
      .get(`${SEMANTIC_LAYER_PATH}/coverage`)
      .matchHeader('forest-project-id', '2')
      .reply(200, { roles: null, collections: [{ name: 'orders' }, { name: 'customers' }] }),
  () => serverApi().get(`${SEMANTIC_LAYER_PATH}/collections/orders`).reply(200, ordersLayer),
  () => serverApi().get(`${SEMANTIC_LAYER_PATH}/collections/customers`).reply(200, customersLayer),
];

const inTemporaryDirectory = async run => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'semantic-layer-pull-'));
  try {
    return await run(directory);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
};

const readJson = filePath => JSON.parse(fs.readFileSync(filePath, 'utf8'));

const writePreviousPull = (directory, ordersContent) => {
  fs.writeFileSync(path.join(directory, 'orders.json'), ordersContent);
  fs.writeFileSync(
    path.join(directory, '.pull-state.json'),
    JSON.stringify({ projectId: 2, collections: { orders: ordersPulled } }),
  );
};

const runPull = (directory, options) =>
  testCli({
    env: testEnvWithoutSecret,
    token: 'any',
    commandClass: SemanticLayerPullCommand,
    commandArgs: ['-p', '2', '--dir', directory],
    ...options,
  });

const editedOrders = JSON.stringify({ ...ordersFile, description: 'Edited locally' });

describe('semantic-layer:pull', () => {
  describe('when an editor pulls', () => {
    it('writes one file per reachable collection, with "" for what has no description', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        await runPull(directory, {
          api: pullApi(),
          std: [{ out: `2 collections pulled from name2 into ${directory}.` }],
        });

        expect(fs.readdirSync(directory).sort()).toStrictEqual([
          '.pull-state.json',
          'customers.json',
          'orders.json',
        ]);
        expect(readJson(path.join(directory, 'orders.json'))).toStrictEqual(ordersFile);
        expect(readJson(path.join(directory, 'customers.json'))).toStrictEqual({
          collection: 'customers',
          description: '',
          fields: { email: '' },
          actions: {},
          workflows: {},
        });
        expect(readJson(path.join(directory, '.pull-state.json'))).toStrictEqual({
          projectId: 2,
          collections: {
            orders: ordersPulled,
            customers: {
              collection: { versionId: null, text: '' },
              'field/email': { versionId: null, text: '' },
            },
          },
        });
      });
    });

    it('keeps the fields in the order the server sends them', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        await runPull(directory, { api: pullApi(), std: [{ out: 'pulled' }] });

        expect(Object.keys(readJson(path.join(directory, 'orders.json')).fields)).toStrictEqual([
          'id',
          'status',
        ]);
      });
    });
  });

  describe('when the role no longer reaches a collection of the previous pull', () => {
    it('writes no file for it and removes the one from the previous pull', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        fs.writeFileSync(
          path.join(directory, 'cards.json'),
          JSON.stringify({
            collection: 'cards',
            description: '',
            fields: {},
            actions: {},
            workflows: {},
          }),
        );
        fs.writeFileSync(
          path.join(directory, '.pull-state.json'),
          JSON.stringify({
            projectId: 2,
            collections: { cards: { collection: { versionId: null, text: '' } } },
          }),
        );

        await runPull(directory, { api: pullApi(), std: [{ out: '2 collections pulled' }] });

        expect(fs.existsSync(path.join(directory, 'cards.json'))).toBe(false);
      });
    });

    it('without --yes, keeps an edited file of it and exits 1', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        const editedCards = JSON.stringify({
          collection: 'cards',
          description: 'Edited locally',
          fields: {},
          actions: {},
          workflows: {},
        });
        fs.writeFileSync(path.join(directory, 'cards.json'), editedCards);
        fs.writeFileSync(
          path.join(directory, '.pull-state.json'),
          JSON.stringify({
            projectId: 2,
            collections: { cards: { collection: { versionId: null, text: '' } } },
          }),
        );

        await runPull(directory, {
          api: pullApi(),
          std: [{ err: 'holds changes not pushed yet' }],
          exitCode: 1,
        });

        expect(fs.readFileSync(path.join(directory, 'cards.json'), 'utf8')).toBe(editedCards);
      });
    });
  });

  describe('when --json is given', () => {
    it('prints the folder and the collections pulled', () =>
      inTemporaryDirectory(directory =>
        runPull(directory, {
          commandArgs: ['-p', '2', '--dir', directory, '--json'],
          api: pullApi(),
          std: [
            {
              out: {
                directory,
                collections: ['orders', 'customers'],
                skipped: [],
                described: [],
              },
            },
          ],
        }),
      ));
  });

  describe('when local files hold changes not pushed yet', () => {
    it('without a terminal and without --yes, overwrites nothing and exits 1', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        writePreviousPull(directory, editedOrders);

        await runPull(directory, {
          api: pullApi(),
          std: [
            { err: `× ${directory} holds changes not pushed yet: pass --yes to overwrite them.` },
          ],
          exitCode: 1,
        });

        expect(fs.readFileSync(path.join(directory, 'orders.json'), 'utf8')).toBe(editedOrders);
      });
    });

    it('with --yes, overwrites them', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        writePreviousPull(directory, editedOrders);

        await runPull(directory, {
          commandArgs: ['-p', '2', '--dir', directory, '--yes'],
          api: pullApi(),
          std: [{ out: '2 collections pulled' }],
        });

        expect(readJson(path.join(directory, 'orders.json'))).toStrictEqual(ordersFile);
      });
    });

    it('in a terminal, asks and overwrites nothing when the user declines', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        writePreviousPull(directory, editedOrders);

        await runPull(directory, {
          // Runs once the helper has swapped in its mocked stdin, which is dropped after the test.
          additionnalStep: plan => {
            process.stdin.isTTY = true;
            return plan;
          },
          api: pullApi(),
          prompts: [
            {
              in: [
                {
                  message: `${directory} holds changes not pushed yet. Overwrite them?`,
                  name: 'confirm',
                  type: 'confirm',
                  default: false,
                },
              ],
              out: { confirm: false },
            },
          ],
          std: [{ out: 'Aborted: no file was written.' }],
          assertNoStdError: false,
        });

        expect(fs.readFileSync(path.join(directory, 'orders.json'), 'utf8')).toBe(editedOrders);
      });
    });

    it('treats a file that is no longer valid JSON as a change', () =>
      inTemporaryDirectory(directory => {
        writePreviousPull(directory, '{ "collection": ');

        return runPull(directory, {
          api: pullApi(),
          std: [{ err: 'holds changes not pushed yet' }],
          exitCode: 1,
        });
      }));
  });

  describe('when the local files match the previous pull', () => {
    it('overwrites them without asking', () =>
      inTemporaryDirectory(directory => {
        writePreviousPull(directory, JSON.stringify(ordersFile));

        return runPull(directory, { api: pullApi(), std: [{ out: '2 collections pulled' }] });
      }));
  });

  describe('when there is no terminal and no project id', () => {
    it('asks nothing, calls no API and exits 1', () =>
      inTemporaryDirectory(directory =>
        runPull(directory, {
          commandArgs: ['--dir', directory],
          std: [{ err: '× Without a terminal, the CLI cannot ask for the project: pass -p.' }],
          exitCode: 1,
        }),
      ));
  });

  describe('when the server names a collection that is not a plain file name', () => {
    it('writes no file outside the folder', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        await runPull(directory, {
          api: [
            () => getEnvironmentListValid(),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/coverage`)
                .reply(200, { roles: null, collections: [{ name: '../outside' }, { name: '..' }] }),
          ],
          std: [
            { out: '0 collections pulled' },
            { out: 'Not pulled, as their names cannot be file names: ../outside, ...' },
          ],
        });

        expect(fs.existsSync(path.join(directory, '..', 'outside.json'))).toBe(false);
      });
    });
  });

  describe('when a file the pull writes is a symbolic link', () => {
    it('writes nothing through it and exits 1', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        const target = path.join(directory, 'target.txt');
        fs.writeFileSync(target, 'untouched');
        fs.symlinkSync(target, path.join(directory, '.pull-state.json'));

        await runPull(directory, {
          commandArgs: ['-p', '2', '--dir', directory, '--yes'],
          api: pullApi(),
          std: [{ err: 'The pull writes regular files only.' }],
          exitCode: 1,
        });

        expect(fs.readFileSync(target, 'utf8')).toBe('untouched');
      });
    });
  });

  describe('when .pull-state.json is not valid JSON', () => {
    it('with --yes, says it is ignored and writes the pull again', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        fs.writeFileSync(path.join(directory, '.pull-state.json'), '<<<<<<< HEAD');

        await runPull(directory, {
          commandArgs: ['-p', '2', '--dir', directory, '--yes'],
          api: pullApi(),
          std: [
            {
              err: `Δ ${path.join(
                directory,
                '.pull-state.json',
              )} is not valid JSON. It is ignored: the files of collections removed since your last pull stay in the folder.`,
            },
            { out: '2 collections pulled' },
          ],
          assertNoStdError: false,
        });

        expect(readJson(path.join(directory, '.pull-state.json')).projectId).toBe(2);
      });
    });

    it('with --collection, calls no API, writes nothing and exits 1', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        fs.writeFileSync(path.join(directory, 'orders.json'), editedOrders);
        fs.writeFileSync(path.join(directory, '.pull-state.json'), '<<<<<<< HEAD');

        await runPull(directory, {
          commandArgs: ['-p', '2', '--dir', directory, '--yes', '--collection', 'orders'],
          std: [
            {
              err: `× ${path.join(
                directory,
                '.pull-state.json',
              )} is not valid JSON. Pull every collection, without --collection or --todo, to write it again.`,
            },
          ],
          exitCode: 1,
        });

        expect(fs.readFileSync(path.join(directory, 'orders.json'), 'utf8')).toBe(editedOrders);
        expect(fs.readFileSync(path.join(directory, '.pull-state.json'), 'utf8')).toBe(
          '<<<<<<< HEAD',
        );
      });
    });

    it('without --yes, keeps the existing files and exits 1', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        fs.writeFileSync(path.join(directory, 'orders.json'), editedOrders);
        fs.writeFileSync(path.join(directory, '.pull-state.json'), '<<<<<<< HEAD');

        await runPull(directory, {
          api: pullApi(),
          std: [{ err: 'holds changes not pushed yet' }],
          exitCode: 1,
        });

        expect(fs.readFileSync(path.join(directory, 'orders.json'), 'utf8')).toBe(editedOrders);
      });
    });
  });

  describe('when the filesystem lists a pulled name in another Unicode form', () => {
    it('still sees the local changes of that file', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        const composed = 'commandés'.normalize('NFC');
        const decomposed = composed.normalize('NFD');
        const editedFile = JSON.stringify({
          collection: decomposed,
          description: 'Edited locally',
          fields: {},
          actions: {},
          workflows: {},
        });
        fs.writeFileSync(path.join(directory, `${decomposed}.json`), editedFile);
        fs.writeFileSync(
          path.join(directory, '.pull-state.json'),
          JSON.stringify({
            projectId: 2,
            collections: { [composed]: { collection: { versionId: null, text: '' } } },
          }),
        );

        await runPull(directory, {
          api: [
            () => getEnvironmentListValid(),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/coverage`)
                .reply(200, { roles: null, collections: [{ name: composed }] }),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/collections/${encodeURIComponent(composed)}`)
                .reply(200, customersLayer),
          ],
          std: [{ err: 'holds changes not pushed yet' }],
          exitCode: 1,
        });

        expect(fs.readFileSync(path.join(directory, `${decomposed}.json`), 'utf8')).toBe(
          editedFile,
        );
      });
    });
  });

  describe('when the user cannot read the semantic layer', () => {
    it('writes nothing, prints the API message and exits 1', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        await runPull(directory, {
          api: [
            () => getEnvironmentListValid(),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/coverage`)
                .reply(403, { errors: [{ status: 403, detail: 'Forbidden' }] }),
          ],
          std: [{ err: '× Forbidden (HTTP 403)' }],
          exitCode: 1,
        });

        expect(fs.readdirSync(directory)).toStrictEqual([]);
      });
    });
  });

  describe('when the session has expired', () => {
    it('asks to log in again and exits 10', () =>
      inTemporaryDirectory(directory =>
        runPull(directory, {
          api: [
            () => getEnvironmentListValid(),
            () => serverApi().get(`${SEMANTIC_LAYER_PATH}/coverage`).reply(401),
          ],
          std: [{ err: "× Please use 'forest login' to sign in to your Forest account." }],
          exitCode: 10,
        }),
      ));
  });

  describe('when the folder holds a collection file no pull wrote', () => {
    it('without a terminal and without --yes, overwrites nothing and exits 1', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        fs.writeFileSync(path.join(directory, 'orders.json'), editedOrders);

        await runPull(directory, {
          api: pullApi(),
          std: [
            { err: `× ${directory} holds changes not pushed yet: pass --yes to overwrite them.` },
          ],
          exitCode: 1,
        });

        expect(fs.readFileSync(path.join(directory, 'orders.json'), 'utf8')).toBe(editedOrders);
      });
    });
  });

  describe('when the user confirms the overwrite in a terminal', () => {
    it('writes the descriptions of Forest over the local changes', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        writePreviousPull(directory, editedOrders);

        await runPull(directory, {
          additionnalStep: plan => {
            process.stdin.isTTY = true;
            return plan;
          },
          prompts: [
            {
              in: [
                {
                  message: `${directory} holds changes not pushed yet. Overwrite them?`,
                  name: 'confirm',
                  type: 'confirm',
                  default: false,
                },
              ],
              out: { confirm: true },
            },
          ],
          api: pullApi(),
          std: [{ out: '2 collections pulled' }],
        });

        expect(readJson(path.join(directory, 'orders.json'))).toStrictEqual(ordersFile);
      });
    });
  });

  describe('when the folder was pulled before and no project id is given', () => {
    it('pulls the project of the previous pull without a terminal', () =>
      inTemporaryDirectory(directory => {
        writePreviousPull(directory, JSON.stringify(ordersFile));

        return runPull(directory, {
          commandArgs: ['--dir', directory],
          api: pullApi(),
          std: [{ out: '2 collections pulled' }],
        });
      }));
  });

  describe('when a collection read fails after the coverage call', () => {
    it('writes nothing, says the collection was removed and exits 1', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        await runPull(directory, {
          api: [
            () => getEnvironmentListValid(),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/coverage`)
                .reply(200, {
                  roles: null,
                  collections: [{ name: 'orders' }, { name: 'customers' }],
                }),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/collections/orders`)
                .reply(404, { errors: [{ status: 404, detail: 'Collection not found' }] }),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/collections/customers`)
                .reply(200, customersLayer),
          ],
          std: [
            {
              err: '× A collection was removed from the production environment during the pull: run the command again.',
            },
          ],
          exitCode: 1,
        });

        expect(fs.readdirSync(directory)).toStrictEqual([]);
      });
    });
  });

  describe('when the previous pull names a collection that is not a plain file name', () => {
    it('removes no file outside the folder', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        const folder = path.join(directory, 'semantic-layer');
        fs.mkdirSync(folder);
        fs.writeFileSync(path.join(directory, 'outside.json'), '{}');
        fs.writeFileSync(
          path.join(folder, '.pull-state.json'),
          JSON.stringify({ projectId: 2, collections: { '../outside': {} } }),
        );

        await runPull(folder, {
          commandArgs: ['-p', '2', '--dir', folder, '--yes'],
          api: pullApi(),
          std: [{ out: '2 collections pulled' }],
        });

        expect(fs.existsSync(path.join(directory, 'outside.json'))).toBe(true);
      });
    });
  });

  describe('when the folder holds a JSON file that is not a collection of the pull', () => {
    it('pulls without asking and leaves that file alone', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        writePreviousPull(directory, JSON.stringify(ordersFile));
        fs.writeFileSync(path.join(directory, 'index.json'), '{ "notes": true }');

        await runPull(directory, { api: pullApi(), std: [{ out: '2 collections pulled' }] });

        expect(fs.readFileSync(path.join(directory, 'index.json'), 'utf8')).toBe(
          '{ "notes": true }',
        );
      });
    });
  });

  describe('when a file of the pull is written while the collections are read', () => {
    it('without a terminal and without --yes, overwrites nothing and exits 1', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        const customersPath = path.join(directory, 'customers.json');
        const localCustomers = JSON.stringify({
          collection: 'customers',
          description: 'People who buy',
          fields: { email: '' },
          actions: {},
          workflows: {},
        });

        await runPull(directory, {
          api: [
            () => getEnvironmentListValid(),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/coverage`)
                .reply(200, {
                  roles: null,
                  collections: [{ name: 'orders' }, { name: 'customers' }],
                }),
            () =>
              serverApi().get(`${SEMANTIC_LAYER_PATH}/collections/orders`).reply(200, ordersLayer),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/collections/customers`)
                .reply(200, () => {
                  fs.writeFileSync(customersPath, localCustomers);
                  return customersLayer;
                }),
          ],
          std: [{ err: 'holds changes not pushed yet' }],
          exitCode: 1,
        });

        expect(fs.readFileSync(customersPath, 'utf8')).toBe(localCustomers);
      });
    });
  });

  describe('when a collection is named __proto__', () => {
    it('records it in the pull state', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        await runPull(directory, {
          api: [
            () => getEnvironmentListValid(),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/coverage`)
                .reply(200, { roles: null, collections: [{ name: '__proto__' }] }),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/collections/__proto__`)
                .reply(200, customersLayer),
          ],
          std: [{ out: '1 collections pulled' }],
        });

        expect(
          Object.keys(readJson(path.join(directory, '.pull-state.json')).collections),
        ).toStrictEqual(['__proto__']);
      });
    });
  });

  describe('when a pulled entry was deleted from its file', () => {
    it('without a terminal and without --yes, overwrites nothing and exits 1', () =>
      inTemporaryDirectory(directory => {
        writePreviousPull(directory, JSON.stringify({ ...ordersFile, fields: { id: '' } }));

        return runPull(directory, {
          api: pullApi(),
          std: [{ err: 'holds changes not pushed yet' }],
          exitCode: 1,
        });
      }));
  });

  describe('when a hand-written file differs from a pulled collection only by case', () => {
    it('without a terminal and without --yes, overwrites nothing and exits 1', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        const handWritten = JSON.stringify({ ...ordersFile, collection: 'orders' });
        fs.writeFileSync(path.join(directory, 'orders.json'), handWritten);

        await runPull(directory, {
          api: [
            () => getEnvironmentListValid(),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/coverage`)
                .reply(200, { roles: null, collections: [{ name: 'Orders' }] }),
            () =>
              serverApi().get(`${SEMANTIC_LAYER_PATH}/collections/Orders`).reply(200, ordersLayer),
          ],
          std: [{ err: 'holds changes not pushed yet' }],
          exitCode: 1,
        });

        expect(fs.readFileSync(path.join(directory, 'orders.json'), 'utf8')).toBe(handWritten);
      });
    });
  });

  describe('when --todo is given', () => {
    const todoCoverage = {
      roles: null,
      collections: [
        {
          name: 'orders',
          status: 'partial',
          fields: [
            { name: 'id', status: 'todo' },
            { name: 'status', status: 'described' },
          ],
          actions: [{ name: 'Refund', status: 'todo' }],
          workflows: [{ id: WORKFLOW_ID, name: 'KYC review', status: 'todo' }],
        },
        {
          name: 'customers',
          status: 'todo',
          fields: [{ name: 'email', status: 'todo' }],
          actions: [],
          workflows: [],
        },
        {
          name: 'cards',
          status: 'described',
          fields: [{ name: 'number', status: 'described' }],
          actions: [],
          workflows: [],
        },
      ],
    };
    const todoApi = () => [
      () => getEnvironmentListValid(),
      () => serverApi().get(`${SEMANTIC_LAYER_PATH}/coverage`).reply(200, todoCoverage),
      () => serverApi().get(`${SEMANTIC_LAYER_PATH}/collections/orders`).reply(200, ordersLayer),
      () =>
        serverApi().get(`${SEMANTIC_LAYER_PATH}/collections/customers`).reply(200, customersLayer),
    ];

    it('writes only the elements with no description, plus each collection description', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        await runPull(directory, {
          commandArgs: ['-p', '2', '--dir', directory, '--todo'],
          api: todoApi(),
          std: [{ out: `2 collections pulled from name2 into ${directory}.` }],
        });

        expect(fs.readdirSync(directory).sort()).toStrictEqual([
          '.pull-state.json',
          'customers.json',
          'orders.json',
        ]);
        expect(readJson(path.join(directory, 'orders.json'))).toStrictEqual({
          ...ordersFile,
          fields: { id: '' },
        });
        expect(readJson(path.join(directory, 'customers.json'))).toStrictEqual({
          collection: 'customers',
          description: '',
          fields: { email: '' },
          actions: {},
          workflows: {},
        });
      });
    });

    it('keeps what it left out of the files apart in the pull state', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        await runPull(directory, {
          commandArgs: ['-p', '2', '--dir', directory, '--todo'],
          api: todoApi(),
          std: [{ out: 'pulled' }],
        });

        const { 'field/status': statusPulled, ...ordersTodoPulled } = ordersPulled;
        expect(readJson(path.join(directory, '.pull-state.json'))).toStrictEqual({
          projectId: 2,
          collections: {
            orders: ordersTodoPulled,
            customers: {
              collection: { versionId: null, text: '' },
              'field/email': { versionId: null, text: '' },
            },
          },
          omitted: { orders: { 'field/status': statusPulled } },
        });
      });
    });

    it('removes the file of a collection described since the previous pull', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        fs.writeFileSync(
          path.join(directory, 'cards.json'),
          JSON.stringify({
            collection: 'cards',
            description: '',
            fields: { number: '' },
            actions: {},
            workflows: {},
          }),
        );
        fs.writeFileSync(
          path.join(directory, '.pull-state.json'),
          JSON.stringify({
            projectId: 2,
            collections: {
              cards: {
                collection: { versionId: null, text: '' },
                'field/number': { versionId: null, text: '' },
              },
            },
          }),
        );

        await runPull(directory, {
          commandArgs: ['-p', '2', '--dir', directory, '--todo'],
          api: todoApi(),
          std: [{ out: 'pulled' }],
        });

        expect(fs.existsSync(path.join(directory, 'cards.json'))).toBe(false);
      });
    });

    it('without a pull state beside the file of a collection already described, writes nothing and exits 1', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        fs.writeFileSync(
          path.join(directory, 'cards.json'),
          JSON.stringify({ collection: 'cards' }),
        );

        await runPull(directory, {
          commandArgs: ['-p', '2', '--dir', directory, '--yes', '--todo'],
          api: todoApi(),
          std: [
            {
              err: `× ${path.join(
                directory,
                '.pull-state.json',
              )} is missing. Pull every collection, without --collection or --todo, to write it again.`,
            },
          ],
          exitCode: 1,
        });

        expect(fs.readdirSync(directory)).toStrictEqual(['cards.json']);
      });
    });
  });

  describe('when --collection is given', () => {
    const threeCollectionsApi = names => [
      () => getEnvironmentListValid(),
      () =>
        serverApi()
          .get(`${SEMANTIC_LAYER_PATH}/coverage`)
          .reply(200, {
            roles: null,
            collections: [{ name: 'orders' }, { name: 'customers' }, { name: 'cards' }],
          }),
      ...names.map(
        name => () =>
          serverApi()
            .get(`${SEMANTIC_LAYER_PATH}/collections/${name}`)
            .reply(200, name === 'orders' ? ordersLayer : customersLayer),
      ),
    ];

    it('writes only the collections it names', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        await runPull(directory, {
          commandArgs: [
            '-p',
            '2',
            '--dir',
            directory,
            '--collection',
            'orders',
            '--collection',
            'customers',
          ],
          api: threeCollectionsApi(['orders', 'customers']),
          std: [{ out: `2 collections pulled from name2 into ${directory}.` }],
        });

        expect(fs.readdirSync(directory).sort()).toStrictEqual([
          '.pull-state.json',
          'customers.json',
          'orders.json',
        ]);
      });
    });

    it('leaves the files of the other collections and their pull state as they are', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        const customersPulled = {
          collection: { versionId: null, text: '' },
          'field/email': { versionId: null, text: '' },
        };
        const editedCustomers = JSON.stringify({
          collection: 'customers',
          description: 'Edited locally',
          fields: { email: '' },
          actions: {},
          workflows: {},
        });
        const customersOmitted = { 'field/phone': { versionId: 30, text: 'Phone number' } };
        fs.writeFileSync(path.join(directory, 'customers.json'), editedCustomers);
        fs.writeFileSync(
          path.join(directory, '.pull-state.json'),
          JSON.stringify({
            projectId: 2,
            collections: { customers: customersPulled },
            omitted: { customers: customersOmitted },
          }),
        );

        await runPull(directory, {
          commandArgs: ['-p', '2', '--dir', directory, '--collection', 'orders'],
          api: threeCollectionsApi(['orders']),
          std: [{ out: '1 collections pulled' }],
        });

        expect(fs.readFileSync(path.join(directory, 'customers.json'), 'utf8')).toBe(
          editedCustomers,
        );
        expect(readJson(path.join(directory, '.pull-state.json'))).toStrictEqual({
          projectId: 2,
          collections: { customers: customersPulled, orders: ordersPulled },
          omitted: { customers: customersOmitted },
        });
      });
    });

    it('without a pull state beside the files of other collections, writes nothing and exits 1', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        fs.writeFileSync(
          path.join(directory, 'customers.json'),
          JSON.stringify({ collection: 'customers' }),
        );

        await runPull(directory, {
          commandArgs: ['-p', '2', '--dir', directory, '--yes', '--collection', 'orders'],
          api: threeCollectionsApi(['orders']),
          std: [
            {
              err: `× ${path.join(
                directory,
                '.pull-state.json',
              )} is missing. Pull every collection, without --collection or --todo, to write it again.`,
            },
          ],
          exitCode: 1,
        });

        expect(fs.readdirSync(directory)).toStrictEqual(['customers.json']);
      });
    });

    it('with --todo and without a pull state, writes nothing beside the file of a requested collection already described and exits 1', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        fs.writeFileSync(path.join(directory, 'orders.json'), JSON.stringify(ordersFile));

        await runPull(directory, {
          commandArgs: ['-p', '2', '--dir', directory, '--yes', '--todo', '--collection', 'orders'],
          api: [
            () => getEnvironmentListValid(),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/coverage`)
                .reply(200, {
                  roles: null,
                  collections: [
                    { name: 'orders', status: 'described', fields: [], actions: [], workflows: [] },
                  ],
                }),
          ],
          std: [
            {
              err: `× ${path.join(
                directory,
                '.pull-state.json',
              )} is missing. Pull every collection, without --collection or --todo, to write it again.`,
            },
          ],
          exitCode: 1,
        });

        expect(fs.readdirSync(directory)).toStrictEqual(['orders.json']);
      });
    });

    it('without a pull state, writes the requested collection beside a JSON file that is not a collection', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        fs.writeFileSync(path.join(directory, 'index.json'), JSON.stringify({ name: 'notes' }));

        await runPull(directory, {
          commandArgs: ['-p', '2', '--dir', directory, '--yes', '--collection', 'orders'],
          api: threeCollectionsApi(['orders']),
          std: [{ out: '1 collections pulled' }],
        });

        expect(fs.readdirSync(directory).sort()).toStrictEqual([
          '.pull-state.json',
          'index.json',
          'orders.json',
        ]);
      });
    });

    it('without --yes, keeps unpushed edits to a requested collection and exits 1', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        writePreviousPull(directory, editedOrders);

        await runPull(directory, {
          commandArgs: ['-p', '2', '--dir', directory, '--collection', 'orders'],
          api: threeCollectionsApi(['orders']),
          std: [
            { err: `× ${directory} holds changes not pushed yet: pass --yes to overwrite them.` },
          ],
          exitCode: 1,
        });

        expect(fs.readFileSync(path.join(directory, 'orders.json'), 'utf8')).toBe(editedOrders);
      });
    });

    it('refuses a folder pulled from another project, and keeps its files', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        writePreviousPull(directory, JSON.stringify(ordersFile));

        await runPull(directory, {
          commandArgs: ['-p', '3', '--dir', directory, '--collection', 'customers'],
          std: [
            {
              err: `× ${directory} holds a pull of project #2: pull project #3 into another folder.`,
            },
          ],
          exitCode: 1,
        });

        expect(readJson(path.join(directory, '.pull-state.json')).projectId).toBe(2);
        expect(fs.existsSync(path.join(directory, 'orders.json'))).toBe(true);
      });
    });

    it('refuses --todo on a folder pulled from another project', () =>
      inTemporaryDirectory(directory => {
        writePreviousPull(directory, JSON.stringify(ordersFile));

        return runPull(directory, {
          commandArgs: ['-p', '3', '--dir', directory, '--todo'],
          std: [
            {
              err: `× ${directory} holds a pull of project #2: pull project #3 into another folder.`,
            },
          ],
          exitCode: 1,
        });
      }));

    it('without -p, pulls a collection of the project held by the folder', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        writePreviousPull(directory, JSON.stringify(ordersFile));

        await runPull(directory, {
          commandArgs: ['--dir', directory, '--collection', 'orders'],
          api: threeCollectionsApi(['orders']),
          std: [{ out: '1 collections pulled' }],
        });

        expect(readJson(path.join(directory, '.pull-state.json')).projectId).toBe(2);
      });
    });

    it('pulls every collection of another project over the folder, and removes its files', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        writePreviousPull(directory, JSON.stringify(ordersFile));

        await runPull(directory, {
          commandArgs: ['-p', '3', '--dir', directory],
          api: [
            () => getEnvironmentListValid(3),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/coverage`)
                .matchHeader('forest-project-id', '3')
                .reply(200, { roles: null, collections: [{ name: 'customers' }] }),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/collections/customers`)
                .reply(200, customersLayer),
          ],
          std: [{ out: '1 collections pulled' }],
        });

        expect(fs.readdirSync(directory).sort()).toStrictEqual([
          '.pull-state.json',
          'customers.json',
        ]);
        const state = readJson(path.join(directory, '.pull-state.json'));
        expect(state.projectId).toBe(3);
        expect(state.collections.orders).toBeUndefined();
      });
    });

    it('with --todo, names a requested collection already described', () =>
      inTemporaryDirectory(directory =>
        runPull(directory, {
          commandArgs: ['-p', '2', '--dir', directory, '--todo', '--collection', 'cards', '--json'],
          api: [
            () => getEnvironmentListValid(),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/coverage`)
                .reply(200, {
                  roles: null,
                  collections: [
                    {
                      name: 'cards',
                      status: 'described',
                      fields: [{ name: 'number', status: 'described' }],
                      actions: [],
                      workflows: [],
                    },
                  ],
                }),
          ],
          std: [{ out: { directory, collections: [], skipped: [], described: ['cards'] } }],
        }),
      ));

    it('with --todo, leaves the file and pull state of a requested collection already described', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        writePreviousPull(directory, editedOrders);

        await runPull(directory, {
          commandArgs: ['-p', '2', '--dir', directory, '--todo', '--collection', 'orders'],
          api: [
            () => getEnvironmentListValid(),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/coverage`)
                .reply(200, {
                  roles: null,
                  collections: [
                    { name: 'orders', status: 'described', fields: [], actions: [], workflows: [] },
                  ],
                }),
          ],
          std: [{ out: 'Not pulled, as fully described: orders.' }],
        });

        expect(fs.readFileSync(path.join(directory, 'orders.json'), 'utf8')).toBe(editedOrders);
        expect(readJson(path.join(directory, '.pull-state.json'))).toStrictEqual({
          projectId: 2,
          collections: { orders: ordersPulled },
        });
      });
    });

    it('writes nothing for a collection the coverage does not list, suggests one and exits 1', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        await runPull(directory, {
          commandArgs: ['-p', '2', '--dir', directory, '--collection', 'ordrs'],
          api: threeCollectionsApi([]),
          std: [
            {
              err: '× Unknown collection "ordrs", or your role cannot reach it. Did you mean "orders"?',
            },
          ],
          exitCode: 1,
        });

        expect(fs.readdirSync(directory)).toStrictEqual([]);
      });
    });

    it('writes nothing for a collection whose name cannot be a file name and exits 1', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        await runPull(directory, {
          commandArgs: ['-p', '2', '--dir', directory, '--collection', 'orders/archive'],
          api: [
            () => getEnvironmentListValid(),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/coverage`)
                .reply(200, { roles: null, collections: [{ name: 'orders/archive' }] }),
          ],
          std: [
            {
              err: '× Collection "orders/archive" cannot be pulled, as its name cannot be a file name.',
            },
          ],
          exitCode: 1,
        });

        expect(fs.readdirSync(directory)).toStrictEqual([]);
      });
    });
  });

  describe('when the requested collection name holds a control character', () => {
    it.each([
      ['unknown to the coverage', 'or\tders', 'orders', 'Unknown collection "or\\tders"'],
      [
        'not a possible file name',
        'or/\tders',
        'or/\tders',
        'Collection "or/\\tders" cannot be pulled',
      ],
    ])('shows a name %s as text and exits 1', (_, requested, listed, message) =>
      inTemporaryDirectory(directory =>
        runPull(directory, {
          commandArgs: ['-p', '2', '--dir', directory, '--collection', requested],
          api: [
            () => getEnvironmentListValid(),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/coverage`)
                .reply(200, { roles: null, collections: [{ name: listed }] }),
          ],
          std: [{ err: `× ${message}` }],
          exitCode: 1,
        }),
      ),
    );
  });

  describe('when the server sends names that hold control characters', () => {
    const pullOf = (directory, name, options = {}) =>
      runPull(directory, {
        api: [
          () => getEnvironmentListValid(),
          () =>
            serverApi()
              .get(`${SEMANTIC_LAYER_PATH}/coverage`)
              .reply(200, { roles: null, collections: [{ name, status: 'described' }] }),
        ],
        ...options,
      });

    it('shows the names it cannot pull as text', () =>
      inTemporaryDirectory(directory =>
        pullOf(directory, '../out\rside', {
          std: [
            { out: 'Not pulled, as their names cannot be file names: ../out\\rside.' },
            { not: '\r' },
          ],
        }),
      ));

    it('shows the names already described as text', () =>
      inTemporaryDirectory(directory =>
        pullOf(directory, 'or\rders', {
          commandArgs: ['-p', '2', '--dir', directory, '--todo', '--collection', 'or\rders'],
          std: [{ out: 'Not pulled, as fully described: or\\rders.' }, { not: '\r' }],
        }),
      ));

    it('shows the suggested name as text and exits 1', () =>
      inTemporaryDirectory(directory =>
        pullOf(directory, 'or\rders', {
          commandArgs: ['-p', '2', '--dir', directory, '--collection', 'orders'],
          std: [{ err: 'Did you mean "or\\rders"?' }],
          exitCode: 1,
        }),
      ));

    it('shows the path of a symbolic link as text and exits 1', () =>
      inTemporaryDirectory(directory => {
        fs.symlinkSync(path.join(directory, 'target'), path.join(directory, 'or\rders.json'));

        return runPull(directory, {
          api: [
            () => getEnvironmentListValid(),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/coverage`)
                .reply(200, { roles: null, collections: [{ name: 'or\rders' }] }),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/collections/or%0Dders`)
                .reply(200, customersLayer),
          ],
          std: [{ err: 'or\\rders.json.' }],
          exitCode: 1,
        });
      }));

    it('shows the environment name as text', () =>
      inTemporaryDirectory(directory =>
        runPull(directory, {
          api: [
            () =>
              serverApi()
                .get('/api/projects/2/environments')
                .reply(200, {
                  data: [
                    {
                      id: '4',
                      type: 'environments',
                      attributes: { name: 'Li\rve', type: 'production' },
                    },
                  ],
                }),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/coverage`)
                .reply(200, { roles: null, collections: [] }),
          ],
          std: [{ out: '0 collections pulled from Li\\rve into' }, { not: '\r' }],
        }),
      ));
  });
});
