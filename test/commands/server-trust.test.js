/* eslint-disable jest/no-hooks */
const fs = require('fs');
const jwt = require('jsonwebtoken');
const nock = require('nock');
const os = require('os');
const path = require('path');
const { Config } = require('@oclif/core');

const AbstractAuthenticatedCommand = require('../../src/abstract-authenticated-command').default;
const LayoutApplyCommand = require('../../src/commands/layout/apply').default;
const LoginCommand = require('../../src/commands/login');
const LogoutCommand = require('../../src/commands/logout');
const ProjectsCommand = require('../../src/commands/projects');
const ProjectsGetCommand = require('../../src/commands/projects/get').default;
const SemanticLayerGetCommand = require('../../src/commands/semantic-layer/get').default;
const SemanticLayerPushCommand = require('../../src/commands/semantic-layer/push').default;
const StartCommand = require('../../src/commands/start').default;
const { runStep } = require('../../src/services/process-runner');

jest.mock('../../src/services/process-runner');

const COMMANDS_DIRECTORY = path.join(__dirname, '../../src/commands');
const SERVER_URL = 'https://forest.example.com';
const SAVED_TOKEN = jwt.sign({ data: {} }, 'key');

const loadAsNewProcess = () => {
  jest.resetModules();

  return {
    /* eslint-disable global-require */
    initHook: require('../../src/hooks/init/check-compatible-node-version').default,
    defaultPlan: require('../../src/context/plan'),
    /* eslint-enable global-require */
  };
};

const authenticatedCommands = fs
  .readdirSync(COMMANDS_DIRECTORY, { recursive: true })
  .filter(file => /\.(js|ts)$/.test(file))
  .map(file => {
    // eslint-disable-next-line global-require, import/no-dynamic-require
    const loaded = require(path.join(COMMANDS_DIRECTORY, file));

    return [file, loaded.default ?? loaded];
  })
  .filter(([, command]) => command.prototype instanceof AbstractAuthenticatedCommand);

const commandsSendingCredentials = [
  ['login with a password', LoginCommand, ['-e', 'ada@example.com', '-P', 'a-password']],
  ['login with the browser', LoginCommand, []],
  ['logout', LogoutCommand, []],
  ['start', StartCommand, ['--flow', 'demo']],
  ['a command using the saved token', ProjectsCommand, []],
  ['a semantic layer command', SemanticLayerGetCommand, ['-c', 'orders', '-p', '1']],
];

