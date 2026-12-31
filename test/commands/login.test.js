const jwt = require('jsonwebtoken');

const testCli = require('./test-cli-helper/test-cli');
const LoginCommand = require('../../src/commands/login');
const readStdin = require('../../src/utils/read-stdin').default;

const { loginValid, loginInvalid, loginInvalidOidc, loginValidOidc } = require('../fixtures/api');
const { testEnvWithoutSecret } = require('../fixtures/env');

jest.mock('../../src/utils/read-stdin', () => ({ __esModule: true, default: jest.fn() }));

const DEPRECATION = 'The "--password" option is deprecated.';
const NO_PIPED_PASSWORD =
  'No password piped on stdin. Example: printenv MY_PASSWORD | forest login -e you@example.com --password-stdin';

describe('login', () => {
  describe('with email in args', () => {
    describe('with bad token in args', () => {
      it('should display invalid token', () =>
        testCli({
          commandClass: LoginCommand,
          commandArgs: ['-e', 'smile@gmail.com', '-t', '__invalid_token__'],
          std: [{ err: '× Invalid token. Please enter your authentication token.' }],
          exitCode: 1,
        }));
    });
    describe('with valid token in args', () => {
      it('should login successful', () =>
        testCli({
          env: testEnvWithoutSecret,
          commandClass: LoginCommand,
          commandArgs: ['-e', 'smile@gmail.com', '-t', jwt.sign({}, 'key', { expiresIn: '1day' })],
          std: [{ out: '> Login successful' }],
        }));
    });

    describe('with a valid password in args', () => {
      it('should login successfully, print the deprecation warning and never the password', () =>
        testCli({
          commandClass: LoginCommand,
          commandArgs: ['-e', 'some@mail.com', '-P', 'valid_pwd'],
          env: testEnvWithoutSecret,
          api: () => loginValid(),
          std: [{ out: '> Login successful' }, { err: DEPRECATION }, { not: 'valid_pwd' }],
        }));

      it('should use it over FOREST_PASSWORD', () =>
        testCli({
          commandClass: LoginCommand,
          commandArgs: ['-e', 'some@mail.com', '-P', 'valid_pwd'],
          env: { ...testEnvWithoutSecret, FOREST_PASSWORD: 'another_pwd' },
          api: () => loginValid(),
          std: [{ out: '> Login successful' }, { err: DEPRECATION }],
        }));
    });

    describe('with the password in FOREST_PASSWORD', () => {
      it('should login successfully without a warning', () =>
        testCli({
          commandClass: LoginCommand,
          commandArgs: ['-e', 'some@mail.com'],
          env: { ...testEnvWithoutSecret, FOREST_PASSWORD: 'valid_pwd' },
          api: () => loginValid(),
          std: [{ out: '> Login successful' }],
        }));

      it('should open the browser when there is no email', () =>
        testCli({
          commandClass: LoginCommand,
          env: { ...testEnvWithoutSecret, FOREST_PASSWORD: 'valid_pwd' },
          api: () => loginValidOidc(),
          std: [
            {
              out: 'Click on "Log in" on the browser tab which opened automatically or open this link: http://app.localhost/device/check?code=ABCD\nYour confirmation code: USER-CODE',
            },
            { out: '> Login successful' },
          ],
        }));

      it('should stop with an error when it is empty', () =>
        testCli({
          commandClass: LoginCommand,
          commandArgs: ['-e', 'some@mail.com'],
          env: { ...testEnvWithoutSecret, FOREST_PASSWORD: '' },
          exitCode: 1,
          exitMessage:
            'The FOREST_PASSWORD variable is empty. Set it to your password, or remove it from your environment or .env file to sign in with the browser.',
        }));

      it('should name the token when both are empty', () =>
        testCli({
          commandClass: LoginCommand,
          commandArgs: ['-e', 'some@mail.com', '-t', ''],
          env: { ...testEnvWithoutSecret, FOREST_PASSWORD: '' },
          std: [{ err: '× The provided token is empty. Please provide a valid token.' }],
          exitCode: 1,
        }));

      it('should exit with an error when it is incorrect', () =>
        testCli({
          commandClass: LoginCommand,
          commandArgs: ['-e', 'some@mail.com'],
          env: { ...testEnvWithoutSecret, FOREST_PASSWORD: 'pwd' },
          api: () => loginInvalid(),
          std: [{ err: '× Incorrect email or password.' }],
          exitCode: 1,
        }));

      it('should use the token when there is one', () =>
        testCli({
          commandClass: LoginCommand,
          commandArgs: ['-e', 'some@mail.com', '-t', jwt.sign({}, 'key', { expiresIn: '1day' })],
          env: { ...testEnvWithoutSecret, FOREST_PASSWORD: 'valid_pwd' },
          std: [{ out: '> Login successful' }],
        }));
    });

    describe('with the password on stdin', () => {
      it.each(['valid_pwd', 'valid_pwd\n', 'valid_pwd\r\n'])(
        'should login successfully with %j and print no warning',
        async piped => {
          expect.hasAssertions();
          readStdin.mockResolvedValueOnce(piped);

          await testCli({
            commandClass: LoginCommand,
            commandArgs: ['-e', 'some@mail.com', '--password-stdin'],
            env: { ...testEnvWithoutSecret, FOREST_PASSWORD: 'another_pwd' },
            api: () => loginValid(),
            std: [{ out: '> Login successful' }],
          });
        },
      );

      it('should exit with an error when it is incorrect', async () => {
        expect.hasAssertions();
        readStdin.mockResolvedValueOnce('pwd');

        await testCli({
          commandClass: LoginCommand,
          commandArgs: ['-e', 'some@mail.com', '--password-stdin'],
          env: testEnvWithoutSecret,
          api: () => loginInvalid(),
          std: [{ err: '× Incorrect email or password.' }],
          exitCode: 1,
        });
      });

      it.each(['', '\n'])('should stop with an error when %j is piped', async piped => {
        expect.hasAssertions();
        readStdin.mockResolvedValueOnce(piped);

        await testCli({
          commandClass: LoginCommand,
          commandArgs: ['-e', 'some@mail.com', '--password-stdin'],
          env: testEnvWithoutSecret,
          exitCode: 1,
          exitMessage: NO_PIPED_PASSWORD,
        });
      });

      it('should stop with an error in a terminal, without waiting for input', async () => {
        expect.hasAssertions();
        readStdin.mockClear();

        await testCli({
          commandClass: LoginCommand,
          commandArgs: ['-e', 'some@mail.com', '--password-stdin'],
          env: testEnvWithoutSecret,
          // Runs once the helper has swapped in its mocked stdin, which is dropped after the test.
          additionnalStep: plan => {
            process.stdin.isTTY = true;
            return plan;
          },
          exitCode: 1,
          exitMessage: NO_PIPED_PASSWORD,
        });

        expect(readStdin).not.toHaveBeenCalled();
      });

      it.each([
        ['--password', ['-P', 'a-value'], [{ err: DEPRECATION }]],
        ['--token', ['-t', 'a-value'], []],
        ['an empty --password', ['-P', ''], [{ err: DEPRECATION }]],
        ['an empty --token', ['-t', ''], []],
      ])('should refuse %s at the same time, naming the options only', (name, args, warnings) =>
        testCli({
          commandClass: LoginCommand,
          commandArgs: ['-e', 'some@mail.com', ...args, '--password-stdin'],
          env: testEnvWithoutSecret,
          std: [...warnings, { not: 'a-value' }],
          exitCode: 2,
          exitMessage: '--password-stdin cannot be used with --password or --token.',
        }),
      );

      it('should refuse to run without an email', () =>
        testCli({
          commandClass: LoginCommand,
          commandArgs: ['--password-stdin'],
          env: testEnvWithoutSecret,
          std: [{ not: 'Login successful' }],
          exitCode: 2,
        }));
    });

    describe('with an invalid password in args', () => {
      it('should display incorrect password after the deprecation warning', () =>
        testCli({
          env: testEnvWithoutSecret,
          commandClass: LoginCommand,
          commandArgs: ['-e', 'some@mail.com', '-P', 'pwd'],
          api: () => loginInvalid(),
          std: [{ err: '× Incorrect email or password.' }, { err: DEPRECATION }],
          exitCode: 1,
        }));
    });
  });

  describe('with an empty email in args', () => {
    it.each([
      ['FOREST_PASSWORD', [], { FOREST_PASSWORD: 'valid_pwd' }],
      ['--password-stdin', ['--password-stdin'], {}],
      ['--token', ['-t', 'a-token'], {}],
      ['no password', [], {}],
    ])('should stop with an error with %s', (name, args, variables) =>
      testCli({
        commandClass: LoginCommand,
        commandArgs: ['-e', '', ...args],
        env: { ...testEnvWithoutSecret, ...variables },
        exitCode: 1,
        exitMessage:
          'The --email option is empty. Set it to your account email, or remove it to sign in with the browser.',
      }),
    );
  });

  describe('with the oidc authentication', () => {
    describe('with a successful oidc authentication', () => {
      it('should login successful', () =>
        testCli({
          env: testEnvWithoutSecret,
          commandClass: LoginCommand,
          api: () => loginValidOidc(),
          std: [
            {
              out: 'Click on "Log in" on the browser tab which opened automatically or open this link: http://app.localhost/device/check?code=ABCD\nYour confirmation code: USER-CODE',
            },
            { out: '> Login successful' },
          ],
        }));
    });

    describe('with an failed oidc authentication', () => {
      it('should display the error message', () =>
        testCli({
          env: testEnvWithoutSecret,
          commandClass: LoginCommand,
          api: () => loginInvalidOidc(),
          std: [
            {
              out: 'Click on "Log in" on the browser tab which opened automatically or open this link: http://app.localhost/device/check?code=ABCD\nYour confirmation code: USER-CODE',
            },
            { err: '× Error during the authentication: The authentication failed.' },
          ],
          exitCode: 1,
        }));
    });
  });
});
