const AbstractCommand = require('../abstract-command').default;

class LogoutCommand extends AbstractCommand {
  constructor(argv, config, plan) {
    super(argv, config, plan);
    const { assertPresent, authenticator, serverTrust } = this.context;
    assertPresent({ authenticator, serverTrust });
    this.authenticator = authenticator;
    this.serverTrust = serverTrust;
  }

  async run() {
    await this.serverTrust.ensureTrusted();
    await this.authenticator.logout({ log: true });
  }
}

LogoutCommand.description = 'Sign out of your account.';

module.exports = LogoutCommand;