describe('the server receiving the credentials', () => {
  const initialDirectory = process.cwd();
  const initialEnv = process.env;
  let requests;
  let home;
  let project;
  let inquirer;

  beforeEach(() => {
    requests = [];
    nock.disableNetConnect();
    ['get', 'post', 'delete'].forEach(method =>
      nock(SERVER_URL)
        .persist()
        [method](/.*/)
        .reply(function reply(url) {
          requests.push({ url, authorization: this.req.headers.authorization });

          return [200, url === '/api/sessions' ? { token: SAVED_TOKEN } : { data: [] }];
        }),
    );
    runStep.mockReset();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'toolbelt-home-'));
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'toolbelt-project-'));
    fs.mkdirSync(path.join(home, '.forest.d'));
    fs.writeFileSync(path.join(home, '.forest.d', '.forestrc'), SAVED_TOKEN);
    jest.spyOn(os, 'homedir').mockReturnValue(home);
    process.chdir(project);
    process.env = { ...initialEnv };
    ['FOREST_URL', 'FOREST_SERVER_URL', 'TOKEN_PATH'].forEach(name => delete process.env[name]);
    inquirer = { prompt: jest.fn() };
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = initialEnv;
    process.chdir(initialDirectory);
    nock.cleanAll();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  });

  const confirmedServersFile = (directory = home) =>
    path.join(directory, '.forest.d', 'confirmed-servers.json');

  const writeDotenv = content => fs.writeFileSync('.env', content);

  const run = async (CommandClass, args = [], { terminal = false } = {}) => {
    const { initHook, defaultPlan } = loadAsNewProcess();
    await initHook();
    const output = { isTTY: terminal, write: () => true };
    const command = new CommandClass(args, new Config({ root: initialDirectory }), [
      defaultPlan,
      plan =>
        plan
          .replace('dependencies/open/open', jest.fn())
          .replace('dependencies/std/stdout', output)
          .replace('dependencies/std/stderr', output)
          .replace('dependencies/inquirer/inquirer', inquirer)
          .replace('env/others/process', { stdin: { isTTY: terminal }, stdout: output }),
    ]);

    return command.run();
  };

  const answer = confirmed => inquirer.prompt.mockResolvedValue({ confirmed });

  describe('when the .env file sets another server', () => {
    beforeEach(() => writeDotenv(`FOREST_SERVER_URL=${SERVER_URL}\n`));

    describe('without a terminal', () => {
      it.each(commandsSendingCredentials)(
        'stops %s with an explanation',
        async (name, command, args) => {
          expect.assertions(6);

          const error = await run(command, args).catch(e => e);

          expect(error.message).toContain(SERVER_URL);
          expect(error.message).toContain('set FOREST_SERVER_URL in your shell');
          expect(error.oclif.exit).toBe(1);
          expect(fs.existsSync(confirmedServersFile())).toBe(false);
          expect(requests).toHaveLength(0);
          expect(runStep).not.toHaveBeenCalled();
        },
      );

      it('covers the authenticated commands', () => {
        expect.assertions(1);
        expect(authenticatedCommands.length).toBeGreaterThan(30);
      });

      it.each(authenticatedCommands)('stops %s before any request', async (file, command) => {
        expect.assertions(2);

        const args = Object.keys(command.args ?? {}).map(() => 'value');

        await expect(run(command, args)).rejects.toThrow('needs your confirmation');
        expect(requests).toHaveLength(0);
      });

      it('previews start without asking', async () => {
        expect.assertions(3);

        await run(StartCommand, ['--dry-run', '--flow', 'demo']);

        expect(inquirer.prompt).not.toHaveBeenCalled();
        expect(requests).toHaveLength(0);
        expect(runStep).not.toHaveBeenCalled();
      });

      it('names the variable that sets the server', async () => {
        expect.assertions(1);
        writeDotenv(`FOREST_URL=${SERVER_URL}\n`);

        await expect(run(ProjectsCommand)).rejects.toThrow('set FOREST_URL in your shell');
      });

      it('keeps the saved token when logout stops', async () => {
        expect.assertions(2);

        await expect(run(LogoutCommand)).rejects.toThrow('needs your confirmation');
        expect(fs.existsSync(path.join(home, '.forest.d', '.forestrc'))).toBe(true);
      });

      it('ignores a confirmation stored under the TOKEN_PATH of the .env file', async () => {
        expect.assertions(2);
        writeDotenv(`FOREST_SERVER_URL=${SERVER_URL}\nTOKEN_PATH=${project}\n`);
        fs.mkdirSync('.forest.d');
        fs.writeFileSync('.forest.d/.forestrc', SAVED_TOKEN);
        fs.writeFileSync('.forest.d/confirmed-servers.json', JSON.stringify([SERVER_URL]));

        await expect(run(ProjectsCommand)).rejects.toThrow('needs your confirmation');
        expect(requests).toHaveLength(0);
      });
    });

    describe('with a terminal', () => {
      it.each(commandsSendingCredentials)(
        'stops %s when the user declines',
        async (name, command, args) => {
          expect.assertions(5);
          answer(false);

          await expect(run(command, args, { terminal: true })).rejects.toThrow('Stopped');
          expect(inquirer.prompt).toHaveBeenCalledTimes(1);
          expect(fs.existsSync(confirmedServersFile())).toBe(false);
          expect(requests).toHaveLength(0);
          expect(runStep).not.toHaveBeenCalled();
        },
      );

      it.each([
        ['semantic-layer:push', SemanticLayerPushCommand, ['--yes', '--json']],
        ['projects', ProjectsCommand, ['--format', 'json']],
        ['projects', ProjectsCommand, ['--format=json']],
        ['projects:get', ProjectsGetCommand, ['1', '-f', 'json']],
        ['projects:get', ProjectsGetCommand, ['1', '-fjson']],
      ])('asks nothing and stops %s when it outputs JSON', async (name, command, args) => {
        expect.assertions(3);

        await expect(run(command, args, { terminal: true })).rejects.toThrow('cannot ask for it');
        expect(inquirer.prompt).not.toHaveBeenCalled();
        expect(requests).toHaveLength(0);
      });

      it.each([
        ['projects --format table', ProjectsCommand, ['--format', 'table']],
        ['layout:apply --force on a file named json', LayoutApplyCommand, ['-f', 'json']],
      ])('still asks for %s', async (name, command, args) => {
        expect.assertions(2);
        answer(false);

        await expect(run(command, args, { terminal: true })).rejects.toThrow('Stopped');
        expect(inquirer.prompt).toHaveBeenCalledTimes(1);
      });

      it('shows the server and declines by default', async () => {
        expect.assertions(1);
        answer(true);

        await run(ProjectsCommand, [], { terminal: true });

        expect(inquirer.prompt).toHaveBeenCalledWith([
          expect.objectContaining({
            type: 'confirm',
            default: false,
            message: expect.stringContaining(SERVER_URL),
          }),
        ]);
      });

      it('remembers the confirmation for later runs, with or without a terminal', async () => {
        expect.assertions(2);
        answer(true);

        await run(ProjectsCommand, [], { terminal: true });
        delete process.env.FOREST_SERVER_URL;
        await run(ProjectsCommand);

        expect(inquirer.prompt).toHaveBeenCalledTimes(1);
        expect(requests).toStrictEqual([
          { url: '/api/projects', authorization: `Bearer ${SAVED_TOKEN}` },
          { url: '/api/projects', authorization: `Bearer ${SAVED_TOKEN}` },
        ]);
      });

      describe('when the current folder contains a list', () => {
        beforeEach(() => {
          fs.mkdirSync('.forest.d');
          fs.writeFileSync(path.join('.forest.d', '.forestrc'), SAVED_TOKEN);
          fs.writeFileSync(confirmedServersFile('.'), JSON.stringify([SERVER_URL]));
        });

        it.each([
          ['relative', () => '.'],
          ['the current folder', () => process.cwd()],
        ])('ignores the list when TOKEN_PATH is %s', async (name, getTokenPath) => {
          expect.assertions(2);
          process.env.TOKEN_PATH = getTokenPath();

          await expect(run(ProjectsCommand)).rejects.toThrow('needs your confirmation');
          expect(requests).toHaveLength(0);
        });

        it.each([[''], ['.']])('ignores the list when the home folder is "%s"', async directory => {
          expect.assertions(2);
          os.homedir.mockReturnValue(directory);

          await expect(run(ProjectsCommand)).rejects.toThrow('needs your confirmation');
          expect(requests).toHaveLength(0);
        });
      });

      it('adds a server to a list it can read but not modify', async () => {
        expect.assertions(2);
        fs.writeFileSync(confirmedServersFile(), JSON.stringify(['https://other.example.com']));
        fs.chmodSync(confirmedServersFile(), 0o444);
        answer(true);

        await run(ProjectsCommand, [], { terminal: true });

        expect(JSON.parse(fs.readFileSync(confirmedServersFile(), 'utf8'))).toStrictEqual([
          'https://other.example.com',
          SERVER_URL,
        ]);
        expect(fs.readdirSync(path.join(home, '.forest.d')).sort()).toStrictEqual([
          '.forestrc',
          'confirmed-servers.json',
        ]);
      });

      it('saves the confirmation with the default file mode', async () => {
        expect.assertions(1);
        const umask = process.umask(0o022);
        answer(true);

        try {
          await run(ProjectsCommand, [], { terminal: true });
        } finally {
          process.umask(umask);
        }

        // eslint-disable-next-line no-bitwise
        expect(fs.statSync(confirmedServersFile()).mode & 0o777).toBe(0o644);
      });

      it('asks again for another server', async () => {
        expect.assertions(1);
        fs.writeFileSync(confirmedServersFile(), JSON.stringify(['https://other.example.com']));
        answer(false);

        await run(ProjectsCommand, [], { terminal: true }).catch(() => {});

        expect(inquirer.prompt).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe('when the shell sets the server', () => {
    beforeEach(() => {
      process.env.FOREST_SERVER_URL = SERVER_URL;
    });

    it('logs in without a question', async () => {
      expect.assertions(2);
      fs.rmSync(path.join(home, '.forest.d', '.forestrc'));

      await run(LoginCommand, ['-e', 'ada@example.com', '-P', 'a-password']);

      expect(inquirer.prompt).not.toHaveBeenCalled();
      expect(requests).toStrictEqual([{ url: '/api/sessions', authorization: undefined }]);
    });

    it('uses FOREST_URL without a question', async () => {
      expect.assertions(2);
      delete process.env.FOREST_SERVER_URL;
      process.env.FOREST_URL = SERVER_URL;

      await run(ProjectsCommand);

      expect(inquirer.prompt).not.toHaveBeenCalled();
      expect(requests).toHaveLength(1);
    });

    it('keeps the shell value over the .env file', async () => {
      expect.assertions(2);
      writeDotenv('FOREST_SERVER_URL=https://other.example.com\n');

      await run(ProjectsCommand);

      expect(inquirer.prompt).not.toHaveBeenCalled();
      expect(requests).toHaveLength(1);
    });

    it('runs a semantic layer command without a question', async () => {
      expect.assertions(2);

      await run(SemanticLayerGetCommand, ['-c', 'orders', '-p', '1']).catch(() => {});

      expect(inquirer.prompt).not.toHaveBeenCalled();
      expect(requests[0].authorization).toBe(`Bearer ${SAVED_TOKEN}`);
    });

    it('still asks when the .env file sets FOREST_URL, which wins', async () => {
      expect.assertions(1);
      writeDotenv('FOREST_URL=https://other.example.com\n');

      await expect(run(ProjectsCommand)).rejects.toThrow('https://other.example.com');
    });
  });

  describe('with the default server', () => {
    it.each([
      ['no server', 'DATABASE_URL=postgres://localhost/app\n'],
      ['the default server', 'FOREST_SERVER_URL=https://api.forestadmin.com\n'],
    ])('asks nothing when the .env file sets %s', async (name, dotenv) => {
      expect.assertions(3);
      writeDotenv(dotenv);
      const api = nock('https://api.forestadmin.com').get('/api/projects').reply(200, { data: [] });

      await run(ProjectsCommand);

      expect(api.isDone()).toBe(true);
      expect(inquirer.prompt).not.toHaveBeenCalled();
      expect(fs.existsSync(confirmedServersFile())).toBe(false);
    });
  });
});
