const fs = require('fs');
const nock = require('nock');
const os = require('os');
const path = require('path');

const testCli = require('../test-cli-helper/test-cli');
const SemanticLayerStatusCommand = require('../../../src/commands/semantic-layer/status').default;
const { getEnvironmentListValid } = require('../../fixtures/api');
const { testEnvWithoutSecret } = require('../../fixtures/env');

const PRODUCTION_ID = 4;
const SEMANTIC_LAYER_PATH = `/api/environments/${PRODUCTION_ID}/semantic-layer`;
const COLLECTIONS_PATH = `${SEMANTIC_LAYER_PATH}/collections`;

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
  actions: { 'Release transfer': '' },
  workflows: { [WORKFLOW_ID]: { name: 'KYC review', description: '' } },
};

const customersFile = {
  collection: 'customers',
  description: '',
  fields: { email: '' },
  actions: {},
  workflows: {},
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
    customers: {
      collection: { versionId: null, text: '' },
      'field/email': { versionId: null, text: '' },
    },
  },
};

const count = (describedCount, total) => ({ described: describedCount, total });

const ordersCoverage = {
  name: 'orders',
  status: 'partial',
  counts: {
    collection: count(1, 1),
    fields: count(1, 2),
    actions: count(0, 1),
    workflows: count(0, 1),
  },
  fields: [
    { name: 'id', status: 'todo' },
    { name: 'status', status: 'described' },
  ],
  actions: [{ name: 'Release transfer', status: 'todo' }],
  workflows: [{ id: WORKFLOW_ID, name: 'KYC review', status: 'todo' }],
};

const customersCoverage = {
  name: 'customers',
  status: 'todo',
  counts: {
    collection: count(0, 1),
    fields: count(0, 1),
    actions: count(0, 0),
    workflows: count(0, 0),
  },
  fields: [{ name: 'email', status: 'todo' }],
  actions: [],
  workflows: [],
};

const cardsCoverage = {
  name: 'cards',
  status: 'described',
  counts: {
    collection: count(1, 1),
    fields: count(1, 1),
    actions: count(0, 0),
    workflows: count(0, 0),
  },
  fields: [{ name: 'number', status: 'described' }],
  actions: [],
  workflows: [],
};

const serverApi = () => nock('http://localhost:3001');

const coverageApi = (
  collections = [ordersCoverage, customersCoverage, cardsCoverage],
  { usageReady = true, canWriteDescriptions = true } = {},
) =>
  serverApi()
    .get(`${SEMANTIC_LAYER_PATH}/coverage`)
    .matchHeader('forest-project-id', '2')
    .reply(200, { roles: null, canWriteDescriptions, usageReady, collections });

const withPriorityReasons = [
  {
    ...ordersCoverage,
    usage: 40,
    actions: [
      { name: 'Release transfer', status: 'todo', usage: 30, usedEveryDay: true },
      { name: 'Cancel', status: 'todo', usage: 99 },
      { name: 'Approve', status: 'todo', usage: 30, usedEveryDay: true },
      { name: 'Refund', status: 'todo', usage: 70, lookAlikes: [] },
      { name: 'Archive', status: 'todo', usedEveryDay: true },
    ],
    workflows: [
      {
        id: WORKFLOW_ID,
        name: 'KYC review',
        status: 'todo',
        usage: 5,
        lookAlikes: [{ name: 'Release transfer', collectionName: 'orders', workflowId: null }],
      },
    ],
  },
  { ...customersCoverage, usage: 50, usedEveryDay: true },
  { ...cardsCoverage, usage: 90, usedEveryDay: true },
  {
    name: 'invoices',
    status: 'partial',
    usage: 80,
    usedEveryDay: true,
    counts: {
      collection: count(0, 1),
      fields: count(1, 2),
      actions: count(0, 0),
      workflows: count(0, 0),
    },
    fields: [
      { name: 'total', status: 'described' },
      { name: 'paidAt', status: 'todo' },
    ],
    actions: [],
    workflows: [],
  },
];

