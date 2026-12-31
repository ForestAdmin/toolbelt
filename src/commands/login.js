const { Flags } = require('@oclif/core');
const AbstractCommand = require('../abstract-command').default;
const readStdin = require('../utils/read-stdin').default;

class LoginCommand extends AbstractCommand {
  constructor(argv, config, plan) {
    super(argv, config, plan);
    const { assertPresent, authenticator, env, serverTrust } = this.context;
    assertPresent({ authenticator, env, serverTrust });
    this.authenticator = authenticator;
    this.env = env;
    this.serverTrust = serverTrust;
  }

  async run() {
    const { flags } = await this.parse(LoginCommand);
    // Not oclif's "exclusive", whose message repeats the values of the options.
    if (flags['password-stdin'] && (flags.password !== undefined || flags.token !== undefined)) {
      this.error('--password-stdin cannot be used with --password or --token.', { exit: 2 });
    }
    if (flags.email === '') {
      this.error(
        'The --email option is empty. Set it to your account email, or remove it to sign in with the browser.',
        { exit: 1 },
      );
    }
    await this.serverTrust.ensureTrusted();
    const password = await this.readPassword(flags);
    const { email, token } = flags;
    if (!(await this.authenticator.tryLogin({ email, password, token }))) this.exit(1);
  }

  async readPassword(flags) {
    if (flags['password-stdin']) return this.readPipedPassword();
    if (flags.password || flags.token !== undefined || !flags.email) return flags.password;
    if (this.env.FOREST_PASSWORD === '') {
      this.error(
        'The FOREST_PASSWORD variable is empty. Set it to your password, or remove it from your environment or .env file to sign in with the browser.',
        { exit: 1 },
      );
    }
    return this.env.FOREST_PASSWORD;
  }

  async readPipedPassword() {
    const hint = 'Example: printenv MY_PASSWORD | forest login -e you@example.com --password-stdin';
    const piped = process.stdin.isTTY ? '' : await readStdin(hint);
    const password = piped.replace(/\r?\n$/, '');
    if (!password) this.error(`No password piped on stdin. ${hint}`, { exit: 1 });
    return password;
  }
}

LoginCommand.description = 'Sign in with an existing account.';

LoginCommand.flags = {
  email: Flags.string({
    char: 'e',
    description: 'Your Forest Admin account email.',
  }),
  password: Flags.string({
    char: 'P',
    description:
      'Your Forest Admin account password (ignored if token is set). Prefer --password-stdin or the FOREST_PASSWORD variable.',
    deprecated: {
      message:
        'The "--password" option is deprecated. Pass the password with --password-stdin or the FOREST_PASSWORD variable.',
    },
  }),
  'password-stdin': Flags.boolean({
    description: 'Read your Forest Admin account password from stdin.',
    dependsOn: ['email'],
  }),
  token: Flags.string({
    char: 't',
    description: 'Your Forest Admin account token (replaces password).',
  }),
};

module.exports = LoginCommand;
