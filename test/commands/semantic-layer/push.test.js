const fs = require('fs');
const nock = require('nock');
const os = require('os');
const path = require('path');

const testCli = require('../test-cli-helper/test-cli');
const SemanticLayerPushCommand = require('../../../src/commands/semantic-layer/push').default;
const { getEnvironmentListValid } = require('../../fixtures/api');
const { testEnvWithoutSecret } = require('../../fixtures/env');

const PRODUCTION_ID = 4;
const COLLECTIONS_PATH = `/api/environments/${PRODUCTION_ID}/semantic-layer/collections`;
const BATCH_PATH = `/api/environments/${PRODUCTION_ID}/semantic-layer/descriptions/batch`;

const WORKFLOW_ID = '0b7f1e8e-5d1c-4a5e-9a39-3f2f1f0c2a11';

const ada = { id: 7, firstName: 'Ada', lastName: 'Editor', isServiceAccount: false };
const bob = { id: 8, firstName: 'Bob', lastName: 'Other', isServiceAccount: false };

const described = (text, versionId, author = ada, updatedAt = '2026-11-30T10:00:00.000Z') => ({
  hasVersion: true,
  text,
  versionId,
  origin: 'cli',
  author,
  updatedAt,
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
  actions: { 'Release transfer': neverDescribed },
  workflows: [{ id: WORKFLOW_ID, name: 'KYC review', description: neverDescribed }],
};

const ordersFile = {
  collection: 'orders',
  description: 'Customer orders',
  fields: { id: '', status: 'Order state' },
  actions: { 'Release transfer': '' },
  workflows: { [WORKFLOW_ID]: { name: 'KYC review', description: '' } },
};

const editedOrdersFile = {
  ...ordersFile,
  fields: { id: 'Order id', status: 'Shipping state' },
  workflows: { [WORKFLOW_ID]: { name: 'KYC review', description: 'Checks the customer' } },
};

const pullState = {
  projectId: 2,
  collections: {
    orders: {
      collection: { versionId: 10, text: 'Customer orders' },
      'field/id': { versionId: null, text: '' },
      'field/status': { versionId: 11, text: 'Order state' },
      'action/Release transfer': { versionId: null, text: '' },
      [`workflow/${WORKFLOW_ID}`]: { versionId: null, text: '' },
    },
  },
};

const idElement = { type: 'field', collectionName: 'orders', elementName: 'id' };
const statusElement = { type: 'field', collectionName: 'orders', elementName: 'status' };
const workflowElement = { type: 'workflow', collectionName: null, elementName: WORKFLOW_ID };

const idWrite = { element: idElement, baseVersionId: null, text: 'Order id' };
const statusWrite = { element: statusElement, baseVersionId: 11, text: 'Shipping state' };
const workflowWrite = {
  element: workflowElement,
  baseVersionId: null,
  text: 'Checks the customer',
};

const savedAs = (write, versionId) => ({
  element: write.element,
  ...described(write.text, versionId),
});

const serverApi = () => nock('http://localhost:3001');

const statusApi = (orders = ordersLayer) => [
  () => getEnvironmentListValid(),
  () => serverApi().get(`${COLLECTIONS_PATH}/orders`).reply(200, orders),
];

const batchApi = (writes, reply) => () =>
  serverApi()
    .post(BATCH_PATH, { origin: 'cli', writes })
    .matchHeader('forest-project-id', '2')
    .reply(...reply);

const bobChangedStatus = {
  ...ordersLayer,
  fields: {
    ...ordersLayer.fields,
    status: described('Delivery state', 12, bob, '2026-12-01T09:30:00.000Z'),
  },
};

const inTemporaryDirectory = async run => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'semantic-layer-push-'));
  try {
    return await run(directory);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
};

const writeFiles = (directory, orders = editedOrdersFile, state = pullState) => {
  fs.writeFileSync(path.join(directory, 'orders.json'), JSON.stringify(orders, null, 2));
  fs.writeFileSync(path.join(directory, '.pull-state.json'), JSON.stringify(state));
};

const writeManyChanges = directory => {
  const names = Array.from({ length: 1001 }, (_, index) => `field${index}`);
  const layer = {
    collection: neverDescribed,
    fields: Object.fromEntries(names.map(name => [name, neverDescribed])),
    actions: {},
    workflows: [],
  };
  writeFiles(
    directory,
    {
      collection: 'orders',
      description: '',
      fields: Object.fromEntries(names.map(name => [name, `About ${name}`])),
      actions: {},
      workflows: {},
    },
    {
      projectId: 2,
      collections: {
        orders: {
          collection: { versionId: null, text: '' },
          ...Object.fromEntries(
            names.map(name => [`field/${name}`, { versionId: null, text: '' }]),
          ),
        },
      },
    },
  );
  const writes = names.map(name => ({
    element: { type: 'field', collectionName: 'orders', elementName: name },
    baseVersionId: null,
    text: `About ${name}`,
  }));

  return { layer, writes };
};

