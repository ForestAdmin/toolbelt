const nock = require('nock');

const testCli = require('../test-cli-helper/test-cli');
const SemanticLayerGetCommand = require('../../../src/commands/semantic-layer/get').default;
const { getEnvironmentListValid } = require('../../fixtures/api');
const { testEnvWithoutSecret } = require('../../fixtures/env');

const PRODUCTION_ID = 4;
const COLLECTIONS_PATH = `/api/environments/${PRODUCTION_ID}/semantic-layer/collections`;

const WORKFLOW_ID = '0b7f1e8e-5d1c-4a5e-9a39-3f2f1f0c2a11';

const described = text => ({
  hasVersion: true,
  text,
  versionId: 12,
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
  collection: described('Customer orders'),
  fields: { id: neverDescribed, status: described('Order state') },
  actions: { Refund: described('Refunds the order') },
  workflows: [{ id: WORKFLOW_ID, name: 'KYC review', description: neverDescribed }],
};

const serverApi = () => nock('http://localhost:3001');

describe('semantic-layer:get', () => {
  describe('when an editor reads a collection', () => {
    it('lists the collection, its fields, actions and workflows with their descriptions', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerGetCommand,
        commandArgs: ['-p', '2', '-c', 'orders'],
        api: [
          () => getEnvironmentListValid(),
          () =>
            serverApi()
              .get(`${COLLECTIONS_PATH}/orders`)
              .matchHeader('authorization', 'Bearer any')
              .matchHeader('forest-project-id', '2')
              .matchHeader('forest-environment-id', String(PRODUCTION_ID))
              .reply(200, ordersLayer),
        ],
        std: [
          {
            out: [
              'Semantic layer of orders in name2',
              '',
              'Collection',
              '  orders: Customer orders',
              '',
              'Fields',
              '  id: (no description)',
              '  status: Order state',
              '',
              'Actions',
              '  Refund: Refunds the order',
              '',
              'Workflows',
              `  ${WORKFLOW_ID} (KYC review): (no description)`,
            ].join('\n'),
          },
        ],
      }));
  });

  describe('when --json is given', () => {
    it("prints the server's response as-is", () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerGetCommand,
        commandArgs: ['-p', '2', '-c', 'orders', '--json'],
        api: [
          () => getEnvironmentListValid(),
          () => serverApi().get(`${COLLECTIONS_PATH}/orders`).reply(200, ordersLayer),
        ],
        std: [{ out: ordersLayer }],
      }));
  });

  describe('when the role reaches no action and no workflow', () => {
    it('says none is reachable with the role instead of an empty section', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerGetCommand,
        commandArgs: ['-p', '2', '-c', 'orders'],
        api: [
          () => getEnvironmentListValid(),
          () =>
            serverApi()
              .get(`${COLLECTIONS_PATH}/orders`)
              .reply(200, { ...ordersLayer, actions: {}, workflows: [] }),
        ],
        std: [
          {
            out: [
              'Actions',
              '  No action reachable with your role.',
              '',
              'Workflows',
              '  No workflow reachable with your role.',
            ].join('\n'),
          },
        ],
      }));
  });

  describe('when the collection is out of reach of the role', () => {
    it('gives the same answer as a missing collection and exits 1', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerGetCommand,
        commandArgs: ['-p', '2', '-c', 'cards'],
        api: [
          () => getEnvironmentListValid(),
          () =>
            serverApi()
              .get(`${COLLECTIONS_PATH}/cards`)
              .reply(404, { errors: [{ status: 404, detail: 'Collection not found' }] }),
        ],
        std: [
          {
            err: '× Collection "cards" not found in the production environment, or your role cannot reach it.',
          },
        ],
        exitCode: 1,
      }));
  });

  describe('when the user cannot read the semantic layer of the environment', () => {
    it('prints the API message and exits 1', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerGetCommand,
        commandArgs: ['-p', '2', '-c', 'orders'],
        api: [
          () => getEnvironmentListValid(),
          () =>
            serverApi()
              .get(`${COLLECTIONS_PATH}/orders`)
              .reply(403, { errors: [{ status: 403, detail: 'Forbidden' }] }),
        ],
        std: [{ err: '× Forbidden (HTTP 403)' }],
        exitCode: 1,
      }));
  });

  describe('when the session has expired', () => {
    it('asks to log in again and exits 10', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerGetCommand,
        commandArgs: ['-p', '2', '-c', 'orders'],
        api: [
          () => getEnvironmentListValid(),
          () => serverApi().get(`${COLLECTIONS_PATH}/orders`).reply(401),
        ],
        std: [{ err: "× Please use 'forest login' to sign in to your Forest account." }],
        exitCode: 10,
      }));
  });

  describe('when the collection name holds characters reserved in a URL', () => {
    it('keeps the name inside its own path segment', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerGetCommand,
        commandArgs: ['-p', '2', '-c', 'order items/a?b'],
        api: [
          () => getEnvironmentListValid(),
          () =>
            serverApi()
              .get(`${COLLECTIONS_PATH}/order%20items%2Fa%3Fb`)
              .reply(200, { ...ordersLayer, actions: {}, workflows: [] }),
        ],
        std: [{ out: 'Semantic layer of order items/a?b in name2' }],
      }));
  });

  describe.each(['', '.', '..'])('when the collection name is "%s"', collection => {
    it('calls no API and exits 1', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerGetCommand,
        commandArgs: ['-p', '2', '-c', collection],
        std: [{ err: '× A collection name cannot be empty, "." or "..".' }],
        exitCode: 1,
      }));
  });

  describe('when names and descriptions hold control characters or several lines', () => {
    const styledLayer = {
      collection: described('Customer\u001b[1m orders\nSecond line'),
      fields: { 'sta\rtus': described('Order state') },
      actions: {},
      workflows: [{ id: WORKFLOW_ID, name: 'KYC\nreview', description: neverDescribed }],
    };
    const styledApi = () => [
      () => getEnvironmentListValid(),
      () => serverApi().get(`${COLLECTIONS_PATH}/orders`).reply(200, styledLayer),
    ];

    it('shows them as text, and indents the lines after the first', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerGetCommand,
        commandArgs: ['-p', '2', '-c', 'orders'],
        api: styledApi(),
        std: [
          { out: '  orders: Customer\\u001b[1m orders\n    Second line\n' },
          { out: '  sta\\rtus: Order state' },
          { out: `  ${WORKFLOW_ID} (KYC\\nreview): (no description)` },
        ],
      }));

    it('shows the collection name as text in the title', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerGetCommand,
        commandArgs: ['-p', '2', '-c', 'or\tders'],
        api: [
          () => getEnvironmentListValid(),
          () => serverApi().get(`${COLLECTIONS_PATH}/or%09ders`).reply(200, styledLayer),
        ],
        std: [{ out: 'Semantic layer of or\\tders in ' }],
      }));

    it('shows the name of a missing collection as text and exits 1', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerGetCommand,
        commandArgs: ['-p', '2', '-c', 'or\tders'],
        api: [
          () => getEnvironmentListValid(),
          () =>
            serverApi()
              .get(`${COLLECTIONS_PATH}/or%09ders`)
              .reply(404, { errors: [{ status: 404, detail: 'Collection not found' }] }),
        ],
        std: [{ err: '× Collection "or\\tders" not found in the production environment' }],
        exitCode: 1,
      }));

    it('shows the project names of the list to choose from as text, and keeps one with no name', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerGetCommand,
        commandArgs: ['-c', 'orders'],
        api: [
          () =>
            serverApi()
              .get('/api/projects')
              .reply(200, {
                data: [
                  { type: 'projects', id: '1', attributes: { name: 'First\rproject' } },
                  { type: 'projects', id: '2', attributes: { name: 'Projet été' } },
                  { type: 'projects', id: '3', attributes: { name: null } },
                ],
              }),
          ...styledApi(),
        ],
        prompts: [
          {
            in: [
              {
                name: 'project',
                message: 'Select your project',
                type: 'list',
                choices: [
                  { name: 'First\\rproject', value: '1' },
                  { name: 'Projet été', value: '2' },
                  { name: '', value: '3' },
                ],
              },
            ],
            out: { project: '2' },
          },
        ],
        std: [{ out: 'Semantic layer of orders in name2' }],
      }));

    it('leaves them unchanged with --json', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerGetCommand,
        commandArgs: ['-p', '2', '-c', 'orders', '--json'],
        api: styledApi(),
        std: [{ out: styledLayer }],
      }));
  });
});
