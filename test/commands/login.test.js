const jwt = require('jsonwebtoken');

const testCli = require('./test-cli-helper/test-cli');
const LoginCommand = require('../../src/commands/login');
const readStdin = require('../../src/utils/read-stdin').default;

const { loginValid, loginInvalid, loginInvalidOidc, loginValidOidc } = require('../fixtures/api');
const { testEnvWithoutSecret } = require('../fixtures/env');

jest.mock('../../src/utils/read-stdin', () => ({ __esModule: true, default: jest.fn() }));

const DEPRECATION = 'The "--password" option is deprecated.';

describe('login', () => {
  describe('with email in args', () => {
    describe('with bad token in args', () => {
      it('should display invalid token', () =>
        testCli({
          commandClass: LoginCommand,
          commandArgs: ['-e', 'smile@gmail.com', '-t', '__invalid_token__'],
          std: [{ err: '× Invalid token. Please enter your authentication token.' }],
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
      it('should login successfully', () =>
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

      it.each(['', '\n'])('should stop with an error when %j is piped', async piped => {
        expect.hasAssertions();
        readStdin.mockResolvedValueOnce(piped);

        await testCli({
          commandClass: LoginCommand,
          commandArgs: ['-e', 'some@mail.com', '--password-stdin'],
          env: testEnvWithoutSecret,
          std: [{ err: '× No password piped on stdin.' }],
          exitCode: 1,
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
          std: [{ err: '× No password piped on stdin.' }],
          exitCode: 1,
        });

        expect(readStdin).not.toHaveBeenCalled();
      });

      it.each([
        ['--password', ['-e', 'some@mail.com', '-P', 'pwd']],
        ['--token', ['-e', 'some@mail.com', '-t', 'a-token']],
      ])('should refuse %s at the same time', (name, args) =>
        testCli({
          commandClass: LoginCommand,
          commandArgs: [...args, '--password-stdin'],
          env: testEnvWithoutSecret,
          std: [{ not: 'Login successful' }],
          exitCode: 2,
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
      it('should display incorrect password', () =>
        testCli({
          env: testEnvWithoutSecret,
          commandClass: LoginCommand,
          commandArgs: ['-e', 'some@mail.com', '-P', 'pwd'],
          api: () => loginInvalid(),
          std: [{ err: '× Incorrect email or password.' }, { err: DEPRECATION }],
        }));
    });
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
        }));
    });
  });
});