const priorityApi = (coverageOptions, collections = withPriorityReasons) => [
  () => getEnvironmentListValid(),
  () => serverApi().get(`${COLLECTIONS_PATH}/orders`).reply(200, ordersLayer),
  () => serverApi().get(`${COLLECTIONS_PATH}/customers`).reply(200, customersLayer),
  () => coverageApi(collections, coverageOptions),
];

const orderedLikeThePage = [
  {
    ...ordersCoverage,
    actions: [
      { name: 'Step 10', status: 'todo', usage: 10, usedEveryDay: true },
      { name: 'Step 2', status: 'todo', usage: 10, usedEveryDay: true },
      { name: 'Beta', status: 'todo', usage: 20, usedEveryDay: true },
      { name: 'Alpha', status: 'todo', usage: 50, usedEveryDay: true },
      {
        name: 'Gamma',
        status: 'todo',
        usage: 1,
        lookAlikes: [{ name: 'Alpha', collectionName: 'orders', workflowId: null }],
      },
      { name: 'Paid', status: 'described', usage: 99, usedEveryDay: true },
    ],
    workflows: [
      { id: WORKFLOW_ID, name: 'KYC review', status: 'described', usage: 99, usedEveryDay: true },
    ],
  },
  customersCoverage,
];

const statusApi = ({ orders = ordersLayer, customers = customersLayer, coverage } = {}) => [
  () => getEnvironmentListValid(),
  () =>
    serverApi()
      .get(`${COLLECTIONS_PATH}/orders`)
      .matchHeader('forest-project-id', '2')
      .reply(200, orders),
  () => serverApi().get(`${COLLECTIONS_PATH}/customers`).reply(200, customers),
  () => coverageApi(coverage),
];

const ordersOnlyApi = () => [
  () => getEnvironmentListValid(),
  () => serverApi().get(`${COLLECTIONS_PATH}/orders`).reply(200, ordersLayer),
  () => coverageApi(),
];

const inTemporaryDirectory = async run => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'semantic-layer-status-'));
  try {
    return await run(directory);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
};

