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
    await this.serverTrust.ensureTrusted();
    const password = flags['password-stdin']
      ? await this.readPipedPassword()
      : flags.password || this.env.FOREST_PASSWORD;
    await this.authenticator.tryLogin({ email: flags.email, password, token: flags.token });
  }

  async readPipedPassword() {
    const hint = 'Example: printenv MY_PASSWORD | forest login -e you@example.com --password-stdin';
    const piped = process.stdin.isTTY ? '' : await readStdin(hint);
    const password = piped.replace(/\r?\n$/, '');
    if (!password) {
      this.logger.error(`No password piped on stdin. ${hint}`);
      this.exit(1);
    }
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
    exclusive: ['password', 'token'],
  }),
  token: Flags.string({
    char: 't',
    description: 'Your Forest Admin account token (replaces password).',
  }),
};

module.exports = LoginCommand;
