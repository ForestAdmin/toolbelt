const fs = require('fs');
const nock = require('nock');
const os = require('os');
const path = require('path');

const testCli = require('../test-cli-helper/test-cli');
const SemanticLayerStatusCommand = require('../../../src/commands/semantic-layer/status').default;
const { getEnvironmentListValid } = require('../../fixtures/api');
const { testEnvWithoutSecret } = require('../../fixtures/env');

const PRODUCTION_ID = 4;
const COLLECTIONS_PATH = `/api/environments/${PRODUCTION_ID}/semantic-layer/collections`;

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

const serverApi = () => nock('http://localhost:3001');

const statusApi = ({ orders = ordersLayer, customers = customersLayer } = {}) => [
  () => getEnvironmentListValid(),
  () =>
    serverApi()
      .get(`${COLLECTIONS_PATH}/orders`)
      .matchHeader('forest-project-id', '2')
      .reply(200, orders),
  () => serverApi().get(`${COLLECTIONS_PATH}/customers`).reply(200, customers),
];

const ordersOnlyApi = () => [
  () => getEnvironmentListValid(),
  () => serverApi().get(`${COLLECTIONS_PATH}/orders`).reply(200, ordersLayer),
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
    it('prints the three sections', () =>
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
              out: 'orders › field status: emptied while Forest has a description. The CLI does not remove descriptions.',
            },
          ],
          exitCode: 1,
        });
      }));
  });
});