const readState = directory =>
  JSON.parse(fs.readFileSync(path.join(directory, '.pull-state.json'), 'utf8'));

const inTerminal = plan => {
  // Runs once the helper has swapped in its mocked stdin, which is dropped after the test.
  process.stdin.isTTY = true;
  return plan;
};

const confirmPrompt = (message, confirm) => ({
  in: [{ message, name: 'confirm', type: 'confirm', default: false }],
  out: { confirm },
});

const runPush = (directory, { args = [], ...options }) =>
  testCli({
    env: testEnvWithoutSecret,
    token: 'any',
    commandClass: SemanticLayerPushCommand,
    commandArgs: ['--dir', directory, ...args],
    ...options,
  });

describe('semantic-layer:push', () => {
  describe('when the user confirms the push of every local change', () => {
    it('writes them in one batch with origin cli and the pulled versions, then records the new versions', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        writeFiles(directory);
        const writes = [idWrite, statusWrite, workflowWrite];

        await runPush(directory, {
          additionnalStep: inTerminal,
          api: [
            ...statusApi(),
            batchApi(writes, [
              200,
              {
                batchId: 'batch-1',
                descriptions: [
                  savedAs(idWrite, 20),
                  savedAs(statusWrite, 21),
                  savedAs(workflowWrite, 22),
                ],
              },
            ]),
          ],
          prompts: [confirmPrompt('Push 3 descriptions?', true)],
          std: [
            { out: 'orders › field status' },
            { out: '- Order state' },
            { out: '+ Shipping state' },
            { out: '3 descriptions pushed to' },
          ],
        });

        expect(readState(directory).collections.orders).toStrictEqual({
          ...pullState.collections.orders,
          'field/id': { versionId: 20, text: 'Order id' },
          'field/status': { versionId: 21, text: 'Shipping state' },
          [`workflow/${WORKFLOW_ID}`]: { versionId: 22, text: 'Checks the customer' },
        });
      });
    });

    it('skips the question with --yes, without a terminal', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);
        const writes = [idWrite, statusWrite, workflowWrite];

        return runPush(directory, {
          args: ['--yes'],
          api: [
            ...statusApi(),
            batchApi(writes, [
              200,
              {
                batchId: 'batch-1',
                descriptions: [
                  savedAs(idWrite, 20),
                  savedAs(statusWrite, 21),
                  savedAs(workflowWrite, 22),
                ],
              },
            ]),
          ],
          std: [{ out: '3 descriptions pushed to' }],
        });
      }));

    it('prints the pushed elements as JSON with --json', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { ...ordersFile, fields: { id: 'Order id', status: 'Order state' } });

        return runPush(directory, {
          args: ['--yes', '--json'],
          api: [
            ...statusApi(),
            batchApi(
              [idWrite],
              [200, { batchId: 'batch-1', descriptions: [savedAs(idWrite, 20)] }],
            ),
          ],
          std: [
            {
              out: {
                dryRun: false,
                problems: [],
                batchIds: ['batch-1'],
                changes: [
                  {
                    collection: 'orders',
                    type: 'field',
                    name: 'id',
                    before: null,
                    after: 'Order id',
                  },
                ],
                conflicts: [],
                pushed: [{ collection: 'orders', type: 'field', name: 'id' }],
                skipped: [],
              },
            },
          ],
        });
      }));
  });

  describe('when the user declines the push', () => {
    it('writes nothing and leaves the pull state as it was', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        writeFiles(directory);

        await runPush(directory, {
          additionnalStep: inTerminal,
          api: statusApi(),
          prompts: [confirmPrompt('Push 3 descriptions?', false)],
          std: [{ out: 'Aborted: nothing was pushed.' }],
        });

        expect(readState(directory)).toStrictEqual(pullState);
      });
    });
  });

  describe('when nothing changed locally', () => {
    it('sends nothing and says so', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, ordersFile);

        return runPush(directory, {
          api: statusApi(),
          std: [{ out: 'No local change to push.' }],
        });
      }));
  });

  describe('when there is no terminal and no --yes', () => {
    it('writes nothing and exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runPush(directory, {
          api: statusApi(),
          std: [{ err: 'Without a terminal, the CLI cannot ask to confirm: pass --yes.' }],
          exitCode: 1,
        });
      }));
  });

  describe('when an element changed in Forest after the pull', () => {
    it('in a terminal, pushes everything else and lists the conflict as skipped when the user declines the overwrite', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        writeFiles(directory);

        await runPush(directory, {
          additionnalStep: inTerminal,
          api: [
            ...statusApi(bobChangedStatus),
            batchApi(
              [idWrite, workflowWrite],
              [
                200,
                {
                  batchId: 'batch-1',
                  descriptions: [savedAs(idWrite, 20), savedAs(workflowWrite, 22)],
                },
              ],
            ),
          ],
          prompts: [
            confirmPrompt('Push 3 descriptions?', true),
            confirmPrompt('Overwrite them?', false),
          ],
          std: [
            { out: 'orders › field status, by Bob Other on 2026-12-01 09:30 UTC' },
            { out: '2 descriptions pushed to' },
            { out: 'Skipped, changed in Forest since your pull:' },
          ],
        });

        expect(readState(directory).collections.orders['field/status']).toStrictEqual({
          versionId: 11,
          text: 'Order state',
        });
      });
    });

    it('in a terminal, says nothing was pushed when the only change is skipped', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { ...ordersFile, fields: { id: '', status: 'Shipping state' } });

        return runPush(directory, {
          additionnalStep: inTerminal,
          api: statusApi(bobChangedStatus),
          prompts: [
            confirmPrompt('Push 1 descriptions?', true),
            confirmPrompt('Overwrite them?', false),
          ],
          std: [
            { out: 'Nothing was pushed.' },
            { out: 'Skipped, changed in Forest since your pull:' },
          ],
        });
      }));

    it('in a terminal, overwrites the conflict when the user agrees', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runPush(directory, {
          additionnalStep: inTerminal,
          api: [
            ...statusApi(bobChangedStatus),
            batchApi(
              [idWrite, { ...statusWrite, overwrite: true }, workflowWrite],
              [
                200,
                {
                  batchId: 'batch-1',
                  descriptions: [
                    savedAs(idWrite, 20),
                    savedAs(statusWrite, 23),
                    savedAs(workflowWrite, 22),
                  ],
                },
              ],
            ),
          ],
          prompts: [
            confirmPrompt('Push 3 descriptions?', true),
            confirmPrompt('Overwrite them?', true),
          ],
          std: [{ out: '3 descriptions pushed to' }],
        });
      }));

    it('without a terminal and with --yes, writes nothing and exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runPush(directory, {
          args: ['--yes'],
          api: statusApi(bobChangedStatus),
          std: [
            { out: 'orders › field status, by Bob Other on 2026-12-01 09:30 UTC' },
            { err: 'Nothing was pushed: 1 description changed in Forest since your pull.' },
          ],
          exitCode: 1,
        });
      }));

    it('is not a conflict when Forest already holds the local text', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { ...ordersFile, fields: { id: '', status: 'Delivery state' } });
        const write = { ...statusWrite, text: 'Delivery state' };

        return runPush(directory, {
          args: ['--yes'],
          api: [
            ...statusApi(bobChangedStatus),
            batchApi([write], [200, { batchId: null, descriptions: [savedAs(write, 12)] }]),
          ],
          std: [{ out: '1 descriptions pushed to' }],
        });
      }));
  });

  describe('with --dry-run', () => {
    it('shows the diff, writes nothing and exits 0', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        writeFiles(directory);

        await runPush(directory, {
          args: ['--dry-run'],
          api: statusApi(),
          std: [
            { out: 'orders › field id' },
            { out: '+ Order id' },
            { out: 'Dry run: 3 descriptions would be pushed, nothing was written.' },
          ],
        });

        expect(readState(directory)).toStrictEqual(pullState);
      });
    });

    it('asks nothing in a terminal and exits 1 on a conflict', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runPush(directory, {
          args: ['--dry-run'],
          additionnalStep: inTerminal,
          api: statusApi(bobChangedStatus),
          std: [
            { out: 'orders › field status, by Bob Other on 2026-12-01 09:30 UTC' },
            { err: 'Nothing was pushed: 1 description changed in Forest since your pull.' },
          ],
          exitCode: 1,
        });
      }));
  });

  describe('when status reports a problem', () => {
    it('writes nothing and exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { ...editedOrdersFile, actions: { 'Relase transfer': 'Sends it' } });

        return runPush(directory, {
          args: ['--yes'],
          api: statusApi(),
          std: [
            {
              out: 'orders › action Relase transfer: unknown action. Did you mean "Release transfer"?',
            },
            { err: 'Nothing was pushed: fix the problems above first.' },
          ],
          exitCode: 1,
        });
      }));
  });

  describe('when -p names another project than the pull', () => {
    it('writes nothing and exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runPush(directory, {
          args: ['--yes', '-p', '3'],
          std: [
            {
              err: `${directory} holds a pull of project #2: pull project #3 into another folder.`,
            },
          ],
          exitCode: 1,
        });
      }));
  });

  describe('when there is no pull in the folder', () => {
    it('writes nothing and exits 1', () =>
      inTemporaryDirectory(directory =>
        runPush(directory, {
          std: [{ err: `No pull found in ${directory}: run semantic-layer:pull first.` }],
          exitCode: 1,
        }),
      ));
  });

  describe('when the server refuses the batch', () => {
    it('exits 1 for a user below Editor', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        writeFiles(directory);

        await runPush(directory, {
          args: ['--yes'],
          api: [
            ...statusApi(),
            batchApi(
              [idWrite, statusWrite, workflowWrite],
              [403, { errors: [{ detail: 'Forbidden' }] }],
            ),
          ],
          std: [{ err: 'Forbidden (HTTP 403)' }],
          exitCode: 1,
        });

        expect(readState(directory)).toStrictEqual(pullState);
      });
    });

    it('lists the elements changed in Forest during the push and exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runPush(directory, {
          args: ['--yes'],
          api: [
            ...statusApi(),
            batchApi(
              [idWrite, statusWrite, workflowWrite],
              [
                409,
                {
                  errors: [
                    {
                      detail:
                        'Some descriptions changed since the versions this batch was based on',
                      meta: {
                        conflicts: [
                          {
                            element: statusElement,
                            text: 'Delivery state',
                            author: { id: 8, firstName: 'Bob', lastName: 'Other' },
                            updatedAt: '2026-12-01T09:30:00.000Z',
                          },
                        ],
                      },
                    },
                  ],
                },
              ],
            ),
          ],
          std: [
            {
              err: 'Nothing was pushed: changed in Forest during the push, run the command again.',
            },
            { err: 'orders › field status, by Bob Other on 2026-12-01 09:30 UTC' },
          ],
          exitCode: 1,
        });
      }));
  });

  describe('with --yes in a terminal and an element changed in Forest after the pull', () => {
    it('asks nothing, pushes everything else and lists the conflict as skipped', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runPush(directory, {
          args: ['--yes'],
          additionnalStep: inTerminal,
          api: [
            ...statusApi(bobChangedStatus),
            batchApi(
              [idWrite, workflowWrite],
              [
                200,
                {
                  batchId: 'batch-1',
                  descriptions: [savedAs(idWrite, 20), savedAs(workflowWrite, 22)],
                },
              ],
            ),
          ],
          std: [
            { out: '2 descriptions pushed to' },
            {
              out: [
                'Skipped, changed in Forest since your pull:',
                '  orders › field status, by Bob Other on 2026-12-01 09:30 UTC',
              ].join('\n'),
            },
          ],
        });
      }));
  });

  describe('when a file was written by hand for a collection the pull does not hold', () => {
    it('pushes its descriptions and records them in the pull state', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        writeFiles(directory, ordersFile);
        fs.writeFileSync(
          path.join(directory, 'invoices.json'),
          JSON.stringify({
            collection: 'invoices',
            description: 'Bills sent',
            fields: {},
            actions: {},
            workflows: {},
          }),
        );
        const write = {
          element: { type: 'collection', collectionName: 'invoices', elementName: null },
          baseVersionId: null,
          text: 'Bills sent',
        };

        await runPush(directory, {
          args: ['--yes'],
          api: [
            () => getEnvironmentListValid(),
            () =>
              serverApi()
                .get(`${COLLECTIONS_PATH}/invoices`)
                .reply(200, { collection: neverDescribed, fields: {}, actions: {}, workflows: [] }),
            () => serverApi().get(`${COLLECTIONS_PATH}/orders`).reply(200, ordersLayer),
            batchApi([write], [200, { batchId: 'batch-1', descriptions: [savedAs(write, 30)] }]),
          ],
          std: [{ out: '1 descriptions pushed to' }],
        });

        expect(readState(directory).collections.invoices).toStrictEqual({
          collection: { versionId: 30, text: 'Bills sent' },
        });
      });
    });

    it('records a hand-added collection named constructor in the pull state', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        writeFiles(directory, ordersFile);
        fs.writeFileSync(
          path.join(directory, 'constructor.json'),
          JSON.stringify({
            collection: 'constructor',
            description: 'Builders',
            fields: {},
            actions: {},
            workflows: {},
          }),
        );
        const write = {
          element: { type: 'collection', collectionName: 'constructor', elementName: null },
          baseVersionId: null,
          text: 'Builders',
        };

        await runPush(directory, {
          args: ['--yes'],
          api: [
            () => getEnvironmentListValid(),
            () =>
              serverApi()
                .get(`${COLLECTIONS_PATH}/constructor`)
                .reply(200, { collection: neverDescribed, fields: {}, actions: {}, workflows: [] }),
            () => serverApi().get(`${COLLECTIONS_PATH}/orders`).reply(200, ordersLayer),
            batchApi([write], [200, { batchId: 'batch-1', descriptions: [savedAs(write, 31)] }]),
          ],
          std: [{ out: '1 descriptions pushed to' }],
        });

        expect(readState(directory).collections.constructor).toStrictEqual({
          collection: { versionId: 31, text: 'Builders' },
        });
      });
    });
  });

  describe('with --json', () => {
    it('prints JSON when nothing changed locally', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, ordersFile);

        return runPush(directory, {
          args: ['--json'],
          api: statusApi(),
          std: [
            {
              out: {
                dryRun: false,
                problems: [],
                batchIds: [],
                changes: [],
                conflicts: [],
                pushed: [],
                skipped: [],
              },
            },
          ],
        });
      }));

    it('prints the conflicts as JSON on a dry run, then exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { ...ordersFile, fields: { id: '', status: 'Shipping state' } });

        return runPush(directory, {
          args: ['--dry-run', '--json'],
          api: statusApi(bobChangedStatus),
          std: [
            {
              out: {
                dryRun: true,
                problems: [],
                batchIds: [],
                changes: [
                  {
                    collection: 'orders',
                    type: 'field',
                    name: 'status',
                    before: 'Delivery state',
                    after: 'Shipping state',
                  },
                ],
                conflicts: [
                  {
                    collection: 'orders',
                    type: 'field',
                    name: 'status',
                    author: bob,
                    updatedAt: '2026-12-01T09:30:00.000Z',
                  },
                ],
                pushed: [],
                skipped: [],
              },
            },
          ],
          exitCode: 1,
          assertNoStdError: false,
        });
      }));

    it('prints the changes as JSON without a terminal and without --yes, then exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { ...ordersFile, fields: { id: 'Order id', status: 'Order state' } });

        return runPush(directory, {
          args: ['--json'],
          api: statusApi(),
          std: [
            {
              out: {
                dryRun: false,
                problems: [],
                batchIds: [],
                changes: [
                  {
                    collection: 'orders',
                    type: 'field',
                    name: 'id',
                    before: null,
                    after: 'Order id',
                  },
                ],
                conflicts: [],
                pushed: [],
                skipped: [],
              },
            },
          ],
          exitCode: 1,
          assertNoStdError: false,
        });
      }));

    it('refuses to ask in a terminal without --yes, then exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { ...ordersFile, fields: { id: 'Order id', status: 'Order state' } });

        return runPush(directory, {
          args: ['--json'],
          additionnalStep: inTerminal,
          api: statusApi(),
          std: [
            { out: '"after": "Order id"' },
            { err: 'With --json, the CLI cannot ask to confirm: pass --yes.' },
          ],
          exitCode: 1,
        });
      }));

    it('prints what was pushed as JSON when the batch is refused, then exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { ...ordersFile, fields: { id: 'Order id', status: 'Order state' } });

        return runPush(directory, {
          args: ['--yes', '--json'],
          api: [...statusApi(), batchApi([idWrite], [403, { errors: [{ detail: 'Forbidden' }] }])],
          std: [
            {
              out: {
                dryRun: false,
                problems: [],
                batchIds: [],
                changes: [
                  {
                    collection: 'orders',
                    type: 'field',
                    name: 'id',
                    before: null,
                    after: 'Order id',
                  },
                ],
                conflicts: [],
                pushed: [],
                skipped: [],
              },
            },
          ],
          exitCode: 1,
          assertNoStdError: false,
        });
      }));

    it('lists the elements refused by a batch as conflicts in the JSON, then exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runPush(directory, {
          args: ['--yes', '--json'],
          api: [
            ...statusApi(),
            batchApi(
              [idWrite, statusWrite, workflowWrite],
              [
                409,
                {
                  errors: [
                    {
                      detail:
                        'Some descriptions changed since the versions this batch was based on',
                      meta: {
                        conflicts: [
                          {
                            element: statusElement,
                            text: 'Delivery state',
                            author: { id: 8, firstName: 'Bob', lastName: 'Other' },
                            updatedAt: '2026-12-01T09:30:00.000Z',
                          },
                        ],
                      },
                    },
                  ],
                },
              ],
            ),
          ],
          std: [
            {
              out: '"conflicts": [\n    {\n      "collection": "orders",\n      "type": "field",\n      "name": "status",\n      "author": {\n        "id": 8,\n        "firstName": "Bob",\n        "lastName": "Other",\n        "isServiceAccount": false\n      },\n      "updatedAt": "2026-12-01T09:30:00.000Z"',
            },
          ],
          exitCode: 1,
          assertNoStdError: false,
        });
      }));

    it('prints the problems as JSON, then exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { ...ordersFile, actions: { 'Relase transfer': 'Sends it' } });

        return runPush(directory, {
          args: ['--json'],
          api: statusApi(),
          std: [
            {
              out: {
                dryRun: false,
                problems: [
                  {
                    file: 'orders.json',
                    element: { collection: 'orders', type: 'action', name: 'Relase transfer' },
                    message: 'unknown action. Did you mean "Release transfer"?',
                  },
                ],
                batchIds: [],
                changes: [],
                conflicts: [],
                pushed: [],
                skipped: [],
              },
            },
          ],
          exitCode: 1,
          assertNoStdError: false,
        });
      }));
  });

  describe('when a description emptied in the file was also removed in Forest', () => {
    it('records it in the pull state, pushes nothing and exits 0', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        writeFiles(directory, { ...ordersFile, fields: { id: '', status: '' } });

        await runPush(directory, {
          args: ['--yes'],
          api: statusApi({
            ...ordersLayer,
            fields: { ...ordersLayer.fields, status: neverDescribed },
          }),
          std: [{ out: 'No local change to push.' }],
        });

        const state = JSON.parse(fs.readFileSync(path.join(directory, '.pull-state.json'), 'utf8'));
        expect(state.collections.orders['field/status']).toStrictEqual({
          versionId: null,
          text: '',
        });
      });
    });
  });

  describe('when a description emptied in the file was also removed in Forest, with --dry-run', () => {
    it('leaves the pull state untouched', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        writeFiles(directory, { ...ordersFile, fields: { id: '', status: '' } });

        await runPush(directory, {
          args: ['--dry-run'],
          api: statusApi({
            ...ordersLayer,
            fields: { ...ordersLayer.fields, status: neverDescribed },
          }),
          std: [{ out: 'No local change to push.' }],
        });

        expect(readState(directory)).toStrictEqual(pullState);
      });
    });
  });

  describe('when the server refuses some writes of the batch', () => {
    it('names each refused element with its reason and exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runPush(directory, {
          args: ['--yes'],
          api: [
            ...statusApi(),
            batchApi(
              [idWrite, statusWrite, workflowWrite],
              [
                422,
                {
                  errors: [
                    {
                      detail: 'Some writes of this batch are invalid',
                      meta: { invalid: [{ element: workflowElement, reason: 'notFound' }] },
                    },
                  ],
                },
              ],
            ),
          ],
          std: [
            {
              err: `orders › workflow KYC review (${WORKFLOW_ID}): not found in the production environment, or your role cannot reach it.`,
            },
            { err: 'Some writes of this batch are invalid (HTTP 422)' },
          ],
          exitCode: 1,
        });
      }));

    it('lists each refused element as a problem in the JSON, then exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runPush(directory, {
          args: ['--yes', '--json'],
          api: [
            ...statusApi(),
            batchApi(
              [idWrite, statusWrite, workflowWrite],
              [
                422,
                {
                  errors: [
                    {
                      detail: 'Some writes of this batch are invalid',
                      meta: { invalid: [{ element: workflowElement, reason: 'notFound' }] },
                    },
                  ],
                },
              ],
            ),
          ],
          std: [
            {
              out: '"problems": [\n    {\n      "file": "orders.json",\n      "element": {\n        "collection": "orders",\n        "type": "workflow",',
            },
          ],
          exitCode: 1,
          assertNoStdError: false,
        });
      }));
  });

  describe('when there are more than 1000 local changes', () => {
    it('sends them in batches of 1000', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        const { layer, writes } = writeManyChanges(directory);
        const reply = chunk => [
          200,
          {
            batchId: 'batch',
            descriptions: chunk.map((write, index) => savedAs(write, index + 1)),
          },
        ];

        await runPush(directory, {
          args: ['--yes'],
          api: [
            () => getEnvironmentListValid(),
            () => serverApi().get(`${COLLECTIONS_PATH}/orders`).reply(200, layer),
            batchApi(writes.slice(0, 1000), reply(writes.slice(0, 1000))),
            batchApi(writes.slice(1000), reply(writes.slice(1000))),
          ],
          std: [{ out: '1001 descriptions pushed to' }],
        });

        expect(readState(directory).collections.orders['field/field1000']).toStrictEqual({
          versionId: 1,
          text: 'About field1000',
        });
      });
    });

    it('keeps stdout to the JSON when the second batch fails with --json', () =>
      inTemporaryDirectory(directory => {
        const { layer, writes } = writeManyChanges(directory);

        return runPush(directory, {
          args: ['--yes', '--json'],
          api: [
            () => getEnvironmentListValid(),
            () => serverApi().get(`${COLLECTIONS_PATH}/orders`).reply(200, layer),
            batchApi(writes.slice(0, 1000), [
              200,
              {
                batchId: 'batch',
                descriptions: writes
                  .slice(0, 1000)
                  .map((write, index) => savedAs(write, index + 1)),
              },
            ]),
            batchApi(writes.slice(1000), [500, { errors: [{ detail: 'Internal error' }] }]),
          ],
          std: [
            { out: '"batchIds": [\n    "batch"\n  ]' },
            { err: '1000 descriptions were pushed before this error.' },
          ],
          exitCode: 1,
        });
      }));

    it('keeps the versions of the first batch when the second one is refused', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        const { layer, writes } = writeManyChanges(directory);
        const lastElement = writes[1000].element;

        await runPush(directory, {
          args: ['--yes'],
          api: [
            () => getEnvironmentListValid(),
            () => serverApi().get(`${COLLECTIONS_PATH}/orders`).reply(200, layer),
            batchApi(writes.slice(0, 1000), [
              200,
              {
                batchId: 'batch',
                descriptions: writes
                  .slice(0, 1000)
                  .map((write, index) => savedAs(write, index + 1)),
              },
            ]),
            batchApi(writes.slice(1000), [
              409,
              {
                errors: [
                  {
                    detail: 'Some descriptions changed since the versions this batch was based on',
                    meta: {
                      conflicts: [
                        {
                          element: lastElement,
                          text: 'Other',
                          author: { id: 8, firstName: 'Bob', lastName: 'Other' },
                          updatedAt: '2026-12-01T09:30:00.000Z',
                        },
                      ],
                    },
                  },
                ],
              },
            ]),
          ],
          std: [
            {
              err: 'Only the first 1000 descriptions were pushed: changed in Forest during the push, run the command again.',
            },
          ],
          exitCode: 1,
        });

        const { orders } = readState(directory).collections;
        expect(orders['field/field0']).toStrictEqual({ versionId: 1, text: 'About field0' });
        expect(orders['field/field1000']).toStrictEqual({ versionId: null, text: '' });
      });
    });
  });

  describe('when the pull left out an element that is written back into its file', () => {
    it('sends the version Forest had at the pull and records the new one in the pull state', async () => {
      expect.hasAssertions();

      await inTemporaryDirectory(async directory => {
        const { 'field/status': statusPulled, ...ordersPulled } = pullState.collections.orders;
        writeFiles(
          directory,
          { ...ordersFile, fields: { id: '', status: 'Shipping state' } },
          {
            projectId: 2,
            collections: { orders: ordersPulled },
            omitted: { orders: { 'field/status': statusPulled } },
          },
        );

        await runPush(directory, {
          args: ['--yes'],
          api: [
            ...statusApi(),
            batchApi(
              [statusWrite],
              [200, { batchId: 'batch-1', descriptions: [savedAs(statusWrite, 21)] }],
            ),
          ],
          std: [{ out: '1 descriptions pushed to' }],
        });

        expect(readState(directory)).toStrictEqual({
          projectId: 2,
          collections: {
            orders: {
              ...ordersPulled,
              'field/status': { versionId: 21, text: 'Shipping state' },
            },
          },
          omitted: { orders: {} },
        });
      });
    });
  });

  describe('when names and descriptions hold control characters or several lines', () => {
    const styledStatus = 'Shipping\u001b[1m state\r\nSecond line 🚚 é';
    const styledFile = { ...ordersFile, fields: { id: '', status: styledStatus } };
    const styledLayer = {
      ...ordersLayer,
      fields: { id: neverDescribed, status: described('Order\r state\nBefore', 11) },
    };
    const styledWrite = { ...statusWrite, text: styledStatus };

    it('shows them as text in the preview, under their element, and sends them unchanged', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, styledFile);

        return runPush(directory, {
          args: ['--yes'],
          api: [
            ...statusApi(styledLayer),
            batchApi(
              [styledWrite],
              [200, { batchId: 'batch-1', descriptions: [savedAs(styledWrite, 21)] }],
            ),
          ],
          std: [
            {
              out: [
                '  orders › field status',
                '    - Order\\r state',
                '      Before',
                '    + Shipping\\u001b[1m state\\r',
                '      Second line 🚚 é',
              ].join('\n'),
            },
            { not: '\r' },
          ],
        });
      }));

    it.each([
      ['a tab and a backslash before a t', 'a\tb', 'a\\tb', 'a\\tb', 'a\\\\tb'],
      [
        'a digit with and without a selector',
        'status1',
        'status1\ufe0f',
        'status1',
        'status1\\ufe0f',
      ],
    ])('shows %s differently in the preview', (_, before, after, shownBefore, shownAfter) =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { ...ordersFile, fields: { id: '', status: after } });

        return runPush(directory, {
          args: ['--dry-run'],
          api: statusApi({
            ...ordersLayer,
            fields: { id: neverDescribed, status: described(before, 11) },
          }),
          std: [{ out: `  orders › field status\n    - ${shownBefore}\n    + ${shownAfter}\n` }],
        });
      }),
    );

    it('shows an element name as text in the preview', () =>
      inTemporaryDirectory(directory => {
        const name = 'Release\r\ntransfer';
        writeFiles(directory, { ...ordersFile, actions: { [name]: 'Sends it' } });

        return runPush(directory, {
          args: ['--dry-run'],
          api: statusApi({ ...ordersLayer, actions: { [name]: neverDescribed } }),
          std: [{ out: '  orders › action Release\\r\\ntransfer\n    + Sends it' }],
        });
      }));

    it('leaves them unchanged with --json', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, styledFile);

        return runPush(directory, {
          args: ['--dry-run', '--json'],
          api: statusApi(styledLayer),
          std: [
            {
              out: {
                dryRun: true,
                problems: [],
                batchIds: [],
                changes: [
                  {
                    collection: 'orders',
                    type: 'field',
                    name: 'status',
                    before: 'Order\r state\nBefore',
                    after: styledStatus,
                  },
                ],
                conflicts: [],
                pushed: [],
                skipped: [],
              },
            },
          ],
        });
      }));

    it('shows the elements and reasons of a refused batch as text', () =>
      inTemporaryDirectory(directory => {
        const name = 'Release\ntransfer';
        const element = { type: 'action', collectionName: 'orders', elementName: name };
        writeFiles(directory, { ...ordersFile, actions: { [name]: 'Sends it' } });

        return runPush(directory, {
          args: ['--yes'],
          api: [
            ...statusApi({ ...ordersLayer, actions: { [name]: neverDescribed } }),
            batchApi(
              [{ element, baseVersionId: null, text: 'Sends it' }],
              [
                422,
                {
                  errors: [
                    {
                      detail: 'Refused\rwrites',
                      meta: { invalid: [{ element, reason: 'locked\rnow' }] },
                    },
                  ],
                },
              ],
            ),
          ],
          std: [
            { err: '× orders › action Release\\ntransfer: locked\\rnow' },
            { err: '× Refused\\rwrites (HTTP 422)' },
            { not: '\r' },
          ],
          exitCode: 1,
        });
      }));

    it('shows the author of a change refused during the push as text', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { ...ordersFile, fields: { id: '', status: 'Shipping state' } });

        return runPush(directory, {
          args: ['--yes'],
          api: [
            ...statusApi(),
            batchApi(
              [statusWrite],
              [
                409,
                {
                  errors: [
                    {
                      meta: {
                        conflicts: [
                          {
                            element: statusElement,
                            author: { firstName: 'Bob\r', lastName: 'Other' },
                            updatedAt: '2026-12-01T09:30:00.000Z',
                          },
                        ],
                      },
                    },
                  ],
                },
              ],
            ),
          ],
          std: [{ err: '× orders › field status, by Bob\\r Other on 2026-12-01 09:30 UTC' }],
          exitCode: 1,
        });
      }));

    it('shows the author of a skipped change as text', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { ...ordersFile, fields: { id: '', status: 'Shipping state' } });

        return runPush(directory, {
          args: ['--yes'],
          additionnalStep: inTerminal,
          api: statusApi({
            ...ordersLayer,
            fields: {
              id: neverDescribed,
              status: described('Delivery state', 12, { ...bob, firstName: 'Bob\r' }),
            },
          }),
          std: [
            {
              out: [
                'Skipped, changed in Forest since your pull:',
                '  orders › field status, by Bob\\r Other on 2026-11-30 10:00 UTC',
              ].join('\n'),
            },
            { not: '\r' },
          ],
        });
      }));
  });
});
