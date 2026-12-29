import type Logger from './logger';
import type * as NodeFs from 'fs';
import type { Inquirer } from 'inquirer';

import { Errors } from '@oclif/core';
import path from 'path';

import { DEFAULT_FOREST_URL } from '../utils/default-forest-url';

const OFFICIAL_ORIGINS = [DEFAULT_FOREST_URL];
const LOOPBACK_HOSTNAME = /^(localhost|127(\.\d+){3}|\[::1\])$/;

type ServerEnv = {
  FOREST_SERVER_URL: string;
  FOREST_SERVER_URL_FROM_SHELL: boolean;
  FOREST_SERVER_URL_SOURCE?: string;
  HOME_DIRECTORY: string;
};

type Dependencies = {
  assertPresent: (dependencies: Record<string, unknown>) => void;
  env: ServerEnv;
  fs: typeof NodeFs;
  inquirer: Inquirer;
  logger: Logger;
  process: NodeJS.Process;
};

function refuse(message: string): never {
  throw new Errors.CLIError(message, { exit: 1 });
}

function parseHttpUrl(rawUrl: string): URL | null {
  if (!/^https?:\/\//.test(rawUrl)) return null;

  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

/** Decides whether the user's credentials may be sent to the configured Forest server. */
export default class ServerTrust {
  private readonly env: ServerEnv;

  private readonly fs: typeof NodeFs;

  private readonly inquirer: Inquirer;

  private readonly logger: Logger;

  private readonly process: NodeJS.Process;

  constructor({ assertPresent, env, fs, inquirer, logger, process }: Dependencies) {
    assertPresent({ env, fs, inquirer, logger, process });
    this.env = env;
    this.fs = fs;
    this.inquirer = inquirer;
    this.logger = logger;
    this.process = process;
  }

  async ensureTrusted({ outputsJson = async () => false } = {}): Promise<void> {
    const origin = this.parseOrigin();

    if (OFFICIAL_ORIGINS.includes(origin)) return;
    if (this.env.FOREST_SERVER_URL_FROM_SHELL) return;

    const confirmedOrigins = this.readConfirmedOrigins();
    if (confirmedOrigins?.includes(origin)) return;

    await this.confirm(origin, outputsJson);
    if (confirmedOrigins) this.remember(origin);
  }

  private get variable(): string {
    return this.env.FOREST_SERVER_URL_SOURCE ?? 'FOREST_SERVER_URL';
  }

  private get confirmedOriginsFile(): string {
    return path.join(this.env.HOME_DIRECTORY, '.forest.d', 'confirmed-servers.json');
  }

  private get hasTerminal(): boolean {
    return Boolean(this.process.stdin.isTTY && this.process.stdout.isTTY);
  }

  private parseOrigin(): string {
    const url = parseHttpUrl(this.env.FOREST_SERVER_URL);

    if (!url) refuse(`${this.variable} must be a valid https:// URL.`);
    if (url.protocol === 'http:' && !LOOPBACK_HOSTNAME.test(url.hostname)) {
      refuse(
        `${this.variable} points to ${url.origin}: use https://. http:// is accepted for localhost only.`,
      );
    }

    return url.origin;
  }

  private async confirm(origin: string, outputsJson: () => Promise<boolean>): Promise<void> {
    const advice =
      `If you trust this server, set ${this.variable} in your shell or in your CI variables ` +
      'instead of the .env file.';

    if (!this.hasTerminal || (await outputsJson())) {
      refuse(
        `The .env file of this folder sets the Forest server to ${origin}. ` +
          `Forest CLI needs your confirmation to send your credentials there, and cannot ask for it in JSON mode or without a terminal. ${advice}`,
      );
    }

    const { confirmed } = await this.inquirer.prompt([
      {
        type: 'confirm',
        name: 'confirmed',
        message: `The .env file of this folder sets the Forest server to ${origin}. Send your Forest credentials to this server?`,
        default: false,
      },
    ]);

    if (!confirmed) refuse(`Stopped: nothing was sent to ${origin}.`);
  }

  /** Returns null when the list exists but cannot be used, so that it is never overwritten. */
  private readConfirmedOrigins(): string[] | null {
    try {
      if (!path.isAbsolute(this.env.HOME_DIRECTORY)) {
        throw new Error('the home folder is not an absolute path');
      }

      const origins: unknown = JSON.parse(this.fs.readFileSync(this.confirmedOriginsFile, 'utf8'));
      if (!Array.isArray(origins)) throw new Error('the content is not a list');

      return origins;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];

      this.logger.warn(
        `Could not read the servers you confirmed in ${this.confirmedOriginsFile}, ` +
          `so no confirmation can be remembered: ${(error as Error).message}`,
        { std: 'err' },
      );

      return null;
    }
  }

  private remember(origin: string): void {
    // Read again: another command may have added a server while this one was asking.
    const confirmedOrigins = this.readConfirmedOrigins();
    if (!confirmedOrigins) return;

    const origins = [...new Set([...confirmedOrigins, origin])];

    try {
      this.fs.mkdirSync(path.dirname(this.confirmedOriginsFile), { recursive: true });
      const temporaryFile = `${this.confirmedOriginsFile}.${this.process.pid}.tmp`;
      this.fs.writeFileSync(temporaryFile, `${JSON.stringify(origins, null, 2)}\n`);
      this.fs.renameSync(temporaryFile, this.confirmedOriginsFile);
    } catch (error) {
      this.logger.warn(`Could not remember this confirmation: ${(error as Error).message}`);
    }
  }
}
