const fs = require('fs');
const os = require('os');
const path = require('path');
const testCli = require('../test-cli-helper/test-cli');
const RolesExportCommand = require('../../../src/commands/roles/export').default;
const {
  getEnvironmentListValid,
  getRolesValid,
  getRoleByIdValid,
  getRoleByIdNotFound,
  getTeamsValid,
  getPermissionLabelsValid,
  getPermissionLabelsError,
} = require('../../fixtures/api');
const { testEnvWithoutSecret } = require('../../fixtures/env');

describe('roles:export', () => {
  describe('with a valid environment name', () => {
    it('should print a wide CSV to stdout', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: RolesExportCommand,
        commandArgs: ['-p', '2', '-e', 'name1'],
        api: [
          () => getEnvironmentListValid(),
          () => getRolesValid(),
          () => getRoleByIdValid('3', 2),
          () => getRoleByIdValid('4', 2),
        ],
        std: [
          {
            out: 'role,enabled,orders:browse,orders:read,orders:add,orders:edit,orders:delete,orders:export,orders:Mark as shipped:trigger,orders:Mark as shipped:approvalRequired,orders:Mark as shipped:userApproval,orders:Mark as shipped:selfApproval,orders:Mark as shipped:hasConditions',
          },
          { out: 'Admin,true,true,true,false,false,false,true' },
        ],
        assertNoStdError: false,
      }));
  });

  describe('with an unknown environment name', () => {
    it('should error and list available environments', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: RolesExportCommand,
        commandArgs: ['-p', '2', '-e', 'nonexistent'],
        api: [() => getEnvironmentListValid()],
        std: [
          {
            err: '× Environment "nonexistent" not found in this project. Available: name1, name2, test.',
          },
        ],
        exitCode: 1,
      }));
  });

  describe('when one role cannot be fetched', () => {
    it('should skip it (HTTP 4xx) and still export the others', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: RolesExportCommand,
        commandArgs: ['-p', '2', '-e', 'name1'],
        api: [
          () => getEnvironmentListValid(),
          () => getRolesValid(),
          () => getRoleByIdValid('3', 2),
          () => getRoleByIdNotFound('4', 2),
        ],
        std: [
          { out: 'Admin,true,true,true,false,false,false,true' },
          { out: 'skipped (HTTP 404)' },
          { out: '1 of 2 role(s) could not be exported' },
        ],
        assertNoStdError: false,
      }));
  });

  describe('when no role can be fetched', () => {
    it('should error and exit 1 instead of reporting an empty success', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: RolesExportCommand,
        commandArgs: ['-p', '2', '-e', 'name1'],
        api: [
          () => getEnvironmentListValid(),
          () => getRolesValid(),
          () => getRoleByIdNotFound('3', 2),
          () => getRoleByIdNotFound('4', 2),
        ],
        std: [{ err: 'Could not fetch permissions for any of the 2 role(s).' }],
        exitCode: 1,
      }));
  });

  describe('with --team', () => {
    // Records what the command writes to stdout, wrapped once the CLI mocks are in place.
    const stdoutRecorder = () => {
      const written = [];
      const captureStdout = scope => {
        const original = process.stdout.write;
        process.stdout.write = (chunk, ...rest) => {
          written.push(String(chunk));
          return original.call(process.stdout, chunk, ...rest);
        };
        return scope;
      };
      return { written, captureStdout };
    };
    const HEADER =
      'role,enabled,orders:displayName,orders:browse,orders:read,orders:add,orders:edit,orders:delete,orders:export,orders:Mark as shipped:displayName,orders:Mark as shipped:trigger,orders:Mark as shipped:approvalRequired,orders:Mark as shipped:userApproval,orders:Mark as shipped:selfApproval,orders:Mark as shipped:hasConditions';
    const labels = {
      collections: [
        {
          name: 'orders',
          displayName: 'Commandes',
          actions: [{ name: 'Mark as shipped', displayName: 'Marquer expédiée' }],
        },
      ],
    };

    it('should add the display name columns from the team layout', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: RolesExportCommand,
        commandArgs: ['-p', '2', '-e', 'name1', '--team', 'Operations'],
        api: [
          () => getEnvironmentListValid(),
          () => getTeamsValid(),
          () => getRolesValid(),
          () => getRoleByIdValid('3', 2),
          () => getRoleByIdValid('4', 2),
          () => getPermissionLabelsValid(3, 7, labels),
        ],
        std: [
          { out: HEADER },
          { out: 'Admin,true,Commandes,true,true,false,false,false,true,Marquer expédiée,true' },
        ],
        assertNoStdError: false,
      }));

    it('should error and list the teams when the team is unknown, before any role fetch', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: RolesExportCommand,
        commandArgs: ['-p', '2', '-e', 'name1', '--team', 'nope'],
        api: [() => getEnvironmentListValid(), () => getTeamsValid()],
        std: [{ err: '× Team "nope" not found in this project. Available: Operations, Support.' }],
        exitCode: 1,
      }));

    it('should warn once and fall back to technical names when the team has no layout', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: RolesExportCommand,
        commandArgs: ['-p', '2', '-e', 'name1', '--team', 'Support'],
        api: [
          () => getEnvironmentListValid(),
          () => getTeamsValid(),
          () => getRolesValid(),
          () => getRoleByIdValid('3', 2),
          () => getRoleByIdValid('4', 2),
          () => getPermissionLabelsValid(3, 8, { collections: [] }),
        ],
        std: [
          { out: 'Admin,true,orders,true,true,false,false,false,true,Mark as shipped,true' },
          {
            err: 'Δ Team "Support" has no layout on environment "name1": display name columns hold technical names.',
          },
        ],
        assertNoStdError: false,
      }));

    it('should keep stdout to the CSV, warnings going to stderr', async () => {
      expect.hasAssertions();
      const { written, captureStdout } = stdoutRecorder();

      await testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: RolesExportCommand,
        commandArgs: ['-p', '2', '-e', 'name1', '--team', 'Support'],
        api: [
          () => captureStdout(getEnvironmentListValid()),
          () => getTeamsValid(),
          () => getRolesValid(),
          () => getRoleByIdValid('3', 2),
          () => getRoleByIdNotFound('4', 2),
          () => getPermissionLabelsValid(3, 8, { collections: [] }),
        ],
        std: [
          { out: 'Admin,true' },
          { err: 'skipped (HTTP 404)' },
          { err: 'has no layout on environment "name1"' },
        ],
        assertNoStdError: false,
      });

      expect(written.join('')).toMatch(/^role,enabled,[^\n]*\nAdmin,true,[^\n]*\n$/);
    });

    it('should tell a newer server is needed when the labels route is missing, before any role fetch', async () => {
      expect.hasAssertions();
      const { written, captureStdout } = stdoutRecorder();

      await testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: RolesExportCommand,
        commandArgs: ['-p', '2', '-e', 'name1', '--team', 'Operations'],
        api: [
          () => captureStdout(getEnvironmentListValid()),
          () => getTeamsValid(),
          () => getPermissionLabelsError(3, 7, 404, 'Not Found'),
        ],
        std: [
          {
            err: '× This Forest server cannot export team display names: --team needs a newer server.',
          },
        ],
        exitCode: 1,
      });

      expect(written.join('')).toBe('');
    });

    it('should show the server detail of a 404 that carries one', () =>
      testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: RolesExportCommand,
        commandArgs: ['-p', '2', '-e', 'name1', '--team', 'Operations'],
        api: [
          () => getEnvironmentListValid(),
          () => getTeamsValid(),
          () =>
            getPermissionLabelsError(3, 7, 404, { errors: [{ detail: 'Environment not found' }] }),
        ],
        std: [{ err: '× Environment not found' }],
        exitCode: 1,
      }));

    it('should report a forbidden labels read like any other forbidden call', async () => {
      expect.hasAssertions();
      const { written, captureStdout } = stdoutRecorder();

      await testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: RolesExportCommand,
        commandArgs: ['-p', '2', '-e', 'name1', '--team', 'Operations'],
        api: [
          () => captureStdout(getEnvironmentListValid()),
          () => getTeamsValid(),
          () => getPermissionLabelsError(3, 7, 403, { errors: [{ detail: 'Forbidden' }] }),
        ],
        std: [{ err: '× You do not have the right to execute this action on this project' }],
        exitCode: 2,
      });

      expect(written.join('')).toBe('');
    });

    it('should fail instead of blaming the team when the labels body has no collection list', async () => {
      expect.hasAssertions();
      const { written, captureStdout } = stdoutRecorder();

      await testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: RolesExportCommand,
        commandArgs: ['-p', '2', '-e', 'name1', '--team', 'Operations'],
        api: [
          () => captureStdout(getEnvironmentListValid()),
          () => getTeamsValid(),
          () => getPermissionLabelsValid(3, 7, {}),
        ],
        std: [
          { err: '× Unexpected response from the server while reading the team display names.' },
          { not: 'has no layout' },
        ],
        exitCode: 1,
      });

      expect(written.join('')).toBe('');
    });

    it.each([
      ['entries without a name', { collections: [{ label: 'Orders' }] }],
      ['a null entry', { collections: [null] }],
      ['a non-array actions', { collections: [{ name: 'orders', actions: 'x' }] }],
      ['a non-string displayName', { collections: [{ name: 'orders', displayName: 3 }] }],
    ])('should exit 1 before the CSV when the labels carry %s', async (_title, body) => {
      expect.hasAssertions();
      const { written, captureStdout } = stdoutRecorder();

      await testCli({
        env: testEnvWithoutSecret,
        token: 'any',
        commandClass: RolesExportCommand,
        commandArgs: ['-p', '2', '-e', 'name1', '--team', 'Operations'],
        api: [
          () => captureStdout(getEnvironmentListValid()),
          () => getTeamsValid(),
          () => getPermissionLabelsValid(3, 7, body),
        ],
        std: [
          { err: '× Unexpected response from the server while reading the team display names.' },
        ],
        exitCode: 1,
      });

      expect(written.join('')).toBe('');
    });

    describe('with --output', () => {
      it('should write the display name columns to the file and keep warnings on stdout', async () => {
        expect.hasAssertions();
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roles-export-'));
        const file = path.join(dir, 'roles.csv');

        try {
          await testCli({
            env: testEnvWithoutSecret,
            token: 'any',
            commandClass: RolesExportCommand,
            commandArgs: ['-p', '2', '-e', 'name1', '--team', 'Support', '-o', file],
            api: [
              () => getEnvironmentListValid(),
              () => getTeamsValid(),
              () => getPermissionLabelsValid(3, 8, { collections: [] }),
              () => getRolesValid(),
              () => getRoleByIdValid('3', 2),
              () => getRoleByIdNotFound('4', 2),
            ],
            std: [
              { out: 'skipped (HTTP 404)' },
              { out: 'has no layout on environment "name1"' },
              { not: 'role,enabled' },
              { err: `Exported 1 role(s) to ${file}.` },
            ],
            assertNoStdError: false,
          });

          const [header, row] = fs.readFileSync(file, 'utf8').trim().split('\n');
          expect(header).toBe(HEADER);
          expect(row).toMatch(
            /^Admin,true,orders,true,true,false,false,false,true,Mark as shipped,/,
          );
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });
    });
  });
});
