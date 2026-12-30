const nock = require('nock');

const testCli = require('../test-cli-helper/test-cli');
const SemanticLayerPatchCommand = require('../../../src/commands/semantic-layer/patch').default;
const { getEnvironmentListValid } = require('../../fixtures/api');
const { testEnvWithoutSecret } = require('../../fixtures/env');

jest.mock('../../../src/utils/read-stdin', () => ({
  __esModule: true,
  default: jest.fn().mockResolvedValue('Order state from stdin\n'),
}));

const PRODUCTION_ID = 4;
const DESCRIPTIONS_PATH = `/api/environments/${PRODUCTION_ID}/semantic-layer/descriptions`;

const WORKFLOW_ID = '0b7f1e8e-5d1c-4a5e-9a39-3f2f1f0c2a11';
const elementNotFound = { errors: [{ status: 404, detail: 'Element not found' }] };

const editor = { id: 7, firstName: 'Ada', lastName: 'Editor', isServiceAccount: false };
const serviceAccount = { id: 8, firstName: 'Bot', lastName: 'Account', isServiceAccount: true };

const described = (text, versionId, author = editor) => ({
  hasVersion: true,
  text,
  versionId,
  origin: 'cli',
  author,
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

const serverApi = () => nock('http://localhost:3001');

describe('semantic-layer:patch', () => {
  describe('when an editor describes a field', () => {
    it('writes the text from the current version with origin cli and prints before and after', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--collection', 'orders', '--field', 'status', 'Order state'],
        api: [
          () => getEnvironmentListValid(),
          () =>
            serverApi()
              .get(`${DESCRIPTIONS_PATH}/collections/orders/fields/status`)
              .matchHeader('authorization', 'Bearer any')
              .matchHeader('forest-project-id', '2')
              .matchHeader('forest-environment-id', String(PRODUCTION_ID))
              .reply(200, described('Old state', 12)),
          () =>
            serverApi()
              .put(`${DESCRIPTIONS_PATH}/collections/orders/fields/status`, {
                baseVersionId: 12,
                text: 'Order state',
                origin: 'cli',
              })
              .matchHeader('authorization', 'Bearer any')
              .reply(200, described('Order state', 13)),
        ],
        std: [
          { out: 'Field "status" of collection "orders" described in name2.' },
          { out: 'Before: Old state' },
          { out: 'After:  Order state' },
        ],
      }));
  });

  describe('when a service account with the Editor level writes a first description', () => {
    it('sends no base version and prints the stored result as JSON', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--collection', 'orders', '--json', 'Customer orders'],
        api: [
          () => getEnvironmentListValid(),
          () =>
            serverApi().get(`${DESCRIPTIONS_PATH}/collections/orders`).reply(200, neverDescribed),
          () =>
            serverApi()
              .put(`${DESCRIPTIONS_PATH}/collections/orders`, {
                baseVersionId: null,
                text: 'Customer orders',
                origin: 'cli',
              })
              .reply(200, described('Customer orders', 1, serviceAccount)),
        ],
        std: [
          {
            out: {
              element: { type: 'collection', collection: 'orders', name: 'orders' },
              before: neverDescribed,
              after: described('Customer orders', 1, serviceAccount),
            },
          },
        ],
      }));
  });

  describe('when the text is read from stdin', () => {
    it('stores the piped text', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--collection', 'orders', '--action', 'Refund', '-'],
        api: [
          () => getEnvironmentListValid(),
          () =>
            serverApi()
              .get(`${DESCRIPTIONS_PATH}/collections/orders/actions/Refund`)
              .reply(200, neverDescribed),
          () =>
            serverApi()
              .put(`${DESCRIPTIONS_PATH}/collections/orders/actions/Refund`, {
                baseVersionId: null,
                text: 'Order state from stdin',
                origin: 'cli',
              })
              .reply(200, described('Order state from stdin', 1)),
        ],
        std: [{ out: 'After:  Order state from stdin' }],
      }));
  });

  describe('when the element targets a workflow', () => {
    it('writes the workflow description', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--workflow', WORKFLOW_ID, 'Refund approval'],
        api: [
          () => getEnvironmentListValid(),
          () =>
            serverApi()
              .get(`${DESCRIPTIONS_PATH}/workflows/${WORKFLOW_ID}`)
              .reply(200, neverDescribed),
          () =>
            serverApi()
              .put(`${DESCRIPTIONS_PATH}/workflows/${WORKFLOW_ID}`)
              .reply(200, described('Refund approval', 1)),
        ],
        std: [{ out: 'After:  Refund approval' }],
      }));
  });

  describe.each([
    [
      'the field does not exist in production',
      ['--collection', 'orders', '--field', 'unknown'],
      'collections/orders/fields/unknown',
      'Field "unknown" of collection "orders"',
    ],
    [
      'the collection is missing or hidden from the role',
      ['--collection', 'invoices'],
      'collections/invoices',
      'Collection "invoices"',
    ],
    [
      'the workflow was deleted',
      ['--workflow', WORKFLOW_ID],
      `workflows/${WORKFLOW_ID}`,
      `Workflow "${WORKFLOW_ID}"`,
    ],
    [
      'the action is missing from the collection',
      ['--collection', 'orders', '--action', 'Archive'],
      'collections/orders/actions/Archive',
      'Action "Archive" of collection "orders"',
    ],
    [
      'the name of a missing collection holds a control character',
      ['--collection', 'or\tders'],
      'collections/or%09ders',
      'Collection "or\\tders"',
    ],
  ])('when %s', (_case, elementArgs, elementPath, label) => {
    it('writes nothing, names the element and exits 1', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', ...elementArgs, 'Text'],
        api: [
          () => getEnvironmentListValid(),
          () => serverApi().get(`${DESCRIPTIONS_PATH}/${elementPath}`).reply(404, elementNotFound),
        ],
        std: [
          {
            err: `× ${label} not found in the production environment, or your role cannot reach it.`,
          },
        ],
        exitCode: 1,
      }));
  });

  describe('when the collection is removed between the read and the write', () => {
    it('reports it as not found and exits 1', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--collection', 'orders', 'Text'],
        api: [
          () => getEnvironmentListValid(),
          () =>
            serverApi()
              .get(`${DESCRIPTIONS_PATH}/collections/orders`)
              .reply(200, described('Old', 12)),
          () =>
            serverApi().put(`${DESCRIPTIONS_PATH}/collections/orders`).reply(404, elementNotFound),
        ],
        std: [
          {
            err: '× Collection "orders" not found in the production environment, or your role cannot reach it.',
          },
        ],
        exitCode: 1,
      }));
  });

  describe('when the user cannot read the semantic layer of the environment', () => {
    it('writes nothing, prints the API message and exits 1', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--collection', 'orders', 'Text'],
        api: [
          () => getEnvironmentListValid(),
          () =>
            serverApi()
              .get(`${DESCRIPTIONS_PATH}/collections/orders`)
              .reply(403, { errors: [{ status: 403, detail: 'Forbidden' }] }),
        ],
        std: [{ err: '× Forbidden (HTTP 403)' }],
        exitCode: 1,
      }));
  });

  describe('when the user is not a member of the project', () => {
    it('calls no description API and exits 2', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--collection', 'orders', 'Text'],
        api: [() => serverApi().get('/api/projects/2/environments').reply(403)],
        std: [{ err: '× You do not have the right to execute this action on this project' }],
        exitCode: 2,
      }));
  });

  describe('when the session has expired', () => {
    it('asks to log in again and exits 10', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--collection', 'orders', 'Text'],
        api: [
          () => getEnvironmentListValid(),
          () => serverApi().get(`${DESCRIPTIONS_PATH}/collections/orders`).reply(401),
        ],
        std: [{ err: "× Please use 'forest login' to sign in to your Forest account." }],
        exitCode: 10,
      }));
  });

  describe('when the server fails', () => {
    it('prints the API message and exits 1', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--collection', 'orders', 'Text'],
        api: [
          () => getEnvironmentListValid(),
          () =>
            serverApi()
              .get(`${DESCRIPTIONS_PATH}/collections/orders`)
              .reply(500, { errors: [{ status: 500, detail: 'Internal server error' }] }),
        ],
        std: [{ err: '× Internal server error (HTTP 500)' }],
        exitCode: 1,
      }));
  });

  describe('when a gateway answers with an error page', () => {
    it('prints the page text with the status and exits 1', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--collection', 'orders', 'Text'],
        api: [
          () => getEnvironmentListValid(),
          () =>
            serverApi()
              .get(`${DESCRIPTIONS_PATH}/collections/orders`)
              .reply(502, 'Bad Gateway', { 'Content-Type': 'text/plain' }),
        ],
        std: [{ err: '× Bad Gateway (HTTP 502)' }],
        exitCode: 1,
      }));
  });

  describe('when a name holds characters reserved in a URL', () => {
    it('keeps each name inside its own path segment', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--collection', 'order items', '--field', 'a/b?c', 'Text'],
        api: [
          () => getEnvironmentListValid(),
          () =>
            serverApi()
              .get(`${DESCRIPTIONS_PATH}/collections/order%20items/fields/a%2Fb%3Fc`)
              .reply(200, neverDescribed),
          () =>
            serverApi()
              .put(`${DESCRIPTIONS_PATH}/collections/order%20items/fields/a%2Fb%3Fc`)
              .reply(200, described('Text', 1)),
        ],
        std: [{ out: 'After:  Text' }],
      }));
  });

  describe('when the user is below the Editor level', () => {
    it('writes nothing, prints the API message and exits 1', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--collection', 'orders', 'Text'],
        api: [
          () => getEnvironmentListValid(),
          () =>
            serverApi().get(`${DESCRIPTIONS_PATH}/collections/orders`).reply(200, neverDescribed),
          () =>
            serverApi()
              .put(`${DESCRIPTIONS_PATH}/collections/orders`)
              .reply(403, { errors: [{ status: 403, detail: 'Forbidden' }] }),
        ],
        std: [{ err: '× Forbidden (HTTP 403)' }],
        exitCode: 1,
      }));
  });

  describe('when someone wrote in between', () => {
    it('reports the conflict and exits 1', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--collection', 'orders', 'Text'],
        api: [
          () => getEnvironmentListValid(),
          () =>
            serverApi()
              .get(`${DESCRIPTIONS_PATH}/collections/orders`)
              .reply(200, described('Old', 12)),
          () =>
            serverApi()
              .put(`${DESCRIPTIONS_PATH}/collections/orders`)
              .reply(409, {
                errors: [
                  {
                    status: 409,
                    detail: 'The description changed since the version this write was based on',
                  },
                ],
              }),
        ],
        std: [
          {
            err: '× The description changed since the version this write was based on (HTTP 409). Run the command again to write over the new version.',
          },
        ],
        exitCode: 1,
      }));
  });

  describe('when the text is over 2,000 characters', () => {
    it('prints the API message and exits 1', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--collection', 'orders', 'x'.repeat(2001)],
        api: [
          () => getEnvironmentListValid(),
          () =>
            serverApi().get(`${DESCRIPTIONS_PATH}/collections/orders`).reply(200, neverDescribed),
          () =>
            serverApi()
              .put(`${DESCRIPTIONS_PATH}/collections/orders`)
              .reply(422, {
                errors: [{ status: 422, detail: 'A description holds at most 2000 characters' }],
              }),
        ],
        std: [{ err: '× A description holds at most 2000 characters (HTTP 422)' }],
        exitCode: 1,
      }));
  });

  describe('when the text is empty', () => {
    it('calls no API and exits 1', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--collection', 'orders', '   '],
        std: [{ err: '× The description text is empty.' }],
        exitCode: 1,
      }));
  });

  describe('when the project has no production environment', () => {
    it('calls no description API and exits 1', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--collection', 'orders', 'Text'],
        api: [
          () =>
            serverApi()
              .get('/api/projects/2/environments')
              .reply(200, {
                data: [
                  {
                    type: 'environments',
                    id: '3',
                    attributes: { name: 'dev', type: 'development' },
                  },
                ],
              }),
        ],
        std: [
          { err: '× Project #2 has no production environment: the semantic layer lives there.' },
        ],
        exitCode: 1,
      }));
  });

  describe('when the element flags are invalid', () => {
    it.each([
      ['no element', ['Text']],
      ['both a collection and a workflow', ['-c', 'orders', '--workflow', 'w1', 'Text']],
      ['a field without a collection', ['--field', 'status', 'Text']],
      ['an action without a collection', ['--action', 'Refund', 'Text']],
      [
        'both a field and an action',
        ['-c', 'orders', '--field', 'status', '--action', 'Refund', 'Text'],
      ],
      ['no text', ['-c', 'orders']],
    ])('refuses %s without calling the API and exits 2', (_, args) =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', ...args],
        api: [],
        exitCode: 2,
        assertNoStdError: false,
      }),
    );
  });

  describe('when "-" is given but nothing is piped', () => {
    it('calls no API and exits 1', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--collection', 'orders', '-'],
        // Runs once the helper has swapped in its mocked stdin, which is dropped after the test.
        additionnalStep: plan => {
          process.stdin.isTTY = true;
          return plan;
        },
        std: [{ err: '× No text piped on stdin.' }],
        exitCode: 1,
      }));
  });

  describe('when "-" is given without a project id', () => {
    it('refuses to prompt for a project, calls no API and exits 1', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['--collection', 'orders', '-'],
        std: [{ err: '× Reading the text from stdin disables the project prompt: pass -p.' }],
        exitCode: 1,
      }));
  });

  describe('when an element name is empty or a dot segment', () => {
    it.each([
      ['an empty field', ['--collection', 'orders', '--field', '']],
      ['an empty action', ['--collection', 'orders', '--action', '']],
      ['a field named ".."', ['--collection', 'orders', '--field', '..']],
      ['an action named "."', ['--collection', 'orders', '--action', '.']],
      ['a collection named ".."', ['--collection', '..']],
      ['a workflow named ".."', ['--workflow', '..']],
    ])('refuses %s without calling the API and exits 1', (_, elementArgs) =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', ...elementArgs, 'Text'],
        std: [{ err: '× An element name cannot be empty, "." or "..".' }],
        exitCode: 1,
      }),
    );
  });

  describe('when the workflow is not given by its UUID', () => {
    it('points to semantic-layer:get without calling the API and exits 1', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--workflow', '42', 'Text'],
        std: [
          { err: '× The workflow must be given by its UUID, as listed by semantic-layer:get.' },
        ],
        exitCode: 1,
      }));
  });

  describe('when the project does not exist', () => {
    it('names the project, calls no description API and exits 1', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--collection', 'orders', 'Text'],
        api: [() => serverApi().get('/api/projects/2/environments').reply(404)],
        std: [{ err: '× Project #2 not found, or you are not a member of it.' }],
        exitCode: 1,
      }));
  });

  describe('when the server is unreachable while listing environments', () => {
    it('prints the status and exits 1', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--collection', 'orders', 'Text'],
        api: [
          () =>
            serverApi()
              .get('/api/projects/2/environments')
              .reply(502, 'Bad Gateway', { 'Content-Type': 'text/plain' }),
        ],
        std: [{ err: '× Bad Gateway (HTTP 502)' }],
        exitCode: 1,
      }));
  });

  describe('when the descriptions hold control characters or several lines', () => {
    it('sends the text unchanged, shows both as text and aligns the lines after the first', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--collection', 'orders', 'New\u001b[1m text\nSecond line'],
        api: [
          () => getEnvironmentListValid(),
          () =>
            serverApi()
              .get(`${DESCRIPTIONS_PATH}/collections/orders`)
              .reply(200, described('Old\r text', 12)),
          () =>
            serverApi()
              .put(`${DESCRIPTIONS_PATH}/collections/orders`, {
                baseVersionId: 12,
                text: 'New\u001b[1m text\nSecond line',
                origin: 'cli',
              })
              .reply(200, described('New\u001b[1m text\nSecond line', 13)),
        ],
        std: [
          { out: 'Before: Old\\r text\nAfter:  New\\u001b[1m text\n        Second line' },
          { not: '\r' },
        ],
      }));
  });

  describe('when the name of the described collection holds a control character', () => {
    it('shows it as text', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--collection', 'or\tders', 'Text'],
        api: [
          () => getEnvironmentListValid(),
          () =>
            serverApi()
              .get(`${DESCRIPTIONS_PATH}/collections/or%09ders`)
              .reply(200, described('Old', 12)),
          () =>
            serverApi()
              .put(`${DESCRIPTIONS_PATH}/collections/or%09ders`)
              .reply(200, described('Text', 13)),
        ],
        std: [{ out: '√ Collection "or\\tders" described in ' }],
      }));
  });

  describe('when an API message holds control characters', () => {
    it('shows them as text and exits 1', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: SemanticLayerPatchCommand,
        commandArgs: ['-p', '2', '--collection', 'orders', 'Text'],
        api: [
          () => getEnvironmentListValid(),
          () =>
            serverApi()
              .get(`${DESCRIPTIONS_PATH}/collections/orders`)
              .reply(502, 'Bad\r\nGateway', { 'Content-Type': 'text/plain' }),
        ],
        std: [{ err: '× Bad\\r\\nGateway (HTTP 502)' }],
        exitCode: 1,
      }));
  });
});
