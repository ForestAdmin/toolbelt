const nodeFs = require('fs');
const joi = require('joi');
const realMkdirp = require('mkdirp');
const os = require('os');
const nodePath = require('path');
const Authenticator = require('../../src/services/authenticator');

describe('services > authenticator', () => {
  function setup() {
    const oidcAuthenticator = {
      authenticate: jest.fn(),
    };
    const applicationTokenService = {
      generateApplicationToken: jest.fn(),
      deleteApplicationToken: jest.fn(),
    };
    const env = {
      TOKEN_PATH: 'sweet-home',
    };

    const fs = {
      unlinkSync: jest.fn(),
      readFileSync: jest.fn(),
      writeFileSync: jest.fn(),
      statSync: jest.fn().mockReturnValue({ mode: 0o600 }),
      chmodSync: jest.fn(),
    };
    const chalk = {
      red: jest.fn().mockImplementation(value => `[red]${value}[/red]`),
      green: jest.fn().mockImplementation(value => `[green]${value}[/green]`),
    };

    const logger = {
      error: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
    };

    const jwtDecode = jest.fn();

    const mkdirp = jest.fn();

    const context = {
      env,
      oidcAuthenticator,
      applicationTokenService,
      fs,
      chalk,
      logger,
      jwtDecode,
      mkdirp,
      FOREST_PATH: 'sweet-home/.forestrc',
      FOREST_D_PATH: 'sweet-home/.forest.d/.forestrc',
      LUMBER_PATH: 'sweet-home/.lumberrc',
      joi,
    };

    const authenticator = new Authenticator(context);

    return { ...context, authenticator };
  }

  describe('getAuthToken', () => {
    describe('when .forest.d/.forestrc found', () => {
      it('should return .forest.d/.forestrc token', () => {
        expect.assertions(2);
        const { authenticator } = setup();
        const token = Symbol('token');
        jest.spyOn(authenticator, 'getVerifiedToken').mockReturnValue(token);

        const result = authenticator.getAuthToken();

        expect(authenticator.getVerifiedToken).toHaveBeenCalledWith(
          'sweet-home/.forest.d/.forestrc',
        );
        expect(result).toBe(token);
      });
    });
    describe('when .forestrc found', () => {
      it('should return .forestrc token', () => {
        expect.assertions(2);
        const { authenticator } = setup();
        const token = Symbol('token');
        jest
          .spyOn(authenticator, 'getVerifiedToken')
          .mockReturnValueOnce(null)
          .mockReturnValueOnce(token);

        const result = authenticator.getAuthToken();

        expect(authenticator.getVerifiedToken).toHaveBeenNthCalledWith(2, 'sweet-home/.forestrc');
        expect(result).toBe(token);
      });
    });
    describe('when .forestrc is not found', () => {
      describe('when .lumberrc is found', () => {
        it('should return .lumberrc token', () => {
          expect.assertions(2);
          const { authenticator } = setup();
          const lumberToken = Symbol('lumberToken');
          jest
            .spyOn(authenticator, 'getVerifiedToken')
            .mockReturnValueOnce(null)
            .mockReturnValueOnce(null)
            .mockReturnValueOnce(lumberToken);

          const result = authenticator.getAuthToken();

          expect(authenticator.getVerifiedToken).toHaveBeenNthCalledWith(3, 'sweet-home/.lumberrc');
          expect(result).toBe(lumberToken);
        });
      });
      describe('when .lumberrc is not found', () => {
        it('should return null', () => {
          expect.assertions(2);
          const { authenticator } = setup();
          jest.spyOn(authenticator, 'getVerifiedToken').mockReturnValue(null);

          const result = authenticator.getAuthToken();

          expect(authenticator.getVerifiedToken).toHaveBeenNthCalledWith(3, 'sweet-home/.lumberrc');
          expect(result).toBeNull();
        });
      });
    });
  });

  describe('getVerifiedToken', () => {
    describe('when token is not found', () => {
      it('should return null', () => {
        expect.assertions(2);
        const { authenticator } = setup();
        jest.spyOn(authenticator, 'readAuthTokenFrom').mockReturnValue(null);

        const path = Symbol('path');
        const result = authenticator.getVerifiedToken(path);

        expect(authenticator.readAuthTokenFrom).toHaveBeenCalledWith(path);
        expect(result).toBeNull();
      });
    });
    describe('when token is found', () => {
      it('should return the token', () => {
        expect.assertions(3);
        const { authenticator } = setup();
        const token = Symbol('token');
        jest.spyOn(authenticator, 'readAuthTokenFrom').mockReturnValue(token);
        jest.spyOn(authenticator, 'verify').mockReturnValue(token);

        const path = Symbol('path');
        const result = authenticator.getVerifiedToken(path);

        expect(authenticator.readAuthTokenFrom).toHaveBeenCalledWith(path);
        expect(authenticator.verify).toHaveBeenCalledWith(token);
        expect(result).toBe(token);
      });
    });
  });

  describe('readAuthTokenFrom', () => {
    describe('when read fails', () => {
      it('should return the file', () => {
        expect.assertions(2);
        const { authenticator, fs } = setup();

        fs.readFileSync.mockImplementation(() => {
          throw new Error();
        });
        const path = Symbol('path');
        const result = authenticator.readAuthTokenFrom(path);

        expect(fs.readFileSync).toHaveBeenCalledWith(path, 'utf8');
        expect(result).toBeNull();
      });
    });
    describe('when read works', () => {
      it('should return the token', () => {
        expect.assertions(2);
        const { authenticator, fs } = setup();

        const token = Symbol('token');
        fs.readFileSync.mockReturnValue(token);
        const path = Symbol('path');
        const result = authenticator.readAuthTokenFrom(path);

        expect(fs.readFileSync).toHaveBeenCalledWith(path, 'utf8');
        expect(result).toBe(token);
      });
    });
  });

  describe('verify', () => {
    describe('when token is null', () => {
      it('should not validate', () => {
        expect.assertions(1);
        const { authenticator } = setup();
        expect(authenticator.verify(null)).toBeNull();
      });
    });
    describe('when jwtDecode throws', () => {
      it('should not validate', () => {
        expect.assertions(2);
        const { authenticator, jwtDecode } = setup();

        jwtDecode.mockImplementation(() => {
          throw new Error();
        });

        const token = Symbol('token');
        const result = authenticator.verify(token);

        expect(jwtDecode).toHaveBeenCalledWith(token);
        expect(result).toBeNull();
      });
    });
    describe('when jwtDecode decodes a invalid token', () => {
      it('should not validate', () => {
        expect.assertions(2);
        const { authenticator, jwtDecode } = setup();

        const decodedToken = { exp: Date.now().valueOf() / 1000 - 100000 }; // far in the past
        jwtDecode.mockReturnValue(decodedToken);

        const token = Symbol('token');
        const result = authenticator.verify(token);

        expect(jwtDecode).toHaveBeenCalledWith(token);
        expect(result).toBeNull();
      });
    });
    describe('when jwtDecode decodes a valid token', () => {
      it('should validate', () => {
        expect.assertions(2);
        const { authenticator, jwtDecode } = setup();

        const decodedToken = { exp: Date.now().valueOf() / 1000 + 100000 }; // far in the future
        jwtDecode.mockReturnValue(decodedToken);

        const token = Symbol('token');
        const result = authenticator.verify(token);

        expect(jwtDecode).toHaveBeenCalledWith(token);
        expect(result).toStrictEqual(token);
      });
    });
  });

  describe('saveToken', () => {
    it('creates path and token file', async () => {
      expect.assertions(2);
      const { authenticator, mkdirp, fs } = setup();
      const token = Symbol('token');

      await authenticator.saveToken(token);

      expect(mkdirp).toHaveBeenCalledWith('sweet-home/.forest.d', { mode: 0o700 });
      expect(fs.writeFileSync).toHaveBeenCalledWith('sweet-home/.forest.d/.forestrc', token, {
        mode: 0o600,
      });
    });
  });

  describe('session file modes', () => {
    async function withHome(callback, dependencies = {}) {
      const home = nodeFs.mkdtempSync(nodePath.join(os.tmpdir(), 'toolbelt-home-'));
      const logger = { info: jest.fn(), warn: jest.fn() };
      const authenticator = new Authenticator({
        env: { TOKEN_PATH: home },
        fs: nodeFs,
        jwtDecode: () => ({}),
        logger,
        mkdirp: realMkdirp,
        ...dependencies,
      });
      // eslint-disable-next-line no-bitwise -- the permission bits of a file mode
      const modeOf = name => nodeFs.statSync(nodePath.join(home, name)).mode & 0o777;
      const write = (name, mode) => {
        nodeFs.writeFileSync(nodePath.join(home, name), 'a-token');
        nodeFs.chmodSync(nodePath.join(home, name), mode);
      };
      const createFolder = mode => {
        nodeFs.mkdirSync(nodePath.join(home, '.forest.d'));
        nodeFs.chmodSync(nodePath.join(home, '.forest.d'), mode);
      };

      try {
        await callback({ authenticator, createFolder, home, logger, modeOf, write });
      } finally {
        nodeFs.rmSync(home, { recursive: true, force: true });
      }
    }

    it('creates a folder and a file only their owner can use', async () => {
      expect.assertions(3);
      await withHome(async ({ authenticator, logger, modeOf }) => {
        await authenticator.saveToken('a-token');

        expect(modeOf('.forest.d')).toBe(0o700);
        expect(modeOf('.forest.d/.forestrc')).toBe(0o600);
        expect(logger.warn).not.toHaveBeenCalled();
      });
    });

    it('corrects an existing folder and file when a token is saved', async () => {
      expect.assertions(3);
      await withHome(async ({ authenticator, createFolder, home, modeOf, write }) => {
        createFolder(0o755);
        write('.forest.d/.forestrc', 0o644);

        await authenticator.saveToken('a-new-token');

        expect(modeOf('.forest.d')).toBe(0o700);
        expect(modeOf('.forest.d/.forestrc')).toBe(0o600);
        expect(nodeFs.readFileSync(nodePath.join(home, '.forest.d/.forestrc'), 'utf8')).toBe(
          'a-new-token',
        );
      });
    });

    it('corrects every existing session file when a token is read', async () => {
      expect.assertions(7);
      await withHome(async ({ authenticator, createFolder, home, logger, modeOf, write }) => {
        nodeFs.chmodSync(home, 0o755);
        createFolder(0o755);
        write('.forest.d/.forestrc', 0o644);
        write('.forestrc', 0o640);
        write('.lumberrc', 0o604);

        expect(authenticator.getAuthToken()).toBe('a-token');

        expect(modeOf('.forest.d')).toBe(0o700);
        expect(modeOf('.forest.d/.forestrc')).toBe(0o600);
        expect(modeOf('.forestrc')).toBe(0o600);
        expect(modeOf('.lumberrc')).toBe(0o600);
        expect(modeOf('.')).toBe(0o755);
        expect(logger.warn).not.toHaveBeenCalled();
      });
    });

    it('corrects the session files that a logout keeps', async () => {
      expect.assertions(1);
      await withHome(async ({ authenticator, modeOf, write }) => {
        write('.lumberrc', 0o644);

        await authenticator.logout();

        expect(modeOf('.lumberrc')).toBe(0o600);
      });
    });

    it('corrects the session files that a failed logout keeps', async () => {
      expect.assertions(3);
      const deleteApplicationToken = jest.fn().mockRejectedValue(new Error('offline'));
      await withHome(
        async ({ authenticator, createFolder, modeOf, write }) => {
          createFolder(0o755);
          write('.forestrc', 0o644);
          write('.lumberrc', 0o644);

          await expect(authenticator.logout()).rejects.toThrow('offline');

          expect(modeOf('.forest.d')).toBe(0o700);
          expect(modeOf('.lumberrc')).toBe(0o600);
        },
        { applicationTokenService: { deleteApplicationToken } },
      );
    });

    it('prints no warning about a session file that a logout deletes', async () => {
      expect.assertions(2);
      const chmodSync = () => {
        throw Object.assign(new Error('not permitted'), { code: 'EPERM' });
      };
      await withHome(
        async ({ authenticator, home, logger, write }) => {
          write('.forestrc', 0o644);

          await authenticator.logout();

          expect(nodeFs.existsSync(nodePath.join(home, '.forestrc'))).toBe(false);
          expect(logger.warn).not.toHaveBeenCalled();
        },
        {
          applicationTokenService: { deleteApplicationToken: jest.fn() },
          fs: { ...nodeFs, chmodSync },
        },
      );
    });

    it.each(['.forestrc', '.forest.d/.forestrc'])(
      'deletes %s on logout when it cannot be read, and warns once',
      async name => {
        expect.assertions(4);
        const deleteApplicationToken = jest.fn();
        await withHome(
          async ({ authenticator, createFolder, home, logger, write }) => {
            createFolder(0o700);
            write(name, 0o000);

            await authenticator.logout();

            expect(nodeFs.existsSync(nodePath.join(home, name))).toBe(false);
            expect(deleteApplicationToken).not.toHaveBeenCalled();
            expect(logger.warn).toHaveBeenCalledTimes(1);
            expect(logger.warn).toHaveBeenCalledWith(
              `${home}/${name} could not be read: it was deleted, but its session was not ended on the Forest server.`,
              { std: 'err' },
            );
          },
          { applicationTokenService: { deleteApplicationToken } },
        );
      },
    );

    it('saves the token of a new login over a file that cannot be read', async () => {
      expect.assertions(2);
      await withHome(async ({ authenticator, createFolder, home, write }) => {
        createFolder(0o700);
        write('.forest.d/.forestrc', 0o000);
        jest.spyOn(authenticator, 'login').mockResolvedValue('a-new-token');

        await expect(authenticator.tryLogin({})).resolves.toBe(true);

        expect(nodeFs.readFileSync(nodePath.join(home, '.forest.d/.forestrc'), 'utf8')).toBe(
          'a-new-token',
        );
      });
    });

    it('fails the logout when the file can be neither read nor deleted', async () => {
      expect.assertions(2);
      await withHome(async ({ authenticator, createFolder, home, logger }) => {
        createFolder(0o000);

        await expect(authenticator.logout({ log: true })).rejects.toThrow('EACCES');

        expect(logger.info).not.toHaveBeenCalled();
        nodeFs.chmodSync(nodePath.join(home, '.forest.d'), 0o700);
      });
    });

    it('reads no token and prints nothing when there is no session file', async () => {
      expect.assertions(2);
      await withHome(({ authenticator, logger }) => {
        expect(authenticator.getAuthToken()).toBeNull();
        expect(logger.warn).not.toHaveBeenCalled();
      });
    });

    it('leaves a file that is already private untouched', () => {
      expect.assertions(1);
      const { authenticator, fs } = setup();

      authenticator.getAuthToken();

      expect(fs.chmodSync).not.toHaveBeenCalled();
    });

    it('returns the token and warns once on stderr when a mode cannot be corrected', () => {
      expect.assertions(4);
      const { authenticator, fs, jwtDecode, logger } = setup();
      fs.statSync.mockReturnValue({ mode: 0o644 });
      fs.chmodSync.mockImplementation(() => {
        throw Object.assign(new Error('not permitted'), { code: 'EPERM' });
      });
      fs.readFileSync.mockReturnValue('a-token');
      jwtDecode.mockReturnValue({});

      expect(authenticator.getAuthToken()).toBe('a-token');
      expect(authenticator.getAuthToken()).toBe('a-token');

      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        'sweet-home/.forest.d could not be made private to you: run `chmod 700 sweet-home/.forest.d` to keep it that way.',
        { std: 'err' },
      );
    });

    it('saves the token when a mode cannot be corrected', async () => {
      expect.assertions(1);
      const { authenticator, fs } = setup();
      fs.statSync.mockReturnValue({ mode: 0o755 });
      fs.chmodSync.mockImplementation(() => {
        throw Object.assign(new Error('not permitted'), { code: 'EPERM' });
      });

      await authenticator.saveToken('a-token');

      expect(fs.writeFileSync).toHaveBeenCalledWith('sweet-home/.forest.d/.forestrc', 'a-token', {
        mode: 0o600,
      });
    });
  });

  describe('tryLogin', () => {
    describe('when it succeeds to login', () => {
      it('saves the token', async () => {
        expect.assertions(1);
        const { authenticator } = setup();

        jest.spyOn(authenticator, 'logout');
        const token = Symbol('token');
        jest.spyOn(authenticator, 'login').mockResolvedValue(token);
        jest.spyOn(authenticator, 'saveToken');

        const config = Symbol('config');
        await authenticator.tryLogin(config);

        expect(authenticator.saveToken).toHaveBeenCalledWith(token);
      });
    });

    describe('when the password and token are not provided', () => {
      it('should authenticate with oidc, generate an application token and return it', async () => {
        expect.assertions(4);

        const {
          authenticator,
          oidcAuthenticator,
          applicationTokenService,
          fs,
          logger,
          FOREST_D_PATH,
        } = setup();

        oidcAuthenticator.authenticate.mockResolvedValue('SESSION-TOKEN');
        applicationTokenService.generateApplicationToken.mockResolvedValue('APP-TOKEN');

        await authenticator.tryLogin({});

        expect(logger.error).not.toHaveBeenCalled();
        expect(oidcAuthenticator.authenticate).toHaveBeenCalledWith();
        expect(applicationTokenService.generateApplicationToken).toHaveBeenCalledWith(
          'SESSION-TOKEN',
        );
        expect(fs.writeFileSync).toHaveBeenCalledWith(`${FOREST_D_PATH}`, 'APP-TOKEN', {
          mode: 0o600,
        });
      });
    });

    describe('when the user is already logged in', () => {
      describe('when the token is saved in forestrc', () => {
        it('should delete the forestrc file', async () => {
          expect.assertions(5);

          const {
            authenticator,
            oidcAuthenticator,
            applicationTokenService,
            fs,
            logger,
            jwtDecode,
            FOREST_PATH,
            FOREST_D_PATH,
          } = setup();

          oidcAuthenticator.authenticate.mockResolvedValue('SESSION-TOKEN');
          applicationTokenService.generateApplicationToken.mockResolvedValue('APP-TOKEN');
          fs.readFileSync.mockImplementation(path => {
            if (path === FOREST_PATH) return 'PREVIOUS-TOKEN';
            return '';
          });
          jwtDecode.mockReturnValue({ exp: Date.now().valueOf() / 1000 + 5000 });

          await authenticator.tryLogin({});

          expect(logger.error).not.toHaveBeenCalled();
          expect(fs.readFileSync).toHaveBeenNthCalledWith(1, FOREST_PATH, 'utf8');
          expect(fs.readFileSync).toHaveBeenNthCalledWith(2, FOREST_D_PATH, 'utf8');
          expect(jwtDecode).toHaveBeenCalledWith('PREVIOUS-TOKEN');
          expect(fs.unlinkSync).toHaveBeenCalledWith(FOREST_PATH);
        });
      });

      describe('when the token is saved in lumberrc', () => {
        it('should not delete the lumberrc file', async () => {
          expect.assertions(2);

          const {
            authenticator,
            oidcAuthenticator,
            applicationTokenService,
            fs,
            logger,
            jwtDecode,
            LUMBER_PATH,
          } = setup();

          oidcAuthenticator.authenticate.mockResolvedValue('SESSION-TOKEN');
          applicationTokenService.generateApplicationToken.mockResolvedValue('APP-TOKEN');
          fs.readFileSync.mockImplementation(path => {
            if (path === LUMBER_PATH) return 'PREVIOUS-TOKEN';
            return '';
          });
          jwtDecode.mockReturnValue({ exp: Date.now().valueOf() / 1000 + 5000 });

          await authenticator.tryLogin({});

          expect(logger.error).not.toHaveBeenCalled();
          expect(fs.unlinkSync).not.toHaveBeenCalledWith(LUMBER_PATH);
        });
      });
    });

    describe('when the token is provided', () => {
      it('should log an error if the token is empty', async () => {
        expect.assertions(2);

        const { authenticator, logger } = setup();

        await authenticator.tryLogin({ token: '' });

        expect(logger.error).toHaveBeenCalledWith(
          'The provided token is empty. Please provide a valid token.',
        );
        expect(logger.error).toHaveBeenCalledTimes(1);
      });

      describe('when the email is provided', () => {
        it('should log an error if the token is invalid', async () => {
          expect.assertions(2);

          const { authenticator, logger, jwtDecode } = setup();

          jwtDecode.mockImplementation(() => {
            throw new Error('invalid');
          });
          await authenticator.tryLogin({ token: 'invalid', email: 'bob@foo.com' });

          expect(logger.error).toHaveBeenCalledWith(
            'Invalid token. Please enter your authentication token.',
          );
          expect(logger.error).toHaveBeenCalledTimes(1);
        });

        it('should save the token if it is valid', async () => {
          expect.assertions(2);

          const { authenticator, fs, logger, jwtDecode } = setup();

          jwtDecode.mockReturnValue({ exp: Date.now().valueOf() / 1000 + 5000 });
          await authenticator.tryLogin({ token: 'valid', email: 'bob@foo.com' });

          expect(logger.error).not.toHaveBeenCalled();
          expect(fs.writeFileSync).toHaveBeenCalledWith('sweet-home/.forest.d/.forestrc', 'valid', {
            mode: 0o600,
          });
        });
      });
    });
  });

  describe('logout', () => {
    function mockGetToken(pathWithAToken) {
      return path => {
        if (path === pathWithAToken) {
          return 'THE TOKEN';
        }
        throw new Error('Not found');
      };
    }

    describe('a forest forest token is found', () => {
      it('removes the ~/.forest.d/.forestrc file and call the api to invalidate the token', async () => {
        expect.assertions(2);

        const { authenticator, fs, applicationTokenService } = setup();
        const forestForestToken = Symbol('forestForestToken');
        jest
          .spyOn(authenticator, 'getVerifiedToken')
          .mockReturnValueOnce(null)
          .mockReturnValueOnce(forestForestToken);

        await authenticator.logout();

        expect(fs.unlinkSync).toHaveBeenCalledWith('sweet-home/.forest.d/.forestrc');
        expect(applicationTokenService.deleteApplicationToken).toHaveBeenCalledWith(
          forestForestToken,
        );
      });
    });

    describe('a forest token is found', () => {
      it('should delete the .forestrc file and call the api to invalidate the token', async () => {
        expect.assertions(5);
        const { authenticator, fs, jwtDecode, applicationTokenService, FOREST_PATH, logger } =
          setup();

        fs.readFileSync.mockImplementation(mockGetToken(FOREST_PATH));
        jwtDecode.mockReturnValue({ exp: Date.now() / 1000 + 60 });
        applicationTokenService.deleteApplicationToken.mockResolvedValue(undefined);

        await authenticator.logout();

        expect(fs.readFileSync).toHaveBeenCalledWith(FOREST_PATH, 'utf8');
        expect(fs.unlinkSync).toHaveBeenCalledWith(FOREST_PATH);
        expect(fs.unlinkSync).toHaveBeenCalledTimes(1);
        expect(applicationTokenService.deleteApplicationToken).toHaveBeenCalledWith('THE TOKEN');
        expect(logger.info).not.toHaveBeenCalled();
      });
    });

    describe('only a lumber token is found', () => {
      it('should do nothing', async () => {
        expect.assertions(3);
        const { authenticator, fs, jwtDecode, applicationTokenService, LUMBER_PATH, logger } =
          setup();

        fs.readFileSync.mockImplementation(mockGetToken(LUMBER_PATH));
        jwtDecode.mockReturnValue({ exp: Date.now() / 1000 + 60 });

        await authenticator.logout();

        expect(fs.unlinkSync).not.toHaveBeenCalled();
        expect(applicationTokenService.deleteApplicationToken).not.toHaveBeenCalled();
        expect(logger.info).not.toHaveBeenCalled();
      });
    });

    describe('when called with the option to write log messages', () => {
      it('should logout and write a message', async () => {
        expect.assertions(3);
        const { authenticator, fs, jwtDecode, applicationTokenService, FOREST_PATH, logger } =
          setup();

        fs.readFileSync.mockImplementation(mockGetToken(FOREST_PATH));
        jwtDecode.mockReturnValue({ exp: Date.now() / 1000 + 60 });
        applicationTokenService.deleteApplicationToken.mockResolvedValue(undefined);

        await authenticator.logout({ log: true });

        expect(fs.unlinkSync).toHaveBeenCalledWith(FOREST_PATH);
        expect(applicationTokenService.deleteApplicationToken).toHaveBeenCalledWith('THE TOKEN');
        expect(logger.info).toHaveBeenCalledWith('[green]You are logged out.[/green]');
      });

      it('should not do anything and write a message', async () => {
        expect.assertions(3);
        const { authenticator, fs, jwtDecode, applicationTokenService, LUMBER_PATH, logger } =
          setup();

        fs.readFileSync.mockImplementation(mockGetToken(LUMBER_PATH));
        jwtDecode.mockReturnValue({ exp: Date.now() / 1000 + 60 });
        applicationTokenService.deleteApplicationToken.mockResolvedValue(undefined);

        await authenticator.logout({ log: true });

        expect(fs.unlinkSync).not.toHaveBeenCalled();
        expect(applicationTokenService.deleteApplicationToken).not.toHaveBeenCalled();
        expect(logger.info).toHaveBeenCalledWith(
          'You cannot be logged out with this command. Please use "lumber logout" command.',
        );
      });
    });
  });
});