const writeFiles = (directory, { orders = ordersFile, customers = customersFile } = {}) => {
  const content = value => (typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  fs.writeFileSync(path.join(directory, 'orders.json'), content(orders));
  fs.writeFileSync(path.join(directory, 'customers.json'), content(customers));
  fs.writeFileSync(path.join(directory, '.pull-state.json'), JSON.stringify(pullState));
};

const runStatus = (directory, options) =>
  testCli({
    env: testEnvWithoutSecret,
    token: 'any',
    commandClass: SemanticLayerStatusCommand,
    commandArgs: ['--dir', directory],
    ...options,
  });

describe('semantic-layer:status', () => {
  describe('when nothing changed', () => {
    it('lists nothing under any section and exits 0', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runStatus(directory, {
          api: statusApi(),
          std: [
            {
              out: [
                'Problems',
                '  None.',
                '',
                'Changed in Forest since your pull',
                '  None.',
                '',
                'Local changes',
                '  None.',
                '',
                'Left to do',
                '  orders: Partly described, 1 of 2 fields described',
                '    action Release transfer',
                `    workflow KYC review (${WORKFLOW_ID})`,
                '  customers: To do, 0 of 1 fields described',
                '    description',
              ].join('\n'),
            },
          ],
        });
      }));
  });

  describe('when two files were edited', () => {
    it('lists both elements under "Local changes"', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, {
          orders: { ...ordersFile, fields: { id: 'Order id', status: 'Order state' } },
          customers: { ...customersFile, description: 'People who buy' },
        });

        return runStatus(directory, {
          api: statusApi(),
          std: [{ out: ['Local changes', '  customers', '  orders › field id'].join('\n') }],
        });
      }));
  });

  describe('when someone changed a description in Forest after the pull', () => {
    it('lists it with its author and date', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runStatus(directory, {
          api: statusApi({
            orders: {
              ...ordersLayer,
              fields: {
                ...ordersLayer.fields,
                status: described('Shipping state', 12, bob, '2026-12-01T09:30:00.000Z'),
              },
            },
          }),
          std: [
            {
              out: [
                'Changed in Forest since your pull',
                '  orders › field status, by Bob Other on 2026-12-01 09:30 UTC',
              ].join('\n'),
            },
            { out: ['Local changes', '  None.'].join('\n') },
          ],
        });
      }));
  });

  describe('when a file names an unknown action', () => {
    it('lists it as a problem with a suggestion and exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, {
          orders: { ...ordersFile, actions: { 'Relase transfer': 'Sends it' } },
        });

        return runStatus(directory, {
          api: statusApi(),
          std: [
            {
              out: 'orders › action Relase transfer: unknown action. Did you mean "Release transfer"?',
            },
          ],
          exitCode: 1,
        });
      }));
  });

  describe('when a description is emptied while Forest has one', () => {
    it('lists it as a problem and exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { orders: { ...ordersFile, description: '' } });

        return runStatus(directory, {
          api: statusApi(),
          std: [
            {
              out: 'orders: emptied while Forest has a description. The CLI does not remove descriptions.',
            },
          ],
          exitCode: 1,
        });
      }));
  });

  describe('when a text is over 2,000 characters', () => {
    it('lists it as a problem and exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { customers: { ...customersFile, description: 'a'.repeat(2001) } });

        return runStatus(directory, {
          api: statusApi(),
          std: [{ out: 'customers: 2001 characters, over the limit of 2000.' }],
          exitCode: 1,
        });
      }));
  });

  describe('when a text over 2,000 characters is unchanged since the pull', () => {
    it('does not list it as a problem', () =>
      inTemporaryDirectory(async directory => {
        const longText = 'a'.repeat(2001);
        writeFiles(directory, { orders: { ...ordersFile, description: longText } });
        const state = {
          ...pullState,
          collections: {
            ...pullState.collections,
            orders: {
              ...pullState.collections.orders,
              collection: { versionId: 10, text: longText },
            },
          },
        };
        fs.writeFileSync(path.join(directory, '.pull-state.json'), JSON.stringify(state));

        return runStatus(directory, {
          api: statusApi({ orders: { ...ordersLayer, collection: described(longText, 10) } }),
          std: [{ out: ['Problems', '  None.'].join('\n') }],
        });
      }));
  });

  describe('when a file is not valid JSON', () => {
    it('lists it as a problem, does not read its collection and exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { customers: '{ "collection": ' });

        return runStatus(directory, {
          api: ordersOnlyApi(),
          std: [{ out: 'customers.json: Invalid JSON' }],
          exitCode: 1,
        });
      }));
  });

  describe('when a file holds an unknown key', () => {
    it('lists it as a problem with a suggestion and exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { customers: { ...customersFile, feilds: {} } });

        return runStatus(directory, {
          api: ordersOnlyApi(),
          std: [{ out: 'customers.json: Unknown key "feilds". Did you mean "fields"?' }],
          exitCode: 1,
        });
      }));
  });

  describe('when a file names a collection the role cannot reach', () => {
    it('lists it as a problem and exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);
        fs.writeFileSync(
          path.join(directory, 'cards.json'),
          JSON.stringify({ ...customersFile, collection: 'cards' }),
        );

        return runStatus(directory, {
          api: [
            ...statusApi(),
            () =>
              serverApi()
                .get(`${COLLECTIONS_PATH}/cards`)
                .reply(404, { errors: [{ status: 404, detail: 'Collection not found' }] }),
          ],
          std: [{ out: 'cards.json: unknown collection, or your role cannot reach it.' }],
          exitCode: 1,
        });
      }));
  });

  describe('when --json is given', () => {
    it('prints the four sections', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { customers: { ...customersFile, description: 'People who buy' } });

        return runStatus(directory, {
          commandArgs: ['--dir', directory, '--json'],
          api: statusApi({
            orders: { ...ordersLayer, collection: described('Orders', 13, bob) },
          }),
          std: [
            {
              out: {
                problems: [],
                changedInForest: [
                  {
                    collection: 'orders',
                    type: 'collection',
                    name: 'orders',
                    author: bob,
                    updatedAt: '2026-11-30T10:00:00.000Z',
                  },
                ],
                localChanges: [{ collection: 'customers', type: 'collection', name: 'customers' }],
                priority: [],
                leftToDo: [
                  {
                    collection: 'orders',
                    status: 'partial',
                    fields: { described: 1, total: 2 },
                    todo: {
                      description: false,
                      fields: ['id'],
                      actions: ['Release transfer'],
                      workflows: [{ id: WORKFLOW_ID, name: 'KYC review' }],
                    },
                  },
                  {
                    collection: 'customers',
                    status: 'partial',
                    fields: { described: 0, total: 1 },
                    todo: { description: false, fields: ['email'], actions: [], workflows: [] },
                  },
                ],
              },
            },
          ],
        });
      }));
  });

  describe('when the folder holds a JSON file that is not a collection file', () => {
    it('leaves it out of the report', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);
        fs.writeFileSync(path.join(directory, 'tsconfig.json'), '{ "compilerOptions": {} }');

        return runStatus(directory, {
          api: statusApi(),
          std: [{ out: 'Problems' }, { out: 'None.' }],
        });
      }));
  });

  describe('when .pull-state.json is not valid JSON', () => {
    it('names the file, calls no API and exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);
        fs.writeFileSync(path.join(directory, '.pull-state.json'), '<<<<<<< HEAD');

        return runStatus(directory, {
          std: [
            {
              err: `× ${path.join(
                directory,
                '.pull-state.json',
              )} is not valid JSON. Run semantic-layer:pull to write it again.`,
            },
          ],
          exitCode: 1,
        });
      }));
  });

  describe('when .pull-state.json is not a pull state', () => {
    it.each([
      ['null', null],
      ['an empty object', {}],
      ['a state without projectId', { collections: {} }],
      ['a state without collections', { projectId: 2 }],
    ])('names the file of %s, calls no API and exits 1', (_, content) =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);
        fs.writeFileSync(path.join(directory, '.pull-state.json'), JSON.stringify(content));

        return runStatus(directory, {
          std: [
            {
              err: `× ${path.join(
                directory,
                '.pull-state.json',
              )} is not a pull state. Run semantic-layer:pull to write it again.`,
            },
          ],
          exitCode: 1,
        });
      }),
    );
  });

  describe('when the folder holds no pull', () => {
    it('calls no API and exits 1', () =>
      inTemporaryDirectory(directory =>
        runStatus(directory, {
          std: [{ err: `× No pull found in ${directory}: run semantic-layer:pull first.` }],
          exitCode: 1,
        }),
      ));
  });

  describe('when the session has expired', () => {
    it('asks to log in again and exits 10', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runStatus(directory, {
          api: [
            () => getEnvironmentListValid(),
            () => serverApi().get(`${COLLECTIONS_PATH}/orders`).reply(401),
            () => serverApi().get(`${COLLECTIONS_PATH}/customers`).reply(200, customersLayer),
          ],
          std: [{ err: "× Please use 'forest login' to sign in to your Forest account." }],
          exitCode: 10,
        });
      }));
  });

  describe('when the role no longer reaches a pulled collection', () => {
    it('does not suggest the same collection', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runStatus(directory, {
          api: [
            () => getEnvironmentListValid(),
            () => serverApi().get(`${COLLECTIONS_PATH}/orders`).reply(200, ordersLayer),
            () =>
              serverApi()
                .get(`${COLLECTIONS_PATH}/customers`)
                .reply(404, { errors: [{ status: 404, detail: 'Collection not found' }] }),
            () => coverageApi(),
          ],
          std: [
            { out: 'customers.json: unknown collection, or your role cannot reach it.' },
            { not: 'Did you mean "customers"' },
          ],
          exitCode: 1,
        });
      }));
  });

  describe('when a file holds another collection than its name', () => {
    it('lists it as a problem and exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { customers: { ...customersFile, collection: 'clients' } });

        return runStatus(directory, {
          api: ordersOnlyApi(),
          std: [{ out: 'customers.json: "collection" must be "customers", the name of the file.' }],
          exitCode: 1,
        });
      }));
  });

  describe('when a description is not a string', () => {
    it('lists it as a problem and exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { customers: { ...customersFile, fields: { email: 5 } } });

        return runStatus(directory, {
          api: ordersOnlyApi(),
          std: [{ out: 'customers.json: "fields.email" must be a string.' }],
          exitCode: 1,
        });
      }));
  });

  describe('when a pulled entry Forest describes was deleted from its file', () => {
    it('lists it as a problem and exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { orders: { ...ordersFile, fields: { id: '' } } });

        return runStatus(directory, {
          api: statusApi(),
          std: [
            {
              out: 'orders › field status: removed from the file while Forest has a description. The CLI does not remove descriptions.',
            },
          ],
          exitCode: 1,
        });
      }));
  });

  describe('when a collection has 9 of its 12 fields described', () => {
    it('lists it under "Left to do" with "9 of 12 fields described"', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runStatus(directory, {
          api: [
            () => getEnvironmentListValid(),
            () => serverApi().get(`${COLLECTIONS_PATH}/orders`).reply(200, ordersLayer),
            () => serverApi().get(`${COLLECTIONS_PATH}/customers`).reply(200, customersLayer),
            () =>
              coverageApi([
                {
                  ...ordersCoverage,
                  counts: { ...ordersCoverage.counts, fields: count(9, 12) },
                  actions: [],
                  workflows: [],
                },
              ]),
          ],
          std: [
            {
              out: ['Left to do', '  orders: Partly described, 9 of 12 fields described'].join(
                '\n',
              ),
            },
          ],
        });
      }));
  });

  describe('when every collection is described', () => {
    it('lists none under "Left to do"', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runStatus(directory, {
          api: [
            () => getEnvironmentListValid(),
            () => serverApi().get(`${COLLECTIONS_PATH}/orders`).reply(200, ordersLayer),
            () => serverApi().get(`${COLLECTIONS_PATH}/customers`).reply(200, customersLayer),
            () => coverageApi([cardsCoverage]),
          ],
          std: [{ out: ['Left to do', '  None.'].join('\n') }, { not: 'cards' }],
        });
      }));

    it('lists none under "Left to do", with no priority line, when usage is not ready', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runStatus(directory, {
          api: [
            () => getEnvironmentListValid(),
            () => serverApi().get(`${COLLECTIONS_PATH}/orders`).reply(200, ordersLayer),
            () => serverApi().get(`${COLLECTIONS_PATH}/customers`).reply(200, customersLayer),
            () => coverageApi([cardsCoverage], { usageReady: false }),
          ],
          std: [{ out: ['Left to do', '  None.'].join('\n') }, { not: 'Priority unavailable' }],
        });
      }));
  });

  describe('when the pull left out elements that have a description', () => {
    const todoOrdersFile = {
      ...ordersFile,
      fields: { id: '' },
    };
    const todoPullState = {
      projectId: 2,
      collections: {
        orders: Object.fromEntries(
          Object.entries(pullState.collections.orders).filter(([key]) => key !== 'field/status'),
        ),
      },
      omitted: { orders: { 'field/status': { versionId: 11, text: 'Order state' } } },
    };
    const writeTodoPull = directory => {
      fs.writeFileSync(path.join(directory, 'orders.json'), JSON.stringify(todoOrdersFile));
      fs.writeFileSync(path.join(directory, '.pull-state.json'), JSON.stringify(todoPullState));
    };

    it('reads them neither as emptied, nor as local changes, nor as changed in Forest', () =>
      inTemporaryDirectory(directory => {
        writeTodoPull(directory);

        return runStatus(directory, {
          api: ordersOnlyApi(),
          std: [
            { out: ['Problems', '  None.'].join('\n') },
            { out: ['Changed in Forest since your pull', '  None.'].join('\n') },
            { out: ['Local changes', '  None.'].join('\n') },
          ],
        });
      }));

    it('lists one changed in Forest since the pull', () =>
      inTemporaryDirectory(directory => {
        writeTodoPull(directory);

        return runStatus(directory, {
          api: [
            () => getEnvironmentListValid(),
            () =>
              serverApi()
                .get(`${COLLECTIONS_PATH}/orders`)
                .reply(200, {
                  ...ordersLayer,
                  fields: {
                    ...ordersLayer.fields,
                    status: described('Shipping state', 12, bob, '2026-12-01T09:30:00.000Z'),
                  },
                }),
            () => coverageApi(),
          ],
          std: [
            {
              out: [
                'Changed in Forest since your pull',
                '  orders › field status, by Bob Other on 2026-12-01 09:30 UTC',
              ].join('\n'),
            },
          ],
        });
      }));

    it('compares one written back into the file with the text Forest had at the pull', () =>
      inTemporaryDirectory(directory => {
        writeTodoPull(directory);
        fs.writeFileSync(
          path.join(directory, 'orders.json'),
          JSON.stringify({ ...todoOrdersFile, fields: { id: '', status: 'Order state' } }),
        );

        return runStatus(directory, {
          api: ordersOnlyApi(),
          std: [{ out: ['Local changes', '  None.'].join('\n') }],
        });
      }));
  });

  describe('when the coverage call fails', () => {
    it('names the error and exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runStatus(directory, {
          api: [
            () => getEnvironmentListValid(),
            () => serverApi().get(`${COLLECTIONS_PATH}/orders`).reply(200, ordersLayer),
            () => serverApi().get(`${COLLECTIONS_PATH}/customers`).reply(200, customersLayer),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/coverage`)
                .reply(500, { errors: [{ status: 500, detail: 'Coverage unavailable' }] }),
          ],
          std: [{ err: '× Coverage unavailable (HTTP 500)' }],
          exitCode: 1,
        });
      }));
  });
  describe('when local files describe elements left to do', () => {
    it('leaves them out of "Left to do" before the push, and drops a collection with nothing left', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, {
          orders: { ...ordersFile, fields: { id: 'Order id', status: 'Order state' } },
          customers: {
            ...customersFile,
            description: 'People who buy',
            fields: { email: 'Email' },
          },
        });

        return runStatus(directory, {
          api: statusApi(),
          std: [
            {
              out: [
                'Left to do',
                '  orders: Partly described, 2 of 2 fields described',
                '    action Release transfer',
                `    workflow KYC review (${WORKFLOW_ID})`,
              ].join('\n'),
            },
            { not: 'customers: To do' },
          ],
        });
      }));

    it('counts a collection with its first local description as partly described', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { customers: { ...customersFile, description: 'People who buy' } });

        return runStatus(directory, {
          commandArgs: ['--dir', directory, '--json'],
          api: statusApi(),
          std: [
            {
              out: {
                problems: [],
                changedInForest: [],
                localChanges: [{ collection: 'customers', type: 'collection', name: 'customers' }],
                priority: [],
                leftToDo: [
                  {
                    collection: 'orders',
                    status: 'partial',
                    fields: { described: 1, total: 2 },
                    todo: {
                      description: false,
                      fields: ['id'],
                      actions: ['Release transfer'],
                      workflows: [{ id: WORKFLOW_ID, name: 'KYC review' }],
                    },
                  },
                  {
                    collection: 'customers',
                    status: 'partial',
                    fields: { described: 0, total: 1 },
                    todo: { description: false, fields: ['email'], actions: [], workflows: [] },
                  },
                ],
              },
            },
          ],
        });
      }));

    it('keeps an element emptied locally under "Left to do"', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, {
          orders: { ...ordersFile, fields: { id: '   ', status: 'Order state' } },
        });

        return runStatus(directory, {
          api: statusApi(),
          std: [
            {
              out: ['Left to do', '  orders: Partly described, 1 of 2 fields described'].join('\n'),
            },
          ],
        });
      }));
  });
  describe('when a local file describes its collection while another collection has no description', () => {
    it('keeps the other collection\'s description under "Left to do"', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { customers: { ...customersFile, description: 'People who buy' } });

        return runStatus(directory, {
          api: [
            () => getEnvironmentListValid(),
            () => serverApi().get(`${COLLECTIONS_PATH}/orders`).reply(200, ordersLayer),
            () => serverApi().get(`${COLLECTIONS_PATH}/customers`).reply(200, customersLayer),
            () =>
              coverageApi([
                {
                  ...ordersCoverage,
                  counts: { ...ordersCoverage.counts, collection: count(0, 1) },
                },
                customersCoverage,
              ]),
          ],
          std: [
            {
              out: [
                'Left to do',
                '  orders: Partly described, 1 of 2 fields described',
                '    description',
              ].join('\n'),
            },
          ],
        });
      }));
  });
  describe('when the coverage gives priority reasons and usage is ready', () => {
    it('opens "Left to do" with the priority elements, most used first, and only those', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runStatus(directory, {
          api: priorityApi({ usageReady: true }),
          std: [
            {
              out: [
                'Left to do',
                '  Priority',
                '    collection customers',
                '    action orders.Approve',
                '    action orders.Release transfer',
                `    workflow orders.KYC review (${WORKFLOW_ID})`,
                '    action orders.Archive',
                '  orders: Partly described, 1 of 2 fields described',
              ].join('\n'),
            },
            { not: 'collection invoices' },
            { not: 'action orders.Refund' },
            { not: 'action orders.Cancel' },
          ],
        });
      }));

    it('lists them under "priority" with --json', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runStatus(directory, {
          commandArgs: ['--dir', directory, '--json'],
          api: priorityApi({ usageReady: true }),
          std: [
            {
              out: {
                problems: [],
                changedInForest: [],
                localChanges: [],
                priority: [
                  { collection: 'customers', type: 'collection', name: 'customers' },
                  { collection: 'orders', type: 'action', name: 'Approve' },
                  { collection: 'orders', type: 'action', name: 'Release transfer' },
                  { collection: 'orders', type: 'workflow', name: 'KYC review', id: WORKFLOW_ID },
                  { collection: 'orders', type: 'action', name: 'Archive' },
                ],
                leftToDo: [
                  {
                    collection: 'orders',
                    status: 'partial',
                    fields: { described: 1, total: 2 },
                    todo: {
                      description: false,
                      fields: ['id'],
                      actions: ['Release transfer', 'Cancel', 'Approve', 'Refund', 'Archive'],
                      workflows: [{ id: WORKFLOW_ID, name: 'KYC review' }],
                    },
                  },
                  {
                    collection: 'customers',
                    status: 'todo',
                    fields: { described: 0, total: 1 },
                    todo: { description: true, fields: ['email'], actions: [], workflows: [] },
                  },
                  {
                    collection: 'invoices',
                    status: 'partial',
                    fields: { described: 1, total: 2 },
                    todo: { description: true, fields: ['paidAt'], actions: [], workflows: [] },
                  },
                ],
              },
            },
          ],
        });
      }));

    it('leaves out an element described in a local file', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, {
          orders: { ...ordersFile, actions: { 'Release transfer': 'Sends the money' } },
        });

        return runStatus(directory, {
          api: priorityApi({ usageReady: true }),
          std: [
            {
              out: [
                'Left to do',
                '  Priority',
                '    collection customers',
                '    action orders.Approve',
                `    workflow orders.KYC review (${WORKFLOW_ID})`,
                '    action orders.Archive',
              ].join('\n'),
            },
          ],
        });
      }));
    it('leaves out a collection whose description is written in a local file', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, { customers: { ...customersFile, description: 'People who buy' } });

        return runStatus(directory, {
          api: priorityApi({ usageReady: true }),
          std: [
            {
              out: [
                'Left to do',
                '  Priority',
                '    action orders.Approve',
                '    action orders.Release transfer',
                `    workflow orders.KYC review (${WORKFLOW_ID})`,
                '    action orders.Archive',
              ].join('\n'),
            },
            { not: 'collection customers' },
          ],
        });
      }));

    it('leaves out a workflow whose description is written in a local file', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, {
          orders: {
            ...ordersFile,
            workflows: { [WORKFLOW_ID]: { name: 'KYC review', description: 'Checks identity' } },
          },
        });

        return runStatus(directory, {
          api: priorityApi({ usageReady: true }),
          std: [
            {
              out: [
                '  Priority',
                '    collection customers',
                '    action orders.Approve',
                '    action orders.Release transfer',
                '    action orders.Archive',
              ].join('\n'),
            },
            { not: 'workflow orders.KYC review' },
          ],
        });
      }));
  });

  describe('when usage is not ready', () => {
    it('says priority is unavailable because usage is not ready yet', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runStatus(directory, {
          api: priorityApi({ usageReady: false }),
          std: [
            {
              out: [
                'Left to do',
                '  Priority unavailable: usage is not ready yet',
                '  orders:',
              ].join('\n'),
            },
            { not: '    collection customers' },
          ],
        });
      }));

    it('returns "priority" as null with --json', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runStatus(directory, {
          commandArgs: ['--dir', directory, '--json'],
          api: priorityApi({ usageReady: false }),
          std: [{ out: '"priority": null' }],
        });
      }));
  });

  describe('when the coverage leaves out usageReady and canWriteDescriptions', () => {
    it('returns "priority" as null with --json', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runStatus(directory, {
          commandArgs: ['--dir', directory, '--json'],
          api: [
            ...priorityApi().slice(0, 3),
            () =>
              serverApi()
                .get(`${SEMANTIC_LAYER_PATH}/coverage`)
                .matchHeader('forest-project-id', '2')
                .reply(200, { roles: null, collections: withPriorityReasons }),
          ],
          std: [{ out: '"priority": null' }],
        });
      }));
  });

  describe('when priority elements look alike, tie on usage or are already described', () => {
    it('orders them like the page and leaves out the described ones', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runStatus(directory, {
          api: priorityApi({ usageReady: true }, orderedLikeThePage),
          std: [
            {
              out: [
                '  Priority',
                '    action orders.Alpha',
                '    action orders.Gamma',
                '    action orders.Beta',
                '    action orders.Step 2',
                '    action orders.Step 10',
                '  orders:',
              ].join('\n'),
            },
            { not: 'action orders.Paid' },
            { not: 'workflow orders.KYC review' },
          ],
        });
      }));
  });

  describe('when the user cannot write descriptions', () => {
    it('says priority is unavailable because the user cannot write descriptions', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory);

        return runStatus(directory, {
          api: priorityApi({ usageReady: true, canWriteDescriptions: false }),
          std: [
            {
              out: [
                'Left to do',
                '  Priority unavailable: you cannot write descriptions',
                '  orders:',
              ].join('\n'),
            },
            { not: '    collection customers' },
          ],
        });
      }));
  });

  describe('when names hold control characters', () => {
    it('shows them as text in every section and exits 1', () =>
      inTemporaryDirectory(directory => {
        writeFiles(directory, {
          orders: {
            ...ordersFile,
            actions: { 'Relase\rtransfer': 'Sends it', 'Release\rtransfer': 'Sends it' },
          },
        });

        return runStatus(directory, {
          api: statusApi({
            orders: {
              ...ordersLayer,
              actions: { 'Release\rtransfer': neverDescribed },
              fields: {
                ...ordersLayer.fields,
                status: described('Shipping state', 12, { ...bob, lastName: 'Other\n' }),
              },
            },
            coverage: [{ ...ordersCoverage, actions: [{ name: 'Cancel\rorder', status: 'todo' }] }],
          }),
          std: [
            {
              out: '  orders › action Relase\\rtransfer: unknown action. Did you mean "Release\\rtransfer"?',
            },
            { out: '  orders › field status, by Bob Other\\n on ' },
            { out: 'Local changes\n  orders › action Release\\rtransfer' },
            { out: '    action Cancel\\rorder' },
            { not: '\r' },
          ],
          exitCode: 1,
        });
      }));
  });
});
